use crate::com_guard::ComGuard;
use crate::fs_util::atomic_write_string;
use crate::models::{AudioDeviceItem, AudioSessionItem, AutoDuckAction, MixerPreset};
use crate::settings_store;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
use std::ffi::c_void;
#[cfg(target_os = "windows")]
use std::sync::mpsc;
#[cfg(target_os = "windows")]
use windows::core::{GUID, HRESULT, Interface, PCWSTR, PWSTR};
#[cfg(target_os = "windows")]
use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;
#[cfg(target_os = "windows")]
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{CloseHandle, S_OK};
#[cfg(target_os = "windows")]
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
#[cfg(target_os = "windows")]
use windows::Win32::Media::Audio::{
    AudioSessionStateActive, AudioSessionStateExpired, eCapture, eCommunications, eConsole,
    eMultimedia, eRender, ERole, IAudioSessionControl2, IAudioSessionManager2, IMMDevice,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL, STGM_READ};
#[cfg(target_os = "windows")]
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

pub const EVENT_AUDIO_SESSIONS_CHANGED: &str = "audio:sessions-changed";

static MIXER_PRESETS_FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn mixer_presets_lock() -> &'static Mutex<()> {
    MIXER_PRESETS_FILE_LOCK.get_or_init(|| Mutex::new(()))
}

// ============================================================================
// Process Name & Call Classification Helpers
// ============================================================================

fn friendly_process_name(raw_stem: &str) -> String {
    let lower = raw_stem.to_ascii_lowercase();
    match lower.as_str() {
        "spotify" => "Spotify".to_string(),
        "steam" | "steamwebhelper" => "Steam".to_string(),
        "discord" | "discordptb" | "discordcanary" => "Discord".to_string(),
        "ms-teams" | "teams" | "msteams" => "Microsoft Teams".to_string(),
        "zoom" | "cphost" => "Zoom".to_string(),
        "chrome" => "Google Chrome".to_string(),
        "msedge" => "Microsoft Edge".to_string(),
        "firefox" => "Firefox".to_string(),
        "brave" => "Brave".to_string(),
        "opera" => "Opera".to_string(),
        "vlc" => "VLC".to_string(),
        "foobar2000" => "foobar2000".to_string(),
        "musicbee" => "MusicBee".to_string(),
        "applemusic" | "itunes" => "Apple Music".to_string(),
        "obs64" | "obs32" => "OBS Studio".to_string(),
        "slack" => "Slack".to_string(),
        "telegram" => "Telegram".to_string(),
        "line" => "LINE".to_string(),
        "skype" => "Skype".to_string(),
        "code" => "VS Code".to_string(),
        "ytmdesktop" | "youtube music" => "YouTube Music".to_string(),
        _ => {
            let mut chars = raw_stem.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => "Unknown App".to_string(),
            }
        }
    }
}

fn is_communication_process(name_lower: &str) -> bool {
    const COMM_KEYWORDS: &[&str] = &[
        "discord",
        "teams",
        "msteams",
        "zoom",
        "skype",
        "slack",
        "telegram",
        "line",
        "webex",
        "wechat",
        "whatsapp",
        "teamspeak",
        "ts3client",
        "mumble",
        "signal",
        "viber",
        "kakaotalk",
        "facetime",
    ];
    COMM_KEYWORDS.iter().any(|k| name_lower.contains(k))
}

/// Decides whether an active microphone capture session belongs to a real voice/video
/// call rather than a background recorder, broadcast tool, or noise-suppression filter.
pub fn is_call_capture_process(is_comm_role: bool, stem_lower: &str, friendly_lower: &str) -> bool {
    const EXCLUDED_CAPTURE_TOOLS: &[&str] = &[
        "obs64",
        "obs32",
        "obs studio",
        "nvidiabroadcast",
        "nvidia broadcast",
        "nvcontainer",
        "nvidia share",
        "krisp",
        "audacity",
        "voicemeeter",
        "streamlabs",
        "xsplit",
        "bandicam",
        "sharex",
        "shadowplay",
        "steelseries",
        "wavelink",
        "rtxvoice",
        "reaper",
        "ableton",
        "cubase",
        "fl64",
    ];

    if EXCLUDED_CAPTURE_TOOLS
        .iter()
        .any(|ex| stem_lower.contains(ex) || friendly_lower.contains(ex))
    {
        return false;
    }

    if is_communication_process(stem_lower) || is_communication_process(friendly_lower) {
        return true;
    }

    if is_comm_role {
        const BROWSER_STEMS: &[&str] = &[
            "chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc",
        ];
        if BROWSER_STEMS.iter().any(|b| stem_lower == *b) {
            return true;
        }
    }

    false
}

// ============================================================================
// Undocumented Windows IPolicyConfig COM interface (default output switching)
// ============================================================================

#[cfg(target_os = "windows")]
const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
#[cfg(target_os = "windows")]
const IID_POLICY_CONFIG: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);

#[cfg(target_os = "windows")]
#[repr(C)]
struct IPolicyConfigVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    get_mix_format: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    get_device_format: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    reset_device_format: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    set_device_format: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    get_processing_period: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    set_processing_period: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    get_share_mode: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    set_share_mode: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    get_property_value: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    set_property_value: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    set_default_endpoint: unsafe extern "system" fn(*mut c_void, PCWSTR, ERole) -> HRESULT,
    set_endpoint_visibility: unsafe extern "system" fn(*mut c_void, PCWSTR, i32) -> HRESULT,
}

#[cfg(target_os = "windows")]
#[repr(C)]
struct IPolicyConfigRaw {
    vtbl: *const IPolicyConfigVtbl,
}

