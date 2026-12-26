use crate::models::{AppSettings, ClickThroughKey, DockPosition, VisibilityMode};
use crate::settings_store;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(not(target_os = "windows"))]
use tauri::PhysicalPosition;

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{HWND, POINT, RECT};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, HMONITOR, MONITORINFO,
    MONITOR_DEFAULTTONEAREST,
};

#[cfg(target_os = "windows")]
const MDT_EFFECTIVE_DPI: i32 = 0;

#[cfg(target_os = "windows")]
#[link(name = "shcore")]
extern "system" {
    fn GetDpiForMonitor(
        hmonitor: *mut std::ffi::c_void,
        dpi_type: i32,
        dpi_x: *mut u32,
        dpi_y: *mut u32,
    ) -> i32;
}
#[cfg(target_os = "windows")]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, GetWindowLongW, GetWindowRect, SetForegroundWindow,
    SetWindowLongW, SetWindowPos, ShowWindow, SystemParametersInfoW, GWL_EXSTYLE, HWND_NOTOPMOST,
    HWND_TOPMOST, SM_CXSCREEN, SM_CYSCREEN, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOCOPYBITS,
    SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_RESTORE, SW_SHOWNOACTIVATE,
    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
};

pub struct WindowMgrState {
    pub pop_until: Mutex<Option<Instant>>,
    pub manual_hidden: AtomicBool,
    pub is_revealed: AtomicBool,
    pub click_through_active: AtomicBool,
}

impl Default for WindowMgrState {
    fn default() -> Self {
        Self {
            pop_until: Mutex::new(None),
            manual_hidden: AtomicBool::new(false),
            is_revealed: AtomicBool::new(false),
            click_through_active: AtomicBool::new(false),
        }
    }
}

#[cfg(target_os = "windows")]
fn get_primary_work_area() -> RECT {
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1040,
    };
    unsafe {
        let _ = SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut rect as *mut RECT as *mut std::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
    }
    rect
}

#[cfg(target_os = "windows")]
fn get_primary_monitor_rect() -> RECT {
    let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    RECT {
        left: 0,
        top: 0,
        right: w.max(640),
        bottom: h.max(480),
    }
}

#[cfg(target_os = "windows")]
fn get_monitor_rects_for_hwnd(hwnd: Option<HWND>) -> (RECT, RECT) {
    if let Some(h) = hwnd {
        unsafe {
            let hmon = MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST);
            if !hmon.is_invalid() {
                let mut info = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetMonitorInfoW(hmon, &mut info).as_bool() {
                    return (info.rcWork, info.rcMonitor);
                }
            }
        }
    }
    (get_primary_work_area(), get_primary_monitor_rect())
}

#[cfg(target_os = "windows")]
fn get_monitor_scale_for_hmon(hmon: HMONITOR) -> f64 {
    if hmon.is_invalid() {
        return 1.0;
    }
    let mut dpi_x: u32 = 96;
    let mut dpi_y: u32 = 96;
    let hr = unsafe { GetDpiForMonitor(hmon.0, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) };
    if hr == 0 && dpi_x > 0 {
        (dpi_x as f64 / 96.0).max(0.5)
    } else {
        1.0
    }
}

#[cfg(target_os = "windows")]
fn get_monitor_rects_and_scale_for_point(pt: POINT) -> (RECT, RECT, f64) {
    unsafe {
        let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        let scale = get_monitor_scale_for_hmon(hmon);
        if !hmon.is_invalid() {
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut info).as_bool() {
                return (info.rcWork, info.rcMonitor, scale);
            }
        }
        (get_primary_work_area(), get_primary_monitor_rect(), scale)
    }
}

/// Pure dock geometry calculator using the unified padded transparent window model.
pub fn compute_dock_position_for_rects(
    dock: &DockPosition,
    phys_w: i32,
    phys_h: i32,
    wa_left: i32,
    wa_top: i32,
    wa_right: i32,
    wa_bottom: i32,
) -> (i32, i32) {
    match dock {
        DockPosition::TopLeft => (wa_left, wa_top),
        DockPosition::TopCenter => (
            wa_left + ((wa_right - wa_left - phys_w) / 2).max(0),
            wa_top,
        ),
        DockPosition::TopRight => ((wa_right - phys_w).max(wa_left), wa_top),
        DockPosition::BottomLeft => (wa_left, (wa_bottom - phys_h).max(wa_top)),
        DockPosition::BottomRight => (
            (wa_right - phys_w).max(wa_left),
            (wa_bottom - phys_h).max(wa_top),
        ),
    }
}

