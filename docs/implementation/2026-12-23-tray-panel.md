# Tray Quick Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a tray-triggered compact window with translate, clipboard and lightweight Markdown tabs; single-click toggles it, double-click opens the main desktop window.

**Architecture:** Use a lazily-created, hidden-and-reused Tauri WebView at `index.html#tray-panel`, isolated by a capability for only `tray-panel`. Rust owns click timing, pin/blur behavior, placement, and cross-window events; React owns three mounted tab panels, uses existing IPC, and protects unsaved Markdown drafts.

**Tech Stack:** Rust, Tauri 2, React, TypeScript, CSS variables, Playwright E2E.

---

## Files and Responsibilities

- `crates/tauri/src/tray_panel.rs`: popup lifecycle, pin state, click tracker, placement, navigation commands, unit tests.
- `crates/tauri/src/tray.rs`: add quick-panel menu item and single/double click behavior.
- `crates/tauri/src/lib.rs`: manage state, register commands, apply blur-hide.
- `crates/tauri/capabilities/tray-panel.json`: minimal permissions scoped to the secondary window.
- `crates/tauri/src/commands/memo.rs`: broadcast successful memo mutations to all windows.
- `frontend/src/main.tsx`: route `#tray-panel` to the panel page.
- `frontend/src/App.tsx`: receive panel navigation and bridge global workspace refresh into main-page DOM events.
- `frontend/src/pages/TrayPanelPage.tsx` and `.css`: tabs, translation, clipboard, lightweight memo editor, draft protection.
- `frontend/e2e/mock-tauri.js`: panel IPC fixtures and mutation broadcasts.
- `frontend/e2e/test-tray-panel.cjs`: isolated panel browser regression tests.
- `README.md`, `docs/USER_GUIDE.md`: document tray behavior.
- `docs/design/2026-12-23-tray-panel-design.md`: approved design record.

### Task 1: Tauri popup window and lifecycle

**Files:**
- Create: `crates/tauri/capabilities/tray-panel.json`
- Create: `crates/tauri/src/tray_panel.rs`
- Modify: `crates/tauri/src/lib.rs`

- [x] Add minimal per-window capability and unit test its window scope.
- [x] Implement `ClickTracker`, placement clamping, `TrayPanelState`, lazy window creation, hide/show, pin commands, and open-main navigation command.
- [x] Manage `TrayPanelState`, register all four commands, and hide unpinned tray panel on `Focused(false)`.
- [x] Run `RUST_MIN_STACK=67108864 CARGO_BUILD_JOBS=2 env -u REMOVE_UNUSED_COMMANDS cargo test -p memopaws-tauri tray_panel --lib`.

### Task 2: Tray click/menu behavior

**Files:**
- Modify: `crates/tauri/src/tray.rs`

- [x] Add localized quick-panel menu action.
- [x] Route first left click through delayed generation check; route second click/native double-click to the main window and cancel stale timer.
- [x] Spawn lazy WebView creation from a blocking worker (Tauri window build can deadlock on the main thread).
- [x] Run `RUST_MIN_STACK=67108864 CARGO_BUILD_JOBS=2 env -u REMOVE_UNUSED_COMMANDS cargo test -p memopaws-tauri tray --lib`.

### Task 3: Frontend route and quick-panel shell

**Files:**
- Create: `frontend/src/pages/TrayPanelPage.tsx`
- Create: `frontend/src/pages/TrayPanelPage.css`
- Modify: `frontend/src/main.tsx`

- [x] Route the hash `#tray-panel` to `TrayPanelPage` and set `data-window="tray-panel"`.
- [x] Add themed header, pin/open-main controls, three exclusive tabs, Esc-to-hide behavior, config language/theme synchronization, and safe asynchronous cleanup.
- [x] Run `npm --prefix frontend run build`.

### Task 4: Translate and clipboard tabs

**Files:**
- Modify: `frontend/src/pages/TrayPanelPage.tsx`
- Modify: `frontend/src/pages/TrayPanelPage.css`

- [x] Implement source/target language selection, paste, `ai_translate`, loading/error/result/copy, and Ctrl+Enter.
- [x] Implement recent clipboard filtering/list, image thumbnails, copy text/image, change-event refresh, and open-all navigation.
- [x] Verify compact layout, disabled states, keyboard focus, and light/dark theme.

### Task 5: Markdown quick editor and cross-window synchronization

**Files:**
- Modify: `crates/tauri/src/commands/memo.rs`
- Modify: `frontend/src/pages/TrayPanelPage.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/workspace.ts` only if needed for refresh bridging.

- [x] Emit `workspace-changed` after successful create/update/delete/restore/workspace-flag/batch-tag mutation.
- [x] Implement searchable pinned/recent memo list, new/edit/save, Ctrl+S, open-main-to-memo, and inline save/discard/cancel when leaving dirty drafts.
- [x] On external update of a clean active memo, reload; on a dirty active memo, preserve draft and offer explicit reload.
- [x] Ensure existing main-window local refresh behavior is retained via `App.tsx` listener.
- [x] Run full workspace Rust tests and frontend build.

### Task 6: Browser fixtures and E2E coverage

**Files:**
- Modify: `frontend/e2e/mock-tauri.js`
- Create: `frontend/e2e/test-tray-panel.cjs`
- Modify: `frontend/e2e/run-workspace.cjs` only if suite invocation needs adjustment.

- [x] Mock panel pin/hide/open, memo workspace list and mutations, translation, and event broadcasts.
- [x] Test exclusive tabs, translate success/error/copy, clipboard search/copy, memo create/edit/save, dirty guard, external-update protection, pin control, theme, and no horizontal overflow at 380×520.
- [x] Run `npm --prefix frontend run build && node frontend/e2e/test-static-contracts.cjs && node frontend/e2e/run-workspace.cjs test-tray-panel.cjs test-navigation.cjs test-productivity-workspace.cjs test-interaction-behaviour.cjs test-capture-overlay.cjs`.

### Task 7: Documentation, review, and integration checks

**Files:**
- Modify: `README.md`
- Modify: `docs/USER_GUIDE.md`
- Modify: `docs/design/2026-12-23-tray-panel-design.md` if implementation decisions materially change.

- [x] Document tray single/double click, panel tabs, pin, blur-hide, Esc, and draft behavior.
- [x] Run full `RUST_MIN_STACK=67108864 CARGO_BUILD_JOBS=2 env -u REMOVE_UNUSED_COMMANDS cargo test --workspace`.
- [x] Run the frontend build, static contracts, all browser suites, and `git diff --check`.
- [x] Review capability exposure, single/double click races, external memo conflicts, and cleanup of thumbnail object URLs.
- [x] Verify that a checked save rejects an out-of-date snapshot in either editor, retaining the local draft and the other window's stored changes.
- [ ] Follow repository `AGENTS.md` commit/export rule only after all checks pass; keep the existing desktop executable untouched until a verified release build is ready.