#[cfg(target_os = "windows")]
fn set_default_endpoint_via_policy_config(device_id: &str) -> Result<(), String> {
    let _com = ComGuard::init()?;
    unsafe {
        let unknown: windows::core::IUnknown =
            CoCreateInstance(&CLSID_POLICY_CONFIG, None, CLSCTX_ALL)
                .map_err(|e| format!("IPolicyConfig unavailable on this system: {e}"))?;

        let mut raw_ptr: *mut c_void = std::ptr::null_mut();
        let hr = unknown.query(&IID_POLICY_CONFIG, &mut raw_ptr);
        if hr.is_err() || raw_ptr.is_null() {
            return Err(format!(
                "IPolicyConfig interface query failed ({:?}); default device switching is unsupported on this Windows build",
                hr
            ));
        }

        let policy_cfg = raw_ptr as *mut IPolicyConfigRaw;
        let vtbl = (*policy_cfg).vtbl;
        let wide_id: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();
        let pcwstr = PCWSTR(wide_id.as_ptr());

        let mut last_err: Option<HRESULT> = None;
        for role in [eConsole, eMultimedia, eCommunications] {
            let res = ((*vtbl).set_default_endpoint)(raw_ptr, pcwstr, role);
            if res.is_err() {
                last_err = Some(res);
            }
        }

        ((*vtbl).release)(raw_ptr);

        if let Some(err) = last_err {
            Err(format!("SetDefaultEndpoint returned error: {:?}", err))
        } else {
            Ok(())
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn set_default_endpoint_via_policy_config(_device_id: &str) -> Result<(), String> {
    Err("Audio device switching is only supported on Windows".to_string())
}

// ============================================================================
// WASAPI Helpers
// ============================================================================

#[cfg(target_os = "windows")]
fn create_device_enumerator() -> Result<IMMDeviceEnumerator, String> {
    unsafe {
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create IMMDeviceEnumerator: {e}"))
    }
}

#[cfg(target_os = "windows")]
fn get_default_render_device(enumerator: &IMMDeviceEnumerator) -> Result<IMMDevice, String> {
    unsafe {
        enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get default render device: {e}"))
    }
}

#[cfg(target_os = "windows")]
fn get_endpoint_volume(device: &IMMDevice) -> Result<IAudioEndpointVolume, String> {
    unsafe {
        device
            .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to activate IAudioEndpointVolume: {e}"))
    }
}

#[cfg(target_os = "windows")]
fn get_session_manager(device: &IMMDevice) -> Result<IAudioSessionManager2, String> {
    unsafe {
        device
            .Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to activate IAudioSessionManager2: {e}"))
    }
}

#[cfg(target_os = "windows")]
fn get_device_id_string(device: &IMMDevice) -> Result<String, String> {
    unsafe {
        let pwstr = device
            .GetId()
            .map_err(|e| format!("IMMDevice::GetId failed: {e}"))?;
        let s = pwstr
            .to_string()
            .map_err(|e| format!("Failed to convert device ID to UTF-8: {e}"))?;
        windows::Win32::System::Com::CoTaskMemFree(Some(pwstr.0 as *const c_void));
        Ok(s)
    }
}

#[cfg(target_os = "windows")]
fn get_device_friendly_name(device: &IMMDevice) -> String {
    unsafe {
        let Ok(store) = device.OpenPropertyStore(STGM_READ) else {
            return "Audio Device".to_string();
        };
        let Ok(prop) = store.GetValue(&PKEY_Device_FriendlyName) else {
            return "Audio Device".to_string();
        };
        let name = prop.to_string();
        if name.is_empty() {
            "Audio Device".to_string()
        } else {
            name
        }
    }
}

#[cfg(target_os = "windows")]
fn process_exe_stem(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 512];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
        .is_ok();
        let _ = CloseHandle(handle);

        if !ok || size == 0 {
            return None;
        }

        let path_str = String::from_utf16_lossy(&buf[..size as usize]);
        let stem = std::path::Path::new(&path_str)
            .file_stem()
            .and_then(|s| s.to_str())?
            .to_string();
        Some(stem)
    }
}

#[cfg(target_os = "windows")]
fn get_session_id_string(ctrl2: &IAudioSessionControl2, pid: u32, index: i32) -> String {
    unsafe {
        if let Ok(pwstr) = ctrl2.GetSessionInstanceIdentifier() {
            let s = pwstr.to_string().unwrap_or_default();
            windows::Win32::System::Com::CoTaskMemFree(Some(pwstr.0 as *const c_void));
            if !s.is_empty() {
                return s;
            }
        }
        if let Ok(pwstr) = ctrl2.GetSessionIdentifier() {
            let s = pwstr.to_string().unwrap_or_default();
            windows::Win32::System::Com::CoTaskMemFree(Some(pwstr.0 as *const c_void));
            if !s.is_empty() {
                return s;
            }
        }
    }
    format!("session-{pid}-{index}")
}

#[cfg(target_os = "windows")]
fn resolve_session_name_cached(
    ctrl: &windows::Win32::Media::Audio::IAudioSessionControl,
    is_system_sounds: bool,
    pid: u32,
    pid_cache: Option<&mut HashMap<u32, (String, String)>>,
) -> String {
    if is_system_sounds || pid == 0 {
        return "System sounds".to_string();
    }
    if let Some(cache) = pid_cache {
        if let Some((_, friendly)) = cache.get(&pid) {
            return friendly.clone();
        }
        if let Some(stem) = process_exe_stem(pid) {
            let friendly = friendly_process_name(&stem);
            cache.insert(pid, (stem, friendly.clone()));
            return friendly;
        }
    } else if let Some(stem) = process_exe_stem(pid) {
        return friendly_process_name(&stem);
    }
    unsafe {
        ctrl.GetDisplayName()
            .ok()
            .and_then(|pwstr| {
                let s = pwstr.to_string().ok();
                windows::Win32::System::Com::CoTaskMemFree(Some(pwstr.0 as *const c_void));
                s
            })
            .filter(|s| !s.is_empty() && !s.starts_with('@'))
            .unwrap_or_else(|| format!("App ({pid})"))
    }
}

#[cfg(target_os = "windows")]
fn collect_active_render_devices(
    enumerator: &IMMDeviceEnumerator,
) -> Result<Vec<(IMMDevice, bool)>, String> {
    let mut devices: Vec<(IMMDevice, bool)> = Vec::new();
    let mut seen_device_ids: HashSet<String> = HashSet::new();

    if let Ok(default_dev) = get_default_render_device(enumerator) {
        if let Ok(id) = get_device_id_string(&default_dev) {
            seen_device_ids.insert(id);
        }
        devices.push((default_dev, true));
    }

    unsafe {
        if let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
            if let Ok(count) = collection.GetCount() {
                for i in 0..count {
                    let Ok(dev) = collection.Item(i) else {
                        continue;
                    };
                    if let Ok(id) = get_device_id_string(&dev) {
                        if !seen_device_ids.insert(id) {
                            continue;
                        }
                    }
                    devices.push((dev, false));
                }
            }
        }
    }

    if devices.is_empty() {
        return Err("No active audio render devices found".to_string());
    }
    Ok(devices)
}

#[cfg(target_os = "windows")]
fn enumerate_render_sessions_with_enumerator(
    enumerator: &IMMDeviceEnumerator,
    mut pid_cache: Option<&mut HashMap<u32, (String, String)>>,
) -> Result<Vec<AudioSessionItem>, String> {
    let devices = collect_active_render_devices(enumerator)?;

    let mut items = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut seen_pids: Option<HashSet<u32>> = pid_cache.as_ref().map(|_| HashSet::new());

    for (device, is_default_device) in devices {
        let Ok(manager) = get_session_manager(&device) else {
            continue;
        };

        unsafe {
            let Ok(session_enum) = manager.GetSessionEnumerator() else {
                continue;
            };
            let Ok(count) = session_enum.GetCount() else {
                continue;
            };

            for i in 0..count {
                let Ok(ctrl) = session_enum.GetSession(i) else {
                    continue;
                };
                if let Ok(state) = ctrl.GetState() {
                    if state == AudioSessionStateExpired {
                        continue;
                    }
                }
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(simple_vol) = ctrl.cast::<ISimpleAudioVolume>() else {
                    continue;
                };

                let is_system_sounds = ctrl2.IsSystemSoundsSession() == S_OK;
                let pid = ctrl2.GetProcessId().unwrap_or(0);
                // Keep only one "System sounds" entry (from the default render device)
                if !is_default_device && (is_system_sounds || pid == 0) {
                    continue;
                }
                if pid != 0 {
                    if let Some(ref mut set) = seen_pids {
                        set.insert(pid);
                    }
                }
                let id = get_session_id_string(&ctrl2, pid, i);
                if !seen_ids.insert(id.clone()) {
                    continue;
                }
                let name = resolve_session_name_cached(
                    &ctrl,
                    is_system_sounds,
                    pid,
                    pid_cache.as_deref_mut(),
                );

                let volume = simple_vol.GetMasterVolume().unwrap_or(1.0).clamp(0.0, 1.0);
                let muted = simple_vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
                let is_communication =
                    !is_system_sounds && is_communication_process(&name.to_ascii_lowercase());

                items.push(AudioSessionItem {
                    id,
                    pid,
                    name,
                    volume,
                    muted,
                    is_communication,
                });
            }
        }
    }

    if let (Some(cache), Some(seen)) = (pid_cache, seen_pids) {
        cache.retain(|pid, _| seen.contains(pid));
    }

    Ok(items)
}

#[cfg(target_os = "windows")]
fn enumerate_render_sessions_sync() -> Result<Vec<AudioSessionItem>, String> {
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    enumerate_render_sessions_with_enumerator(&enumerator, None)
}

#[cfg(not(target_os = "windows"))]
fn enumerate_render_sessions_sync() -> Result<Vec<AudioSessionItem>, String> {
    Ok(Vec::new())
}