#[cfg(target_os = "windows")]
pub fn compute_dock_position_for_hwnd(
    dock: &DockPosition,
    phys_w: i32,
    phys_h: i32,
    hwnd: Option<HWND>,
) -> (i32, i32) {
    let (wa, _mon) = get_monitor_rects_for_hwnd(hwnd);
    compute_dock_position_for_rects(dock, phys_w, phys_h, wa.left, wa.top, wa.right, wa.bottom)
}

#[cfg(not(target_os = "windows"))]
pub fn compute_dock_position_for_hwnd(
    dock: &DockPosition,
    phys_w: i32,
    phys_h: i32,
    _hwnd: Option<()>,
) -> (i32, i32) {
    compute_dock_position_for_rects(dock, phys_w, phys_h, 0, 0, 1920, 1040)
}

/// Applies `WS_EX_NOACTIVATE` to the floating capsule HWND so clicking controls
/// never steals foreground focus or triggers DWM white activation repaint flashes.
#[cfg(target_os = "windows")]
pub fn init_capsule_window_styles(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("capsule") {
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            unsafe {
                let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
                let new_style = ex_style | (WS_EX_NOACTIVATE.0 as i32);
                if new_style != ex_style {
                    SetWindowLongW(hwnd, GWL_EXSTYLE, new_style);
                }
            }
            crate::backdrop_capture::reapply_capture_affinity_if_active(app, hwnd);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn init_capsule_window_styles(_app: &AppHandle) {}

#[cfg(target_os = "windows")]
fn apply_ws_ex_transparent(hwnd: HWND, transparent: bool) {
    unsafe {
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        let new_style = if transparent {
            ex_style | (WS_EX_LAYERED.0 as i32) | (WS_EX_TRANSPARENT.0 as i32)
        } else {
            ex_style & !(WS_EX_TRANSPARENT.0 as i32)
        };
        if new_style != ex_style {
            SetWindowLongW(hwnd, GWL_EXSTYLE, new_style);
        }
    }
}

#[cfg(target_os = "windows")]
fn ensure_topmost_no_activate(hwnd: HWND) {
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

/// Atomically updates window bounds via `SetWindowPos`, skipping the Win32 call
/// (and avoiding unnecessary DWM recomposition) if the window already matches `(x, y, phys_w, phys_h)`.
/// Returns `true` if the window bounds were actually updated.
#[cfg(target_os = "windows")]
fn set_window_bounds_atomic(hwnd: HWND, x: i32, y: i32, phys_w: i32, phys_h: i32) -> bool {
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok()
            && rect.left == x
            && rect.top == y
            && (rect.right - rect.left) == phys_w
            && (rect.bottom - rect.top) == phys_h
        {
            return false;
        }
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            x,
            y,
            phys_w,
            phys_h,
            SWP_NOACTIVATE | SWP_NOCOPYBITS,
        );
        true
    }
}

#[cfg(target_os = "windows")]
fn show_capsule_no_activate(hwnd: HWND) {
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
    ensure_topmost_no_activate(hwnd);
}

#[cfg(target_os = "windows")]
fn hide_capsule_window(hwnd: HWND) {
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
}

#[cfg(target_os = "windows")]
fn is_click_through_key_pressed(key: &ClickThroughKey) -> bool {
    let vk = match key {
        ClickThroughKey::Alt => VK_MENU.0 as i32,
        ClickThroughKey::Ctrl => VK_CONTROL.0 as i32,
        ClickThroughKey::Shift => VK_SHIFT.0 as i32,
        ClickThroughKey::None => return false,
    };
    unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
}

/// Pure hot-zone geometry calculator for edge auto-hide triggers (multi-monitor aware).
/// - Top docks use a 10 logical px top-edge strip within the monitor bounds.
/// - Bottom docks span continuously from `wa_bottom - edge` down to `mon_bottom`
///   so moving from the taskbar up into the capsule never crosses a dead-zone.
pub fn is_cursor_in_hot_zone_for_rects(
    pt_x: i32,
    pt_y: i32,
    dock: &DockPosition,
    scale: f64,
    wa_left: i32,
    wa_top: i32,
    wa_right: i32,
    wa_bottom: i32,
    mon_top: i32,
    mon_bottom: i32,
) -> bool {
    let scale = scale.max(0.5);
    let edge = (10.0 * scale).round() as i32;
    let center_half = (175.0 * scale).round() as i32;
    let corner_span = (220.0 * scale).round() as i32;

    match dock {
        DockPosition::TopLeft => {
            pt_y >= mon_top
                && pt_y <= wa_top + edge
                && pt_x >= wa_left
                && pt_x <= wa_left + corner_span
        }
        DockPosition::TopCenter => {
            let center = wa_left + (wa_right - wa_left) / 2;
            pt_y >= mon_top
                && pt_y <= wa_top + edge
                && pt_x >= center - center_half
                && pt_x <= center + center_half
        }
        DockPosition::TopRight => {
            pt_y >= mon_top
                && pt_y <= wa_top + edge
                && pt_x >= wa_right - corner_span
                && pt_x <= wa_right
        }
        DockPosition::BottomLeft => {
            pt_y >= wa_bottom - edge
                && pt_y <= mon_bottom
                && pt_x >= wa_left
                && pt_x <= wa_left + corner_span
        }
        DockPosition::BottomRight => {
            pt_y >= wa_bottom - edge
                && pt_y <= mon_bottom
                && pt_x >= wa_right - corner_span
                && pt_x <= wa_right
        }
    }
}

#[cfg(target_os = "windows")]
struct CachedMonitor {
    wa: RECT,
    mon: RECT,
    scale: f64,
    checked_at: Instant,
}

#[cfg(target_os = "windows")]
fn point_in_rect(pt: POINT, r: &RECT) -> bool {
    pt.x >= r.left && pt.x < r.right && pt.y >= r.top && pt.y < r.bottom
}

#[cfg(target_os = "windows")]
fn is_cursor_near_dock_edge(pt: POINT, dock: &DockPosition, wa: &RECT, mon: &RECT, scale: f64) -> bool {
    let margin = (120.0 * scale.max(0.5)).round() as i32;
    match dock {
        DockPosition::TopLeft | DockPosition::TopCenter | DockPosition::TopRight => {
            pt.y <= wa.top + margin && pt.y >= mon.top
        }
        DockPosition::BottomLeft | DockPosition::BottomRight => {
            pt.y >= wa.bottom - margin && pt.y <= mon.bottom
        }
    }
}

#[cfg(target_os = "windows")]
fn is_cursor_in_hot_zone_cached(
    pt: POINT,
    dock: &DockPosition,
    cached_mon: &mut Option<CachedMonitor>,
    now: Instant,
) -> (Option<RECT>, f64, bool) {
    let need_refresh = match cached_mon {
        Some(m) => {
            !point_in_rect(pt, &m.mon) || now.duration_since(m.checked_at) >= Duration::from_secs(5)
        }
        None => true,
    };

    if need_refresh {
        let (wa, mon, scale) = get_monitor_rects_and_scale_for_point(pt);
        *cached_mon = Some(CachedMonitor {
            wa,
            mon,
            scale,
            checked_at: now,
        });
    }

    let m = cached_mon.as_ref().unwrap();
    let near_edge = is_cursor_near_dock_edge(pt, dock, &m.wa, &m.mon, m.scale);
    let in_hot = if near_edge
        && is_cursor_in_hot_zone_for_rects(
            pt.x, pt.y, dock, m.scale, m.wa.left, m.wa.top, m.wa.right, m.wa.bottom, m.mon.top,
            m.mon.bottom,
        )
    {
        Some(m.wa)
    } else {
        None
    };
    (in_hot, m.scale, near_edge)
}

#[cfg(target_os = "windows")]
fn is_cursor_in_window(pt: POINT, hwnd: HWND, pad: i32) -> bool {
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok() {
            pt.x >= rect.left - pad
                && pt.x <= rect.right + pad
                && pt.y >= rect.top - pad
                && pt.y <= rect.bottom + pad
        } else {
            false
        }
    }
}

