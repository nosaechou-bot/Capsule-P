use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaSourceInfo {
    pub id: String,
    pub name: String,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub source_app_id: String,
    pub source_name: String,
    pub is_playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub thumbnail_base64: Option<String>,
    pub available_sources: Vec<MediaSourceInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaTimelineUpdate {
    pub is_playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioSessionItem {
    pub id: String,
    pub pid: u32,
    pub name: String,
    pub volume: f32,
    pub muted: bool,
    pub is_communication: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceItem {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MixerPreset {
    pub id: String,
    pub name: String,
    pub master_volume: f32,
    pub app_volumes: HashMap<String, f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EqPreset {
    pub id: String,
    pub name: String,
    pub bands: Vec<f32>,
    pub preamp_db: f32,
}

impl Default for EqPreset {
    fn default() -> Self {
        Self {
            id: "flat".to_string(),
            name: "Flat".to_string(),
            bands: vec![0.0; 10],
            preamp_db: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumFrame {
    pub bars: Vec<f32>,
    pub wave: Vec<f32>,
    pub bass_energy: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ThemeMode {
    LiquidGlass,
    Spotify,
    Dynamic,
}

impl Default for ThemeMode {
    fn default() -> Self {
        Self::LiquidGlass
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DisplayMode {
    Compact,
    Expanded,
    Strip,
    Pulse,
    Waterdrop,
}

impl Default for DisplayMode {
    fn default() -> Self {
        Self::Compact
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DockPosition {
    TopLeft,
    TopCenter,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl<'de> Deserialize<'de> for DockPosition {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let raw = String::deserialize(deserializer)?;
        match raw.as_str() {
            "top-left" => Ok(Self::TopLeft),
            "top-center" => Ok(Self::TopCenter),
            "top-right" => Ok(Self::TopRight),
            "bottom-left" => Ok(Self::BottomLeft),
            "bottom-right" => Ok(Self::BottomRight),
            // Legacy "taskbar" dock mode cleanly migrates to TopCenter
            "taskbar" => Ok(Self::TopCenter),
            _ => Ok(Self::TopCenter),
        }
    }
}

impl Default for DockPosition {
    fn default() -> Self {
        Self::TopCenter
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum VisibilityMode {
    EdgeAutohide,
    AlwaysVisible,
}

impl Default for VisibilityMode {
    fn default() -> Self {
        Self::EdgeAutohide
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ClickThroughKey {
    Alt,
    Ctrl,
    Shift,
    None,
}

impl Default for ClickThroughKey {
    fn default() -> Self {
        Self::Alt
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum BackdropRefreshRate {
    #[serde(rename = "30hz")]
    Hz30,
    #[serde(rename = "60hz")]
    Hz60,
    #[serde(rename = "auto")]
    Auto,
}

impl Default for BackdropRefreshRate {
    fn default() -> Self {
        Self::Hz60
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AutoDuckAction {
    Duck,
    Pause,
}

impl Default for AutoDuckAction {
    fn default() -> Self {
        Self::Duck
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum MicroHudWidget {
    Clock,
    Pomodoro,
    Mixer,
}

impl Default for MicroHudWidget {
    fn default() -> Self {
        Self::Clock
    }
}

fn default_language() -> String {
    "zh-TW".to_string()
}

fn default_true() -> bool {
    true
}

pub const CURRENT_SETTINGS_SCHEMA_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default = "default_language")]
    pub language: String,
    pub theme: ThemeMode,
    pub display_mode: DisplayMode,
    #[serde(default)]
    pub backdrop_refresh_rate: BackdropRefreshRate,
    pub dock_position: DockPosition,
    pub visibility_mode: VisibilityMode,
    pub pop_on_track_change: bool,
    pub expand_on_hover: bool,
    pub pause_sleep_seconds: u32,
    pub click_through_key: ClickThroughKey,
    #[serde(default = "default_true")]
    pub game_auto_click_through: bool,
    pub auto_duck_on_call: bool,
    pub auto_duck_action: AutoDuckAction,
    pub auto_duck_level: f32,
    pub micro_hud_enabled: bool,
    pub micro_hud_widget: MicroHudWidget,
    pub eq_apo_enabled: bool,
    pub eq_active_preset_id: String,
    pub eq_per_app_presets: HashMap<String, String>,
    pub fun_zero_ui_waterdrop: bool,
    pub auto_start: bool,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SETTINGS_SCHEMA_VERSION,
            language: default_language(),
            theme: ThemeMode::default(),
            display_mode: DisplayMode::default(),
            backdrop_refresh_rate: BackdropRefreshRate::default(),
            dock_position: DockPosition::default(),
            visibility_mode: VisibilityMode::default(),
            pop_on_track_change: true,
            expand_on_hover: true,
            pause_sleep_seconds: 15,
            click_through_key: ClickThroughKey::default(),
            game_auto_click_through: true,
            auto_duck_on_call: false,
            auto_duck_action: AutoDuckAction::default(),
            auto_duck_level: 0.25,
            micro_hud_enabled: false,
            micro_hud_widget: MicroHudWidget::default(),
            eq_apo_enabled: false,
            eq_active_preset_id: "flat".to_string(),
            eq_per_app_presets: HashMap::new(),
            fun_zero_ui_waterdrop: false,
            auto_start: false,
            auto_check_updates: true,
        }
    }
}
