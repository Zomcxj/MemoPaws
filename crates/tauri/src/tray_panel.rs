use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const TRAY_PANEL_LABEL: &str = "tray-panel";
pub const TRAY_PANEL_WIDTH: f64 = 380.0;
pub const TRAY_PANEL_HEIGHT: f64 = 520.0;
#[cfg(any(not(windows), test))]
const DOUBLE_CLICK_WINDOW: Duration = Duration::from_millis(220);
// After showing, ignore focus loss briefly: a background popup often fails to
// take foreground and immediately reports a spurious blur.
const OPEN_FOCUS_GRACE: Duration = Duration::from_millis(450);
static PANEL_CREATE_LOCK: Mutex<()> = Mutex::new(());
static CLICK_ACTION_LOCK: Mutex<()> = Mutex::new(());

pub fn double_click_window() -> Duration {
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" { fn GetDoubleClickTime() -> u32; }
        return Duration::from_millis(unsafe { GetDoubleClickTime() } as u64);
    }
    #[cfg(not(windows))]
    { DOUBLE_CLICK_WINDOW }
}

/// Pure decision: should a focus loss dismiss the tray panel? Only a switch to a
/// DIFFERENT application dismisses it. A blur to the taskbar (the user clicking
/// the tray icon, handled by the single-click toggle) or to another window of
/// this same process (the panel's own controls, the main window, or an internal
/// helper window) must keep it. This is what stops "clicking elsewhere in the
/// app" from closing the panel.
pub fn decide_blur_dismiss(
    foreground_hwnd: isize,
    foreground_is_taskbar: bool,
    foreground_pid: u32,
    our_pid: u32,
) -> bool {
    if foreground_hwnd == 0 {
        return true;
    }
    if foreground_is_taskbar {
        return false;
    }
    foreground_pid != our_pid
}

#[cfg(windows)]
fn foreground_window() -> (isize, bool, u32) {
    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetClassNameW(hwnd: isize, class: *mut u16, max: i32) -> i32;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    }
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd == 0 {
        return (0, false, 0);
    }
    let mut class_buffer = [0u16; 256];
    let class_len = unsafe { GetClassNameW(hwnd, class_buffer.as_mut_ptr(), class_buffer.len() as i32) };
    let is_taskbar = class_len > 0 && {
        let class = String::from_utf16_lossy(&class_buffer[..class_len as usize]);
        matches!(
            class.as_str(),
            "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "NotifyIconOverflowWindow" | "TopLevelWindowForOverflowXaml"
        )
    };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    (hwnd, is_taskbar, pid)
}

/// Decides whether a focus loss should dismiss the panel. See
/// [`decide_blur_dismiss`] for the policy.
#[cfg(windows)]
pub fn blur_should_dismiss() -> bool {
    let (hwnd, is_taskbar, pid) = foreground_window();
    decide_blur_dismiss(hwnd, is_taskbar, pid, std::process::id())
}

