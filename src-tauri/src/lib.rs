pub mod audio_mixer;
pub mod backdrop_capture;
pub mod com_guard;
pub mod drop_target;
pub mod eq_apo;
pub mod fs_util;
pub mod mag_capture;
pub mod models;
pub mod settings_store;
pub mod smtc;
pub mod sys_monitor;
pub mod updater;
pub mod visualizer;
pub mod window_mgr;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};

const TRAY_ID: &str = "capsule-p-tray";

pub fn tray_labels_for_language(language: &str) -> (&'static str, &'static str, &'static str) {
    match language {
        "zh-CN" => ("打开设置", "显示／隐藏胶囊", "退出 Capsule_P"),
        "en" => ("Open Settings", "Show / Hide Capsule", "Quit Capsule_P"),
        "ja" => ("設定を開く", "カプセルを表示／非表示", "Capsule_P を終了"),
        _ => ("開啟設定", "顯示／隱藏膠囊", "結束 Capsule_P"),
    }
}

fn build_tray_menu(
    app: &tauri::AppHandle,
    language: &str,
) -> tauri::Result<Menu<tauri::Wry>> {
    let (open_lbl, toggle_lbl, quit_lbl) = tray_labels_for_language(language);
    let open_settings_item = MenuItem::with_id(app, "open_settings", open_lbl, true, None::<&str>)?;
    let toggle_capsule_item =
        MenuItem::with_id(app, "toggle_capsule", toggle_lbl, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_lbl, true, None::<&str>)?;
    Menu::with_items(
        app,
        &[&open_settings_item, &toggle_capsule_item, &quit_item],
    )
}

pub fn update_tray_menu_language(app: &tauri::AppHandle, language: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, language) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn show_settings(app: &tauri::AppHandle) {
    let _ = window_mgr::ensure_and_show_settings_window(app);
    audio_mixer::notify_mixer_monitor();
}

fn toggle_capsule_from_tray(app: &tauri::AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = window_mgr::toggle_capsule_visibility(app_handle).await;
    });
}

#[cfg(target_os = "windows")]
struct SingleInstanceGuard(windows::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

/// Acquires a per-user Windows named mutex so duplicate launches exit cleanly
/// instead of stacking overlapping capsules or competing for WASAPI/settings.
#[cfg(target_os = "windows")]
fn acquire_single_instance_guard() -> Option<SingleInstanceGuard> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = "Local\\Capsule_P_SingleInstance_v1"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let Ok(handle) = CreateMutexW(None, false, PCWSTR::from_raw(name.as_ptr())) else {
            return Some(SingleInstanceGuard(windows::Win32::Foundation::HANDLE::default()));
        };
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(handle);
            return None;
        }
        Some(SingleInstanceGuard(handle))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    let _single_instance = match acquire_single_instance_guard() {
        Some(guard) => guard,
        None => return,
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(settings_store::SettingsState::load_or_default())
        .manage(window_mgr::WindowMgrState::default())
        .manage(backdrop_capture::BackdropCaptureState::default())
        .manage(drop_target::DropTargetState::default())
        .setup(|app| {
            let handle = app.handle().clone();

            // Sync autostart on launch
            let current_settings = settings_store::get_current_settings(&handle);
            let _ = settings_store::apply_autostart(&handle, current_settings.auto_start);

            // Build localized Windows System Tray
            let menu = build_tray_menu(&handle, &current_settings.language)?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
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
                            let _ = win.close();
                        } else {
                            show_settings(app);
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
            drop_target::install_capsule_drop_target(&handle);
            smtc::start_smtc_watcher(handle.clone());
            visualizer::start_visualizer_loop(handle.clone());
            audio_mixer::start_call_duck_monitor(handle.clone());
            window_mgr::start_window_monitor(handle);

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "capsule" {
                if let WindowEvent::ScaleFactorChanged { .. } = event {
                    let app_handle = window.app_handle();
                    let settings = settings_store::get_current_settings(app_handle);
                    let _ = window_mgr::reposition_capsule_from_settings(app_handle, &settings);
                }
            }
            // Note: "settings" window is lazily created on demand and allowed to close/destroy
            // cleanly so its WebView2 process & ~60-120MB RAM are reclaimed when unused.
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
            audio_mixer::get_master_mute,
            audio_mixer::set_master_mute,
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
            // System Hardware Monitor
            sys_monitor::get_system_metrics,
            // Native Drop Shelf OLE target, drag-out source & opener
            drop_target::ensure_drop_shelf_ready,
            drop_target::set_internal_shelf_drag,
            drop_target::start_shelf_native_drag,
            drop_target::open_shelf_item,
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

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            drop_target::revoke_capsule_drop_targets(app_handle);
            audio_mixer::restore_sleep_timer_on_exit();
            audio_mixer::restore_ducked_volumes_on_exit();
        }
    });
}
