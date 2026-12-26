pub mod audio_mixer;
pub mod backdrop_capture;
pub mod com_guard;
pub mod eq_apo;
pub mod fs_util;
pub mod models;
pub mod settings_store;
pub mod smtc;
pub mod updater;
pub mod visualizer;
pub mod window_mgr;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};

fn show_settings(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        audio_mixer::notify_mixer_monitor();
    }
}

fn toggle_capsule_from_tray(app: &tauri::AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = window_mgr::toggle_capsule_visibility(app_handle).await;
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(settings_store::SettingsState::load_or_default())
        .manage(window_mgr::WindowMgrState::default())
        .manage(backdrop_capture::BackdropCaptureState::default())
        .setup(|app| {
            let handle = app.handle().clone();

            // Sync autostart on launch
            let current_settings = settings_store::get_current_settings(&handle);
            let _ = settings_store::apply_autostart(&handle, current_settings.auto_start);

            // Build Windows System Tray
            let open_settings_item =
                MenuItem::with_id(app, "open_settings", "開啟設定", true, None::<&str>)?;
            let toggle_capsule_item = MenuItem::with_id(
                app,
                "toggle_capsule",
                "顯示／隱藏膠囊",
                true,
                None::<&str>,
            )?;
            let quit_item =
                MenuItem::with_id(app, "quit", "結束 Capsule_P", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[&open_settings_item, &toggle_capsule_item, &quit_item],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("capsule-p-tray")
                .tooltip("Capsule_P")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open_settings" => show_settings(app),
                    "toggle_capsule" => toggle_capsule_from_tray(app),
                    "quit" => {
                        audio_mixer::restore_sleep_timer_on_exit();
                        audio_mixer::restore_ducked_volumes_on_exit();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("settings") {
                            if win.is_visible().unwrap_or(false) {
                                let _ = win.hide();
                            } else {
                                show_settings(app);
                            }
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            // Start background monitors & watchers
            backdrop_capture::init_capsule_capture_affinity(&handle);
            window_mgr::init_capsule_window_styles(&handle);
            smtc::start_smtc_watcher(handle.clone());
            visualizer::start_visualizer_loop(handle.clone());
            audio_mixer::start_call_duck_monitor(handle.clone());
            window_mgr::start_window_monitor(handle);

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "settings" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            } else if window.label() == "capsule" {
                if let WindowEvent::ScaleFactorChanged { .. } = event {
                    let app_handle = window.app_handle();
                    let settings = settings_store::get_current_settings(app_handle);
                    let _ = window_mgr::reposition_capsule_from_settings(app_handle, &settings);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            // SMTC
            smtc::get_media_state,
            smtc::media_play_pause,
            smtc::media_next,
            smtc::media_previous,
            smtc::media_seek,
            smtc::media_select_source,
            // Audio Mixer
            audio_mixer::get_audio_sessions,
            audio_mixer::set_session_volume,
            audio_mixer::set_session_mute,
            audio_mixer::get_master_volume,
            audio_mixer::set_master_volume,
            audio_mixer::get_audio_devices,
            audio_mixer::set_default_audio_device,
            audio_mixer::get_mixer_presets,
            audio_mixer::save_mixer_preset,
            audio_mixer::apply_mixer_preset,
            audio_mixer::delete_mixer_preset,
            audio_mixer::start_sleep_timer,
            audio_mixer::cancel_sleep_timer,
            audio_mixer::get_sleep_timer_status,
            // Visualizer
            visualizer::start_visualizer,
            visualizer::stop_visualizer,
            visualizer::toggle_visualizer,
            visualizer::get_latest_spectrum,
            // Equalizer APO
            eq_apo::is_eq_apo_installed,
            eq_apo::get_eq_presets,
            eq_apo::apply_eq_preset,
            eq_apo::save_eq_preset,
            eq_apo::delete_eq_preset,
            eq_apo::set_eq_enabled,
            eq_apo::apply_eq_for_app,
            // Backdrop Capture
            backdrop_capture::capture_backdrop_frame,
            backdrop_capture::get_display_max_refresh_rate,
            // Window Manager
            window_mgr::get_capsule_visibility,
            window_mgr::open_settings_window,
            window_mgr::close_settings_window,
            window_mgr::set_capsule_click_through,
            window_mgr::update_capsule_hit_rects,
            window_mgr::snap_capsule_to_dock,
            window_mgr::resize_capsule,
            window_mgr::toggle_capsule_visibility,
            // GitHub Releases Updater (zero extra server)
            updater::download_and_install_update,
            updater::open_release_page,
            window_mgr::trigger_track_change_pop,
            // Settings Store & Safe External Links
            settings_store::get_settings,
            settings_store::update_settings,
            settings_store::reset_settings,
            settings_store::set_autostart,
            settings_store::get_autostart,
            settings_store::open_external_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Capsule_P");

    app.run(|_app_handle, event| {
        if let RunEvent::Exit = event {
            audio_mixer::restore_sleep_timer_on_exit();
            audio_mixer::restore_ducked_volumes_on_exit();
        }
    });
}
