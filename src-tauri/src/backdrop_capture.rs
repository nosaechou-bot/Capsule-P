use crate::models::{BackdropRefreshRate, ThemeMode};
#[cfg(target_os = "windows")]
use crate::models::DockPosition;
#[cfg(target_os = "windows")]
use crate::settings_store;
#[cfg(target_os = "windows")]
use std::sync::atomic::AtomicU8;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{HWND, POINT, RECT};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
    GetDC, GetDIBits, ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, COLORONCOLOR, DEVMODEW, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
    SRCCOPY,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, IsWindowVisible, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};

#[cfg(target_os = "windows")]
const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP: u32 = 0x0000_0001;
#[cfg(target_os = "windows")]
const ENUM_CURRENT_SETTINGS_MODE: u32 = u32::MAX;

#[cfg(target_os = "windows")]
#[repr(C)]
struct RawDisplayDeviceW {
    cb: u32,
    device_name: [u16; 32],
    device_string: [u16; 128],
    state_flags: u32,
    device_id: [u16; 128],
    device_key: [u16; 128],
}

#[cfg(target_os = "windows")]
impl Default for RawDisplayDeviceW {
    fn default() -> Self {
        Self {
            cb: std::mem::size_of::<Self>() as u32,
            device_name: [0; 32],
            device_string: [0; 128],
            state_flags: 0,
            device_id: [0; 128],
            device_key: [0; 128],
        }
    }
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
extern "system" {
    fn EnumDisplayDevicesW(
        lp_device: *const u16,
        i_dev_num: u32,
        lp_display_device: *mut RawDisplayDeviceW,
        dw_flags: u32,
    ) -> i32;
    fn EnumDisplaySettingsW(
        lpsz_device_name: *const u16,
        i_mode_num: u32,
        lp_dev_mode: *mut DEVMODEW,
    ) -> i32;
}

pub const FLAGS_FULL_FRAME: u32 = 0;
pub const FLAGS_UNCHANGED: u32 = 1;
pub const FLAGS_HIDDEN: u32 = 2;
/// Bit flag indicating the payload bytes are raw BGRA (swizzled on GPU in WebGL shader)
pub const FLAGS_PIXEL_BGRA: u32 = 1 << 8;

const MAX_CAPTURE_WIDTH: i32 = 200;
const SCREENSHOT_FREEZE_DELAY_MS: u64 = 1400;
const DISPLAY_HZ_CACHE_TTL_SECS: u64 = 30;

static CACHED_DISPLAY_MAX_HZ: OnceLock<Mutex<Option<(Instant, u32)>>> = OnceLock::new();

/// Computes the Rust-side minimum capture throttle interval (ms) for the selected refresh mode.
/// Leaves ~2ms scheduling headroom below the nominal frame period so frontend timers / VSync
/// never suffer accidental double-period skips, with a 4ms floor (up to ~240Hz throughput).
pub fn compute_min_capture_interval_ms(rate: BackdropRefreshRate, display_max_hz: u32) -> u64 {
    match rate {
        BackdropRefreshRate::Hz30 => 30,
        BackdropRefreshRate::Hz60 => 14,
        BackdropRefreshRate::Auto => {
            let hz = display_max_hz.clamp(30, 360);
            ((1000 / hz).saturating_sub(2)).max(4) as u64
        }
    }
}

#[cfg(target_os = "windows")]
fn query_display_max_refresh_rate_windows() -> u32 {
    let mut max_hz: u32 = 0;

    for dev_num in 0..32u32 {
        let mut dd = RawDisplayDeviceW::default();
        let ok = unsafe { EnumDisplayDevicesW(std::ptr::null(), dev_num, &mut dd, 0) };
        if ok == 0 {
            break;
        }
        if (dd.state_flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) == 0 {
            continue;
        }
        let mut dm: DEVMODEW = unsafe { std::mem::zeroed() };
        dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        let got = unsafe {
            EnumDisplaySettingsW(dd.device_name.as_ptr(), ENUM_CURRENT_SETTINGS_MODE, &mut dm)
        };
        if got != 0 && (30..=360).contains(&dm.dmDisplayFrequency) {
            max_hz = max_hz.max(dm.dmDisplayFrequency);
        }
    }

    if max_hz == 0 {
        let mut dm: DEVMODEW = unsafe { std::mem::zeroed() };
        dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        let got =
            unsafe { EnumDisplaySettingsW(std::ptr::null(), ENUM_CURRENT_SETTINGS_MODE, &mut dm) };
        if got != 0 && (30..=360).contains(&dm.dmDisplayFrequency) {
            max_hz = dm.dmDisplayFrequency;
        }
    }

    if max_hz == 0 {
        60
    } else {
        max_hz.clamp(30, 360)
    }
}

#[cfg(not(target_os = "windows"))]
fn query_display_max_refresh_rate_windows() -> u32 {
    60
}

fn get_cached_display_max_refresh_rate(force_refresh: bool) -> u32 {
    let cell = CACHED_DISPLAY_MAX_HZ.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cell.lock() {
            if let Some((checked_at, hz)) = *guard {
                if checked_at.elapsed() < Duration::from_secs(DISPLAY_HZ_CACHE_TTL_SECS) {
                    return hz;
                }
            }
        }
    }
    let hz = query_display_max_refresh_rate_windows();
    if let Ok(mut guard) = cell.lock() {
        *guard = Some((Instant::now(), hz));
    }
    hz
}