fn emit_visibility_to_capsule(app: &AppHandle, visible: bool) {
    crate::visualizer::set_capsule_visible(visible);
    if visible {
        crate::audio_mixer::notify_mixer_monitor();
    }
    let _ = app.emit_to("capsule", "capsule-visibility-changed", visible);
}

#[cfg(target_os = "windows")]
fn reposition_capsule_to_work_area(
    app: &AppHandle,
    dock_position: DockPosition,
    wa: RECT,
    target_scale: f64,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window("capsule") else {
        return Ok(());
    };
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let current_scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let dest_scale = target_scale.max(0.5);
    let logical_w = (size.width as f64) / current_scale;
    let logical_h = (size.height as f64) / current_scale;
    let phys_w = (logical_w * dest_scale).round().max(1.0) as i32;
    let phys_h = (logical_h * dest_scale).round().max(1.0) as i32;
    let (x, y) = compute_dock_position_for_rects(
        &dock_position,
        phys_w,
        phys_h,
        wa.left,
        wa.top,
        wa.right,
        wa.bottom,
    );
    if let Ok(raw_hwnd) = window.hwnd() {
        if set_window_bounds_atomic(HWND(raw_hwnd.0), x, y, phys_w, phys_h) {
            crate::backdrop_capture::invalidate_backdrop_cache(app);
        }
    }
    Ok(())
}

