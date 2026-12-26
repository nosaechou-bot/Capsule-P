use std::path::PathBuf;
use std::process::Command;
use tauri::AppHandle;

const ALLOWED_DOWNLOAD_PREFIX: &str =
    "https://github.com/nosaechou-bot/Capsule-P/releases/download/";
const ALLOWED_RELEASE_PAGE_PREFIX: &str = "https://github.com/nosaechou-bot/Capsule-P/releases";

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn is_allowed_release_download_url(url: &str) -> bool {
    url.starts_with(ALLOWED_DOWNLOAD_PREFIX)
        && url.ends_with(".exe")
        && !url.contains("..")
        && !url
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '<' | '>' | '|' | '&' | ';'))
}

pub fn is_allowed_release_page_url(url: &str) -> bool {
    url.starts_with(ALLOWED_RELEASE_PAGE_PREFIX)
        && !url.contains("..")
        && !url
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '<' | '>' | '|' | '&' | ';'))
}

pub fn is_safe_installer_filename(name: &str) -> bool {
    !name.is_empty()
        && name.ends_with(".exe")
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

#[tauri::command]
pub async fn open_release_page(url: String) -> Result<(), String> {
    if !is_allowed_release_page_url(&url) {
        return Err("Blocked non-allowlisted release URL".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            Command::new("cmd")
                .args(["/C", "start", "", &url])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to open browser: {e}"))?;
            Ok(())
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = url;
            Err("Release page opening is only supported on Windows".to_string())
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    url: String,
    file_name: String,
) -> Result<(), String> {
    if !is_allowed_release_download_url(&url) {
        return Err("Blocked non-allowlisted update download URL".to_string());
    }
    if !is_safe_installer_filename(&file_name) {
        return Err("Invalid update installer filename".to_string());
    }

    let dest: PathBuf = tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf, String> {
        let dir = std::env::temp_dir().join("Capsule_P_Update");
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create update temp dir: {e}"))?;
        let target = dir.join(&file_name);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let status = Command::new("curl.exe")
                .args([
                    "-fsSL",
                    "--retry",
                    "2",
                    "-o",
                    &target.to_string_lossy(),
                    &url,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Failed to run curl.exe: {e}"))?;
            if !status.success() {
                let _ = std::fs::remove_file(&target);
                return Err(format!("Update download failed (exit {:?})", status.code()));
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = &url;
            return Err("Auto-install is only supported on Windows".to_string());
        }

        let meta = std::fs::metadata(&target)
            .map_err(|e| format!("Downloaded installer missing: {e}"))?;
        if meta.len() < 100_000 {
            let _ = std::fs::remove_file(&target);
            return Err("Downloaded file is unexpectedly small; aborted".to_string());
        }
        Ok(target)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    // Restore audio state cleanly before launching the installer & exiting
    crate::audio_mixer::restore_ducked_volumes_on_exit();
    crate::audio_mixer::restore_sleep_timer_on_exit();

    Command::new(&dest)
        .spawn()
        .map_err(|e| format!("Failed to launch update installer: {e}"))?;

    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_official_github_release_urls() {
        assert!(is_allowed_release_download_url(
            "https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.1/Capsule_P_1.0.1_x64-setup.exe"
        ));
        assert!(!is_allowed_release_download_url(
            "https://evil.example.com/Capsule_P_1.0.1_x64-setup.exe"
        ));
        assert!(!is_allowed_release_download_url(
            "https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.1/bad.zip"
        ));
        assert!(!is_allowed_release_download_url(
            "https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.1/a.exe&calc"
        ));

        assert!(is_allowed_release_page_url(
            "https://github.com/nosaechou-bot/Capsule-P/releases/tag/v1.0.1"
        ));
        assert!(!is_allowed_release_page_url("https://example.com/releases"));
    }

    #[test]
    fn rejects_unsafe_installer_filenames() {
        assert!(is_safe_installer_filename("Capsule_P_1.0.1_x64-setup.exe"));
        assert!(!is_safe_installer_filename("../evil.exe"));
        assert!(!is_safe_installer_filename("sub/setup.exe"));
        assert!(!is_safe_installer_filename("setup.bat"));
    }
}