#[tauri::command]
pub fn get_display_max_refresh_rate() -> u32 {
    get_cached_display_max_refresh_rate(true)
}

/// Persistent GDI memory DC & compatible bitmap reused across frames until
/// the capture target dimensions change, eliminating per-frame kernel GDI allocation churn.
#[cfg(target_os = "windows")]
struct CachedGdiCapture {
    hdc_mem: HDC,
    hbmp: HBITMAP,
    old_obj: HGDIOBJ,
    width: i32,
    height: i32,
}

#[cfg(target_os = "windows")]
// SAFETY: CachedGdiCapture is exclusively owned inside BackdropCaptureState's Mutex
// and never accessed concurrently from multiple threads.
unsafe impl Send for CachedGdiCapture {}

#[cfg(target_os = "windows")]
impl CachedGdiCapture {
    fn create(hdc_screen: HDC, width: i32, height: i32) -> Result<Self, String> {
        unsafe {
            let hdc_mem = CreateCompatibleDC(hdc_screen);
            if hdc_mem.is_invalid() {
                return Err("CreateCompatibleDC failed".to_string());
            }
            let hbmp = CreateCompatibleBitmap(hdc_screen, width, height);
            if hbmp.is_invalid() {
                let _ = DeleteDC(hdc_mem);
                return Err("CreateCompatibleBitmap failed".to_string());
            }
            let old_obj = SelectObject(hdc_mem, HGDIOBJ(hbmp.0));
            Ok(Self {
                hdc_mem,
                hbmp,
                old_obj,
                width,
                height,
            })
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for CachedGdiCapture {
    fn drop(&mut self) {
        unsafe {
            if !self.hdc_mem.is_invalid() {
                if !self.old_obj.is_invalid() {
                    let _ = SelectObject(self.hdc_mem, self.old_obj);
                }
                if !self.hbmp.is_invalid() {
                    let _ = DeleteObject(HGDIOBJ(self.hbmp.0));
                }
                let _ = DeleteDC(self.hdc_mem);
            } else if !self.hbmp.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(self.hbmp.0));
            }
        }
    }
}

#[cfg(target_os = "windows")]
struct ScreenDcGuard(HDC);

#[cfg(target_os = "windows")]
impl Drop for ScreenDcGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = ReleaseDC(None, self.0);
            }
        }
    }
}

pub struct BackdropCache {
    pub last_hash: u64,
    pub has_valid_frame: bool,
    pub last_w: u32,
    pub last_h: u32,
    pub last_src_w: i32,
    pub last_src_h: i32,
    pub last_x: i32,
    pub last_y: i32,
    pub last_luma: f32,
    pub last_capture_at: Option<Instant>,
    pub bgra_scratch: Vec<u8>,
    pub first_visible_at: Option<Instant>,
    pub frozen_for_screenshot: bool,
    #[cfg(target_os = "windows")]
    gdi: Option<CachedGdiCapture>,
}

impl Default for BackdropCache {
    fn default() -> Self {
        Self {
            last_hash: 0,
            has_valid_frame: false,
            last_w: 0,
            last_h: 0,
            last_src_w: 0,
            last_src_h: 0,
            last_x: 0,
            last_y: 0,
            last_luma: 0.22,
            last_capture_at: None,
            bgra_scratch: Vec::new(),
            first_visible_at: None,
            frozen_for_screenshot: false,
            #[cfg(target_os = "windows")]
            gdi: None,
        }
    }
}

impl BackdropCache {
    pub fn geometry_changed(
        &self,
        phys_w: i32,
        phys_h: i32,
        dst_w: u32,
        dst_h: u32,
        left: i32,
        top: i32,
    ) -> bool {
        !self.has_valid_frame
            || self.last_src_w != phys_w
            || self.last_src_h != phys_h
            || self.last_w != dst_w
            || self.last_h != dst_h
            || self.last_x != left
            || self.last_y != top
    }

    pub fn invalidate(&mut self) {
        self.last_hash = 0;
        self.has_valid_frame = false;
        self.last_w = 0;
        self.last_h = 0;
        self.last_src_w = 0;
        self.last_src_h = 0;
        self.last_capture_at = None;
    }

    #[cfg(target_os = "windows")]
    fn release_gdi(&mut self) {
        self.gdi = None;
    }
}

pub struct BackdropCaptureState(pub Arc<Mutex<BackdropCache>>);

impl Default for BackdropCaptureState {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(BackdropCache::default())))
    }
}

/// Invalidates cached backdrop hash/geometry after window moves or `SetWindowPos` resizes
/// so the very next `capture_backdrop_frame` call always emits `FLAGS_FULL_FRAME`.
pub fn invalidate_backdrop_cache(app: &AppHandle) {
    if let Some(state) = app.try_state::<BackdropCaptureState>() {
        if let Ok(mut cache) = state.0.lock() {
            if !cache.frozen_for_screenshot {
                cache.invalidate();
            }
        }
    }
}

pub fn make_header(w: u32, h: u32, luma: f32, flags: u32) -> Vec<u8> {
    let mut header = Vec::with_capacity(16);
    header.extend_from_slice(&w.to_le_bytes());
    header.extend_from_slice(&h.to_le_bytes());
    header.extend_from_slice(&luma.to_le_bytes());
    header.extend_from_slice(&flags.to_le_bytes());
    header
}

pub fn write_header(buf: &mut [u8], w: u32, h: u32, luma: f32, flags: u32) {
    buf[0..4].copy_from_slice(&w.to_le_bytes());
    buf[4..8].copy_from_slice(&h.to_le_bytes());
    buf[8..12].copy_from_slice(&luma.to_le_bytes());
    buf[12..16].copy_from_slice(&flags.to_le_bytes());
}