pub fn reposition_capsule_from_dock(
    app: &AppHandle,
    dock_position: DockPosition,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window("capsule") else {
        return Ok(());
    };
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let phys_w = size.width as i32;
    let phys_h = size.height as i32;

    #[cfg(target_os = "windows")]
    {
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            let (x, y) =
                compute_dock_position_for_hwnd(&dock_position, phys_w, phys_h, Some(hwnd));
            if set_window_bounds_atomic(hwnd, x, y, phys_w, phys_h) {
                crate::backdrop_capture::invalidate_backdrop_cache(app);
            }
            return Ok(());
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let (x, y) = compute_dock_position_for_hwnd(&dock_position, phys_w, phys_h, None);
        window
            .set_position(PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn reposition_capsule_from_settings(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<(), String> {
    reposition_capsule_from_dock(app, settings.dock_position)
}

pub fn trigger_track_change_pop_internal(app: &AppHandle) {
    if !settings_store::is_pop_on_track_change_enabled(app) {
        return;
    }
    if let Some(state) = app.try_state::<WindowMgrState>() {
        if let Ok(mut guard) = state.pop_until.lock() {
            let target = Instant::now() + Duration::from_secs(4);
            *guard = Some(match *guard {
                Some(existing) if existing > target => existing,
                _ => target,
            });
        }
    }
}

pub fn start_window_monitor(app: AppHandle) {
    let initial_settings = settings_store::get_window_monitor_settings(&app);
    let _ = reposition_capsule_from_dock(&app, initial_settings.dock_position);
    crate::visualizer::set_capsule_visible(
        initial_settings.visibility_mode == VisibilityMode::AlwaysVisible,
    );

    if std::env::var("CAPSULE_FORCE_SHOW").ok().as_deref() == Some("1") {
        if let Some(state) = app.try_state::<WindowMgrState>() {
            if let Ok(mut guard) = state.pop_until.lock() {
                *guard = Some(Instant::now() + Duration::from_secs(10));
            }
        }
    }

    #[cfg(target_os = "windows")]
    let _ = std::thread::Builder::new()
        .name("capsule-window-mgr".to_string())
        .spawn(move || {
            let mut leave_started_at: Option<Instant> = None;
            let mut hiding_started_at: Option<Instant> = None;
            let mut cached_window: Option<(tauri::WebviewWindow, HWND)> = None;
            let mut cached_monitor: Option<CachedMonitor> = None;
            let mut cached_monitor_scale: f64 = 1.0;
            let mut cached_near_edge: bool = false;
            let mut last_cursor: Option<POINT> = None;
            let mut last_dock: Option<DockPosition> = None;
            let mut cached_hot_zone_wa: Option<RECT> = None;

            loop {
                let settings = settings_store::get_window_monitor_settings(&app);
                let Some(state) = app.try_state::<WindowMgrState>() else {
                    std::thread::sleep(Duration::from_millis(60));
                    continue;
                };

                if cached_window.is_none() {
                    if let Some(window) = app.get_webview_window("capsule") {
                        if let Ok(raw_hwnd) = window.hwnd() {
                            cached_monitor_scale = window.scale_factor().unwrap_or(1.0);
                            cached_window = Some((window, HWND(raw_hwnd.0)));
                        }
                    }
                }

                let Some((ref _window, hwnd)) = cached_window else {
                    std::thread::sleep(Duration::from_millis(60));
                    continue;
                };

                // 1. Silent Click-Through modifier key polling
                let key_held = is_click_through_key_pressed(&settings.click_through_key);
                let prev_ct = state.click_through_active.load(Ordering::Relaxed);
                if key_held != prev_ct {
                    apply_ws_ex_transparent(hwnd, key_held);
                    crate::backdrop_capture::reapply_capture_affinity_if_active(&app, hwnd);
                    state.click_through_active.store(key_held, Ordering::Relaxed);
                    let _ = app.emit_to("capsule", "window:click-through-changed", key_held);
                }

                // 2. Manual tray hide takes precedence
                if state.manual_hidden.load(Ordering::Relaxed) {
                    leave_started_at = None;
                    hiding_started_at = None;
                    if state.is_revealed.swap(false, Ordering::Relaxed) {
                        hide_capsule_window(hwnd);
                        emit_visibility_to_capsule(&app, false);
                    }
                    let sleep_ms = if settings.click_through_key == ClickThroughKey::None {
                        150
                    } else {
                        80
                    };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                    continue;
                }

                // 3. Always-visible vs Edge Auto-Hide
                if settings.visibility_mode == VisibilityMode::AlwaysVisible {
                    leave_started_at = None;
                    if hiding_started_at.take().is_some() {
                        state.is_revealed.store(true, Ordering::Relaxed);
                        ensure_topmost_no_activate(hwnd);
                        emit_visibility_to_capsule(&app, true);
                    } else if !state.is_revealed.swap(true, Ordering::Relaxed) {
                        let _ = reposition_capsule_from_dock(&app, settings.dock_position);
                        show_capsule_no_activate(hwnd);
                        emit_visibility_to_capsule(&app, true);
                    }
                    let sleep_ms = if settings.click_through_key == ClickThroughKey::None {
                        150
                    } else {
                        80
                    };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                    continue;
                }

                // EdgeAutohide mode
                let mut pt = POINT::default();
                if unsafe { GetCursorPos(&mut pt).is_err() } {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }

                let now = Instant::now();
                let cursor_moved = last_cursor
                    .map(|prev| prev.x != pt.x || prev.y != pt.y)
                    .unwrap_or(true);
                let dock_changed = last_dock != Some(settings.dock_position);

                if cursor_moved {
                    last_cursor = Some(pt);
                }

                let pop_active = state
                    .pop_until
                    .lock()
                    .ok()
                    .and_then(|g| *g)
                    .map(|until| now < until)
                    .unwrap_or(false);

                let currently_revealed = state.is_revealed.load(Ordering::Relaxed);

                if cursor_moved || dock_changed {
                    let (wa, mon_scale, near_edge) = is_cursor_in_hot_zone_cached(
                        pt,
                        &settings.dock_position,
                        &mut cached_monitor,
                        now,
                    );
                    cached_hot_zone_wa = wa;
                    cached_monitor_scale = mon_scale;
                    cached_near_edge = near_edge;
                    last_dock = Some(settings.dock_position);
                }

                let in_hot_zone = cached_hot_zone_wa.is_some();
                let window_pad = (18.0 * cached_monitor_scale.max(0.5)).round() as i32;
                let in_capsule = currently_revealed && is_cursor_in_window(pt, hwnd, window_pad);

                let should_show = pop_active || in_hot_zone || in_capsule;

                if should_show {
                    leave_started_at = None;
                    if hiding_started_at.take().is_some() {
                        state.is_revealed.store(true, Ordering::Relaxed);
                        ensure_topmost_no_activate(hwnd);
                        emit_visibility_to_capsule(&app, true);
                    } else if !currently_revealed {
                        if let Some(wa) = cached_hot_zone_wa {
                            let _ = reposition_capsule_to_work_area(
                                &app,
                                settings.dock_position,
                                wa,
                                cached_monitor_scale,
                            );
                        } else {
                            let _ = reposition_capsule_from_dock(&app, settings.dock_position);
                        }
                        show_capsule_no_activate(hwnd);
                        state.is_revealed.store(true, Ordering::Relaxed);
                        emit_visibility_to_capsule(&app, true);
                    }
                } else if currently_revealed {
                    if let Some(hiding_since) = hiding_started_at {
                        // Allow 390ms for the viscous meniscus coalesce + suck-in animation to finish cleanly
                        if hiding_since.elapsed() >= Duration::from_millis(390) {
                            hide_capsule_window(hwnd);
                            state.is_revealed.store(false, Ordering::Relaxed);
                            crate::visualizer::set_capsule_visible(false);
                            hiding_started_at = None;
                            leave_started_at = None;
                        }
                    } else {
                        let started = leave_started_at.get_or_insert(now);
                        if now.duration_since(*started) >= Duration::from_millis(420) {
                            let _ = app.emit_to("capsule", "capsule-visibility-changed", false);
                            hiding_started_at = Some(now);
                            leave_started_at = None;
                        }
                    }
                }

                let sleep_ms = if currently_revealed
                    || should_show
                    || hiding_started_at.is_some()
                    || leave_started_at.is_some()
                {
                    35
                } else if cached_near_edge {
                    40
                } else {
                    110
                };

                std::thread::sleep(Duration::from_millis(sleep_ms));
            }
        });
}

#[tauri::command]
pub fn get_capsule_visibility(app: AppHandle) -> Result<bool, String> {
    if let Some(state) = app.try_state::<WindowMgrState>() {
        return Ok(state.is_revealed.load(Ordering::Relaxed));
    }
    Ok(true)
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        #[cfg(target_os = "windows")]
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            unsafe {
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                let _ = SetForegroundWindow(hwnd);
                let _ = SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
            }
        }
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn close_settings_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn set_capsule_click_through(app: AppHandle, ignore: bool) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("capsule") {
        #[cfg(target_os = "windows")]
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            apply_ws_ex_transparent(hwnd, ignore);
            crate::backdrop_capture::reapply_capture_affinity_if_active(&app, hwnd);
        }
        let _ = window.set_ignore_cursor_events(ignore);
        if let Some(state) = app.try_state::<WindowMgrState>() {
            state.click_through_active.store(ignore, Ordering::Relaxed);
        }
        let _ = app.emit_to("capsule", "window:click-through-changed", ignore);
    }
    Ok(())
}

#[tauri::command]
pub async fn snap_capsule_to_dock(app: AppHandle, dock: DockPosition) -> Result<(), String> {
    reposition_capsule_from_dock(&app, dock)
}

#[tauri::command]
pub async fn resize_capsule(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("capsule") {
        let scale = window.scale_factor().unwrap_or(1.0);
        let phys_w = (width * scale).round().max(1.0) as i32;
        let phys_h = (height * scale).round().max(1.0) as i32;
        let dock_position = settings_store::get_dock_position(&app);

        #[cfg(target_os = "windows")]
        {
            if let Ok(raw_hwnd) = window.hwnd() {
                let hwnd = HWND(raw_hwnd.0);
                let (x, y) = compute_dock_position_for_hwnd(
                    &dock_position,
                    phys_w,
                    phys_h,
                    Some(hwnd),
                );
                // Single atomic SetWindowPos updates size and position together without a 1-frame jump.
                if set_window_bounds_atomic(hwnd, x, y, phys_w, phys_h) {
                    crate::backdrop_capture::invalidate_backdrop_cache(&app);
                }
                return Ok(());
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let (x, y) = compute_dock_position_for_hwnd(&dock_position, phys_w, phys_h, None);
            window
                .set_size(tauri::LogicalSize::new(width, height))
                .map_err(|e| e.to_string())?;
            window
                .set_position(PhysicalPosition::new(x, y))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn toggle_capsule_visibility(app: AppHandle) -> Result<bool, String> {
    let Some(state) = app.try_state::<WindowMgrState>() else {
        return Ok(true);
    };
    let now_hidden = !state.manual_hidden.load(Ordering::Relaxed);
    state.manual_hidden.store(now_hidden, Ordering::Relaxed);

    if let Some(window) = app.get_webview_window("capsule") {
        if now_hidden {
            #[cfg(target_os = "windows")]
            if let Ok(raw_hwnd) = window.hwnd() {
                hide_capsule_window(HWND(raw_hwnd.0));
            }
            #[cfg(not(target_os = "windows"))]
            let _ = window.hide();
            state.is_revealed.store(false, Ordering::Relaxed);
            emit_visibility_to_capsule(&app, false);
        } else {
            let dock_position = settings_store::get_dock_position(&app);
            let _ = reposition_capsule_from_dock(&app, dock_position);
            if let Ok(mut guard) = state.pop_until.lock() {
                *guard = Some(Instant::now() + Duration::from_secs(4));
            }
            #[cfg(target_os = "windows")]
            if let Ok(raw_hwnd) = window.hwnd() {
                show_capsule_no_activate(HWND(raw_hwnd.0));
            }
            #[cfg(not(target_os = "windows"))]
            let _ = window.show();
            state.is_revealed.store(true, Ordering::Relaxed);
            emit_visibility_to_capsule(&app, true);
        }
    }
    Ok(!now_hidden)
}

#[tauri::command]
pub async fn trigger_track_change_pop(app: AppHandle) -> Result<(), String> {
    trigger_track_change_pop_internal(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_window_state_starts_hidden() {
        let state = WindowMgrState::default();
        assert!(!state.is_revealed.load(Ordering::Relaxed));
        assert!(!state.manual_hidden.load(Ordering::Relaxed));
    }

    #[test]
    fn dock_positions_use_padded_window_anchor_flush_to_work_area() {
        let (x, y) = compute_dock_position_for_rects(&DockPosition::TopCenter, 324, 90, 0, 0, 1920, 1040);
        assert_eq!((x, y), (798, 0));

        let (x_tl, y_tl) =
            compute_dock_position_for_rects(&DockPosition::TopLeft, 324, 90, 0, 0, 1920, 1040);
        assert_eq!((x_tl, y_tl), (0, 0));

        let (x_br, y_br) =
            compute_dock_position_for_rects(&DockPosition::BottomRight, 324, 90, 0, 0, 1920, 1040);
        assert_eq!((x_br, y_br), (1596, 950));
    }

    #[test]
    fn dock_positions_support_secondary_monitors_with_offsets() {
        // Monitor positioned to the left of primary (-1920..0, 0..1040)
        let (x_tc, y_tc) =
            compute_dock_position_for_rects(&DockPosition::TopCenter, 324, 90, -1920, 0, 0, 1040);
        assert_eq!((x_tc, y_tc), (-1122, 0));

        // Monitor positioned to the right (1920..4480, 0..1400)
        let (x_br, y_br) = compute_dock_position_for_rects(
            &DockPosition::BottomRight,
            324,
            90,
            1920,
            0,
            4480,
            1400,
        );
        assert_eq!((x_br, y_br), (4156, 1310));
    }

    #[test]
    fn bottom_dock_hot_zone_bridges_taskbar_without_dead_zone() {
        for y in [1030, 1040, 1060, 1079, 1080] {
            assert!(
                is_cursor_in_hot_zone_for_rects(
                    80,
                    y,
                    &DockPosition::BottomLeft,
                    1.0,
                    0,
                    0,
                    1920,
                    1040,
                    0,
                    1080,
                ),
                "BottomLeft hot-zone should include y={y}"
            );
            assert!(
                is_cursor_in_hot_zone_for_rects(
                    1850,
                    y,
                    &DockPosition::BottomRight,
                    1.0,
                    0,
                    0,
                    1920,
                    1040,
                    0,
                    1080,
                ),
                "BottomRight hot-zone should include y={y}"
            );
        }

        assert!(!is_cursor_in_hot_zone_for_rects(
            80,
            1029,
            &DockPosition::BottomLeft,
            1.0,
            0,
            0,
            1920,
            1040,
            0,
            1080,
        ));
    }

    #[test]
    fn top_dock_hot_zone_uses_10px_scaled_edge() {
        assert!(is_cursor_in_hot_zone_for_rects(
            960,
            10,
            &DockPosition::TopCenter,
            1.0,
            0,
            0,
            1920,
            1040,
            0,
            1080,
        ));
        assert!(!is_cursor_in_hot_zone_for_rects(
            960,
            11,
            &DockPosition::TopCenter,
            1.0,
            0,
            0,
            1920,
            1040,
            0,
            1080,
        ));

        // 150% DPI -> 15px edge
        assert!(is_cursor_in_hot_zone_for_rects(
            100,
            15,
            &DockPosition::TopLeft,
            1.5,
            0,
            0,
            1920,
            1040,
            0,
            1080,
        ));
        assert!(!is_cursor_in_hot_zone_for_rects(
            100,
            16,
            &DockPosition::TopLeft,
            1.5,
            0,
            0,
            1920,
            1040,
            0,
            1080,
        ));
    }
}
