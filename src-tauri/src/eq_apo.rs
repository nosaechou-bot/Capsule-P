use crate::fs_util::atomic_write_string;
use crate::models::{AppSettings, EqPreset};
use crate::settings_store::{emit_settings_changed, save_settings_to_disk, SettingsState};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, State};

const DEFAULT_EQ_APO_CONFIG_DIR: &str = r"C:\Program Files\EqualizerAPO\config";
const EQ_APO_MAIN_FILENAME: &str = "config.txt";
const EQ_APO_INCLUDE_FILENAME: &str = "capsule_p_eq.txt";

/// Standard 10-band ISO frequencies (Hz)
pub const ISO_BAND_FREQUENCIES: [u32; 10] = [
    31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
];

static EQ_PRESETS_FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn presets_file_lock() -> &'static Mutex<()> {
    EQ_PRESETS_FILE_LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(target_os = "windows")]
fn read_eq_apo_config_dir_from_registry() -> Option<PathBuf> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    let subkey: Vec<u16> = "SOFTWARE\\EqualizerAPO\0".encode_utf16().collect();
    let value_name: Vec<u16> = "ConfigPath\0".encode_utf16().collect();
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;

    unsafe {
        let mut byte_len: u32 = 0;
        let query_len_res = RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(value_name.as_ptr()),
            flags,
            None,
            None,
            Some(&mut byte_len),
        );
        if query_len_res != ERROR_SUCCESS || byte_len < 2 {
            return None;
        }

        let mut buf = vec![0u8; byte_len as usize];
        let query_res = RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(value_name.as_ptr()),
            flags,
            None,
            Some(buf.as_mut_ptr() as *mut std::ffi::c_void),
            Some(&mut byte_len),
        );
        if query_res != ERROR_SUCCESS {
            return None;
        }

        let u16_slice: Vec<u16> = buf[..(byte_len as usize)]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        let trimmed_len = u16_slice
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(u16_slice.len());
        let path_str = String::from_utf16_lossy(&u16_slice[..trimmed_len])
            .trim()
            .to_string();
        if path_str.is_empty() {
            None
        } else {
            Some(PathBuf::from(path_str))
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn read_eq_apo_config_dir_from_registry() -> Option<PathBuf> {
    None
}

fn eq_apo_config_dir() -> PathBuf {
    if let Some(reg_dir) = read_eq_apo_config_dir_from_registry() {
        if reg_dir.is_dir() {
            return reg_dir;
        }
    }
    PathBuf::from(DEFAULT_EQ_APO_CONFIG_DIR)
}

fn eq_apo_main_config_path() -> PathBuf {
    eq_apo_config_dir().join(EQ_APO_MAIN_FILENAME)
}

pub fn detect_eq_apo_installed() -> bool {
    eq_apo_main_config_path().is_file()
}

pub fn sanitize_apo_comment(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() && *c != '\r' && *c != '\n')
        .take(120)
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn builtin_eq_presets() -> Vec<EqPreset> {
    vec![
        EqPreset {
            id: "flat".to_string(),
            name: "原音".to_string(),
            bands: vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            preamp_db: 0.0,
        },
        EqPreset {
            id: "bass-boost".to_string(),
            name: "重低音".to_string(),
            bands: vec![5.5, 4.5, 3.0, 1.5, 0.0, 0.0, 0.5, 1.0, 1.5, 1.0],
            preamp_db: -4.0,
        },
        EqPreset {
            id: "vocal".to_string(),
            name: "人聲清晰".to_string(),
            bands: vec![-2.0, -1.5, -0.5, 1.0, 3.0, 4.0, 3.5, 2.0, 0.5, -0.5],
            preamp_db: -2.5,
        },
        EqPreset {
            id: "late-night".to_string(),
            name: "深夜柔和".to_string(),
            bands: vec![-4.0, -3.0, -1.5, 0.0, 1.5, 2.0, 1.0, -1.0, -2.5, -4.0],
            preamp_db: -2.0,
        },
        EqPreset {
            id: "pop".to_string(),
            name: "流行".to_string(),
            bands: vec![1.5, 2.5, 2.0, 0.5, -0.5, 0.5, 2.0, 3.0, 2.5, 1.5],
            preamp_db: -2.0,
        },
        EqPreset {
            id: "rock".to_string(),
            name: "搖滾".to_string(),
            bands: vec![4.0, 3.0, 1.5, -1.0, -1.5, 0.5, 2.5, 3.5, 4.0, 3.5],
            preamp_db: -3.0,
        },
    ]
}

fn custom_eq_presets_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(PathBuf::from(appdata).join("Capsule_P").join("eq_presets.json"))
}