pub fn compute_bounded_dimensions(src_w: i32, src_h: i32) -> (i32, i32) {
    let src_w = src_w.max(1);
    let src_h = src_h.max(1);
    let scale = if src_w > MAX_CAPTURE_WIDTH {
        (MAX_CAPTURE_WIDTH as f32) / (src_w as f32)
    } else {
        1.0
    };
    let dst_w = ((src_w as f32) * scale).round().max(16.0) as i32;
    let dst_h = ((src_h as f32) * scale).round().max(16.0) as i32;
    (dst_w, dst_h)
}

pub fn compute_stride_hash(bgra: &[u8], x: i32, y: i32, w: i32, h: i32) -> u64 {
    const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
    const FNV_PRIME: u64 = 0x00000100000001b3;

    let mut hash = FNV_OFFSET_BASIS;
    let geom_lo = (x as u32 as u64) | ((y as u32 as u64) << 32);
    let geom_hi = (w as u32 as u64) | ((h as u32 as u64) << 32);
    hash ^= geom_lo;
    hash = hash.wrapping_mul(FNV_PRIME);
    hash ^= geom_hi;
    hash = hash.wrapping_mul(FNV_PRIME);

    let chunks = bgra.chunks_exact(16);
    let rem = chunks.remainder();
    for chunk in chunks {
        let bgr = (chunk[0] as u64) | ((chunk[1] as u64) << 8) | ((chunk[2] as u64) << 16);
        hash ^= bgr;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    if !rem.is_empty() {
        let mut tail = rem[0] as u64;
        if rem.len() >= 3 {
            tail |= ((rem[1] as u64) << 8) | ((rem[2] as u64) << 16);
        }
        hash ^= tail;
        hash = hash.wrapping_mul(FNV_PRIME);
    }

    hash
}

/// Computes a dock-anchored vertical sample band (`y_min..y_max`) covering the primary
/// capsule core (~15..180 logical px from the anchored edge) rather than a percentage of
/// the full window height. This keeps luminance and adaptive ink identical when the window
/// resizes between Playback/HUD (260px), Mixer (444px), and SourceMenuPopover (372px/480px).
pub fn compute_anchored_luma_y_range(
    dst_w: usize,
    dst_h: usize,
    is_bottom_dock: bool,
) -> (usize, usize) {
    if dst_h <= 1 {
        return (0, dst_h);
    }
    let edge_pad = ((dst_w * 4) / 100).max(1).min(dst_h / 6);
    let band_h = ((dst_w * 42) / 100).max(1);
    if is_bottom_dock {
        let y_max = dst_h.saturating_sub(edge_pad).max(1);
        let y_min = y_max
            .saturating_sub(band_h)
            .max(edge_pad)
            .min(y_max.saturating_sub(1));
        (y_min, y_max)
    } else {
        let y_min = edge_pad;
        let max_bound = dst_h.saturating_sub(edge_pad).max(y_min + 1).min(dst_h);
        let y_max = (y_min + band_h).min(max_bound).max(y_min + 1).min(dst_h);
        (y_min, y_max)
    }
}

/// Single-pass dock-anchored capsule-core luminance and near-white highlight clip ratio.
pub fn compute_anchored_luma_and_clip_bgra(
    bgra: &[u8],
    dst_w: usize,
    dst_h: usize,
    is_bottom_dock: bool,
) -> (f32, f32) {
    debug_assert_eq!(bgra.len(), dst_w * dst_h * 4);

    let x_min = (dst_w * 14) / 100;
    let x_max = (dst_w * 86) / 100;
    let (y_min, y_max) = compute_anchored_luma_y_range(dst_w, dst_h, is_bottom_dock);

    let mut luma_sum: u64 = 0;
    let mut luma_count: u64 = 0;
    let mut clipped: u64 = 0;

    let mut y = y_min;
    while y < y_max {
        let row_offset = y * dst_w;
        let mut x = x_min;
        while x < x_max {
            let idx = (row_offset + x) * 4;
            let b = bgra[idx] as u64;
            let g = bgra[idx + 1] as u64;
            let r = bgra[idx + 2] as u64;
            luma_sum += 2126 * r + 7152 * g + 722 * b;
            if b >= 245 && g >= 245 && r >= 245 {
                clipped += 1;
            }
            luma_count += 1;
            x += 2;
        }
        y += 2;
    }

    if luma_count > 0 {
        let luma = ((luma_sum as f64) / (luma_count as f64 * 2_550_000.0)).clamp(0.0, 1.0) as f32;
        let clip_ratio = (clipped as f32) / (luma_count as f32);
        (luma, clip_ratio)
    } else {
        (0.22, 0.0)
    }
}

/// Single-pass central-core luminance and near-white highlight clip ratio (top-anchored default).
pub fn compute_central_luma_and_clip_bgra(bgra: &[u8], dst_w: usize, dst_h: usize) -> (f32, f32) {
    compute_anchored_luma_and_clip_bgra(bgra, dst_w, dst_h, false)
}

/// Computes central-core luminance from raw BGRA pixels using integer accumulation (zero float ops in inner loop).
pub fn compute_central_luma_bgra(bgra: &[u8], dst_w: usize, dst_h: usize) -> f32 {
    compute_central_luma_and_clip_bgra(bgra, dst_w, dst_h).0
}

/// Zero-swizzle fast path: copies raw BGRA directly into `out[16..]` via bulk memcpy
/// and computes central-core luminance using a 2x2 strided sample. WebGL swizzles `.bgr` on GPU.
pub fn pack_bgra_and_compute_luma(bgra: &[u8], dst_w: usize, dst_h: usize, out: &mut [u8]) -> f32 {
    debug_assert_eq!(bgra.len(), dst_w * dst_h * 4);
    debug_assert_eq!(out.len(), 16 + dst_w * dst_h * 4);

    out[16..].copy_from_slice(bgra);
    compute_central_luma_bgra(bgra, dst_w, dst_h)
}

pub fn swizzle_bgra_to_rgba_and_luma(bgra: &[u8], dst_w: usize, dst_h: usize, out: &mut [u8]) -> f32 {
    debug_assert_eq!(bgra.len(), dst_w * dst_h * 4);
    debug_assert_eq!(out.len(), 16 + dst_w * dst_h * 4);

    let x_min = (dst_w * 14) / 100;
    let x_max = (dst_w * 86) / 100;
    let y_min = (dst_h * 10) / 100;
    let y_max = (dst_h * 68) / 100;

    let mut luma_sum = 0.0f32;
    let mut luma_count = 0u32;

    for y in 0..dst_h {
        let in_y = y >= y_min && y < y_max;
        let row_offset = y * dst_w;
        for x in 0..dst_w {
            let idx = (row_offset + x) * 4;
            let b = bgra[idx];
            let g = bgra[idx + 1];
            let r = bgra[idx + 2];

            let out_idx = 16 + idx;
            out[out_idx] = r;
            out[out_idx + 1] = g;
            out[out_idx + 2] = b;
            out[out_idx + 3] = 255;

            if in_y && x >= x_min && x < x_max && (x & 1) == 0 {
                luma_sum += 0.2126 * (r as f32) + 0.7152 * (g as f32) + 0.0722 * (b as f32);
                luma_count += 1;
            }
        }
    }

    if luma_count > 0 {
        (luma_sum / (luma_count as f32 * 255.0)).clamp(0.0, 1.0)
    } else {
        0.22
    }
}

/// Soft Reinhard highlight roll-off for luminance values above the knee so HDR/WCG
/// peak whites do not blow out glass tinting or `avg_luma` to pure 1.0.
pub fn soft_reinhard_luma(luma: f32) -> f32 {
    const KNEE: f32 = 0.78;
    let clamped = luma.clamp(0.0, 1.0);
    if clamped <= KNEE {
        return clamped;
    }
    let excess = clamped - KNEE;
    (KNEE + excess / (1.0 + excess * 2.2)).clamp(0.0, 1.0)
}

/// Builds a 256-entry Reinhard highlight compression LUT leaving 0..=205 linear
/// and softly rolling off clipped highlights (206..=255) to prevent HDR blowout.
fn build_hdr_highlight_lut() -> &'static [u8; 256] {
    static LUT: OnceLock<[u8; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        const KNEE: f32 = 205.0 / 255.0;
        let mut table = [0u8; 256];
        for i in 0..256 {
            let x = (i as f32) / 255.0;
            let y = if x <= KNEE {
                x
            } else {
                let d = x - KNEE;
                KNEE + d / (1.0 + d * 3.0)
            };
            table[i] = (y * 255.0).round().clamp(0.0, 255.0) as u8;
        }
        table
    })
}

