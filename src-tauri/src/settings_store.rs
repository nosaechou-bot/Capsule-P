use crate::fs_util::atomic_write_string;
use crate::models::{
    AppSettings, AutoDuckAction, BackdropRefreshRate, ClickThroughKey, DockPosition, ThemeMode,
    VisibilityMode,
};
use crate::window_mgr;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub const EVENT_SETTINGS_CHANGED: &str = "settings:changed";

pub struct SettingsState(pub Mutex<AppSettings>);

/// Lock-free packed bitset mirroring hot-path settings read at 60–240Hz by
/// `backdrop_capture` and `window_mgr`, avoiding Mutex contention and full
/// `AppSettings` heap clones on every frame/tick.
///
/// Bit layout:
/// - bit 0: initialized flag
/// - bits 1..=2: ThemeMode (0=LiquidGlass, 1=Spotify, 2=Dynamic)
/// - bit 3: allow_screen_capture
/// - bits 4..=5: BackdropRefreshRate (0=Hz30, 1=Hz60, 2=Auto)
/// - bits 6..=8: DockPosition (0=TopLeft, 1=TopCenter, 2=TopRight, 3=BottomLeft, 4=BottomRight)
/// - bit 9: VisibilityMode (0=EdgeAutohide, 1=AlwaysVisible)
/// - bits 10..=11: ClickThroughKey (0=Alt, 1=Ctrl, 2=Shift, 3=None)
/// - bit 12: game_auto_click_through
/// - bit 13: fun_drop_shelf_enabled
static HOT_SETTINGS_BITS: AtomicU32 = AtomicU32::new(0);

fn pack_hot_settings(s: &AppSettings) -> u32 {
    let theme_bits: u32 = match s.theme {
        ThemeMode::LiquidGlass => 0,
        ThemeMode::Spotify => 1,
        ThemeMode::Dynamic => 2,
    };
    let rate_bits: u32 = match s.backdrop_refresh_rate {
        BackdropRefreshRate::Hz30 => 0,
        BackdropRefreshRate::Hz60 => 1,
        BackdropRefreshRate::Auto => 2,
    };
    let dock_bits: u32 = match s.dock_position {
        DockPosition::TopLeft => 0,
        DockPosition::TopCenter => 1,
        DockPosition::TopRight => 2,
        DockPosition::BottomLeft => 3,
        DockPosition::BottomRight => 4,
    };
    let vis_bit: u32 = match s.visibility_mode {
        VisibilityMode::EdgeAutohide => 0,
        VisibilityMode::AlwaysVisible => 1,
    };
    let ct_bits: u32 = match s.click_through_key {
        ClickThroughKey::Alt => 0,
        ClickThroughKey::Ctrl => 1,
        ClickThroughKey::Shift => 2,
        ClickThroughKey::None => 3,
    };

    1u32 | (theme_bits << 1)
        | (u32::from(s.allow_screen_capture) << 3)
        | (rate_bits << 4)
        | (dock_bits << 6)
        | (vis_bit << 9)
        | (ct_bits << 10)
        | (u32::from(s.game_auto_click_through) << 12)
        | (u32::from(s.fun_drop_shelf_enabled) << 13)
}

fn sync_hot_settings_atomics(settings: &AppSettings) {
    HOT_SETTINGS_BITS.store(pack_hot_settings(settings), Ordering::Release);
}

fn unpack_dock(bits: u32) -> DockPosition {
    match (bits >> 6) & 0b111 {
        0 => DockPosition::TopLeft,
        1 => DockPosition::TopCenter,
        2 => DockPosition::TopRight,
        3 => DockPosition::BottomLeft,
        4 => DockPosition::BottomRight,
        _ => DockPosition::TopCenter,
    }
}

pub fn migrate_settings_if_needed(settings: &mut AppSettings) -> bool {
    let mut changed = false;
    if settings.schema_version < crate::models::CURRENT_SETTINGS_SCHEMA_VERSION {
        settings.visibility_mode = crate::models::VisibilityMode::EdgeAutohide;
        settings.dock_position = crate::models::DockPosition::TopCenter;
        settings.pop_on_track_change = true;
        settings.theme = crate::models::ThemeMode::LiquidGlass;
        settings.display_mode = crate::models::DisplayMode::Compact;
        settings.schema_version = crate::models::CURRENT_SETTINGS_SCHEMA_VERSION;
        changed = true;
    }
    changed
}