#[cfg(target_os = "windows")]
fn with_matching_session<F>(session_id: &str, mut f: F) -> Result<(), String>
where
    F: FnMut(&ISimpleAudioVolume) -> Result<(), String>,
{
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let devices = collect_active_render_devices(&enumerator)?;

    let mut matched = false;
    'device_loop: for (device, _) in devices {
        let Ok(manager) = get_session_manager(&device) else {
            continue;
        };
        unsafe {
            let Ok(session_enum) = manager.GetSessionEnumerator() else {
                continue;
            };
            let Ok(count) = session_enum.GetCount() else {
                continue;
            };

            for i in 0..count {
                let Ok(ctrl) = session_enum.GetSession(i) else {
                    continue;
                };
                if let Ok(state) = ctrl.GetState() {
                    if state == AudioSessionStateExpired {
                        continue;
                    }
                }
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let pid = ctrl2.GetProcessId().unwrap_or(0);
                let id = get_session_id_string(&ctrl2, pid, i);
                if id == session_id {
                    let simple_vol = ctrl
                        .cast::<ISimpleAudioVolume>()
                        .map_err(|e| format!("Failed to cast ISimpleAudioVolume: {e}"))?;
                    f(&simple_vol)?;
                    matched = true;
                    break 'device_loop;
                }
            }
        }
    }

    if matched {
        Ok(())
    } else {
        Err(format!("Audio session not found: {session_id}"))
    }
}

#[cfg(target_os = "windows")]
struct CachedMasterEndpoint {
    enumerator: Option<IMMDeviceEnumerator>,
    device_id: Option<String>,
    endpoint: Option<IAudioEndpointVolume>,
    last_check: Instant,
}

#[cfg(target_os = "windows")]
impl CachedMasterEndpoint {
    fn new() -> Self {
        Self {
            enumerator: None,
            device_id: None,
            endpoint: None,
            last_check: Instant::now()
                .checked_sub(Duration::from_secs(10))
                .unwrap_or_else(Instant::now),
        }
    }

    fn ensure(&mut self, force_refresh: bool) -> Result<&IAudioEndpointVolume, String> {
        if self.enumerator.is_none() {
            self.enumerator = Some(create_device_enumerator()?);
        }
        let need_check = force_refresh
            || self.endpoint.is_none()
            || self.last_check.elapsed() >= Duration::from_millis(750);
        if need_check {
            let dev = match get_default_render_device(self.enumerator.as_ref().unwrap()) {
                Ok(d) => d,
                Err(_) => {
                    self.enumerator = Some(create_device_enumerator()?);
                    get_default_render_device(self.enumerator.as_ref().unwrap())?
                }
            };
            let dev_id = get_device_id_string(&dev).ok();
            self.last_check = Instant::now();
            if force_refresh || self.endpoint.is_none() || dev_id != self.device_id {
                let ep = get_endpoint_volume(&dev)?;
                self.device_id = dev_id;
                self.endpoint = Some(ep);
            }
        }
        self.endpoint
            .as_ref()
            .ok_or_else(|| "Master audio endpoint unavailable".to_string())
    }

    fn run<T, F>(&mut self, mut op: F) -> Result<T, String>
    where
        F: FnMut(&IAudioEndpointVolume) -> Result<T, String>,
    {
        match self.ensure(false).and_then(&mut op) {
            Ok(v) => Ok(v),
            Err(_) => {
                self.endpoint = None;
                self.device_id = None;
                self.ensure(true).and_then(op)
            }
        }
    }
}

#[cfg(target_os = "windows")]
enum MasterAudioCmd {
    GetVolume(mpsc::SyncSender<Result<f32, String>>),
    SetVolume(f32, mpsc::SyncSender<Result<(), String>>),
    GetMute(mpsc::SyncSender<Result<bool, String>>),
    SetMute(bool, mpsc::SyncSender<Result<(), String>>),
}

#[cfg(target_os = "windows")]
fn master_audio_worker() -> &'static mpsc::Sender<MasterAudioCmd> {
    static TX: OnceLock<mpsc::Sender<MasterAudioCmd>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<MasterAudioCmd>();
        let _ = std::thread::Builder::new()
            .name("capsule-master-audio".to_string())
            .spawn(move || {
                let _com = ComGuard::init();
                let mut cached = CachedMasterEndpoint::new();
                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        MasterAudioCmd::GetVolume(reply) => {
                            let res = cached.run(|ep| unsafe {
                                ep.GetMasterVolumeLevelScalar()
                                    .map(|v| v.clamp(0.0, 1.0))
                                    .map_err(|e| format!("GetMasterVolumeLevelScalar failed: {e}"))
                            });
                            let _ = reply.send(res);
                        }
                        MasterAudioCmd::SetVolume(vol, reply) => {
                            let clamped = vol.clamp(0.0, 1.0);
                            let res = cached.run(|ep| unsafe {
                                ep.SetMasterVolumeLevelScalar(clamped, std::ptr::null())
                                    .map_err(|e| format!("SetMasterVolumeLevelScalar failed: {e}"))
                            });
                            let _ = reply.send(res);
                        }
                        MasterAudioCmd::GetMute(reply) => {
                            let res = cached.run(|ep| unsafe {
                                ep.GetMute()
                                    .map(|b| b.as_bool())
                                    .map_err(|e| format!("GetMute failed: {e}"))
                            });
                            let _ = reply.send(res);
                        }
                        MasterAudioCmd::SetMute(muted, reply) => {
                            let res = cached.run(|ep| unsafe {
                                ep.SetMute(muted, std::ptr::null())
                                    .map_err(|e| format!("SetMute failed: {e}"))
                            });
                            let _ = reply.send(res);
                        }
                    }
                }
            });
        tx
    })
}

#[cfg(target_os = "windows")]
fn get_master_volume_sync() -> Result<f32, String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    if master_audio_worker()
        .send(MasterAudioCmd::GetVolume(reply_tx))
        .is_ok()
    {
        if let Ok(res) = reply_rx.recv_timeout(Duration::from_secs(2)) {
            return res;
        }
    }
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let device = get_default_render_device(&enumerator)?;
    let ep_vol = get_endpoint_volume(&device)?;
    unsafe {
        let level = ep_vol
            .GetMasterVolumeLevelScalar()
            .map_err(|e| format!("GetMasterVolumeLevelScalar failed: {e}"))?;
        Ok(level.clamp(0.0, 1.0))
    }
}

#[cfg(not(target_os = "windows"))]
fn get_master_volume_sync() -> Result<f32, String> {
    Ok(0.8)
}