#[cfg(not(windows))]
pub fn blur_should_dismiss() -> bool {
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Size {
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClickDecision {
    /// Start a delayed single-click toggle tagged with `generation`.
    WaitSingle { generation: u64 },
    /// Cancel any pending single-click and open the main desktop window now.
    OpenMain,
    Suppress,
}

/// Disambiguates tray left-click vs double-click using a generation counter.
#[derive(Debug, Default)]
pub struct ClickTracker {
    generation: u64,
    last_click: Option<Instant>,
    suppress_release: bool,
}

impl ClickTracker {
    pub fn register_click(&mut self, now: Instant, window: Duration) -> ClickDecision {
        if std::mem::take(&mut self.suppress_release) {
            return ClickDecision::Suppress;
        }
        if let Some(previous) = self.last_click {
            if now.saturating_duration_since(previous) <= window {
                self.generation = self.generation.wrapping_add(1);
                self.last_click = None;
                return ClickDecision::OpenMain;
            }
        }
        self.generation = self.generation.wrapping_add(1);
        self.last_click = Some(now);
        ClickDecision::WaitSingle { generation: self.generation }
    }

    fn register_press(&mut self) {
        // If the pointer left the icon before releasing, the next independent
        // press must not inherit suppression from the native double-click.
        self.suppress_release = false;
    }

    fn register_double_click(&mut self) -> ClickDecision {
        self.generation = self.generation.wrapping_add(1);
        self.last_click = None;
        // Windows delivers WM_LBUTTONDBLCLK in place of the second press.
        self.suppress_release = true;
        ClickDecision::OpenMain
    }

    /// Consumes a pending single-click if it is still the active generation.
    pub fn consume_if_current(&mut self, generation: u64) -> bool {
        if self.generation == generation && self.last_click.is_some() {
            self.last_click = None;
            return true;
        }
        false
    }
}

#[derive(Default)]
pub struct TrayPanelState {
    pinned: Mutex<bool>,
    hide_pending: Mutex<bool>,
    shown_at: Mutex<Option<Instant>>,
    clicks: Mutex<ClickTracker>,
}

impl TrayPanelState {
    pub fn is_pinned(&self) -> bool {
        *self.pinned.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_pinned(&self, pinned: bool) {
        *self.pinned.lock().unwrap_or_else(|e| e.into_inner()) = pinned;
    }

    /// Records that the panel was just shown; callers use this to ignore the
    /// transient focus loss Windows produces when a background popup is shown
    /// without being allowed to take foreground.
    pub fn mark_shown(&self) {
        *self.shown_at.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }

    pub fn within_open_grace(&self) -> bool {
        self.shown_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some_and(|shown| shown.elapsed() < OPEN_FOCUS_GRACE)
    }

    pub fn request_hide(&self) {
        *self.hide_pending.lock().unwrap_or_else(|e| e.into_inner()) = true;
    }

    pub fn cancel_hide(&self) {
        *self.hide_pending.lock().unwrap_or_else(|e| e.into_inner()) = false;
    }

    /// True while a hide was requested but its leave animation has not ended
    /// yet: the window is still visible, already fading out.
    pub fn is_hiding(&self) -> bool {
        *self.hide_pending.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn take_hide_if_unpinned(&self) -> bool {
        let mut pending = self.hide_pending.lock().unwrap_or_else(|e| e.into_inner());
        let should_hide = *pending && !self.is_pinned();
        *pending = false;
        should_hide
    }

    pub fn register_click(&self, now: Instant) -> ClickDecision {
        self.clicks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .register_click(now, double_click_window())
    }

    pub fn register_press(&self) {
        self.clicks.lock().unwrap_or_else(|e| e.into_inner()).register_press();
    }

    pub fn register_double_click(&self) {
        self.clicks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .register_double_click();
    }

    pub fn consume_if_current(&self, generation: u64) -> bool {
        self.clicks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .consume_if_current(generation)
    }
}

pub fn should_hide_on_blur(pinned: bool) -> bool {
    !pinned
}

/// A tray click while the panel is still fading out counts as "show again",
/// not as a second hide: toggling must never fight the leave animation.
pub fn toggle_should_hide(visible: bool, hiding: bool) -> bool {
    visible && !hiding
}

/// Computes a work-area-clamped popup position anchored near `anchor`.
/// Handles bottom, top, left, and right taskbar edges gracefully.
pub fn compute_panel_position(anchor: Point, panel: Size, work_area: Rect, margin: i32) -> Point {
    let max_x = (work_area.x + work_area.width - panel.width - margin).max(work_area.x + margin);
    let max_y = (work_area.y + work_area.height - panel.height - margin).max(work_area.y + margin);

    let centered_x = anchor.x - panel.width / 2;
    let x = centered_x.clamp(work_area.x + margin, max_x);

    let dist_top = (anchor.y - work_area.y).abs();
    let dist_bottom = (work_area.y + work_area.height - anchor.y).abs();
    let raw_y = if dist_top < dist_bottom {
        // Taskbar at top: place below the top edge.
        work_area.y + margin
    } else {
        // Taskbar at bottom (or side near bottom): place above the bottom edge.
        work_area.y + work_area.height - panel.height - margin
    };
    let y = raw_y.clamp(work_area.y + margin, max_y);

    Point { x, y }
}

fn ensure_tray_panel(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let _guard = PANEL_CREATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(window) = app.get_webview_window(TRAY_PANEL_LABEL) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(
        app,
        TRAY_PANEL_LABEL,
        WebviewUrl::App("index.html#tray-panel".into()),
    )
    .title("MemoPaws Quick Panel")
    .inner_size(TRAY_PANEL_WIDTH, TRAY_PANEL_HEIGHT)
    .resizable(false)
    .decorations(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .transparent(true)
    .visible(false)
    .build()?;
    Ok(window)
}

fn position_panel_near(window: &tauri::WebviewWindow, anchor: Option<Point>) {
    // The cursor is on the taskbar, which is outside the monitor's work area.
    let monitor = anchor.and_then(|point| window.monitor_from_point(point.x.into(), point.y.into()).ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };

    let scale = monitor.scale_factor();
    let panel_size = PhysicalSize::new((TRAY_PANEL_WIDTH * scale) as u32, (TRAY_PANEL_HEIGHT * scale) as u32);
    let work = monitor.work_area();
    let work_rect = Rect {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width as i32,
        height: work.size.height as i32,
    };
    let default_anchor = Point {
        x: work_rect.x + work_rect.width - panel_size.width as i32 / 2 - 12,
        y: work_rect.y + work_rect.height,
    };
    let pos = compute_panel_position(
        anchor.unwrap_or(default_anchor),
        Size {
            width: panel_size.width as i32,
            height: panel_size.height as i32,
        },
        work_rect,
        10,
    );
    let _ = window.set_position(PhysicalPosition::new(pos.x, pos.y));
}

/// Must be called off the main thread because WebviewWindowBuilder::build() can deadlock there on Windows.
pub fn toggle_tray_panel(app: &tauri::AppHandle, anchor: Option<Point>) {
    let Ok(window) = ensure_tray_panel(app) else { return };
    let is_visible = window.is_visible().unwrap_or(false);
    let state = app.state::<TrayPanelState>();
    if toggle_should_hide(is_visible, state.is_hiding()) {
        hide_tray_panel(app);
        return;
    }
    position_panel_near(&window, anchor);
    state.cancel_hide();
    state.mark_shown();
    // No animation: reveal the panel immediately.
    let _ = app.emit_to(TRAY_PANEL_LABEL, "tray-panel-show", ());
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn toggle_if_current(app: &tauri::AppHandle, state: &TrayPanelState, generation: u64, anchor: Option<Point>) {
    let _guard = CLICK_ACTION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if state.consume_if_current(generation) {
        toggle_tray_panel(app, anchor);
    }
}

pub fn open_main_from_tray_click(app: &tauri::AppHandle) {
    let _guard = CLICK_ACTION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    open_main_from_panel(app, None, None);
}

pub fn timer_sleep_duration(system_window: Duration) -> Duration {
    system_window + Duration::from_millis(50)
}

pub fn hide_tray_panel(app: &tauri::AppHandle) {
    if app.get_webview_window(TRAY_PANEL_LABEL).is_some() {
        app.state::<TrayPanelState>().request_hide();
        let _ = app.emit_to(TRAY_PANEL_LABEL, "tray-panel-hide", ());
    }
}

pub fn open_main_from_panel(app: &tauri::AppHandle, page: Option<String>, memo_id: Option<i64>) {
    hide_tray_panel(app);
    crate::window_fx::reveal_main(app);
    if page.is_some() || memo_id.is_some() {
        let _ = app.emit(
            "tray-panel-navigate",
            serde_json::json!({ "page": page, "memoId": memo_id }),
        );
    }
}

#[tauri::command]
pub fn tray_panel_get_pinned(state: tauri::State<'_, TrayPanelState>) -> bool {
    state.is_pinned()
}

#[tauri::command]
pub fn tray_panel_set_pinned(pinned: bool, state: tauri::State<'_, TrayPanelState>) {
    state.set_pinned(pinned);
}

#[tauri::command]
pub fn tray_panel_hide(app: tauri::AppHandle) {
    hide_tray_panel(&app);
}

#[tauri::command]
pub fn tray_panel_finish_hide(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(TRAY_PANEL_LABEL) {
        if app.state::<TrayPanelState>().take_hide_if_unpinned() {
            let _ = window.hide();
        } else if window.is_visible().unwrap_or(false) {
            // Hide was cancelled (e.g. pinned meanwhile); restore the visible
            // content instead of leaving it faded to transparent. A stale
            // finish_hide arriving after the window already hid must not
            // re-arm the entry animation while nobody can see it.
            let _ = app.emit_to(TRAY_PANEL_LABEL, "tray-panel-show", ());
        }
    }
}

#[tauri::command]
pub fn tray_panel_open_main(
    app: tauri::AppHandle,
    page: Option<String>,
    memo_id: Option<i64>,
) {
    open_main_from_panel(&app, page, memo_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_click_waits_then_consumes_once() {
        let mut tracker = ClickTracker::default();
        let t0 = Instant::now();
        let ClickDecision::WaitSingle { generation } = tracker.register_click(t0, DOUBLE_CLICK_WINDOW) else {
            panic!("first click must wait for possible double click");
        };
        assert!(tracker.consume_if_current(generation));
        assert!(!tracker.consume_if_current(generation));
    }

    #[test]
    fn second_click_within_window_opens_main_and_cancels_first() {
        let mut tracker = ClickTracker::default();
        let t0 = Instant::now();
        let ClickDecision::WaitSingle { generation } = tracker.register_click(t0, DOUBLE_CLICK_WINDOW) else {
            panic!("first click must wait");
        };
        let decision = tracker.register_click(t0 + Duration::from_millis(120), DOUBLE_CLICK_WINDOW);
        assert_eq!(decision, ClickDecision::OpenMain);
        assert!(!tracker.consume_if_current(generation));
    }

    #[test]
    fn native_double_click_cancels_pending_single_click() {
        let mut tracker = ClickTracker::default();
        let t0 = Instant::now();
        let ClickDecision::WaitSingle { generation } = tracker.register_click(t0, DOUBLE_CLICK_WINDOW) else {
            panic!("first click must wait");
        };
        assert_eq!(tracker.register_double_click(), ClickDecision::OpenMain);
        assert!(!tracker.consume_if_current(generation));
    }

    #[test]
    fn native_double_click_suppresses_the_following_second_up() {
        let mut tracker = ClickTracker::default();
        let now = Instant::now();
        let ClickDecision::WaitSingle { generation } = tracker.register_click(now, DOUBLE_CLICK_WINDOW) else {
            panic!("first click must wait");
        };
        tracker.register_double_click();
        assert_eq!(tracker.register_click(now + Duration::from_millis(101), DOUBLE_CLICK_WINDOW), ClickDecision::Suppress);
        assert!(!tracker.consume_if_current(generation));
    }

    #[test]
    fn native_double_click_consumes_its_release_without_eating_the_next_click() {
        let now = Instant::now();
        let window = Duration::from_millis(500);
        let mut tracker = ClickTracker::default();
        let ClickDecision::WaitSingle { generation } = tracker.register_click(now, window) else {
            panic!("first click must wait");
        };
        tracker.register_double_click();
        assert!(!tracker.consume_if_current(generation));
        assert_eq!(tracker.register_click(now + Duration::from_millis(420), window), ClickDecision::Suppress);
        assert!(matches!(tracker.register_click(now + Duration::from_millis(490), window), ClickDecision::WaitSingle { .. }));
    }

    #[test]
    fn second_click_at_system_threshold_cancels_timer_generation() {
        let mut tracker = ClickTracker::default();
        let now = Instant::now();
        let ClickDecision::WaitSingle { generation } = tracker.register_click(now, DOUBLE_CLICK_WINDOW) else {
            panic!("first click must wait");
        };
        assert_eq!(tracker.register_click(now + DOUBLE_CLICK_WINDOW, DOUBLE_CLICK_WINDOW), ClickDecision::OpenMain);
        assert!(!tracker.consume_if_current(generation));
    }

    #[test]
    fn timer_waits_past_the_system_double_click_threshold() {
        assert_eq!(timer_sleep_duration(Duration::from_millis(500)), Duration::from_millis(550));
    }

    #[test]
    fn blur_hides_only_when_unpinned() {
        assert!(should_hide_on_blur(false));
        assert!(!should_hide_on_blur(true));
    }

    #[test]
    fn tray_click_during_the_leave_fade_shows_the_panel_again() {
        assert!(toggle_should_hide(true, false));
        assert!(!toggle_should_hide(true, true), "mid-fade click re-shows instead of hiding twice");
        assert!(!toggle_should_hide(false, false));
        assert!(!toggle_should_hide(false, true));
    }

    #[test]
    fn blur_dismiss_only_when_another_application_takes_over() {
        const HWND: isize = 12345;
        const OUR_PID: u32 = 1000;
        // No foreground window at all → dismiss.
        assert!(decide_blur_dismiss(0, false, 0, OUR_PID));
        // Taskbar / notification area (tray icon click) → keep, the single-click toggle decides.
        assert!(!decide_blur_dismiss(HWND, true, 999, OUR_PID));
        // Another window of our own process (panel controls, main window, tao helper) → keep.
        assert!(!decide_blur_dismiss(HWND, false, OUR_PID, OUR_PID));
        // A genuinely different application → dismiss.
        assert!(decide_blur_dismiss(HWND, false, 2000, OUR_PID));
    }

    #[test]
    fn position_clamps_for_bottom_and_top_taskbars() {
        let work = Rect { x: 0, y: 0, width: 1920, height: 1040 };
        let panel = Size { width: 380, height: 520 };

        let bottom = compute_panel_position(Point { x: 1850, y: 1050 }, panel, work, 10);
        assert_eq!(bottom.x, 1920 - 380 - 10);
        assert_eq!(bottom.y, 1040 - 520 - 10);

        let top = compute_panel_position(Point { x: 50, y: 0 }, panel, work, 10);
        assert_eq!(top.x, 10);
        assert_eq!(top.y, 10);
    }

    #[test]
    fn tray_panel_capability_is_scoped_and_minimal() {
        let raw = include_str!("../capabilities/tray-panel.json");
        let value: serde_json::Value = serde_json::from_str(raw).unwrap();
        assert_eq!(value["windows"], serde_json::json!(["tray-panel"]));
        let mut perms: Vec<_> = value["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item.as_str().unwrap())
            .collect();
        perms.sort_unstable();
        assert_eq!(
            perms,
            [
                "core:default",
                "core:window:allow-hide",
                "core:window:allow-set-focus",
                "core:window:allow-show",
            ]
        );
    }
}