fn load_custom_eq_presets_unlocked() -> Vec<EqPreset> {
    let Some(path) = custom_eq_presets_path() else {
        return Vec::new();
    };
    let Ok(content) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

fn save_custom_eq_presets_unlocked(presets: &[EqPreset]) -> Result<(), String> {
    let Some(path) = custom_eq_presets_path() else {
        return Err("APPDATA environment variable is unavailable".to_string());
    };
    let json = serde_json::to_string_pretty(presets)
        .map_err(|e| format!("Failed to serialize EQ presets: {e}"))?;
    atomic_write_string(&path, &json)
}

pub fn all_eq_presets() -> Vec<EqPreset> {
    let _guard = presets_file_lock().lock();
    let mut presets = builtin_eq_presets();
    for cp in load_custom_eq_presets_unlocked() {
        if let Some(existing) = presets.iter_mut().find(|p| p.id == cp.id) {
            *existing = cp;
        } else {
            presets.push(cp);
        }
    }
    presets
}

fn map_apo_io_error(action: &str, err: std::io::Error, dir: &Path) -> String {
    let dir_str = dir.display();
    match err.kind() {
        ErrorKind::PermissionDenied => format!(
            "無法{action} Equalizer APO 設定檔（權限不足）。請以系統管理員身分執行 Capsule_P，或授予目前使用者對 {dir_str} 資料夾的寫入權限。"
        ),
        ErrorKind::NotFound => format!(
            "找不到 Equalizer APO 設定目錄（{dir_str}）。請先安裝 Equalizer APO。"
        ),
        _ => format!("無法{action} Equalizer APO 設定檔：{err}"),
    }
}

fn atomic_write_apo_file(path: &Path, content: &str, action: &str, dir: &Path) -> Result<(), String> {
    atomic_write_string(path, content).map_err(|err_msg| {
        let lower = err_msg.to_ascii_lowercase();
        let kind = if lower.contains("permission denied")
            || lower.contains("access is denied")
            || lower.contains("os error 5")
        {
            ErrorKind::PermissionDenied
        } else if lower.contains("not found")
            || lower.contains("os error 2")
            || lower.contains("os error 3")
        {
            ErrorKind::NotFound
        } else {
            ErrorKind::Other
        };
        map_apo_io_error(action, std::io::Error::new(kind, err_msg), dir)
    })
}

fn ensure_include_in_main_config(dir: &Path) -> Result<(), String> {
    let main_path = dir.join(EQ_APO_MAIN_FILENAME);
    let content = std::fs::read_to_string(&main_path)
        .map_err(|e| map_apo_io_error("讀取", e, dir))?;

    let already_included = content.lines().any(|line| {
        let trimmed = line.trim();
        !trimmed.starts_with('#')
            && trimmed
                .to_ascii_lowercase()
                .contains(&EQ_APO_INCLUDE_FILENAME.to_ascii_lowercase())
    });

    if !already_included {
        let mut updated = content;
        if !updated.is_empty() && !updated.ends_with('\n') {
            updated.push('\n');
        }
        updated.push_str(&format!("Include: {EQ_APO_INCLUDE_FILENAME}\n"));
        atomic_write_apo_file(&main_path, &updated, "更新", dir)?;
    }

    Ok(())
}

fn format_eq_apo_config(preset: &EqPreset) -> String {
    let safe_name = sanitize_apo_comment(&preset.name);
    let safe_id = sanitize_apo_comment(&preset.id);
    let preamp = if preset.preamp_db.is_finite() {
        preset.preamp_db.clamp(-24.0, 12.0)
    } else {
        0.0
    };
    let pairs: Vec<String> = ISO_BAND_FREQUENCIES
        .iter()
        .enumerate()
        .map(|(idx, freq)| {
            let raw = preset.bands.get(idx).copied().unwrap_or(0.0);
            let db = if raw.is_finite() {
                raw.clamp(-15.0, 15.0)
            } else {
                0.0
            };
            format!("{freq} {db:.1}")
        })
        .collect();

    format!(
        "# Generated by Capsule_P — do not edit manually\n\
         # Preset: {safe_name} ({safe_id})\n\
         Preamp: {preamp:.1} dB\n\
         GraphicEQ: {}\n",
        pairs.join("; ")
    )
}

fn write_preset_to_apo(preset: &EqPreset) -> Result<(), String> {
    let dir = eq_apo_config_dir();
    let main_path = dir.join(EQ_APO_MAIN_FILENAME);
    if !main_path.is_file() {
        return Err(format!(
            "尚未偵測到 Equalizer APO（找不到 {}）。",
            main_path.display()
        ));
    }

    let capsule_eq_path = dir.join(EQ_APO_INCLUDE_FILENAME);
    let body = format_eq_apo_config(preset);
    atomic_write_apo_file(&capsule_eq_path, &body, "寫入", &dir)?;

    ensure_include_in_main_config(&dir)?;
    Ok(())
}

fn write_bypass_to_apo() -> Result<(), String> {
    let dir = eq_apo_config_dir();
    if !dir.join(EQ_APO_MAIN_FILENAME).is_file() {
        return Ok(());
    }

    let capsule_eq_path = dir.join(EQ_APO_INCLUDE_FILENAME);
    let body = "# Capsule_P EQ disabled (bypass)\nPreamp: 0.0 dB\n";
    atomic_write_apo_file(&capsule_eq_path, body, "停用", &dir)?;
    Ok(())
}

/// Apply the mapped EQ preset for a given active media app name (e.g. "Spotify", "Chrome").
pub fn apply_eq_for_app_sync(
    app_name: &str,
    settings: &AppSettings,
) -> Result<Option<String>, String> {
    if !settings.eq_apo_enabled || !detect_eq_apo_installed() {
        return Ok(None);
    }

    let target_lower = app_name.trim().to_ascii_lowercase();
    let mapped_preset_id = settings
        .eq_per_app_presets
        .iter()
        .find(|(k, _)| {
            let kl = k.trim().to_ascii_lowercase();
            !kl.is_empty() && (target_lower == kl || target_lower.contains(&kl))
        })
        .map(|(_, v)| v.clone())
        .unwrap_or_else(|| settings.eq_active_preset_id.clone());

    let presets = all_eq_presets();
    let preset = presets
        .into_iter()
        .find(|p| p.id == mapped_preset_id)
        .unwrap_or_default();

    write_preset_to_apo(&preset)?;
    Ok(Some(preset.id))
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command]
pub async fn is_eq_apo_installed() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(detect_eq_apo_installed)
        .await
        .map_err(|e| format!("Task join error: {e}"))
}