impl SettingsState {
    pub fn load_or_default() -> Self {
        let path = settings_file_path();
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&content) {
                if migrate_settings_if_needed(&mut parsed) {
                    let _ = save_settings_to_disk(&parsed);
                }
                sync_hot_settings_atomics(&parsed);
                return Self(Mutex::new(parsed));
            }
        }
        let defaults = AppSettings::default();
        let _ = save_settings_to_disk(&defaults);
        sync_hot_settings_atomics(&defaults);
        Self(Mutex::new(defaults))
    }
}

impl Default for SettingsState {
    fn default() -> Self {
        Self::load_or_default()
    }
}

pub fn settings_file_path() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        PathBuf::from(appdata).join("Capsule_P").join("settings.json")
    } else {
        PathBuf::from("settings.json")
    }
}

pub fn save_settings_to_disk(settings: &AppSettings) -> Result<(), String> {
    let path = settings_file_path();
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    atomic_write_string(&path, &json)
}

#[derive(Clone, Copy)]
pub struct WindowMonitorSettings {
    pub dock_position: DockPosition,
    pub visibility_mode: VisibilityMode,
    pub click_through_key: ClickThroughKey,
    pub game_auto_click_through: bool,
    pub fun_drop_shelf_enabled: bool,
}

#[derive(Clone, Copy)]
pub struct CallDuckSettings {
    pub auto_duck_on_call: bool,
    pub auto_duck_action: AutoDuckAction,
    pub auto_duck_level: f32,
}

#[derive(Clone, Copy)]
pub struct BackdropCaptureSettings {
    pub theme: ThemeMode,
    pub allow_screen_capture: bool,
    pub backdrop_refresh_rate: BackdropRefreshRate,
    pub dock_position: DockPosition,
}

pub fn get_backdrop_capture_settings(app: &AppHandle) -> BackdropCaptureSettings {
    let bits = HOT_SETTINGS_BITS.load(Ordering::Acquire);
    if (bits & 1) != 0 {
        let theme = match (bits >> 1) & 0b11 {
            0 => ThemeMode::LiquidGlass,
            1 => ThemeMode::Spotify,
            2 => ThemeMode::Dynamic,
            _ => ThemeMode::LiquidGlass,
        };
        let backdrop_refresh_rate = match (bits >> 4) & 0b11 {
            0 => BackdropRefreshRate::Hz30,
            1 => BackdropRefreshRate::Hz60,
            2 => BackdropRefreshRate::Auto,
            _ => BackdropRefreshRate::Hz60,
        };
        return BackdropCaptureSettings {
            theme,
            allow_screen_capture: ((bits >> 3) & 1) != 0,
            backdrop_refresh_rate,
            dock_position: unpack_dock(bits),
        };
    }

    if let Some(state) = app.try_state::<SettingsState>() {
        if let Ok(guard) = state.0.lock() {
            sync_hot_settings_atomics(&guard);
            return BackdropCaptureSettings {
                theme: guard.theme,
                allow_screen_capture: guard.allow_screen_capture,
                backdrop_refresh_rate: guard.backdrop_refresh_rate,
                dock_position: guard.dock_position,
            };
        }
    }
    BackdropCaptureSettings {
        theme: ThemeMode::default(),
        allow_screen_capture: false,
        backdrop_refresh_rate: BackdropRefreshRate::default(),
        dock_position: DockPosition::default(),
    }
}

pub fn get_window_monitor_settings(app: &AppHandle) -> WindowMonitorSettings {
    let bits = HOT_SETTINGS_BITS.load(Ordering::Acquire);
    if (bits & 1) != 0 {
        let visibility_mode = if ((bits >> 9) & 1) != 0 {
            VisibilityMode::AlwaysVisible
        } else {
            VisibilityMode::EdgeAutohide
        };
        let click_through_key = match (bits >> 10) & 0b11 {
            0 => ClickThroughKey::Alt,
            1 => ClickThroughKey::Ctrl,
            2 => ClickThroughKey::Shift,
            _ => ClickThroughKey::None,
        };
        return WindowMonitorSettings {
            dock_position: unpack_dock(bits),
            visibility_mode,
            click_through_key,
            game_auto_click_through: ((bits >> 12) & 1) != 0,
            fun_drop_shelf_enabled: ((bits >> 13) & 1) != 0,
        };
    }

    if let Some(state) = app.try_state::<SettingsState>() {
        if let Ok(guard) = state.0.lock() {
            sync_hot_settings_atomics(&guard);
            return WindowMonitorSettings {
                dock_position: guard.dock_position,
                visibility_mode: guard.visibility_mode,
                click_through_key: guard.click_through_key,
                game_auto_click_through: guard.game_auto_click_through,
                fun_drop_shelf_enabled: guard.fun_drop_shelf_enabled,
            };
        }
    }
    WindowMonitorSettings {
        dock_position: DockPosition::default(),
        visibility_mode: VisibilityMode::default(),
        click_through_key: ClickThroughKey::default(),
        game_auto_click_through: true,
        fun_drop_shelf_enabled: false,
    }
}

