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
    BITMAPINFOHEADER, BI_RGB, COLORONCOLOR, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, IsWindowVisible, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};

pub const FLAGS_FULL_FRAME: u32 = 0;
pub const FLAGS_UNCHANGED: u32 = 1;
pub const FLAGS_HIDDEN: u32 = 2;
/// Bit flag indicating the payload bytes are raw BGRA (swizzled on GPU in WebGL shader)
pub const FLAGS_PIXEL_BGRA: u32 = 1 << 8;

const MAX_CAPTURE_WIDTH: i32 = 200;
const MIN_CAPTURE_INTERVAL_MS: u64 = 45;
const SCREENSHOT_FREEZE_DELAY_MS: u64 = 1400;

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

/// Single-pass central-core luminance and near-white highlight clip ratio (integer inner loop).
pub fn compute_central_luma_and_clip_bgra(bgra: &[u8], dst_w: usize, dst_h: usize) -> (f32, f32) {
    debug_assert_eq!(bgra.len(), dst_w * dst_h * 4);

    let x_min = (dst_w * 14) / 100;
    let x_max = (dst_w * 86) / 100;
    let y_min = (dst_h * 10) / 100;
    let y_max = (dst_h * 68) / 100;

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
fn ensure_capture_exclusion(hwnd: HWND) -> Result<(), String> {
    if CAPTURE_EXCLUSION_UNSUPPORTED.load(Ordering::Acquire) {
        return Err("WDA_EXCLUDEFROMCAPTURE is unsupported on this system".to_string());
    }
    let raw = hwnd.0 as usize;
    if raw != 0 && AFFINITY_APPLIED_HWND.load(Ordering::Acquire) == raw {
        return Ok(());
    }
    match unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) } {
        Ok(()) => {
            AFFINITY_APPLIED_HWND.store(raw, Ordering::Release);
            Ok(())
        }
        Err(e) => {
            CAPTURE_EXCLUSION_UNSUPPORTED.store(true, Ordering::Release);
            Err(format!("SetWindowDisplayAffinity failed: {e}"))
        }
    }
}

#[cfg(target_os = "windows")]
pub fn init_capsule_capture_affinity(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("capsule") {
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            let _ = ensure_capture_exclusion(hwnd);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn init_capsule_capture_affinity(_app: &AppHandle) {}

#[cfg(target_os = "windows")]
pub fn reapply_capture_affinity_if_active(app: &AppHandle, hwnd: HWND) {
    let frozen = app
        .try_state::<BackdropCaptureState>()
        .and_then(|s| s.0.lock().ok().map(|g| g.frozen_for_screenshot))
        .unwrap_or(false);
    if !frozen {
        AFFINITY_APPLIED_HWND.store(0, Ordering::Release);
        let _ = ensure_capture_exclusion(hwnd);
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

    if CAPTURE_EXCLUSION_UNSUPPORTED.load(Ordering::Acquire) {
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }

    if unsafe { !IsWindowVisible(hwnd).as_bool() } {
        cache.first_visible_at = None;
        cache.invalidate();
        cache.release_gdi();
        if cache.frozen_for_screenshot {
            cache.frozen_for_screenshot = false;
            AFFINITY_APPLIED_HWND.store(0, Ordering::Release);
            let _ = ensure_capture_exclusion(hwnd);
        }
        return Ok(make_header(0, 0, cache.last_luma, FLAGS_HIDDEN));
    }

    let screenshot_mode = is_screenshot_mode_enabled();
    if !screenshot_mode && !cache.has_valid_frame && ensure_capture_exclusion(hwnd).is_err() {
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
            AFFINITY_APPLIED_HWND.store(0, Ordering::Release);
            unsafe {
                let _ = SetWindowDisplayAffinity(hwnd, WDA_NONE);
            }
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

    if !geometry_changed
        && cache.has_valid_frame
        && cache
            .last_capture_at
            .map(|t| t.elapsed() < Duration::from_millis(MIN_CAPTURE_INTERVAL_MS))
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
    if cache.bgra_scratch.len() != pixel_byte_len {
        cache.bgra_scratch.resize(pixel_byte_len, 0);
    }

    {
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
                Some(cache.bgra_scratch.as_mut_ptr() as *mut std::ffi::c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if scanlines == 0 {
            cache.release_gdi();
            return Err("GetDIBits failed".to_string());
        }
    }

    let hash = compute_stride_hash(&cache.bgra_scratch, pt.x, pt.y, dst_w, dst_h);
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

    let (raw_luma, clip_ratio) =
        compute_central_luma_and_clip_bgra(&cache.bgra_scratch, dst_w as usize, dst_h as usize);
    let avg_luma = if raw_luma > 0.78 || clip_ratio > 0.35 {
        apply_hdr_highlight_rolloff_bgra(&mut cache.bgra_scratch);
        soft_reinhard_luma(raw_luma)
    } else {
        raw_luma
    };
    // Avoid zero-initializing 600KB+ before overwriting: allocate capacity and append header + pixels.
    let mut out = Vec::with_capacity(16 + pixel_byte_len);
    let mut header = [0u8; 16];
    write_header(
        &mut header,
        dst_w as u32,
        dst_h as u32,
        avg_luma,
        FLAGS_FULL_FRAME | FLAGS_PIXEL_BGRA,
    );
    out.extend_from_slice(&header);
    out.extend_from_slice(&cache.bgra_scratch);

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
}