#[cfg(target_os = "windows")]
fn set_master_volume_sync(volume: f32) -> Result<(), String> {
    let clamped = volume.clamp(0.0, 1.0);
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    if master_audio_worker()
        .send(MasterAudioCmd::SetVolume(clamped, reply_tx))
        .is_ok()
    {
        if let Ok(res) = reply_rx.recv_timeout(Duration::from_secs(2)) {
            return res;
        }
    }
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let device = get_default_render_device(&enumerator)?;
    let ep_vol = get_endpoint_volume(&device)?;
    unsafe {
        ep_vol
            .SetMasterVolumeLevelScalar(clamped, std::ptr::null())
            .map_err(|e| format!("SetMasterVolumeLevelScalar failed: {e}"))?;
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn set_master_volume_sync(_volume: f32) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn get_master_mute_sync() -> Result<bool, String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    if master_audio_worker()
        .send(MasterAudioCmd::GetMute(reply_tx))
        .is_ok()
    {
        if let Ok(res) = reply_rx.recv_timeout(Duration::from_secs(2)) {
            return res;
        }
    }
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let device = get_default_render_device(&enumerator)?;
    let ep_vol = get_endpoint_volume(&device)?;
    unsafe {
        let muted = ep_vol
            .GetMute()
            .map_err(|e| format!("GetMute failed: {e}"))?;
        Ok(muted.as_bool())
    }
}

#[cfg(not(target_os = "windows"))]
fn get_master_mute_sync() -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "windows")]
fn set_master_mute_sync(muted: bool) -> Result<(), String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    if master_audio_worker()
        .send(MasterAudioCmd::SetMute(muted, reply_tx))
        .is_ok()
    {
        if let Ok(res) = reply_rx.recv_timeout(Duration::from_secs(2)) {
            return res;
        }
    }
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let device = get_default_render_device(&enumerator)?;
    let ep_vol = get_endpoint_volume(&device)?;
    unsafe {
        ep_vol
            .SetMute(muted, std::ptr::null())
            .map_err(|e| format!("SetMute failed: {e}"))?;
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn set_master_mute_sync(_muted: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn set_session_volume_sync(session_id: &str, volume: f32) -> Result<(), String> {
    let clamped = volume.clamp(0.0, 1.0);
    with_matching_session(session_id, |vol| unsafe {
        vol.SetMasterVolume(clamped, std::ptr::null())
            .map_err(|e| format!("SetMasterVolume failed: {e}"))
    })
}

#[cfg(not(target_os = "windows"))]
fn set_session_volume_sync(_session_id: &str, _volume: f32) -> Result<(), String> {
    Ok(())
}

/// Updates multiple session volumes in a single O(N) COM pass across all active render devices.
#[cfg(target_os = "windows")]
fn set_multiple_session_volumes_sync(targets: &HashMap<String, f32>) -> Result<(), String> {
    if targets.is_empty() {
        return Ok(());
    }
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let devices = collect_active_render_devices(&enumerator)?;

    let mut remaining = targets.len();
    for (device, _) in devices {
        if remaining == 0 {
            break;
        }
        let Ok(manager) = get_session_manager(&device) else {
            continue;
        };
        unsafe {
            let Ok(session_enum) = manager.GetSessionEnumerator() else {
                continue;
            };
            let Ok(count) = session_enum.GetCount() else {
                continue;
            };

            for i in 0..count {
                if remaining == 0 {
                    break;
                }
                let Ok(ctrl) = session_enum.GetSession(i) else {
                    continue;
                };
                if let Ok(state) = ctrl.GetState() {
                    if state == AudioSessionStateExpired {
                        continue;
                    }
                }
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let pid = ctrl2.GetProcessId().unwrap_or(0);
                let id = get_session_id_string(&ctrl2, pid, i);
                if let Some(&vol_target) = targets.get(&id) {
                    if let Ok(simple_vol) = ctrl.cast::<ISimpleAudioVolume>() {
                        let clamped = vol_target.clamp(0.0, 1.0);
                        let _ = simple_vol.SetMasterVolume(clamped, std::ptr::null());
                    }
                    remaining = remaining.saturating_sub(1);
                }
            }
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn set_multiple_session_volumes_sync(_targets: &HashMap<String, f32>) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn set_session_mute_sync(session_id: &str, muted: bool) -> Result<(), String> {
    with_matching_session(session_id, |vol| unsafe {
        vol.SetMute(muted, std::ptr::null())
            .map_err(|e| format!("SetMute failed: {e}"))
    })
}

#[cfg(not(target_os = "windows"))]
fn set_session_mute_sync(_session_id: &str, _muted: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn list_output_devices_sync() -> Result<Vec<AudioDeviceItem>, String> {
    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let default_id = get_default_render_device(&enumerator)
        .and_then(|d| get_device_id_string(&d))
        .unwrap_or_default();

    let mut devices = Vec::new();
    unsafe {
        let collection = enumerator
            .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .map_err(|e| format!("EnumAudioEndpoints failed: {e}"))?;
        let count = collection
            .GetCount()
            .map_err(|e| format!("IMMDeviceCollection::GetCount failed: {e}"))?;

        for i in 0..count {
            let Ok(dev) = collection.Item(i) else {
                continue;
            };
            let Ok(id) = get_device_id_string(&dev) else {
                continue;
            };
            let name = get_device_friendly_name(&dev);
            let is_default = id == default_id;
            devices.push(AudioDeviceItem {
                id,
                name,
                is_default,
            });
        }
    }

    Ok(devices)
}

#[cfg(not(target_os = "windows"))]
fn list_output_devices_sync() -> Result<Vec<AudioDeviceItem>, String> {
    Ok(Vec::new())
}

static LAST_SESSIONS_HASH_VALID: AtomicBool = AtomicBool::new(false);
static LAST_SESSIONS_HASH: AtomicU64 = AtomicU64::new(0);

/// Zero-allocation FNV-1a fingerprint of the audio session list for IPC deduplication.
fn compute_sessions_hash(sessions: &[AudioSessionItem]) -> u64 {
    const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
    const FNV_PRIME: u64 = 0x00000100000001b3;

    let mut hash = FNV_OFFSET_BASIS;
    let mix_u64 = |h: &mut u64, v: u64| {
        *h ^= v;
        *h = h.wrapping_mul(FNV_PRIME);
    };
    let mix_bytes = |h: &mut u64, bytes: &[u8]| {
        for &b in bytes {
            *h ^= b as u64;
            *h = h.wrapping_mul(FNV_PRIME);
        }
        *h ^= 0xFF;
        *h = h.wrapping_mul(FNV_PRIME);
    };

    mix_u64(&mut hash, sessions.len() as u64);
    for s in sessions {
        mix_bytes(&mut hash, s.id.as_bytes());
        mix_bytes(&mut hash, s.name.as_bytes());
        let vol_pct = (s.volume * 100.0).round() as i32 as u32 as u64;
        let flags = (s.muted as u64) | ((s.is_communication as u64) << 1);
        mix_u64(&mut hash, (vol_pct << 2) | flags);
    }
    hash
}

fn emit_sessions_if_changed(app: &AppHandle, sessions: &[AudioSessionItem]) {
    let hash = compute_sessions_hash(sessions);
    let was_valid = LAST_SESSIONS_HASH_VALID.load(Ordering::Acquire);
    let prev = LAST_SESSIONS_HASH.load(Ordering::Relaxed);
    if !was_valid || prev != hash {
        LAST_SESSIONS_HASH.store(hash, Ordering::Relaxed);
        LAST_SESSIONS_HASH_VALID.store(true, Ordering::Release);
        let _ = app.emit(EVENT_AUDIO_SESSIONS_CHANGED, sessions);
    }
}

fn emit_sessions_snapshot(app: &AppHandle) {
    if let Ok(sessions) = enumerate_render_sessions_sync() {
        emit_sessions_if_changed(app, &sessions);
    }
}

static MONOTONIC_EPOCH: OnceLock<Instant> = OnceLock::new();
static LAST_VOLUME_SNAPSHOT_MS: AtomicU64 = AtomicU64::new(0);
static VOLUME_SNAPSHOT_PENDING: AtomicBool = AtomicBool::new(false);
const VOLUME_SNAPSHOT_DEBOUNCE_MS: u64 = 120;

fn monotonic_ms() -> u64 {
    MONOTONIC_EPOCH
        .get_or_init(Instant::now)
        .elapsed()
        .as_millis() as u64
}

fn emit_sessions_snapshot_debounced(app: AppHandle) {
    let now = monotonic_ms();
    let last = LAST_VOLUME_SNAPSHOT_MS.load(Ordering::Relaxed);
    if now.saturating_sub(last) >= VOLUME_SNAPSHOT_DEBOUNCE_MS {
        LAST_VOLUME_SNAPSHOT_MS.store(now, Ordering::Relaxed);
        emit_sessions_snapshot(&app);
        return;
    }

    if VOLUME_SNAPSHOT_PENDING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        let wait_ms = VOLUME_SNAPSHOT_DEBOUNCE_MS.saturating_sub(now.saturating_sub(last));
        // Reuse Tauri's managed blocking thread pool instead of spawning a fresh OS thread per drag
        tauri::async_runtime::spawn_blocking(move || {
            std::thread::sleep(Duration::from_millis(wait_ms.max(1)));
            VOLUME_SNAPSHOT_PENDING.store(false, Ordering::Release);
            LAST_VOLUME_SNAPSHOT_MS.store(monotonic_ms(), Ordering::Relaxed);
            emit_sessions_snapshot(&app);
        });
    }
}

// ============================================================================
// SMTC Media Pause/Resume Helpers (COM-initialized for background threads)
// ============================================================================

fn smtc_is_playing() -> bool {
    crate::smtc::is_currently_playing()
}

#[cfg(target_os = "windows")]
fn smtc_pause() -> bool {
    let Ok(_com) = ComGuard::init() else {
        return false;
    };
    let Ok(mgr_op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() else {
        return false;
    };
    let Ok(mgr) = mgr_op.get() else {
        return false;
    };
    let Ok(session) = mgr.GetCurrentSession() else {
        return false;
    };
    session
        .TryPauseAsync()
        .ok()
        .and_then(|op| op.get().ok())
        .unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
fn smtc_pause() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn smtc_play() -> bool {
    let Ok(_com) = ComGuard::init() else {
        return false;
    };
    let Ok(mgr_op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() else {
        return false;
    };
    let Ok(mgr) = mgr_op.get() else {
        return false;
    };
    let Ok(session) = mgr.GetCurrentSession() else {
        return false;
    };
    session
        .TryPlayAsync()
        .ok()
        .and_then(|op| op.get().ok())
        .unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
fn smtc_play() -> bool {
    false
}

fn smtc_current_track_fingerprint() -> Option<String> {
    crate::smtc::get_current_track_fingerprint()
}

// ============================================================================
// Built-in & Custom Mixer Presets
// ============================================================================

fn builtin_mixer_presets() -> Vec<MixerPreset> {
    vec![
        MixerPreset {
            id: "focus".to_string(),
            name: "專注工作".to_string(),
            master_volume: 0.80,
            app_volumes: HashMap::from([
                ("spotify".to_string(), 0.60),
                ("system sounds".to_string(), 0.0),
            ]),
        },
        MixerPreset {
            id: "gaming".to_string(),
            name: "遊戲模式".to_string(),
            master_volume: 1.0,
            app_volumes: HashMap::from([
                ("spotify".to_string(), 0.30),
                ("steam".to_string(), 1.0),
                ("discord".to_string(), 0.85),
            ]),
        },
        MixerPreset {
            id: "late-night".to_string(),
            name: "深夜模式".to_string(),
            master_volume: 0.25,
            app_volumes: HashMap::new(),
        },
        MixerPreset {
            id: "default".to_string(),
            name: "還原預設".to_string(),
            master_volume: 0.80,
            app_volumes: HashMap::from([
                ("spotify".to_string(), 1.0),
                ("steam".to_string(), 1.0),
                ("discord".to_string(), 1.0),
                ("system sounds".to_string(), 1.0),
            ]),
        },
    ]
}

fn custom_presets_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(PathBuf::from(appdata).join("Capsule_P").join("mixer_presets.json"))
}

fn load_custom_presets_unlocked() -> Vec<MixerPreset> {
    let Some(path) = custom_presets_path() else {
        return Vec::new();
    };
    let Ok(content) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

fn save_custom_presets_unlocked(presets: &[MixerPreset]) -> Result<(), String> {
    let Some(path) = custom_presets_path() else {
        return Err("APPDATA environment variable is unavailable".to_string());
    };
    let json = serde_json::to_string_pretty(presets)
        .map_err(|e| format!("Failed to serialize mixer presets: {e}"))?;
    atomic_write_string(&path, &json)
}

fn all_mixer_presets() -> Vec<MixerPreset> {
    let _guard = mixer_presets_lock().lock().ok();
    let mut presets = builtin_mixer_presets();
    let custom = load_custom_presets_unlocked();
    for cp in custom {
        if let Some(existing) = presets.iter_mut().find(|p| p.id == cp.id) {
            *existing = cp;
        } else {
            presets.push(cp);
        }
    }
    presets
}

/// Applies master volume and every matching session volume in a single O(N) COM pass.
#[cfg(target_os = "windows")]
fn apply_mixer_preset_sync(preset_id: &str) -> Result<(), String> {
    let presets = all_mixer_presets();
    let preset = presets
        .into_iter()
        .find(|p| p.id == preset_id)
        .ok_or_else(|| format!("Mixer preset not found: {preset_id}"))?;

    let _com = ComGuard::init()?;
    let enumerator = create_device_enumerator()?;
    let device = get_default_render_device(&enumerator)?;

    let ep_vol = get_endpoint_volume(&device)?;
    let clamped_master = preset.master_volume.clamp(0.0, 1.0);
    unsafe {
        ep_vol
            .SetMasterVolumeLevelScalar(clamped_master, std::ptr::null())
            .map_err(|e| format!("SetMasterVolumeLevelScalar failed: {e}"))?;
    }

    let devices = collect_active_render_devices(&enumerator)?;
    let is_default = preset.id == "default";
    let mut pid_cache: HashMap<u32, (String, String)> = HashMap::new();
    let lower_targets: Vec<(String, f32)> = preset
        .app_volumes
        .iter()
        .map(|(k, &v)| (k.to_ascii_lowercase(), v))
        .collect();

    for (dev, is_default_dev) in devices {
        let Ok(manager) = get_session_manager(&dev) else {
            continue;
        };
        unsafe {
            let Ok(session_enum) = manager.GetSessionEnumerator() else {
                continue;
            };
            let Ok(count) = session_enum.GetCount() else {
                continue;
            };

            for i in 0..count {
                let Ok(ctrl) = session_enum.GetSession(i) else {
                    continue;
                };
                if let Ok(state) = ctrl.GetState() {
                    if state == AudioSessionStateExpired {
                        continue;
                    }
                }
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(simple_vol) = ctrl.cast::<ISimpleAudioVolume>() else {
                    continue;
                };

                let is_system_sounds = ctrl2.IsSystemSoundsSession() == S_OK;
                let pid = ctrl2.GetProcessId().unwrap_or(0);
                if !is_default_dev && (is_system_sounds || pid == 0) {
                    continue;
                }
                let name = resolve_session_name_cached(
                    &ctrl,
                    is_system_sounds,
                    pid,
                    Some(&mut pid_cache),
                );
                let lower_name = name.to_ascii_lowercase();

                if let Some((_, target_vol)) = lower_targets
                    .iter()
                    .find(|(kl, _)| lower_name == *kl || lower_name.contains(kl.as_str()))
                {
                    let clamped = target_vol.clamp(0.0, 1.0);
                    let _ = simple_vol.SetMasterVolume(clamped, std::ptr::null());
                    let _ = simple_vol.SetMute(clamped <= 0.001, std::ptr::null());
                } else if is_default {
                    let _ = simple_vol.SetMasterVolume(1.0, std::ptr::null());
                    let _ = simple_vol.SetMute(false, std::ptr::null());
                }
            }
        }
    }

    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn apply_mixer_preset_sync(_preset_id: &str) -> Result<(), String> {
    Ok(())
}

// ============================================================================
// Call Auto-Duck / Auto-Pause Monitor & Audio Session Change Broadcaster
// ============================================================================

#[derive(Default)]
struct DuckRestoreState {
    is_ducked: bool,
    we_paused_media: bool,
    /// Maps session_id -> (orig_vol, ducked_target)
    saved_volumes: HashMap<String, (f32, f32)>,
    /// Sessions manually adjusted by the user while auto-duck is active
    user_overridden: HashSet<String>,
}

static CALL_MONITOR_STARTED: AtomicBool = AtomicBool::new(false);
static DUCK_RESTORE_STATE: OnceLock<Mutex<DuckRestoreState>> = OnceLock::new();
static MIXER_MONITOR_WAKE: OnceLock<(Mutex<()>, Condvar)> = OnceLock::new();

fn duck_restore_store() -> &'static Mutex<DuckRestoreState> {
    DUCK_RESTORE_STATE.get_or_init(|| Mutex::new(DuckRestoreState::default()))
}

fn mixer_monitor_wake() -> &'static (Mutex<()>, Condvar) {
    MIXER_MONITOR_WAKE.get_or_init(|| (Mutex::new(()), Condvar::new()))
}

/// Wakes the background call-duck / session monitor thread when UI visibility
/// or auto-duck settings change.
pub fn notify_mixer_monitor() {
    let (lock, cvar) = mixer_monitor_wake();
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    cvar.notify_all();
}

fn mark_duck_session_user_overridden(session_id: &str) {
    if let Ok(mut state) = duck_restore_store().lock() {
        if state.is_ducked && state.saved_volumes.remove(session_id).is_some() {
            state.user_overridden.insert(session_id.to_string());
        }
    }
}

fn restore_saved_volumes_and_playback(saved: HashMap<String, f32>, resume_media: bool) {
    if resume_media {
        smtc_play();
    }
    let _ = set_multiple_session_volumes_sync(&saved);
}

/// Restores any ducked session volumes or auto-paused playback if the app exits
/// while a call is still active.
pub fn restore_ducked_volumes_on_exit() {
    let (saved, resume_media) = {
        let Ok(mut state) = duck_restore_store().lock() else {
            return;
        };
        if !state.is_ducked {
            return;
        }
        state.is_ducked = false;
        let resume = state.we_paused_media;
        state.we_paused_media = false;
        state.user_overridden.clear();
        let volumes = std::mem::take(&mut state.saved_volumes)
            .into_iter()
            .map(|(id, (orig_vol, _))| (id, orig_vol))
            .collect();
        (volumes, resume)
    };
    restore_saved_volumes_and_playback(saved, resume_media);
}

#[cfg(target_os = "windows")]
fn has_active_call_capture_session_with_enumerator(
    enumerator: &IMMDeviceEnumerator,
    pid_cache: &mut HashMap<u32, (String, String)>,
) -> bool {
    let self_pid = std::process::id();

    for (role, is_comm_role) in [(eCommunications, true), (eConsole, false)] {
        let Ok(device) = (unsafe { enumerator.GetDefaultAudioEndpoint(eCapture, role) }) else {
            continue;
        };
        let Ok(manager) = get_session_manager(&device) else {
            continue;
        };
        let Ok(session_enum) = (unsafe { manager.GetSessionEnumerator() }) else {
            continue;
        };
        let Ok(count) = (unsafe { session_enum.GetCount() }) else {
            continue;
        };

        for i in 0..count {
            let Ok(ctrl) = (unsafe { session_enum.GetSession(i) }) else {
                continue;
            };
            let Ok(state) = (unsafe { ctrl.GetState() }) else {
                continue;
            };
            if state != AudioSessionStateActive {
                continue;
            }
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                continue;
            };
            let pid = unsafe { ctrl2.GetProcessId().unwrap_or(0) };
            if pid == 0 || pid == self_pid {
                continue;
            }

            let (stem_lower, friendly_lower) = if let Some((stem, friendly)) = pid_cache.get(&pid) {
                (stem.to_ascii_lowercase(), friendly.to_ascii_lowercase())
            } else {
                let Some(stem) = process_exe_stem(pid) else {
                    continue;
                };
                let friendly = friendly_process_name(&stem);
                let res = (stem.to_ascii_lowercase(), friendly.to_ascii_lowercase());
                pid_cache.insert(pid, (stem, friendly));
                res
            };

            if is_call_capture_process(is_comm_role, &stem_lower, &friendly_lower) {
                return true;
            }
        }
    }

    false
}

#[cfg(not(target_os = "windows"))]
fn has_active_call_capture_session_with_enumerator(
    _enumerator: &(),
    _pid_cache: &mut HashMap<u32, (String, String)>,
) -> bool {
    false
}

fn is_settings_window_visible(app: &AppHandle) -> bool {
    app.get_webview_window("settings")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

fn is_capsule_window_visible(app: &AppHandle) -> bool {
    app.try_state::<crate::window_mgr::WindowMgrState>()
        .map(|s| s.is_revealed.load(Ordering::Relaxed))
        .unwrap_or(false)
}

fn any_ui_window_visible(app: &AppHandle) -> bool {
    is_capsule_window_visible(app) || is_settings_window_visible(app)
}

pub fn start_call_duck_monitor(app: AppHandle) {
    if CALL_MONITOR_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    std::thread::Builder::new()
        .name("capsule-call-duck".to_string())
        .spawn(move || {
            let _com = ComGuard::init();
            let mut inactive_streak: u32 = 0;
            let mut pid_cache: HashMap<u32, (String, String)> = HashMap::new();
            #[cfg(target_os = "windows")]
            let mut enumerator: Option<IMMDeviceEnumerator> = create_device_enumerator().ok();

            loop {
                let duck_settings_pre = settings_store::get_call_duck_settings(&app);
                let currently_ducked_pre = duck_restore_store()
                    .lock()
                    .map(|g| g.is_ducked)
                    .unwrap_or(false);
                let settings_vis_pre = is_settings_window_visible(&app);
                let capsule_vis_pre = is_capsule_window_visible(&app);

                if !duck_settings_pre.auto_duck_on_call
                    && !currently_ducked_pre
                    && !settings_vis_pre
                    && !capsule_vis_pre
                {
                    let (lock, cvar) = mixer_monitor_wake();
                    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                    while {
                        let ds = settings_store::get_call_duck_settings(&app);
                        let ducked = duck_restore_store()
                            .lock()
                            .map(|g| g.is_ducked)
                            .unwrap_or(false);
                        !ds.auto_duck_on_call && !ducked && !any_ui_window_visible(&app)
                    } {
                        guard = cvar.wait(guard).unwrap_or_else(|e| e.into_inner());
                    }
                    continue;
                }

                // Use 8s poll when only the compact capsule is visible and auto-duck is off;
                // keep 1.5s poll when settings is open, auto-duck is enabled, or currently ducked.
                let poll_ms = if duck_settings_pre.auto_duck_on_call
                    || currently_ducked_pre
                    || settings_vis_pre
                {
                    1500
                } else {
                    8000
                };
                {
                    let (lock, cvar) = mixer_monitor_wake();
                    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                    let _ = cvar.wait_timeout(guard, Duration::from_millis(poll_ms));
                }

                let duck_settings = settings_store::get_call_duck_settings(&app);
                let currently_ducked = duck_restore_store()
                    .lock()
                    .map(|g| g.is_ducked)
                    .unwrap_or(false);
                let ui_visible = any_ui_window_visible(&app);

                #[cfg(target_os = "windows")]
                if enumerator.is_none() {
                    enumerator = create_device_enumerator().ok();
                }

                // Only enumerate all render sessions across every audio device when a UI window
                // is visible or we are actively ducking (to detect new apps / manual overrides).
                let current_sessions = if ui_visible || currently_ducked {
                    #[cfg(target_os = "windows")]
                    let list = match enumerator.as_ref() {
                        Some(en) => match enumerate_render_sessions_with_enumerator(
                            en,
                            Some(&mut pid_cache),
                        ) {
                            Ok(list) => Some(list),
                            Err(_) => {
                                enumerator = None;
                                None
                            }
                        },
                        None => None,
                    };
                    #[cfg(not(target_os = "windows"))]
                    let list = enumerate_render_sessions_sync().ok();
                    list
                } else {
                    None
                };

                if let Some(ref sessions) = current_sessions {
                    emit_sessions_if_changed(&app, sessions);
                }

                if !duck_settings.auto_duck_on_call {
                    if currently_ducked {
                        restore_ducked_volumes_on_exit();
                        let _ = app.emit("audio:call-duck-changed", false);
                        emit_sessions_snapshot(&app);
                    }
                    inactive_streak = 0;
                    continue;
                }

                #[cfg(target_os = "windows")]
                let call_active = match enumerator.as_ref() {
                    Some(en) => has_active_call_capture_session_with_enumerator(en, &mut pid_cache),
                    None => false,
                };
                #[cfg(not(target_os = "windows"))]
                let call_active = has_active_call_capture_session_with_enumerator(&(), &mut pid_cache);

                if call_active {
                    inactive_streak = 0;
                    if !currently_ducked {
                        let mut we_paused = false;
                        let mut saved: HashMap<String, (f32, f32)> = HashMap::new();

                        match duck_settings.auto_duck_action {
                            AutoDuckAction::Pause => {
                                if smtc_is_playing() && smtc_pause() {
                                    we_paused = true;
                                }
                            }
                            AutoDuckAction::Duck => {
                                let factor = duck_settings.auto_duck_level.clamp(0.05, 1.0);
                                let sessions = current_sessions
                                    .or_else(|| enumerate_render_sessions_sync().ok())
                                    .unwrap_or_default();
                                let mut duck_targets = HashMap::new();
                                for s in sessions {
                                    if !s.is_communication && s.pid != 0 && s.volume > 0.01 {
                                        let ducked = (s.volume * factor).clamp(0.0, 1.0);
                                        saved.insert(s.id.clone(), (s.volume, ducked));
                                        duck_targets.insert(s.id, ducked);
                                    }
                                }
                                let _ = set_multiple_session_volumes_sync(&duck_targets);
                            }
                        }

                        if let Ok(mut state) = duck_restore_store().lock() {
                            state.is_ducked = true;
                            state.we_paused_media = we_paused;
                            state.saved_volumes = saved;
                            state.user_overridden.clear();
                        }
                        let _ = app.emit("audio:call-duck-changed", true);
                        emit_sessions_snapshot(&app);
                    } else if matches!(duck_settings.auto_duck_action, AutoDuckAction::Duck) {
                        let factor = duck_settings.auto_duck_level.clamp(0.05, 1.0);
                        let sessions = current_sessions
                            .or_else(|| enumerate_render_sessions_sync().ok())
                            .unwrap_or_default();
                        let mut new_duck_targets = HashMap::new();
                        if let Ok(mut state) = duck_restore_store().lock() {
                            for s in sessions {
                                if let Some(&(_, ducked_target)) = state.saved_volumes.get(&s.id) {
                                    if (s.volume - ducked_target).abs() > 0.02 {
                                        state.saved_volumes.remove(&s.id);
                                        state.user_overridden.insert(s.id);
                                    }
                                } else if !s.is_communication
                                    && s.pid != 0
                                    && s.volume > 0.01
                                    && !state.user_overridden.contains(&s.id)
                                {
                                    let ducked = (s.volume * factor).clamp(0.0, 1.0);
                                    state.saved_volumes.insert(s.id.clone(), (s.volume, ducked));
                                    new_duck_targets.insert(s.id, ducked);
                                }
                            }
                        }
                        if !new_duck_targets.is_empty() {
                            let _ = set_multiple_session_volumes_sync(&new_duck_targets);
                            emit_sessions_snapshot(&app);
                        }
                    }
                } else if currently_ducked {
                    inactive_streak += 1;
                    if inactive_streak >= 2 {
                        restore_ducked_volumes_on_exit();
                        inactive_streak = 0;
                        let _ = app.emit("audio:call-duck-changed", false);
                        emit_sessions_snapshot(&app);
                    }
                }
            }
        })
        .ok();
}

// ============================================================================
// Sleep Timer (with ~5s Smooth Fade-Out & Media Pause)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SleepTimerStatus {
    pub active: bool,
    pub remaining_secs: u64,
    pub after_current_track: bool,
    pub fading_out: bool,
}

static SLEEP_TIMER_GEN: AtomicU64 = AtomicU64::new(0);
static SLEEP_TIMER_STATUS: OnceLock<Mutex<SleepTimerStatus>> = OnceLock::new();
static SLEEP_FADE_ORIG_MASTER: OnceLock<Mutex<Option<f32>>> = OnceLock::new();

fn sleep_timer_store() -> &'static Mutex<SleepTimerStatus> {
    SLEEP_TIMER_STATUS.get_or_init(|| Mutex::new(SleepTimerStatus::default()))
}

fn sleep_fade_orig_store() -> &'static Mutex<Option<f32>> {
    SLEEP_FADE_ORIG_MASTER.get_or_init(|| Mutex::new(None))
}

/// Cancels any active sleep timer and restores master volume if a fade-out was
/// in progress when the application exited.
pub fn restore_sleep_timer_on_exit() {
    SLEEP_TIMER_GEN.fetch_add(1, Ordering::SeqCst);
    let orig = sleep_fade_orig_store()
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    if let Some(level) = orig {
        let _ = set_master_volume_sync(level);
    }
}

fn update_sleep_status(app: &AppHandle, status: SleepTimerStatus) {
    if let Ok(mut guard) = sleep_timer_store().lock() {
        *guard = status.clone();
    }
    let _ = app.emit("sleep-timer-status", status);
}

#[cfg(target_os = "windows")]
fn smooth_fade_out_and_pause(gen: u64) {
    let Ok(_com) = ComGuard::init() else {
        let _ = smtc_pause();
        return;
    };
    let ep_vol = create_device_enumerator()
        .and_then(|en| get_default_render_device(&en))
        .and_then(|dev| get_endpoint_volume(&dev))
        .ok();

    let orig_master = ep_vol
        .as_ref()
        .and_then(|v| unsafe { v.GetMasterVolumeLevelScalar().ok() })
        .map(|l| l.clamp(0.0, 1.0))
        .unwrap_or(0.8);

    if let Ok(mut g) = sleep_fade_orig_store().lock() {
        *g = Some(orig_master);
    }

    let set_vol = |level: f32| {
        if let Some(ref v) = ep_vol {
            unsafe {
                let _ = v.SetMasterVolumeLevelScalar(level.clamp(0.0, 1.0), std::ptr::null());
            }
        }
    };

    let steps = 25u32; // 25 * 200ms = 5.0 seconds
    for step in 1..=steps {
        if SLEEP_TIMER_GEN.load(Ordering::SeqCst) != gen {
            let saved = sleep_fade_orig_store()
                .lock()
                .ok()
                .and_then(|mut g| g.take());
            if let Some(level) = saved {
                set_vol(level);
            }
            return;
        }
        let ratio = 1.0 - (step as f32 / steps as f32);
        set_vol(orig_master * ratio);
        std::thread::sleep(Duration::from_millis(200));
    }

    let paused = smtc_pause();
    let mut confirmed_paused = false;
    for _ in 0..10 {
        if !smtc_is_playing() {
            confirmed_paused = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    let saved = sleep_fade_orig_store()
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    if confirmed_paused && (paused || !smtc_is_playing()) {
        if let Some(level) = saved {
            set_vol(level);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn smooth_fade_out_and_pause(gen: u64) {
    let orig_master = get_master_volume_sync().unwrap_or(0.8);
    if let Ok(mut g) = sleep_fade_orig_store().lock() {
        *g = Some(orig_master);
    }
    let steps = 25u32;
    for step in 1..=steps {
        if SLEEP_TIMER_GEN.load(Ordering::SeqCst) != gen {
            let saved = sleep_fade_orig_store()
                .lock()
                .ok()
                .and_then(|mut g| g.take());
            if let Some(level) = saved {
                let _ = set_master_volume_sync(level);
            }
            return;
        }
        let ratio = 1.0 - (step as f32 / steps as f32);
        let _ = set_master_volume_sync(orig_master * ratio);
        std::thread::sleep(Duration::from_millis(200));
    }
    let paused = smtc_pause();
    let mut confirmed_paused = false;
    for _ in 0..10 {
        if !smtc_is_playing() {
            confirmed_paused = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let saved = sleep_fade_orig_store()
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    if confirmed_paused && (paused || !smtc_is_playing()) {
        if let Some(level) = saved {
            let _ = set_master_volume_sync(level);
        }
    }
}

#[tauri::command]
pub async fn start_sleep_timer(
    app: AppHandle,
    minutes: f64,
    after_current_track: bool,
) -> Result<(), String> {
    if !minutes.is_finite() {
        return Err("Sleep timer duration must be a finite number".to_string());
    }
    if !after_current_track && minutes <= 0.0 {
        return Err("Sleep timer duration must be greater than 0 minutes".to_string());
    }

    let gen = SLEEP_TIMER_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let total_secs = if minutes > 0.0 {
        (minutes * 60.0).clamp(0.0, 86_400.0 * 30.0).round() as u64
    } else {
        0
    };

    update_sleep_status(
        &app,
        SleepTimerStatus {
            active: true,
            remaining_secs: total_secs,
            after_current_track,
            fading_out: false,
        },
    );

    let app_clone = app.clone();
    std::thread::Builder::new()
        .name("capsule-sleep-timer".to_string())
        .spawn(move || {
            if after_current_track {
                let initial_track = smtc_current_track_fingerprint();
                let mut elapsed = 0u64;
                loop {
                    if SLEEP_TIMER_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                    elapsed += 1;

                    let current_track = smtc_current_track_fingerprint();
                    let track_changed = match (&initial_track, &current_track) {
                        (Some(a), Some(b)) => a != b,
                        (Some(_), None) => true,
                        _ => false,
                    };

                    if track_changed || (total_secs > 0 && elapsed >= total_secs) {
                        break;
                    }

                    let rem = total_secs.saturating_sub(elapsed);
                    update_sleep_status(
                        &app_clone,
                        SleepTimerStatus {
                            active: true,
                            remaining_secs: rem,
                            after_current_track: true,
                            fading_out: false,
                        },
                    );
                }
            } else {
                let mut remaining = total_secs;
                while remaining > 5 {
                    if SLEEP_TIMER_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                    remaining = remaining.saturating_sub(1);
                    update_sleep_status(
                        &app_clone,
                        SleepTimerStatus {
                            active: true,
                            remaining_secs: remaining,
                            after_current_track: false,
                            fading_out: false,
                        },
                    );
                }
            }

            if SLEEP_TIMER_GEN.load(Ordering::SeqCst) != gen {
                return;
            }

            update_sleep_status(
                &app_clone,
                SleepTimerStatus {
                    active: true,
                    remaining_secs: 5,
                    after_current_track,
                    fading_out: true,
                },
            );

            smooth_fade_out_and_pause(gen);

            if SLEEP_TIMER_GEN.load(Ordering::SeqCst) == gen {
                update_sleep_status(&app_clone, SleepTimerStatus::default());
            }
        })
        .map_err(|e| format!("Failed to spawn sleep timer thread: {e}"))?;

    Ok(())
}

#[tauri::command]
pub async fn cancel_sleep_timer(app: AppHandle) -> Result<(), String> {
    SLEEP_TIMER_GEN.fetch_add(1, Ordering::SeqCst);
    update_sleep_status(&app, SleepTimerStatus::default());
    Ok(())
}

#[tauri::command]
pub async fn get_sleep_timer_status() -> Result<SleepTimerStatus, String> {
    sleep_timer_store()
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command]
pub async fn get_audio_sessions() -> Result<Vec<AudioSessionItem>, String> {
    tauri::async_runtime::spawn_blocking(enumerate_render_sessions_sync)
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn set_session_volume(
    app: AppHandle,
    session_id: String,
    volume: f32,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        mark_duck_session_user_overridden(&session_id);
        set_session_volume_sync(&session_id, volume)?;
        emit_sessions_snapshot_debounced(app);
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn set_session_mute(
    app: AppHandle,
    session_id: String,
    muted: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        set_session_mute_sync(&session_id, muted)?;
        emit_sessions_snapshot(&app);
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn get_master_volume() -> Result<f32, String> {
    tauri::async_runtime::spawn_blocking(get_master_volume_sync)
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn set_master_volume(volume: f32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_master_volume_sync(volume))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn get_master_mute() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(get_master_mute_sync)
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn set_master_mute(muted: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_master_mute_sync(muted))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn get_audio_devices() -> Result<Vec<AudioDeviceItem>, String> {
    tauri::async_runtime::spawn_blocking(list_output_devices_sync)
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn set_default_audio_device(device_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_default_endpoint_via_policy_config(&device_id))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn get_mixer_presets() -> Result<Vec<MixerPreset>, String> {
    tauri::async_runtime::spawn_blocking(all_mixer_presets)
        .await
        .map_err(|e| format!("Task join error: {e}"))
}

#[tauri::command]
pub async fn save_mixer_preset(preset: MixerPreset) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = mixer_presets_lock()
            .lock()
            .map_err(|e| format!("Mixer presets lock poisoned: {e}"))?;
        let mut custom = load_custom_presets_unlocked();
        if let Some(existing) = custom.iter_mut().find(|p| p.id == preset.id) {
            *existing = preset;
        } else {
            custom.push(preset);
        }
        save_custom_presets_unlocked(&custom)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn apply_mixer_preset(app: AppHandle, preset_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        apply_mixer_preset_sync(&preset_id)?;
        emit_sessions_snapshot(&app);
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn delete_mixer_preset(preset_id: String) -> Result<(), String> {
    let builtin_ids = ["focus", "gaming", "late-night", "default"];
    if builtin_ids.contains(&preset_id.as_str()) {
        return Err("Built-in mixer presets cannot be deleted".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = mixer_presets_lock()
            .lock()
            .map_err(|e| format!("Mixer presets lock poisoned: {e}"))?;
        let mut custom = load_custom_presets_unlocked();
        let before = custom.len();
        custom.retain(|p| p.id != preset_id);
        if custom.len() == before {
            return Err(format!("Custom mixer preset not found: {preset_id}"));
        }
        save_custom_presets_unlocked(&custom)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_friendly_process_names() {
        assert_eq!(friendly_process_name("Spotify"), "Spotify");
        assert_eq!(friendly_process_name("steamwebhelper"), "Steam");
        assert_eq!(friendly_process_name("DiscordPTB"), "Discord");
        assert_eq!(friendly_process_name("ms-teams"), "Microsoft Teams");
        assert_eq!(friendly_process_name("customapp"), "Customapp");
    }

    #[test]
    fn test_communication_detection() {
        assert!(is_communication_process("discord"));
        assert!(is_communication_process("microsoft teams"));
        assert!(is_communication_process("zoom"));
        assert!(!is_communication_process("spotify"));
        assert!(!is_communication_process("steam"));
    }

    #[test]
    fn test_call_capture_process_filters_non_call_tools() {
        assert!(is_call_capture_process(true, "discord", "discord"));
        assert!(is_call_capture_process(false, "ms-teams", "microsoft teams"));
        assert!(is_call_capture_process(true, "chrome", "google chrome"));
        assert!(!is_call_capture_process(false, "chrome", "google chrome"));
        assert!(!is_call_capture_process(true, "obs64", "obs studio"));
        assert!(!is_call_capture_process(true, "nvidiabroadcast", "nvidiabroadcast"));
        assert!(!is_call_capture_process(true, "krisp", "krisp"));
        assert!(!is_call_capture_process(false, "audacity", "audacity"));
    }

    #[test]
    fn test_builtin_mixer_presets() {
        let presets = builtin_mixer_presets();
        assert_eq!(presets.len(), 4);
        assert!(presets.iter().any(|p| p.id == "focus"));
        assert!(presets.iter().any(|p| p.id == "gaming"));
        assert!(presets.iter().any(|p| p.id == "late-night"));
        assert!(presets.iter().any(|p| p.id == "default"));
    }
}
