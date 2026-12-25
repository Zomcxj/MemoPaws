mod clipboard_hook;
mod capture_overlay;
mod commands;
mod hotkeys;
mod local_ocr;
mod pinned_images;
mod text_replacer;
mod text_replacer_hook;
mod tray;
mod tray_panel;
mod window_fx;

use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::ShortcutState;

use commands::{
    add, ai_ocr, ai_translate, capture_delete, capture_get_image, capture_list, capture_screen,
    choose_data_dir, save_image_as, clipboard_clear, clipboard_delete, clipboard_delete_many, clipboard_get_image,
    clipboard_get_thumbnail,
    window_probe,
    clipboard_list, clipboard_paste_image, clipboard_set_locked, clipboard_update_text, delete,
    download_update, get_config, get_data_dir, get_storage_dir_conflict, get_theme, get_value,
    global_search, history_clear, history_delete, history_list, image_crop, image_preprocess,
    key_list, latest_release_version, list, list_displays, local_ocr, local_ocr_languages, lock,
    memo_create, memo_delete, memo_get, memo_list, memo_render, memo_revision_delete,
    memo_revision_list, memo_revision_restore, memo_search, memo_update, memo_workspace_list,
    memo_set_workspace_flag, memo_batch_update_tags,
    migrate_data_dir, remove_master, reorder, restart_app, save_config, set_clipboard_max_items,
    set_close_behavior, set_history_max_items, set_language, set_master, set_settings_key,
    set_theme, show_main_window_when_ready, spawn_update_poller, status, test_api_connection,
    text_replacement_create, text_replacement_delete, text_replacement_list,
    text_replacement_update, unlock, update,
};
use commands::{KeyVaultState, TextReplacerState};
use tray::setup_tray;

#[derive(Debug, PartialEq, Eq)]
enum CloseAction {
    Exit,
    HideToTray,
}

#[derive(Debug, PartialEq, Eq)]
enum CloseOperation {
    PreventClose,
    LockVault,
    EmitVaultLocked,
    HideWindow,
    Exit,
}

fn close_behavior_action(close_behavior: Option<&str>) -> CloseAction {
    if close_behavior == Some("tray") {
        CloseAction::HideToTray
    } else {
        CloseAction::Exit
    }
}

fn close_operation_plan(action: CloseAction) -> &'static [CloseOperation] {
    match action {
        CloseAction::Exit => &[CloseOperation::LockVault, CloseOperation::Exit],
        CloseAction::HideToTray => &[
            CloseOperation::PreventClose,
            CloseOperation::LockVault,
            CloseOperation::EmitVaultLocked,
            CloseOperation::HideWindow,
        ],
    }
}

#[tauri::command]
fn set_glass_effect(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let config = if enabled {
        Some(
            tauri::window::EffectsBuilder::new()
                .effect(tauri::window::Effect::Acrylic)
                .build(),
        )
    } else {
        None
    };
    window.set_effects(config).map_err(|e| e.to_string())
}

pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        let message = info.to_string();
        eprintln!("[memopaws] panic: {message}");
        if let Ok(dir) = memopaws_core::paths::ensure_data_dir() {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_secs())
                .unwrap_or(0);
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("panic.log"))
            {
                use std::io::Write;
                let _ = writeln!(file, "[{stamp}] {message}");
            }
        }
    }));
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        if let Some(action) = app
                            .try_state::<hotkeys::ShortcutActions>()
                            .and_then(|actions| actions.action_for(&shortcut))
                        {
                            let _ = app.emit("global-shortcut", action);
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            memopaws_core::init();
            app.manage(hotkeys::ShortcutActions::default());
            app.manage(pinned_images::PinState::default());
            app.manage(tray_panel::TrayPanelState::default());
            app.manage(Mutex::new(capture_overlay::CaptureOverlayState::default()));
            let path = memopaws_core::paths::keys_path().map_err(|error| error.to_string())?;
            let vault = memopaws_keys::KeyVault::load(path)
                .unwrap_or_else(|error| error.into_locked_vault());
            app.manage(Mutex::new(vault));
            let history = memopaws_config::history::HistoryManager::new()
                .load()
                .map_err(|error| error.to_string())?;
            app.manage(Mutex::new(history));
            spawn_update_poller(app.handle().clone());
            // Pre-create the hidden capture overlay window: reusing a warm window
            // keeps every capture ~sub-second instead of paying WebView2 cold
            // start + page boot per capture. Must run OFF the main thread —
            // build() on the main thread deadlocks (same lesson as pin_image).
            let precreate_handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || capture_overlay::precreate(&precreate_handle));
            let clipboard =
                memopaws_clipboard::ClipboardManager::load().map_err(|error| error.to_string())?;
            app.manage(Mutex::new(clipboard));
            let capture =
                memopaws_canvas::CaptureManager::load().map_err(|error| error.to_string())?;
            app.manage(Mutex::new(capture));
            let config =
                memopaws_config::config::AppConfig::load().map_err(|error| error.to_string())?;
            commands::validate_text_replacements(&config.text_replacements)?;
            let text_replacer = Arc::new(TextReplacerState::new(config.text_replacements.clone()));
            app.manage(Arc::clone(&text_replacer));
            if let Err(error) = hotkeys::register_from_config(&app.handle()) {
                eprintln!("global shortcut registration: {error}");
            }
            setup_tray(&app.handle())?;
            // In E2E mode (MEMOPAWS_E2E_HIDDEN marks a test instance) the app must
            // not touch the user's real clipboard: the listener ingests whatever
            // image the user happens to have copied — a real observation, it wrote
            // clipboard_images/1.png into the isolated data home and broke the
            // offline-OCR "no image files" check.
            if std::env::var_os("MEMOPAWS_E2E_HIDDEN").is_none() {
                if let Err(error) = clipboard_hook::init(&app.handle()) {
                    eprintln!("clipboard listener: {error}");
                }
            }
            if config.text_replacements.iter().any(|r| !r.abbr.is_empty()) {
                if let Err(error) = text_replacer_hook::init(text_replacer) {
                    eprintln!("text replacement listener: {error}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_theme,
            get_config,
            set_theme,
            set_language,
            memo_list,
            memo_workspace_list,
            memo_set_workspace_flag,
            memo_batch_update_tags,
            memo_get,
            memo_create,
            memo_update,
            memo_delete,
            memo_revision_list,
            memo_revision_restore,
            memo_revision_delete,
            memo_search,
            memo_render,
            status,
            unlock,
            lock,
            set_master,
            remove_master,
            list,
            key_list,
            add,
            update,
            delete,
            reorder,
            get_value,
            save_config,
            test_api_connection,
            get_data_dir,
            choose_data_dir,
            save_image_as,
            get_storage_dir_conflict,
            migrate_data_dir,
            restart_app,
            show_main_window_when_ready,
            set_glass_effect,
            pinned_images::pin_image,
            pinned_images::get_pinned_image_radius,
            pinned_images::get_pinned_image_meta,
            pinned_images::get_pinned_image_base64,
            pinned_images::pin_ready,
            pinned_images::pin_close,
            pinned_images::capture_session_begin,
            pinned_images::capture_session_finish,
            capture_overlay::capture_overlay_show,
            capture_overlay::capture_overlay_display_index,
            capture_overlay::capture_overlay_begin,
            capture_overlay::capture_overlay_image,
            capture_overlay::capture_overlay_ready,
            capture_overlay::capture_overlay_abandon,
            capture_overlay::capture_overlay_end,
            capture_overlay::capture_overlay_finish,
            capture_overlay::capture_overlay_generation,
            capture_overlay::capture_session_status,
            capture_overlay::capture_session_result_image,
            set_close_behavior,
            set_clipboard_max_items,
            set_history_max_items,
            ai_ocr,
            ai_translate,
            local_ocr,
            local_ocr_languages,
            set_settings_key,
            history_list,
            history_delete,
            history_clear,
            clipboard_list,
            clipboard_delete,
            clipboard_clear,
            clipboard_get_image,
            clipboard_get_thumbnail,
            clipboard_set_locked,
            clipboard_update_text,
            clipboard_delete_many,
            global_search,
            capture_list,
            capture_get_image,
            capture_delete,
            capture_screen,
            window_probe,
            image_preprocess,
            image_crop,
            clipboard_paste_image,
            list_displays,
            text_replacement_list,
            text_replacement_create,
            text_replacement_update,
            text_replacement_delete,
            download_update,
            latest_release_version,
            tray_panel::tray_panel_get_pinned,
            tray_panel::tray_panel_set_pinned,
            tray_panel::tray_panel_hide,
            tray_panel::tray_panel_finish_hide,
            tray_panel::tray_panel_open_main,
        ])
        .on_window_event(|window, event| {
            if window.label() == tray_panel::TRAY_PANEL_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    tray_panel::hide_tray_panel(&window.app_handle());
                }
                if matches!(event, tauri::WindowEvent::Focused(false)) {
                    let state = window.app_handle().state::<tray_panel::TrayPanelState>();
                    let pinned = state.is_pinned();
                    // Only a switch to a different application dismisses the panel,
                    // and never during the brief grace right after opening (Windows
                    // reports a spurious blur when a background popup cannot take
                    // foreground). Blurring to the taskbar or within this process is
                    // ignored; the single-click toggle handles the tray case.
                    if tray_panel::should_hide_on_blur(pinned)
                        && !state.within_open_grace()
                        && tray_panel::blur_should_dismiss()
                    {
                        tray_panel::hide_tray_panel(&window.app_handle());
                    }
                }
                return;
            }
            // Independent pin windows own their cleanup: destroy → registry
            // removal → main-window restore only after the last one closes.
            if window.label().starts_with("pin-") {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    pinned_images::destroyed(window);
                }
                return;
            }
            if window.label() == "capture-overlay" {
                // Crash safety net: if the overlay dies without settling the
                // session, cancel it and bring the main window back. A normal
                // end already consumed the session, so this finish errors and
                // does nothing.
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    let pins = window.app_handle().state::<pinned_images::PinState>();
                    if let Ok(show_main) = pinned_images::finish_session(&pins, "cancel") {
                        if show_main {
                            window_fx::show_main(&window.app_handle());
                        }
                    }
                }
                return;
            }
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let close_behavior = memopaws_config::config::AppConfig::load()
                    .ok()
                    .and_then(|config| config.close_behavior);
                let action = close_behavior_action(close_behavior.as_deref());
                for operation in close_operation_plan(action) {
                    match operation {
                        CloseOperation::PreventClose => api.prevent_close(),
                        CloseOperation::LockVault => {
                            commands::lock_vault_state(&window.state::<KeyVaultState>());
                        }
                        CloseOperation::EmitVaultLocked => {
                            let _ = window.emit("vault-locked", ());
                        }
                        CloseOperation::HideWindow => {
                            window_fx::hide_main(&window.app_handle());
                        }
                        CloseOperation::Exit => window.app_handle().exit(0),
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {});
}

#[cfg(test)]
mod tests {
    use super::{close_behavior_action, close_operation_plan, CloseAction, CloseOperation};

    #[test]
    fn close_behavior_exits_or_hides_the_existing_window() {
        assert_eq!(close_behavior_action(Some("exit")), CloseAction::Exit);
        assert_eq!(close_behavior_action(Some("tray")), CloseAction::HideToTray);
        assert_eq!(close_behavior_action(None), CloseAction::Exit);
    }

    #[test]
    fn exit_locks_before_exiting() {
        assert_eq!(
            close_operation_plan(CloseAction::Exit),
            &[CloseOperation::LockVault, CloseOperation::Exit]
        );
    }

    #[test]
    fn tray_prevents_close_before_locking_and_hiding() {
        assert_eq!(
            close_operation_plan(CloseAction::HideToTray),
            &[
                CloseOperation::PreventClose,
                CloseOperation::LockVault,
                CloseOperation::EmitVaultLocked,
                CloseOperation::HideWindow,
            ]
        );
    }
}