pub fn is_drop_shelf_enabled(app: &AppHandle) -> bool {
    let bits = HOT_SETTINGS_BITS.load(Ordering::Acquire);
    if (bits & 1) != 0 {
        return ((bits >> 13) & 1) != 0;
    }
    app.try_state::<SettingsState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.fun_drop_shelf_enabled))
        .unwrap_or(false)
}

pub fn get_call_duck_settings(app: &AppHandle) -> CallDuckSettings {
    if let Some(state) = app.try_state::<SettingsState>() {
        if let Ok(guard) = state.0.lock() {
            return CallDuckSettings {
                auto_duck_on_call: guard.auto_duck_on_call,
                auto_duck_action: guard.auto_duck_action,
                auto_duck_level: guard.auto_duck_level,
            };
        }
    }
    CallDuckSettings {
        auto_duck_on_call: false,
        auto_duck_action: AutoDuckAction::default(),
        auto_duck_level: 0.25,
    }
}

pub fn get_dock_position(app: &AppHandle) -> DockPosition {
    app.try_state::<SettingsState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.dock_position))
        .unwrap_or_default()
}

pub fn is_pop_on_track_change_enabled(app: &AppHandle) -> bool {
    app.try_state::<SettingsState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.pop_on_track_change))
        .unwrap_or(true)
}

pub fn get_backdrop_refresh_rate(app: &AppHandle) -> BackdropRefreshRate {
    app.try_state::<SettingsState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.backdrop_refresh_rate))
        .unwrap_or_default()
}

pub fn get_current_settings(app: &AppHandle) -> AppSettings {
    if let Some(state) = app.try_state::<SettingsState>() {
        if let Ok(guard) = state.0.lock() {
            return guard.clone();
        }
    }
    AppSettings::default()
}

/// Manages autostart solely through `tauri-plugin-autostart` (single source of truth).
pub fn apply_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch
            .enable()
            .map_err(|e| format!("Failed to enable autostart: {e}"))?;
    } else {
        // Ignore error when disabling an entry that is already absent
        let _ = autolaunch.disable();
    }
    Ok(())
}

pub fn emit_settings_changed(app: &AppHandle, settings: &AppSettings) {
    let _ = app.emit(EVENT_SETTINGS_CHANGED, settings);
}

#[tauri::command]
pub async fn get_settings(state: State<'_, SettingsState>) -> Result<AppSettings, String> {
    state
        .0
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_settings(
    app: AppHandle,
    state: State<'_, SettingsState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    if settings.schema_version < crate::models::CURRENT_SETTINGS_SCHEMA_VERSION {
        settings.schema_version = crate::models::CURRENT_SETTINGS_SCHEMA_VERSION;
    }

    let (
        prev_autostart,
        dock_changed,
        eq_rules_changed,
        auto_duck_changed,
        lang_changed,
        capture_affinity_changed,
    ) = {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let prev_auto = guard.auto_start;
        let dock_chg = guard.dock_position != settings.dock_position
            || guard.visibility_mode != settings.visibility_mode;
        let eq_chg = guard.eq_per_app_presets != settings.eq_per_app_presets
            || guard.eq_active_preset_id != settings.eq_active_preset_id;
        let duck_chg = guard.auto_duck_on_call != settings.auto_duck_on_call
            || (settings.auto_duck_on_call
                && (guard.auto_duck_action != settings.auto_duck_action
                    || (guard.auto_duck_level - settings.auto_duck_level).abs() > f32::EPSILON));
        let lang_chg = guard.language != settings.language;
        let capture_chg = guard.allow_screen_capture != settings.allow_screen_capture
            || guard.theme != settings.theme;
        *guard = settings.clone();
        sync_hot_settings_atomics(&settings);
        (
            prev_auto,
            dock_chg,
            eq_chg,
            duck_chg,
            lang_chg,
            capture_chg,
        )
    };

    let settings_for_disk = settings.clone();
    tauri::async_runtime::spawn_blocking(move || save_settings_to_disk(&settings_for_disk))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;

    if auto_duck_changed {
        crate::audio_mixer::notify_mixer_monitor();
    }

    if lang_changed {
        crate::update_tray_menu_language(&app, &settings.language);
    }

    if prev_autostart != settings.auto_start {
        let _ = apply_autostart(&app, settings.auto_start);
    }

    if capture_affinity_changed {
        crate::backdrop_capture::sync_capsule_capture_affinity(&app);
    }

    emit_settings_changed(&app, &settings);

    if dock_changed {
        let _ = window_mgr::reposition_capsule_from_dock(&app, settings.dock_position);
    }

    // Re-apply per-app EQ immediately if rules/active preset changed while EQ is enabled
    if eq_rules_changed && settings.eq_apo_enabled {
        if let Some(source_name) = crate::smtc::get_current_source_name() {
            let settings_clone = settings.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let _ = crate::eq_apo::apply_eq_for_app_sync(&source_name, &settings_clone);
            })
            .await;
        }
    }

    Ok(settings)
}

