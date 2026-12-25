//! Main-window show/hide.
//!
//! There is no entry/leave animation: the window is revealed and hidden
//! immediately. The `main-window-show` / `main-window-hide` events are still
//! announced before the native call so the page can react (e.g. reset state),
//! and every reveal path goes through here so show/hide stays in one place.

use tauri::{Emitter, Manager};

fn announce(app: &tauri::AppHandle, event: &str) -> Option<tauri::WebviewWindow> {
    let window = app.get_webview_window("main")?;
    let _ = app.emit_to("main", event, ());
    Some(window)
}

/// Reveal the main window and bring it to the front (tray, shortcut, panel).
pub fn reveal_main(app: &tauri::AppHandle) {
    if let Some(window) = announce(app, "main-window-show") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Bring the main window back without taking focus (capture/pin restore).
pub fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = announce(app, "main-window-show") {
        let _ = window.show();
    }
}

/// Hide the main window.
pub fn hide_main(app: &tauri::AppHandle) {
    if let Some(window) = announce(app, "main-window-hide") {
        let _ = window.hide();
    }
}