#[tauri::command]
pub async fn get_eq_presets() -> Result<Vec<EqPreset>, String> {
    tauri::async_runtime::spawn_blocking(all_eq_presets)
        .await
        .map_err(|e| format!("Task join error: {e}"))
}

#[tauri::command]
pub async fn apply_eq_preset(
    state: State<'_, SettingsState>,
    preset: EqPreset,
) -> Result<(), String> {
    let enabled = state
        .0
        .lock()
        .map(|s| s.eq_apo_enabled)
        .map_err(|e| e.to_string())?;
    if !enabled {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || write_preset_to_apo(&preset))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn save_eq_preset(mut preset: EqPreset) -> Result<(), String> {
    preset.name = sanitize_apo_comment(&preset.name);
    preset.id = sanitize_apo_comment(&preset.id);
    if preset.id.is_empty() {
        return Err("EQ preset id cannot be empty".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = presets_file_lock().lock().map_err(|e| e.to_string())?;
        let mut custom = load_custom_eq_presets_unlocked();
        if let Some(existing) = custom.iter_mut().find(|p| p.id == preset.id) {
            *existing = preset;
        } else {
            custom.push(preset);
        }
        save_custom_eq_presets_unlocked(&custom)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn delete_eq_preset(preset_id: String) -> Result<(), String> {
    let builtin_ids = ["flat", "bass-boost", "vocal", "late-night", "pop", "rock"];
    if builtin_ids.contains(&preset_id.as_str()) {
        return Err("Built-in EQ presets cannot be deleted".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = presets_file_lock().lock().map_err(|e| e.to_string())?;
        let mut custom = load_custom_eq_presets_unlocked();
        let before = custom.len();
        custom.retain(|p| p.id != preset_id);
        if custom.len() == before {
            return Err(format!("Custom EQ preset not found: {preset_id}"));
        }
        save_custom_eq_presets_unlocked(&custom)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn set_eq_enabled(
    app: AppHandle,
    state: State<'_, SettingsState>,
    enabled: bool,
) -> Result<bool, String> {
    let active_preset_id = {
        let guard = state.0.lock().map_err(|e| e.to_string())?;
        guard.eq_active_preset_id.clone()
    };

    // Perform Equalizer APO file update BEFORE persisting state so permission failures roll back cleanly
    tauri::async_runtime::spawn_blocking(move || {
        if enabled {
            let preset = all_eq_presets()
                .into_iter()
                .find(|p| p.id == active_preset_id)
                .unwrap_or_default();
            write_preset_to_apo(&preset)
        } else {
            write_bypass_to_apo()
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    let updated = {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        guard.eq_apo_enabled = enabled;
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
pub async fn apply_eq_for_app(
    state: State<'_, SettingsState>,
    app_name: String,
) -> Result<Option<String>, String> {
    let settings = state
        .0
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || apply_eq_for_app_sync(&app_name, &settings))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_builtin_eq_presets_count_and_bands() {
        let presets = builtin_eq_presets();
        assert_eq!(presets.len(), 6);
        let expected_ids = ["flat", "bass-boost", "vocal", "late-night", "pop", "rock"];
        for id in expected_ids {
            let p = presets.iter().find(|p| p.id == id).expect("preset missing");
            assert_eq!(p.bands.len(), 10);
        }
    }

    #[test]
    fn test_format_eq_apo_config_sanitizes_newlines() {
        let preset = EqPreset {
            id: "custom\nInclude: evil.txt".to_string(),
            name: "My EQ\r\nPreamp: +99 dB".to_string(),
            bands: vec![5.5, 4.5, 3.0, 1.5, 0.0, 0.0, 0.5, 1.0, 1.5, 1.0],
            preamp_db: -4.0,
        };
        let cfg = format_eq_apo_config(&preset);
        assert_eq!(cfg.lines().count(), 4);
        assert!(cfg.contains("Preamp: -4.0 dB"));
        assert!(cfg.contains("GraphicEQ: 31 5.5; 62 4.5;"));
        assert!(!cfg.lines().any(|l| l.starts_with("Include:")));
    }
}
