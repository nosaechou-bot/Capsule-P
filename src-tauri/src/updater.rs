use std::io::Read;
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

pub fn normalize_sha256_hex(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .strip_prefix("sha256:")
        .or_else(|| raw.trim().strip_prefix("SHA256:"))
        .unwrap_or(raw.trim())
        .trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(trimmed.to_ascii_lowercase())
}

/// Pure-Rust FIPS 180-4 SHA-256 streaming hasher (zero extra dependencies,
/// cross-platform testable, verifies downloaded release binaries before execution).
struct Sha256 {
    state: [u32; 8],
    buffer: [u8; 64],
    buffer_len: usize,
    total_len: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buffer: [0u8; 64],
            buffer_len: 0,
            total_len: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buffer_len > 0 {
            let need = 64 - self.buffer_len;
            if data.len() < need {
                self.buffer[self.buffer_len..self.buffer_len + data.len()].copy_from_slice(data);
                self.buffer_len += data.len();
                return;
            }
            self.buffer[self.buffer_len..64].copy_from_slice(&data[..need]);
            let block = self.buffer;
            Self::compress(&mut self.state, &block);
            self.buffer_len = 0;
            data = &data[need..];
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress(&mut self.state, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buffer[..data.len()].copy_from_slice(data);
            self.buffer_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buffer[self.buffer_len] = 0x80;
        self.buffer_len += 1;
        if self.buffer_len > 56 {
            for b in &mut self.buffer[self.buffer_len..64] {
                *b = 0;
            }
            let block = self.buffer;
            Self::compress(&mut self.state, &block);
            self.buffer_len = 0;
        }
        for b in &mut self.buffer[self.buffer_len..56] {
            *b = 0;
        }
        self.buffer[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buffer;
        Self::compress(&mut self.state, &block);

        let mut out = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write;
            let _ = write!(&mut out, "{word:08x}");
        }
        out
    }
}

pub fn compute_file_sha256(path: &std::path::Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("Failed to open downloaded installer for verification: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read installer during SHA-256 verification: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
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
            // Use rundll32 FileProtocolHandler instead of `cmd /C start` to avoid shell interpretation
            Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", &url])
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
    expected_sha256: Option<String>,
) -> Result<(), String> {
    if !is_allowed_release_download_url(&url) {
        return Err("Blocked non-allowlisted update download URL".to_string());
    }
    if !is_safe_installer_filename(&file_name) {
        return Err("Invalid update installer filename".to_string());
    }
    let normalized_expected_hash = match expected_sha256 {
        Some(ref raw) if !raw.trim().is_empty() => Some(
            normalize_sha256_hex(raw)
                .ok_or_else(|| "Invalid expected SHA-256 digest format".to_string())?,
        ),
        _ => None,
    };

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
                    "--proto",
                    "=https",
                    "--tlsv1.2",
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

        // Verify PE MZ header so corrupted HTML error pages can never be executed
        let mut header = [0u8; 2];
        let is_pe = std::fs::File::open(&target)
            .and_then(|mut f| f.read_exact(&mut header))
            .map(|_| header == [b'M', b'Z'])
            .unwrap_or(false);
        if !is_pe {
            let _ = std::fs::remove_file(&target);
            return Err("Downloaded file is not a valid Windows executable; aborted".to_string());
        }

        // Verify SHA-256 digest whenever provided by the GitHub release metadata
        if let Some(expected) = normalized_expected_hash {
            let actual = compute_file_sha256(&target)?;
            if actual != expected {
                let _ = std::fs::remove_file(&target);
                return Err(format!(
                    "SHA-256 checksum mismatch (expected {expected}, got {actual}); aborted"
                ));
            }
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

    #[test]
    fn sha256_matches_nist_vectors_and_normalizes_hex() {
        let mut h_empty = Sha256::new();
        h_empty.update(b"");
        assert_eq!(
            h_empty.finalize_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );

        let mut h_abc = Sha256::new();
        h_abc.update(b"abc");
        assert_eq!(
            h_abc.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        assert_eq!(
            normalize_sha256_hex("sha256:BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".to_string())
        );
        assert_eq!(normalize_sha256_hex("not-a-hash"), None);
    }
}