/// Computes the fraction of sampled central-core pixels that are clipped near pure white.
pub fn compute_highlight_clip_ratio_bgra(bgra: &[u8], dst_w: usize, dst_h: usize) -> f32 {
    let x_min = (dst_w * 14) / 100;
    let x_max = (dst_w * 86) / 100;
    let y_min = (dst_h * 10) / 100;
    let y_max = (dst_h * 68) / 100;

    let mut clipped: u64 = 0;
    let mut total: u64 = 0;
    let mut y = y_min;
    while y < y_max {
        let row_offset = y * dst_w;
        let mut x = x_min;
        while x < x_max {
            let idx = (row_offset + x) * 4;
            if bgra[idx] >= 245 && bgra[idx + 1] >= 245 && bgra[idx + 2] >= 245 {
                clipped += 1;
            }
            total += 1;
            x += 4;
        }
        y += 4;
    }

    if total > 0 {
        (clipped as f32) / (total as f32)
    } else {
        0.0
    }
}

/// Applies soft Reinhard highlight compression to raw BGRA pixels via LUT.
pub fn apply_hdr_highlight_rolloff_bgra(bgra: &mut [u8]) {
    let lut = build_hdr_highlight_lut();
    for px in bgra.chunks_exact_mut(4) {
        px[0] = lut[px[0] as usize];
        px[1] = lut[px[1] as usize];
        px[2] = lut[px[2] as usize];
    }
}

#[cfg(target_os = "windows")]
static CAPTURE_EXCLUSION_UNSUPPORTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static AFFINITY_APPLIED_HWND: AtomicUsize = AtomicUsize::new(0);
#[cfg(target_os = "windows")]
const AFFINITY_UNKNOWN: u8 = 0;
#[cfg(target_os = "windows")]
const AFFINITY_NONE: u8 = 1;
#[cfg(target_os = "windows")]
const AFFINITY_EXCLUDED: u8 = 2;
#[cfg(target_os = "windows")]
static AFFINITY_STATE: AtomicU8 = AtomicU8::new(AFFINITY_UNKNOWN);