#[tauri::command]
pub async fn reset_settings(
    app: AppHandle,
    state: State<'_, SettingsState>,
) -> Result<AppSettings, String> {
    let defaults = AppSettings::default();
    {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        *guard = defaults.clone();
        sync_hot_settings_atomics(&defaults);
    }
    let defaults_for_disk = defaults.clone();
    tauri::async_runtime::spawn_blocking(move || save_settings_to_disk(&defaults_for_disk))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;
    let _ = apply_autostart(&app, defaults.auto_start);
    crate::update_tray_menu_language(&app, &defaults.language);
    crate::backdrop_capture::sync_capsule_capture_affinity(&app);
    emit_settings_changed(&app, &defaults);
    let _ = window_mgr::reposition_capsule_from_dock(&app, defaults.dock_position);
    Ok(defaults)
}

#[tauri::command]
pub async fn set_autostart(
    app: AppHandle,
    state: State<'_, SettingsState>,
    enabled: bool,
) -> Result<bool, String> {
    apply_autostart(&app, enabled)?;
    let updated = {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        guard.auto_start = enabled;
        guard.clone()
    };
    let updated_for_disk = updated.clone();
    tauri::async_runtime::spawn_blocking(move || save_settings_to_disk(&updated_for_disk))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;
    emit_settings_changed(&app, &updated);
    Ok(enabled)
}

#[tauri::command]
pub async fn get_autostart(
    app: AppHandle,
    state: State<'_, SettingsState>,
) -> Result<bool, String> {
    if let Ok(is_enabled) = app.autolaunch().is_enabled() {
        return Ok(is_enabled);
    }
    state
        .0
        .lock()
        .map(|s| s.auto_start)
        .map_err(|e| e.to_string())
}

/// Validates and opens an external HTTPS URL in the user's default system browser.
#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://")
        || trimmed.len() > 2048
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '|' | '&' | ';' | '<' | '>'))
    {
        return Err("Only valid HTTPS URLs can be opened externally".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{DisplayMode, DockPosition, ThemeMode, VisibilityMode};

    #[test]
    fn schema_v1_settings_migrate_to_v2_defaults() {
        let legacy_json = r#"{
            "theme": "spotify",
            "displayMode": "expanded",
            "dockPosition": "taskbar",
            "visibilityMode": "always-visible",
            "popOnTrackChange": false,
            "expandOnHover": true,
            "pauseSleepSeconds": 15,
            "clickThroughKey": "Alt",
            "autoDuckOnCall": false,
            "autoDuckAction": "duck",
            "autoDuckLevel": 0.25,
            "microHudEnabled": false,
            "microHudWidget": "clock",
            "eqApoEnabled": false,
            "eqActivePresetId": "flat",
            "eqPerAppPresets": {},
            "funEdgeGlow": false,
            "funZeroUiWaterdrop": false,
            "autoStart": true
        }"#;

        let mut parsed: AppSettings = serde_json::from_str(legacy_json).expect("parse legacy");
        assert_eq!(parsed.schema_version, 0);
        // Legacy "taskbar" automatically deserializes to TopCenter
        assert_eq!(parsed.dock_position, DockPosition::TopCenter);
        assert!(migrate_settings_if_needed(&mut parsed));
        assert_eq!(
            parsed.schema_version,
            crate::models::CURRENT_SETTINGS_SCHEMA_VERSION
        );
        assert_eq!(parsed.visibility_mode, VisibilityMode::EdgeAutohide);
        assert_eq!(parsed.dock_position, DockPosition::TopCenter);
        assert!(parsed.pop_on_track_change);
        assert_eq!(parsed.theme, ThemeMode::LiquidGlass);
        assert_eq!(parsed.display_mode, DisplayMode::Compact);
        // Subsequent user preferences remain untouched once at v2
        parsed.visibility_mode = VisibilityMode::AlwaysVisible;
        assert!(!migrate_settings_if_needed(&mut parsed));
        assert_eq!(parsed.visibility_mode, VisibilityMode::AlwaysVisible);
    }

    #[test]
    fn default_autostart_is_disabled() {
        let defaults = AppSettings::default();
        assert!(!defaults.auto_start);
    }
}
