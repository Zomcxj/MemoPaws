# Tray Quick Panel Design

Date: 2026-12-23

## Goal

Add a lightweight tray-triggered popup panel for MemoPaws:

- **Single-click tray icon**: toggle a compact frameless popup window (`tray-panel`).
- **Double-click tray icon**: open and focus the full desktop window (`main`).
- **Tabbed UI (one feature visible at a time)**:
  1. **Translate** (compact text translation reusing `ai_translate`)
  2. **Clipboard** (recent clipboard items, quick search, copy)
  3. **Markdown** (light editing and creating notes, reusing `memo_*` commands)
- **Dismissal**: auto-hide on window blur by default; pin toggle button keeps the panel open when blurred; `Esc` hides it.

## Architecture

### Window & Capability Isolation

- New secondary Tauri webview window:
  - Label: `tray-panel`
  - URL: `index.html#tray-panel`
  - Size: `380 × 520` logical pixels, `resizable: false`, `decorations: false`, `skip_taskbar: true`, `always_on_top: true`, `transparent: true`
  - Lifecycle: lazily created on first single-click or quick-panel menu action, then reused via `show()` / `hide()` so unsaved inputs/drafts survive hiding.
- New capability file: `crates/tauri/capabilities/tray-panel.json`, scoped strictly to `windows: ["tray-panel"]`. `crates/tauri/capabilities/default.json` remains scoped solely to `["main"]`.

### Rust Backend (`crates/tauri/src/tray_panel.rs`, `crates/tauri/src/tray.rs`)

- `TrayPanelState`: tracks `pinned: bool`, pending single-click generation counter (for click vs double-click disambiguation), and click position metadata.
- Single-click vs double-click disambiguation (`ClickTracker`):
  - On left-button up: increment generation and spawn a delayed task using the Windows system double-click interval. If a second click occurs during that interval (or a native `DoubleClick` event fires), cancel the pending single-click and open/focus `main` (also hiding `tray-panel`).
  - The native double-click cancels the pending click before any window work and consumes only the release that belongs to that double-click. If the system timer expires with the same generation, toggle `tray-panel` visibility.
- Positioning (`compute_panel_position`):
  - Pure function taking cursor/tray position, panel physical size, and monitor work area rect.
  - Centers horizontally at the click x-coordinate and clamps all positions within the monitor work area. Vertically places the panel near the nearer work-area edge (so top and bottom taskbar layouts both remain visible).
- Auto-hide on blur:
  - Listen to `WindowEvent::Focused(false)` on `tray-panel`; hide only when `!pinned`.
- Commands:
  - `tray_panel_set_pinned(pinned: bool)`
  - `tray_panel_get_pinned() -> bool`
  - `tray_panel_hide()`
  - `tray_panel_open_main(page: Option<String>, memo_id: Option<i64>)` — hides `tray-panel`, shows & focuses `main`, and emits `"tray-panel-navigate"` if `page` is provided.
- Tray menu:
  - Keep `show-main`, `hide-main`, `quit`; add `toggle-panel` (`Toggle Quick Panel` / `速览面板`).

### Cross-Window Sync

- Emit Tauri global event `"workspace-changed"` (payload: `{ id: number | null }`) after successful note creation, update, deletion, revision restore, or workspace metadata changes.
- Listen to `"workspace-changed"` in both `main` (`App.tsx` / `WorkbenchPage` / `MemoPage`) and `tray-panel` so creating/editing notes in either window refreshes the other. `App.tsx` bridges the existing memo-page local refresh event after receiving the global Tauri event.
- Listen to `"tray-panel-navigate"` in `App.tsx` to switch to `clipboard` or open a specific `memo` by ID.
- Both editors send the last saved note as the expected snapshot on update. Storage compares it and performs the write under the same lock, including when the two saves share a timestamp. On a conflict, the editor retains its draft and offers an explicit reload.

### Frontend (`frontend/src/pages/TrayPanelPage.tsx` & `.css`)

- Routed via `window.location.hash === "#tray-panel"` in `frontend/src/main.tsx`.
- Uses existing CSS theme variables and listens for theme/config changes; `data-theme` and `data-lang` stay synced with persisted config.
- Header bar: title, pin toggle button, and "Open desktop" button (`↗`).
- Segmented tab bar: `Translate` / `Clipboard` / `Markdown`. All three tab panels stay mounted with `hidden` so switching tabs preserves state.
- **Translate tab**: source/target language selects (auto-detect source supported), textarea, paste-from-clipboard button, Translate button (`Ctrl+Enter`), inline error display, result box, copy-result button.
- **Clipboard tab**: search input, compact list (text clamped to 2 lines, image thumbnail via `clipboard_get_thumbnail`), copy button with feedback, "View all" button jumping to main clipboard page. Subscribes to `clipboard-changed`.
- **Markdown tab**:
  - List view: search input, "New" button, pinned/recent notes from `memo_workspace_list(false)`.
  - Editor view: Back / Save (`Ctrl+S`) / Open-in-main buttons, title input, Markdown textarea, dirty indicator.
  - Draft protection: inline confirmation bar (Save / Discard / Cancel) when leaving a dirty draft for another note, new note, or list view.
  - External update conflict protection: when `"workspace-changed"` updates the currently edited dirty note ID, keep the local draft intact and display a subtle banner with a "Reload" action.

## Non-Goals (YAGNI)

- No split Markdown preview, batch tagging, or archive management inside the popup.
- No changes to `#pin` or `#capture-overlay` window logic.

## Verification Plan

- Rust unit tests: click vs double-click tracker, position clamping across taskbar edges, blur-hide vs pinned rule, capability isolation for `default.json` and `tray-panel.json`, tray menu table.
- Frontend static contracts and TypeScript/Vite build.
- Playwright E2E suite testing `#tray-panel` (tab exclusivity, translate flow + error, clipboard search/copy, markdown create/edit/save/dirty guard/external update banner, light/dark themes, `380×520` no horizontal overflow).
- Full `cargo test --workspace` and existing E2E suites.