#[cfg(target_os = "windows")]
fn ensure_capture_exclusion(hwnd: HWND) -> Result<(), String> {
    if CAPTURE_EXCLUSION_UNSUPPORTED.load(Ordering::Acquire) {
        return Err("WDA_EXCLUDEFROMCAPTURE is unsupported on this system".to_string());
    }
    let raw = hwnd.0 as usize;
    if raw != 0
        && AFFINITY_STATE.load(Ordering::Acquire) == AFFINITY_EXCLUDED
        && AFFINITY_APPLIED_HWND.load(Ordering::Acquire) == raw
    {
        return Ok(());
    }
    match unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) } {
        Ok(()) => {
            AFFINITY_APPLIED_HWND.store(raw, Ordering::Release);
            AFFINITY_STATE.store(AFFINITY_EXCLUDED, Ordering::Release);
            Ok(())
        }
        Err(e) => {
            CAPTURE_EXCLUSION_UNSUPPORTED.store(true, Ordering::Release);
            Err(format!("SetWindowDisplayAffinity failed: {e}"))
        }
    }
}

#[cfg(target_os = "windows")]
fn should_exclude_from_capture(app: &AppHandle) -> bool {
    let settings = settings_store::get_backdrop_capture_settings(app);
    !settings.allow_screen_capture && settings.theme == ThemeMode::LiquidGlass
}

#[cfg(target_os = "windows")]
fn clear_capture_exclusion(hwnd: HWND) {
    let raw = hwnd.0 as usize;
    if raw != 0
        && AFFINITY_STATE.load(Ordering::Acquire) == AFFINITY_NONE
        && AFFINITY_APPLIED_HWND.load(Ordering::Acquire) == raw
    {
        return;
    }
    unsafe {
        let _ = SetWindowDisplayAffinity(hwnd, WDA_NONE);
    }
    AFFINITY_APPLIED_HWND.store(raw, Ordering::Release);
    AFFINITY_STATE.store(AFFINITY_NONE, Ordering::Release);
}

#[cfg(target_os = "windows")]
pub fn sync_capsule_capture_affinity(app: &AppHandle) {
    let Some(window) = app.get_webview_window("capsule") else {
        return;
    };
    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);

    let frozen = app
        .try_state::<BackdropCaptureState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.frozen_for_screenshot))
        .unwrap_or(false);

    if should_exclude_from_capture(app) && !frozen {
        AFFINITY_STATE.store(AFFINITY_UNKNOWN, Ordering::Release);
        let _ = ensure_capture_exclusion(hwnd);
    } else {
        AFFINITY_STATE.store(AFFINITY_UNKNOWN, Ordering::Release);
        clear_capture_exclusion(hwnd);
        if let Some(state) = app.try_state::<BackdropCaptureState>() {
            if let Ok(mut cache) = state.0.lock() {
                cache.first_visible_at = None;
                cache.frozen_for_screenshot = false;
                cache.invalidate();
                cache.release_gdi();
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn sync_capsule_capture_affinity(_app: &AppHandle) {}

#[cfg(target_os = "windows")]
pub fn init_capsule_capture_affinity(app: &AppHandle) {
    sync_capsule_capture_affinity(app);
}

#[cfg(not(target_os = "windows"))]
pub fn init_capsule_capture_affinity(_app: &AppHandle) {}

#[cfg(target_os = "windows")]
pub fn reapply_capture_affinity_if_active(app: &AppHandle, hwnd: HWND) {
    let frozen = app
        .try_state::<BackdropCaptureState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.frozen_for_screenshot))
        .unwrap_or(false);
    if should_exclude_from_capture(app) && !frozen {
        AFFINITY_STATE.store(AFFINITY_UNKNOWN, Ordering::Release);
        let _ = ensure_capture_exclusion(hwnd);
    } else if !frozen {
        clear_capture_exclusion(hwnd);
    }
}

#[cfg(target_os = "windows")]
static SCREENSHOT_MODE_CACHED: OnceLock<bool> = OnceLock::new();

#[cfg(target_os = "windows")]
fn is_screenshot_mode_enabled() -> bool {
    *SCREENSHOT_MODE_CACHED
        .get_or_init(|| std::env::var("CAPSULE_SCREENSHOT_MODE").ok().as_deref() == Some("1"))
}

#[cfg(target_os = "windows")]
fn capture_backdrop_frame_sync(
    app: &AppHandle,
    cache_arc: &Arc<Mutex<BackdropCache>>,
) -> Result<Vec<u8>, String> {
    let Some(window) = app.get_webview_window("capsule") else {
        return Ok(make_header(0, 0, 0.22, FLAGS_HIDDEN));
    };

    let raw_hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let hwnd = HWND(raw_hwnd.0);

    let mut cache = cache_arc.lock().map_err(|e| e.to_string())?;

    let bc_settings = settings_store::get_backdrop_capture_settings(app);
    if bc_settings.theme != ThemeMode::LiquidGlass {
        cache.first_visible_at = None;
        cache.frozen_for_screenshot = false;
        cache.invalidate();
        cache.release_gdi();
        clear_capture_exclusion(hwnd);
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }

    let use_mag_capture = bc_settings.allow_screen_capture;
    if !use_mag_capture && CAPTURE_EXCLUSION_UNSUPPORTED.load(Ordering::Acquire) {
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }

    if unsafe { !IsWindowVisible(hwnd).as_bool() } {
        cache.first_visible_at = None;
        cache.invalidate();
        cache.release_gdi();
        if cache.frozen_for_screenshot {
            cache.frozen_for_screenshot = false;
            AFFINITY_STATE.store(AFFINITY_UNKNOWN, Ordering::Release);
            let _ = ensure_capture_exclusion(hwnd);
        }
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }

    let screenshot_mode = !use_mag_capture && is_screenshot_mode_enabled();
    if use_mag_capture {
        clear_capture_exclusion(hwnd);
    } else if !screenshot_mode && !cache.has_valid_frame && ensure_capture_exclusion(hwnd).is_err() {
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }
    if screenshot_mode {
        if cache.frozen_for_screenshot {
            return Ok(make_header(
                cache.last_w,
                cache.last_h,
                cache.last_luma,
                FLAGS_UNCHANGED,
            ));
        }
        let started = *cache.first_visible_at.get_or_insert_with(Instant::now);
        if cache.has_valid_frame
            && cache.last_w > 0
            && started.elapsed() >= Duration::from_millis(SCREENSHOT_FREEZE_DELAY_MS)
        {
            cache.frozen_for_screenshot = true;
            AFFINITY_STATE.store(AFFINITY_UNKNOWN, Ordering::Release);
            clear_capture_exclusion(hwnd);
            return Ok(make_header(
                cache.last_w,
                cache.last_h,
                cache.last_luma,
                FLAGS_UNCHANGED,
            ));
        }
    }

    let mut rc = RECT::default();
    unsafe {
        GetClientRect(hwnd, &mut rc).map_err(|e| e.to_string())?;
    }
    let src_w = rc.right - rc.left;
    let src_h = rc.bottom - rc.top;
    if src_w <= 0 || src_h <= 0 {
        cache.invalidate();
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }

    let mut pt = POINT { x: 0, y: 0 };
    unsafe {
        if !ClientToScreen(hwnd, &mut pt).as_bool() {
            return Err("ClientToScreen failed".to_string());
        }
    }

    let (dst_w, dst_h) = compute_bounded_dimensions(src_w, src_h);
    let geometry_changed =
        cache.geometry_changed(src_w, src_h, dst_w as u32, dst_h as u32, pt.x, pt.y);
    if geometry_changed {
        cache.invalidate();
    }

    let min_interval_ms = compute_min_capture_interval_ms(
        bc_settings.backdrop_refresh_rate,
        get_cached_display_max_refresh_rate(false),
    );
    if !geometry_changed
        && cache.has_valid_frame
        && cache
            .last_capture_at
            .map(|t| t.elapsed() < Duration::from_millis(min_interval_ms))
            .unwrap_or(false)
    {
        return Ok(make_header(
            cache.last_w,
            cache.last_h,
            cache.last_luma,
            FLAGS_UNCHANGED,
        ));
    }

    let pixel_byte_len = (dst_w as usize) * (dst_h as usize) * 4;
    let total_byte_len = 16 + pixel_byte_len;
    if cache.bgra_scratch.len() != total_byte_len {
        cache.bgra_scratch.resize(total_byte_len, 0);
    }

    if use_mag_capture {
        cache.release_gdi();
        if crate::mag_capture::capture_desktop_excluding_hwnd(
            hwnd,
            pt.x,
            pt.y,
            src_w,
            src_h,
            dst_w,
            dst_h,
            &mut cache.bgra_scratch[16..],
        )
        .is_err()
        {
            // Never fall back to GDI BitBlt while WDA_NONE is active (would self-capture).
            cache.invalidate();
            return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
        }
    } else {
        let hdc_screen = unsafe { GetDC(None) };
        if hdc_screen.is_invalid() {
            return Err("GetDC(None) failed".to_string());
        }
        let _screen_guard = ScreenDcGuard(hdc_screen);

        let needs_recreate = match &cache.gdi {
            Some(g) => g.width != dst_w || g.height != dst_h,
            None => true,
        };
        if needs_recreate {
            cache.gdi = None;
            cache.gdi = Some(CachedGdiCapture::create(hdc_screen, dst_w, dst_h)?);
        }

        let (hdc_mem, hbmp) = match &cache.gdi {
            Some(g) => (g.hdc_mem, g.hbmp),
            None => return Err("CachedGdiCapture unavailable".to_string()),
        };

        let blit_res: Result<(), String> = if dst_w == src_w && dst_h == src_h {
            unsafe {
                BitBlt(hdc_mem, 0, 0, dst_w, dst_h, hdc_screen, pt.x, pt.y, SRCCOPY)
                    .map_err(|e| format!("BitBlt failed: {e}"))
            }
        } else {
            unsafe {
                let _ = SetStretchBltMode(hdc_mem, COLORONCOLOR);
                let ok = StretchBlt(
                    hdc_mem,
                    0,
                    0,
                    dst_w,
                    dst_h,
                    hdc_screen,
                    pt.x,
                    pt.y,
                    src_w,
                    src_h,
                    SRCCOPY,
                );
                if ok.as_bool() {
                    Ok(())
                } else {
                    Err("StretchBlt failed".to_string())
                }
            }
        };

        if let Err(err) = blit_res {
            cache.release_gdi();
            return Err(err);
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: dst_w,
                biHeight: -dst_h, // Top-down DIB: row 0 is top of client rect
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let scanlines = unsafe {
            GetDIBits(
                hdc_mem,
                hbmp,
                0,
                dst_h as u32,
                Some(cache.bgra_scratch[16..].as_mut_ptr() as *mut std::ffi::c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if scanlines == 0 {
            cache.release_gdi();
            return Err("GetDIBits failed".to_string());
        }
    }

    let hash = compute_stride_hash(&cache.bgra_scratch[16..], pt.x, pt.y, dst_w, dst_h);
    cache.last_capture_at = Some(Instant::now());

    if !geometry_changed
        && cache.has_valid_frame
        && hash == cache.last_hash
        && src_w == cache.last_src_w
        && src_h == cache.last_src_h
        && dst_w as u32 == cache.last_w
        && dst_h as u32 == cache.last_h
        && pt.x == cache.last_x
        && pt.y == cache.last_y
    {
        return Ok(make_header(
            cache.last_w,
            cache.last_h,
            cache.last_luma,
            FLAGS_UNCHANGED,
        ));
    }

    let is_bottom_dock = matches!(
        bc_settings.dock_position,
        DockPosition::BottomLeft | DockPosition::BottomRight
    );
    let (raw_luma, _clip_ratio) = compute_anchored_luma_and_clip_bgra(
        &cache.bgra_scratch[16..],
        dst_w as usize,
        dst_h as usize,
        is_bottom_dock,
    );
    // HDR Reinhard highlight roll-off (knee = 205/255) is performed directly on the GPU
    // inside `LiquidGlassWebGL.tsx`'s fragment shader (`sampleBackdrop`), saving a full
    // CPU pass over 600KB+ pixel buffers every frame.
    let avg_luma = soft_reinhard_luma(raw_luma);
    write_header(
        &mut cache.bgra_scratch[..16],
        dst_w as u32,
        dst_h as u32,
        avg_luma,
        FLAGS_FULL_FRAME | FLAGS_PIXEL_BGRA,
    );
    // Hand ownership directly to IPC response instead of cloning ~140KB per changed frame
    let out = std::mem::take(&mut cache.bgra_scratch);

    cache.last_hash = hash;
    cache.has_valid_frame = true;
    cache.last_w = dst_w as u32;
    cache.last_h = dst_h as u32;
    cache.last_src_w = src_w;
    cache.last_src_h = src_h;
    cache.last_x = pt.x;
    cache.last_y = pt.y;
    cache.last_luma = avg_luma;

    Ok(out)
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn capture_backdrop_frame(
    app: AppHandle,
    state: State<'_, BackdropCaptureState>,
) -> Result<tauri::ipc::Response, String> {
    let cache_arc = Arc::clone(&state.0);
    let payload = tauri::async_runtime::spawn_blocking(move || {
        capture_backdrop_frame_sync(&app, &cache_arc)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(payload))
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn capture_backdrop_frame(
    _app: AppHandle,
    state: State<'_, BackdropCaptureState>,
) -> Result<tauri::ipc::Response, String> {
    let luma = state.0.lock().map(|c| c.last_luma).unwrap_or(0.22);
    Ok(tauri::ipc::Response::new(make_header(
        0,
        0,
        luma,
        FLAGS_HIDDEN,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_encoding_is_16_bytes_little_endian() {
        let header = make_header(324, 90, 0.75, FLAGS_UNCHANGED);
        assert_eq!(header.len(), 16);
        assert_eq!(u32::from_le_bytes(header[0..4].try_into().unwrap()), 324);
        assert_eq!(u32::from_le_bytes(header[4..8].try_into().unwrap()), 90);
        assert!((f32::from_le_bytes(header[8..12].try_into().unwrap()) - 0.75).abs() < 1e-6);
        assert_eq!(
            u32::from_le_bytes(header[12..16].try_into().unwrap()),
            FLAGS_UNCHANGED
        );
    }

    #[test]
    fn bounded_dimensions_cap_at_200_width() {
        assert_eq!(compute_bounded_dimensions(180, 90), (180, 90));
        let (w, h) = compute_bounded_dimensions(776, 692);
        assert_eq!(w, 200);
        assert_eq!(h, 178);
    }

    #[test]
    fn stride_hash_changes_on_position_or_pixel_change() {
        let mut buf = vec![0x42u8; 64];
        let h1 = compute_stride_hash(&buf, 100, 0, 4, 4);
        let h2 = compute_stride_hash(&buf, 100, 0, 4, 4);
        assert_eq!(h1, h2);

        let h_moved = compute_stride_hash(&buf, 101, 0, 4, 4);
        assert_ne!(h1, h_moved);

        buf[17] = 0x99;
        let h_pixel = compute_stride_hash(&buf, 100, 0, 4, 4);
        assert_ne!(h1, h_pixel);
    }

    #[test]
    fn bgra_swizzle_and_central_core_luma() {
        let w = 10usize;
        let h = 10usize;
        let mut bgra = vec![0u8; w * h * 4];
        for y in 1..7 {
            for x in 1..9 {
                let idx = (y * w + x) * 4;
                bgra[idx] = 255;
                bgra[idx + 1] = 255;
                bgra[idx + 2] = 255;
                bgra[idx + 3] = 0;
            }
        }
        bgra[0] = 10;
        bgra[1] = 20;
        bgra[2] = 30;
        bgra[3] = 0;

        let mut out = vec![0u8; 16 + w * h * 4];
        let luma = swizzle_bgra_to_rgba_and_luma(&bgra, w, h, &mut out);

        assert_eq!(&out[16..20], &[30, 20, 10, 255]);
        assert!((luma - 1.0).abs() < 1e-4, "expected ~1.0 luma, got {luma}");

        let mut packed = vec![0u8; 16 + w * h * 4];
        let luma_packed = pack_bgra_and_compute_luma(&bgra, w, h, &mut packed);
        assert_eq!(&packed[16..20], &[10, 20, 30, 0]);
        assert!(
            (luma_packed - 1.0).abs() < 1e-4,
            "expected ~1.0 packed luma, got {luma_packed}"
        );
    }

    #[test]
    fn cache_invalidates_on_physical_resize_or_dock_move() {
        let mut cache = BackdropCache::default();
        let (dst_w, dst_h) = compute_bounded_dimensions(500, 300);
        assert!(cache.geometry_changed(500, 300, dst_w as u32, dst_h as u32, 100, 0));

        cache.last_hash = 0x1234_5678;
        cache.has_valid_frame = true;
        cache.last_src_w = 500;
        cache.last_src_h = 300;
        cache.last_w = dst_w as u32;
        cache.last_h = dst_h as u32;
        cache.last_x = 100;
        cache.last_y = 0;
        cache.last_capture_at = Some(Instant::now());

        assert!(!cache.geometry_changed(500, 300, dst_w as u32, dst_h as u32, 100, 0));

        let (dst_w2, dst_h2) = compute_bounded_dimensions(501, 301);
        assert_eq!((dst_w2, dst_h2), (dst_w, dst_h));
        assert!(cache.geometry_changed(501, 301, dst_w2 as u32, dst_h2 as u32, 100, 0));

        assert!(cache.geometry_changed(500, 300, dst_w as u32, dst_h as u32, 100, 740));

        cache.invalidate();
        assert_eq!(cache.last_hash, 0);
        assert!(!cache.has_valid_frame);
        assert!(cache.last_capture_at.is_none());
        assert!(cache.geometry_changed(500, 300, dst_w as u32, dst_h as u32, 100, 0));
    }

    #[test]
    fn reinhard_highlight_rolloff_preserves_midtones_and_compresses_peaks() {
        assert!((soft_reinhard_luma(0.5) - 0.5).abs() < 1e-6);
        assert!((soft_reinhard_luma(0.78) - 0.78).abs() < 1e-6);
        let compressed = soft_reinhard_luma(1.0);
        assert!(compressed > 0.78 && compressed < 0.96, "got {compressed}");

        let mut px = [120u8, 180, 255, 255];
        apply_hdr_highlight_rolloff_bgra(&mut px);
        assert_eq!(px[0], 120);
        assert_eq!(px[1], 180);
        assert!(px[2] < 255 && px[2] > 205, "got {}", px[2]);
        assert_eq!(px[3], 255);
    }

    #[test]
    fn min_capture_interval_tracks_refresh_mode_and_display_hz() {
        assert_eq!(
            compute_min_capture_interval_ms(BackdropRefreshRate::Hz30, 144),
            30
        );
        assert_eq!(
            compute_min_capture_interval_ms(BackdropRefreshRate::Hz60, 144),
            14
        );
        assert_eq!(
            compute_min_capture_interval_ms(BackdropRefreshRate::Auto, 60),
            14
        );
        assert_eq!(
            compute_min_capture_interval_ms(BackdropRefreshRate::Auto, 120),
            6
        );
        assert_eq!(
            compute_min_capture_interval_ms(BackdropRefreshRate::Auto, 144),
            4
        );
        assert_eq!(
            compute_min_capture_interval_ms(BackdropRefreshRate::Auto, 240),
            4
        );
    }

    #[test]
    fn anchored_luma_is_invariant_across_music_and_mixer_heights() {
        // Simulate a split desktop: dark top 100 rows (rgb 24), bright white below row 100 (rgb 255)
        let w = 200usize;
        let h_music = 134usize; // 388x260
        let h_mixer = 229usize; // 388x444
        let make_split_top = |h: usize| {
            let mut buf = vec![0u8; w * h * 4];
            for y in 0..h {
                let v = if y < 100 { 24u8 } else { 255u8 };
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    buf[i] = v;
                    buf[i + 1] = v;
                    buf[i + 2] = v;
                    buf[i + 3] = 255;
                }
            }
            buf
        };

        let (luma_music_top, clip_music_top) =
            compute_anchored_luma_and_clip_bgra(&make_split_top(h_music), w, h_music, false);
        let (luma_mixer_top, clip_mixer_top) =
            compute_anchored_luma_and_clip_bgra(&make_split_top(h_mixer), w, h_mixer, false);
        assert!((luma_music_top - luma_mixer_top).abs() < 1e-6);
        assert!((clip_music_top - clip_mixer_top).abs() < 1e-6);

        // Bottom-docked mirror: dark bottom 100 rows, bright white above
        let make_split_bottom = |h: usize| {
            let mut buf = vec![0u8; w * h * 4];
            for y in 0..h {
                let from_bottom = h - 1 - y;
                let v = if from_bottom < 100 { 24u8 } else { 255u8 };
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    buf[i] = v;
                    buf[i + 1] = v;
                    buf[i + 2] = v;
                    buf[i + 3] = 255;
                }
            }
            buf
        };

        let (luma_music_bot, clip_music_bot) =
            compute_anchored_luma_and_clip_bgra(&make_split_bottom(h_music), w, h_music, true);
        let (luma_mixer_bot, clip_mixer_bot) =
            compute_anchored_luma_and_clip_bgra(&make_split_bottom(h_mixer), w, h_mixer, true);
        assert!((luma_music_bot - luma_mixer_bot).abs() < 1e-6);
        assert!((clip_music_bot - clip_mixer_bot).abs() < 1e-6);
    }
}
