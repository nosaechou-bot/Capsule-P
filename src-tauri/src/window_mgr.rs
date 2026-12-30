use crate::models::{AppSettings, ClickThroughKey, DockPosition, VisibilityMode};
use crate::settings_store;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(not(target_os = "windows"))]
use tauri::PhysicalPosition;

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{HWND, POINT, RECT};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, HMONITOR, MONITORINFO,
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
#[link(name = "shell32")]
extern "system" {
    fn SHQueryUserNotificationState(pquns: *mut i32) -> i32;
}

#[cfg(target_os = "windows")]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_LBUTTON, VK_MENU, VK_SHIFT,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetClipCursor, GetCursorInfo, GetCursorPos, GetForegroundWindow,
    GetSystemMetrics, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsIconic,
    IsWindowVisible, IsZoomed, SetForegroundWindow, SetWindowLongW, SetWindowPos, ShowWindow,
    SystemParametersInfoW, CURSORINFO, GWL_EXSTYLE, GWL_STYLE, HWND_NOTOPMOST, HWND_TOPMOST,
    SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, SW_RESTORE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    WS_CAPTION, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
};

/// Visible interactive UI rectangle in window-client CSS logical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub struct WindowMgrState {
    pub pop_until: Mutex<Option<Instant>>,
    pub manual_hidden: AtomicBool,
    pub is_revealed: AtomicBool,
    /// User/game/modifier click-through state emitted to the frontend.
    pub click_through_active: AtomicBool,
    /// Actual Win32 `WS_EX_TRANSPARENT` + WebView2 ignore-cursor state, which also
    /// passes clicks through transparent empty air outside visible UI `hit_rects`.
    pub os_click_through_active: AtomicBool,
    pub game_click_through_active: AtomicBool,
    pub manual_click_through: AtomicBool,
    pub hit_rects: Mutex<Vec<LogicalRect>>,
    pub hit_rects_initialized: AtomicBool,
    pub ole_drag_active: AtomicBool,
    pub shelf_drag_out_passthrough: AtomicBool,
}

impl Default for WindowMgrState {
    fn default() -> Self {
        Self {
            pop_until: Mutex::new(None),
            manual_hidden: AtomicBool::new(false),
            is_revealed: AtomicBool::new(false),
            click_through_active: AtomicBool::new(false),
            os_click_through_active: AtomicBool::new(false),
            game_click_through_active: AtomicBool::new(false),
            manual_click_through: AtomicBool::new(false),
            hit_rects: Mutex::new(Vec::new()),
            hit_rects_initialized: AtomicBool::new(false),
            ole_drag_active: AtomicBool::new(false),
            shelf_drag_out_passthrough: AtomicBool::new(false),
        }
    }
}

pub fn set_ole_drag_active(app: &AppHandle, active: bool) {
    if let Some(state) = app.try_state::<WindowMgrState>() {
        state.ole_drag_active.store(active, Ordering::Relaxed);
    }
}

/// Immediately toggles OS-level click-through (`WS_EX_TRANSPARENT`) while an outgoing
/// Drop Shelf native `DoDragDrop` is running so the transparent capsule window never
/// blocks external drop targets or inputs underneath. When `active` becomes `false`,
/// synchronously re-evaluates `GetCursorPos` against `hit_rects` and restores
/// `WS_EX_TRANSPARENT` immediately instead of waiting up to 120ms for the monitor thread.
pub fn set_shelf_drag_out_passthrough(app: &AppHandle, active: bool) {
    if let Some(state) = app.try_state::<WindowMgrState>() {
        state
            .shelf_drag_out_passthrough
            .store(active, Ordering::SeqCst);
        #[cfg(target_os = "windows")]
        if let Some(window) = app.get_webview_window("capsule") {
            if let Ok(raw_hwnd) = window.hwnd() {
                let hwnd = HWND(raw_hwnd.0);
                let want_os_ct = if active {
                    true
                } else {
                    let currently_revealed = state.is_revealed.load(Ordering::Relaxed);
                    let os_visible =
                        unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
                    let revealed_and_visible = currently_revealed && os_visible;
                    let user_or_game_ct = state.click_through_active.load(Ordering::Relaxed)
                        || state.manual_click_through.load(Ordering::Relaxed)
                        || state.game_click_through_active.load(Ordering::Relaxed)
                        || state.manual_hidden.load(Ordering::Relaxed);
                    let mut pt = POINT::default();
                    let cursor_ok = unsafe { GetCursorPos(&mut pt).is_ok() };
                    let win_scale = window.scale_factor().unwrap_or(1.0).max(0.5);
                    let win_origin = if revealed_and_visible && cursor_ok {
                        get_window_client_origin(hwnd)
                    } else {
                        None
                    };
                    let win_rect = if revealed_and_visible && cursor_ok {
                        get_window_rect_win32(hwnd)
                    } else {
                        None
                    };
                    let cursor_in_hwnd =
                        revealed_and_visible && cursor_ok && point_in_rect_padded(pt, win_rect, 12);
                    let hit_rects_ready = state.hit_rects_initialized.load(Ordering::Relaxed);
                    let cursor_on_visible_ui = if revealed_and_visible && cursor_ok {
                        state
                            .hit_rects
                            .lock()
                            .map(|guard| {
                                is_cursor_in_hit_rects_or_fallback(
                                    pt.x,
                                    pt.y,
                                    win_origin,
                                    win_scale,
                                    hit_rects_ready,
                                    &guard,
                                    compute_interactive_hit_pad(false),
                                    cursor_in_hwnd,
                                )
                            })
                            .unwrap_or(cursor_in_hwnd)
                    } else {
                        false
                    };
                    compute_effective_os_click_through(
                        user_or_game_ct,
                        revealed_and_visible,
                        false,
                        cursor_on_visible_ui,
                        false,
                    )
                };
                set_capsule_click_through_win32(app, hwnd, want_os_ct);
                state
                    .os_click_through_active
                    .store(want_os_ct, Ordering::Relaxed);
            }
        }
    }
}

/// Overlay protection flags computed from foreground fullscreen / cursor-lock signals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GameInputState {
    /// Enforce OS-level click-through (`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE`
    /// + WebView2 cursor ignore) so the capsule stays visible over games without ever causing
    /// `WM_SETCURSOR` cursor breakout or stealing mouse clicks.
    pub auto_click_through: bool,
    /// Ignore accidental EdgeAutohide edge hot-zone flicks while an FPS/game actively hides
    /// or confines the cursor (track-change popups and AlwaysVisible remain unaffected).
    pub block_edge_hot_zone: bool,
}

/// Tracks whether the OS cursor is genuinely hidden by an active game/app rather than
/// transiently hidden by Windows' "Hide pointer while typing" (`SPI_SETMOUSEVANISH`).
#[derive(Debug, Default)]
pub struct CursorHiddenTracker {
    latched: bool,
}

impl CursorHiddenTracker {
    pub fn update(
        &mut self,
        cursor_hidden: bool,
        cursor_moved: bool,
        foreground_fullscreen: bool,
    ) -> bool {
        if !cursor_hidden {
            self.latched = false;
        } else if cursor_moved || foreground_fullscreen {
            self.latched = true;
        }
        self.latched
    }
}

pub fn is_shell_window_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    )
}

/// Pure classifier for borderless-fullscreen foreground windows.
/// Excludes Windows desktop/taskbar shells and standard captioned maximized desktop apps
/// (even when the Windows taskbar is set to auto-hide).
pub fn is_borderless_fullscreen_candidate(
    win_rect: (i32, i32, i32, i32),
    mon_rect: (i32, i32, i32, i32),
    _work_rect: (i32, i32, i32, i32),
    has_caption: bool,
    is_zoomed: bool,
    class_name: &str,
) -> bool {
    if is_shell_window_class(class_name) {
        return false;
    }
    let (wl, wt, wr, wb) = win_rect;
    let (ml, mt, mr, mb) = mon_rect;
    if mr <= ml || mb <= mt {
        return false;
    }
    let covers_monitor = wl <= ml + 2 && wt <= mt + 2 && wr >= mr - 2 && wb >= mb - 2;
    if !covers_monitor {
        return false;
    }
    if has_caption && is_zoomed {
        return false;
    }
    true
}

/// Pure classifier for `GetClipCursor` confinement strictly smaller than the virtual desktop.
pub fn is_cursor_confined_to_subregion(
    clip_rect: (i32, i32, i32, i32),
    virtual_screen: (i32, i32, i32, i32),
) -> bool {
    let (cl, ct, cr, cb) = clip_rect;
    let (vl, vt, vr, vb) = virtual_screen;
    if vr <= vl || vb <= vt || cr < cl || cb < ct {
        return false;
    }
    cl > vl + 2 || ct > vt + 2 || cr < vr - 2 || cb < vb - 2
}

/// Pure policy combining all game/fullscreen detection signals into overlay behavior.
/// Only genuinely locked/hidden cursors or exclusive D3D fullscreen suppress EdgeAutohide
/// hot-zone reveals; `QUNS_BUSY` (Focus Assist / fullscreen browser video) and visible-cursor
/// single-monitor confinement on multi-monitor desktops never block summoning the capsule.
pub fn evaluate_game_input_state(
    game_auto_click_through_enabled: bool,
    quns_d3d_exclusive: bool,
    quns_busy_fullscreen: bool,
    borderless_fullscreen: bool,
    cursor_tightly_clipped: bool,
    cursor_monitor_clipped: bool,
    cursor_hidden_active: bool,
) -> GameInputState {
    if !game_auto_click_through_enabled {
        return GameInputState::default();
    }
    let block_edge_hot_zone =
        quns_d3d_exclusive || cursor_tightly_clipped || cursor_hidden_active;
    let auto_click_through = block_edge_hot_zone
        || quns_busy_fullscreen
        || borderless_fullscreen
        || cursor_monitor_clipped;
    GameInputState {
        auto_click_through,
        block_edge_hot_zone,
    }
}

/// Checks whether screen-space cursor `(pt_x, pt_y)` lies inside any frontend-reported
/// visible UI rect (converted from window-client logical coordinates via `scale`),
/// expanded by `pad_logical` CSS pixels on each side.
pub fn is_point_in_hit_rects_screen(
    pt_x: i32,
    pt_y: i32,
    win_origin_x: i32,
    win_origin_y: i32,
    scale: f64,
    rects: &[LogicalRect],
    pad_logical: f64,
) -> bool {
    if rects.is_empty() {
        return false;
    }
    let scale = scale.max(0.5);
    let pad = pad_logical.max(0.0);
    for r in rects {
        if !r.x.is_finite()
            || !r.y.is_finite()
            || !r.width.is_finite()
            || !r.height.is_finite()
            || r.width <= 0.0
            || r.height <= 0.0
        {
            continue;
        }
        let left = win_origin_x + ((r.x - pad) * scale).floor() as i32;
        let top = win_origin_y + ((r.y - pad) * scale).floor() as i32;
        let right = win_origin_x + ((r.x + r.width + pad) * scale).ceil() as i32;
        let bottom = win_origin_y + ((r.y + r.height + pad) * scale).ceil() as i32;
        if pt_x >= left && pt_x <= right && pt_y >= top && pt_y <= bottom {
            return true;
        }
    }
    false
}

/// Hysteresis padding (in CSS logical px) for OS-level `WS_EX_TRANSPARENT` hit-testing.
/// Entering visible UI uses a tighter 6px border; once interactive, leaving relaxes to 18px
/// so minor pointer drift or spring morphs near the capsule edge never flap `WS_EX_TRANSPARENT`
/// and trigger synthetic WebView2 `mouseleave` oscillations.
pub fn compute_interactive_hit_pad(was_interactive: bool) -> f64 {
    if was_interactive {
        18.0
    } else {
        6.0
    }
}

/// Expands the interactive hit-test border while an external OLE drag approaches the capsule
/// with Drop Shelf enabled so `WS_EX_TRANSPARENT` clears before the pointer crosses the edge.
pub fn compute_interactive_hit_pad_for_drag(
    was_interactive: bool,
    external_drag_for_shelf: bool,
) -> f64 {
    if external_drag_for_shelf {
        26.0
    } else {
        compute_interactive_hit_pad(was_interactive)
    }
}

/// Evaluates whether the cursor is over visible UI hit rects, falling back to the
/// window bounding box if `hit_rects` has not been initialized yet or is transiently empty.
pub fn is_cursor_in_hit_rects_or_fallback(
    pt_x: i32,
    pt_y: i32,
    win_origin: Option<(i32, i32)>,
    scale: f64,
    hit_rects_ready: bool,
    rects: &[LogicalRect],
    pad_logical: f64,
    fallback_in_window: bool,
) -> bool {
    if hit_rects_ready && !rects.is_empty() {
        win_origin
            .map(|(ox, oy)| {
                is_point_in_hit_rects_screen(pt_x, pt_y, ox, oy, scale, rects, pad_logical)
            })
            .unwrap_or(false)
    } else {
        fallback_in_window
    }
}

/// Computes the actual OS-level `WS_EX_TRANSPARENT` state.
/// Transparent empty space outside visible UI `hit_rects`, as well as retracting or hidden
/// states, always passes clicks through to underlying desktop windows.
pub fn compute_effective_os_click_through(
    user_or_game_ct: bool,
    is_revealed_and_visible: bool,
    is_hiding: bool,
    cursor_on_visible_ui: bool,
    dragging_from_capsule: bool,
) -> bool {
    if user_or_game_ct || !is_revealed_and_visible || is_hiding {
        return true;
    }
    !(cursor_on_visible_ui || dragging_from_capsule)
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

/// Applies `WS_EX_NOACTIVATE | WS_EX_LAYERED` once to the floating capsule HWND so
/// clicking controls never steals focus and subsequent `WS_EX_TRANSPARENT` toggles
/// never mutate `WS_EX_LAYERED` or flicker DWM capture exclusion.
#[cfg(target_os = "windows")]
pub fn init_capsule_window_styles(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("capsule") {
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            let start_transparent = settings_store::get_window_monitor_settings(app).visibility_mode
                == VisibilityMode::EdgeAutohide;
            // Pure Win32 GWL_EXSTYLE update (never call `window.set_ignore_cursor_events` on Windows:
            // `tao`'s `WindowFlags::apply_diff` calls `ShowWindow(SW_HIDE)` whenever `WindowFlags::VISIBLE`
            // is false—which it always is for our `visible: false` + `SWP_SHOWWINDOW` capsule—and wipes
            // `WS_EX_NOACTIVATE` / `WS_EX_LAYERED`).
            apply_ws_ex_transparent(hwnd, start_transparent);
            if let Some(state) = app.try_state::<WindowMgrState>() {
                state
                    .os_click_through_active
                    .store(start_transparent, Ordering::Relaxed);
            }
            crate::backdrop_capture::reapply_capture_affinity_if_active(app, hwnd);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn init_capsule_window_styles(_app: &AppHandle) {}

/// Pure Win32 `GWL_EXSTYLE` bitmask transition for the floating capsule window.
/// Always preserves `WS_EX_NOACTIVATE | WS_EX_LAYERED` and unrelated bits (such as `WS_EX_TOPMOST`)
/// while toggling only `WS_EX_TRANSPARENT`.
#[cfg(target_os = "windows")]
pub fn compute_capsule_ex_style(current_ex_style: i32, transparent: bool) -> i32 {
    let base = current_ex_style | (WS_EX_NOACTIVATE.0 as i32) | (WS_EX_LAYERED.0 as i32);
    if transparent {
        base | (WS_EX_TRANSPARENT.0 as i32)
    } else {
        base & !(WS_EX_TRANSPARENT.0 as i32)
    }
}

#[cfg(target_os = "windows")]
fn apply_ws_ex_transparent(hwnd: HWND, transparent: bool) -> bool {
    unsafe {
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        let had_layered = (ex_style & (WS_EX_LAYERED.0 as i32)) != 0;
        let new_style = compute_capsule_ex_style(ex_style, transparent);
        if new_style != ex_style {
            SetWindowLongW(hwnd, GWL_EXSTYLE, new_style);
        }
        !had_layered
    }
}

#[cfg(target_os = "windows")]
fn set_capsule_click_through_win32(app: &AppHandle, hwnd: HWND, transparent: bool) {
    // Directly mutate `WS_EX_TRANSPARENT` via Win32 `SetWindowLongW` instead of
    // `window.set_ignore_cursor_events`, because `tao`'s `apply_diff` forces
    // `ShowWindow(SW_HIDE)` on windows shown via raw `SWP_SHOWWINDOW` and strips `WS_EX_NOACTIVATE`.
    if apply_ws_ex_transparent(hwnd, transparent) {
        crate::backdrop_capture::reapply_capture_affinity_if_active(app, hwnd);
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
/// When `promote_topmost` is `false` (e.g., while hidden), passes `SWP_NOZORDER` so background
/// resizes never disturb fullscreen game Z-order or Direct Flip.
#[cfg(target_os = "windows")]
fn set_window_bounds_atomic(
    hwnd: HWND,
    x: i32,
    y: i32,
    phys_w: i32,
    phys_h: i32,
    promote_topmost: bool,
) -> bool {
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
        let (insert_after, flags) = if promote_topmost {
            (HWND_TOPMOST, SWP_NOACTIVATE | SWP_NOCOPYBITS)
        } else {
            (
                HWND::default(),
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS,
            )
        };
        let _ = SetWindowPos(hwnd, insert_after, x, y, phys_w, phys_h, flags);
        true
    }
}

#[cfg(target_os = "windows")]
fn show_capsule_no_activate(hwnd: HWND) {
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

#[cfg(target_os = "windows")]
fn hide_capsule_window(hwnd: HWND) {
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
}

#[cfg(target_os = "windows")]
fn query_quns_state() -> (bool, bool) {
    let mut state: i32 = 0;
    let hr = unsafe { SHQueryUserNotificationState(&mut state) };
    if hr != 0 {
        return (false, false);
    }
    // QUNS_RUNNING_D3D_FULL_SCREEN (3) is exclusive D3D fullscreen.
    // QUNS_BUSY (2) / QUNS_PRESENTATION_MODE (4) also fire for fullscreen browsers & Focus Assist.
    (state == 3, matches!(state, 2 | 4))
}

#[cfg(target_os = "windows")]
#[derive(Default)]
struct GameDetectCache {
    last_fg_hwnd: usize,
    last_fg_pid: u32,
    last_fg_is_shell: bool,
    last_class_name: String,
    last_quns: (bool, bool),
    last_quns_at: Option<Instant>,
    last_borderless_fs: bool,
}

#[cfg(target_os = "windows")]
fn detect_game_input_state(
    enabled: bool,
    cursor_moved: bool,
    hidden_tracker: &mut CursorHiddenTracker,
    cache: &mut GameDetectCache,
    now: Instant,
) -> GameInputState {
    if !enabled {
        hidden_tracker.update(false, false, false);
        cache.last_fg_hwnd = 0;
        cache.last_quns = (false, false);
        cache.last_quns_at = None;
        cache.last_borderless_fs = false;
        return GameInputState::default();
    }

    let fg = unsafe { GetForegroundWindow() };
    let fg_raw = fg.0 as usize;
    let fg_changed = fg_raw != cache.last_fg_hwnd;
    let current_pid = std::process::id();

    if fg_changed {
        cache.last_fg_hwnd = fg_raw;
        cache.last_fg_pid = 0;
        cache.last_fg_is_shell = true;
        cache.last_class_name.clear();
        if !fg.is_invalid() {
            let mut pid: u32 = 0;
            unsafe {
                GetWindowThreadProcessId(fg, Some(&mut pid));
            }
            cache.last_fg_pid = pid;
            if pid != 0 && pid != current_pid {
                let mut class_buf = [0u16; 64];
                let class_len = unsafe { GetClassNameW(fg, &mut class_buf) };
                if class_len > 0 {
                    cache.last_class_name =
                        String::from_utf16_lossy(&class_buf[..class_len as usize]);
                }
                cache.last_fg_is_shell = is_shell_window_class(&cache.last_class_name);
            }
        }
    }

    // Rate-limit COM/Shell SHQueryUserNotificationState RPC to 400ms when foreground window
    // hasn't changed and wasn't in fullscreen/busy state; re-query immediately otherwise.
    let need_quns = fg_changed
        || cache.last_quns.0
        || cache.last_quns.1
        || cache.last_borderless_fs
        || cache
            .last_quns_at
            .map(|t| now.duration_since(t) >= Duration::from_millis(400))
            .unwrap_or(true);
    if need_quns {
        cache.last_quns = query_quns_state();
        cache.last_quns_at = Some(now);
    }
    let (quns_d3d_exclusive, quns_busy_raw) = cache.last_quns;

    let mut borderless_fullscreen = false;
    let mut fg_is_external_app = false;
    let mut fg_mon_rect: Option<(i32, i32, i32, i32)> = None;

    if !fg.is_invalid()
        && cache.last_fg_pid != 0
        && cache.last_fg_pid != current_pid
        && !cache.last_fg_is_shell
    {
        fg_is_external_app = true;
        let visible = unsafe { IsWindowVisible(fg).as_bool() };
        let iconic = unsafe { IsIconic(fg).as_bool() };
        if visible && !iconic {
            let mut win_rect = RECT::default();
            if unsafe { GetWindowRect(fg, &mut win_rect).is_ok() } {
                let (work_rect, mon_rect) = get_monitor_rects_for_hwnd(Some(fg));
                fg_mon_rect = Some((
                    mon_rect.left,
                    mon_rect.top,
                    mon_rect.right,
                    mon_rect.bottom,
                ));
                let style = unsafe { GetWindowLongW(fg, GWL_STYLE) };
                let has_caption = (style & (WS_CAPTION.0 as i32)) == (WS_CAPTION.0 as i32);
                let is_zoomed = unsafe { IsZoomed(fg).as_bool() };
                borderless_fullscreen = is_borderless_fullscreen_candidate(
                    (win_rect.left, win_rect.top, win_rect.right, win_rect.bottom),
                    (mon_rect.left, mon_rect.top, mon_rect.right, mon_rect.bottom),
                    (
                        work_rect.left,
                        work_rect.top,
                        work_rect.right,
                        work_rect.bottom,
                    ),
                    has_caption,
                    is_zoomed,
                    &cache.last_class_name,
                );
            }
        }
    }
    cache.last_borderless_fs = borderless_fullscreen;

    let mut cursor_tightly_clipped = false;
    let mut cursor_monitor_clipped = false;
    if fg_is_external_app {
        let mut clip = RECT::default();
        if unsafe { GetClipCursor(&mut clip).is_ok() } {
            let clip_tuple = (clip.left, clip.top, clip.right, clip.bottom);
            let (vx, vy, vw, vh) = unsafe {
                (
                    GetSystemMetrics(SM_XVIRTUALSCREEN),
                    GetSystemMetrics(SM_YVIRTUALSCREEN),
                    GetSystemMetrics(SM_CXVIRTUALSCREEN),
                    GetSystemMetrics(SM_CYVIRTUALSCREEN),
                )
            };
            cursor_monitor_clipped =
                is_cursor_confined_to_subregion(clip_tuple, (vx, vy, vx + vw, vy + vh));
            if let Some(mon_tuple) = fg_mon_rect {
                cursor_tightly_clipped = is_cursor_confined_to_subregion(clip_tuple, mon_tuple);
            }
        }
    }

    let mut raw_cursor_hidden = false;
    if fg_is_external_app {
        let mut ci = CURSORINFO {
            cbSize: std::mem::size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetCursorInfo(&mut ci).is_ok() } {
            // `flags.0 == 0` means explicitly hidden (neither CURSOR_SHOWING=1 nor CURSOR_SUPPRESSED=2).
            raw_cursor_hidden = ci.flags.0 == 0;
        }
    }

    let quns_busy_fullscreen = quns_busy_raw && fg_is_external_app && borderless_fullscreen;
    let cursor_hidden_active = hidden_tracker.update(
        raw_cursor_hidden,
        cursor_moved,
        quns_d3d_exclusive || borderless_fullscreen,
    );

    evaluate_game_input_state(
        enabled,
        quns_d3d_exclusive,
        quns_busy_fullscreen,
        borderless_fullscreen,
        cursor_tightly_clipped,
        cursor_monitor_clipped,
        cursor_hidden_active,
    )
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
/// - Top docks use a 14 logical px top-edge strip within the monitor bounds.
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
    let edge = (14.0 * scale).round() as i32;
    let center_half = (194.0 * scale).round() as i32;
    let corner_span = (224.0 * scale).round() as i32;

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
fn get_window_rect_win32(hwnd: HWND) -> Option<RECT> {
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok() {
            Some(rect)
        } else {
            None
        }
    }
}

#[cfg(target_os = "windows")]
fn point_in_rect_padded(pt: POINT, rect: Option<RECT>, pad: i32) -> bool {
    rect.map(|r| {
        pt.x >= r.left - pad
            && pt.x <= r.right + pad
            && pt.y >= r.top - pad
            && pt.y <= r.bottom + pad
    })
    .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn get_window_client_origin(hwnd: HWND) -> Option<(i32, i32)> {
    unsafe {
        let mut origin = POINT { x: 0, y: 0 };
        if ClientToScreen(hwnd, &mut origin).as_bool() {
            return Some((origin.x, origin.y));
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok() {
            return Some((rect.left, rect.top));
        }
        None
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
        if set_window_bounds_atomic(HWND(raw_hwnd.0), x, y, phys_w, phys_h, false) {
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
            let promote_topmost = app
                .try_state::<WindowMgrState>()
                .map(|s| s.is_revealed.load(Ordering::Relaxed))
                .unwrap_or(false);
            let (x, y) =
                compute_dock_position_for_hwnd(&dock_position, phys_w, phys_h, Some(hwnd));
            if set_window_bounds_atomic(hwnd, x, y, phys_w, phys_h, promote_topmost) {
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
            let mut revealed_at: Option<Instant> = None;
            let mut cached_window: Option<(tauri::WebviewWindow, HWND)> = None;
            let mut cached_monitor: Option<CachedMonitor> = None;
            let mut cached_monitor_scale: f64 = 1.0;
            let mut cached_near_edge: bool = false;
            let mut last_cursor: Option<POINT> = None;
            let mut last_cursor_move_at = Instant::now();
            let mut last_dock: Option<DockPosition> = None;
            let mut cached_hot_zone_wa: Option<RECT> = None;
            let mut cursor_hidden_tracker = CursorHiddenTracker::default();
            let mut game_detect_cache = GameDetectCache::default();
            let mut cached_game_state = GameInputState::default();
            let mut last_game_check: Option<Instant> = None;
            let mut last_game_setting: bool = initial_settings.game_auto_click_through;
            let mut cursor_moved_since_game_check: bool = false;
            let mut prev_lbutton_down: bool = false;
            let mut dragging_from_capsule: bool = false;
            let mut prev_in_hot_zone: bool = false;
            let mut prev_cursor_on_visible_ui: bool = false;
            let mut last_virtual_screen: (i32, i32, i32, i32) = unsafe {
                (
                    GetSystemMetrics(SM_XVIRTUALSCREEN),
                    GetSystemMetrics(SM_YVIRTUALSCREEN),
                    GetSystemMetrics(SM_CXVIRTUALSCREEN),
                    GetSystemMetrics(SM_CYVIRTUALSCREEN),
                )
            };
            let mut last_display_check = Instant::now();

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

                let Some((ref window, hwnd)) = cached_window else {
                    std::thread::sleep(Duration::from_millis(60));
                    continue;
                };

                let sync_os_ct = |want_os_ct: bool| {
                    let prev_os_ct = state.os_click_through_active.load(Ordering::Relaxed);
                    if want_os_ct != prev_os_ct {
                        set_capsule_click_through_win32(&app, hwnd, want_os_ct);
                        state
                            .os_click_through_active
                            .store(want_os_ct, Ordering::Relaxed);
                    }
                };

                let now = Instant::now();
                let mut pt = POINT::default();
                let cursor_ok = unsafe { GetCursorPos(&mut pt).is_ok() };
                let cursor_moved = if cursor_ok {
                    let moved = last_cursor
                        .map(|prev| prev.x != pt.x || prev.y != pt.y)
                        .unwrap_or(true);
                    if moved {
                        last_cursor = Some(pt);
                    }
                    moved
                } else {
                    false
                };

                // 1. Manual tray hide takes precedence (always force click-through while hidden)
                if state.manual_hidden.load(Ordering::Relaxed) {
                    leave_started_at = None;
                    hiding_started_at = None;
                    revealed_at = None;
                    dragging_from_capsule = false;
                    prev_in_hot_zone = false;
                    prev_cursor_on_visible_ui = false;
                    sync_os_ct(true);
                    if state.is_revealed.swap(false, Ordering::Relaxed) {
                        hide_capsule_window(hwnd);
                        emit_visibility_to_capsule(&app, false);
                    }
                    std::thread::sleep(Duration::from_millis(120));
                    continue;
                }

                if cursor_moved {
                    last_cursor_move_at = now;
                    cursor_moved_since_game_check = true;
                }

                // 2. Game / fullscreen Ghost Click-Through detection (throttled to >=100ms to avoid 60Hz Win32 polling storms)
                let need_game_refresh = settings.game_auto_click_through != last_game_setting
                    || last_game_check
                        .map(|t| {
                            let min_interval = if cursor_moved_since_game_check {
                                Duration::from_millis(100)
                            } else {
                                Duration::from_millis(140)
                            };
                            now.duration_since(t) >= min_interval
                        })
                        .unwrap_or(true);
                if need_game_refresh {
                    cached_game_state = detect_game_input_state(
                        settings.game_auto_click_through,
                        cursor_moved_since_game_check,
                        &mut cursor_hidden_tracker,
                        &mut game_detect_cache,
                        now,
                    );
                    cursor_moved_since_game_check = false;
                    last_game_check = Some(now);
                    last_game_setting = settings.game_auto_click_through;
                    state
                        .game_click_through_active
                        .store(cached_game_state.auto_click_through, Ordering::Relaxed);
                }

                // 3. Synchronize user/game/modifier click-through AND dynamic transparent-air pass-through
                let currently_revealed = state.is_revealed.load(Ordering::Relaxed);
                let os_visible =
                    unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
                let revealed_and_visible = currently_revealed && os_visible;

                let manual_ct = state.manual_click_through.load(Ordering::Relaxed);
                let key_held = if revealed_and_visible
                    && !cached_game_state.auto_click_through
                    && !manual_ct
                {
                    is_click_through_key_pressed(&settings.click_through_key)
                } else {
                    false
                };
                let desired_user_ct =
                    manual_ct || cached_game_state.auto_click_through || key_held;
                let prev_user_ct = state.click_through_active.load(Ordering::Relaxed);
                if desired_user_ct != prev_user_ct {
                    state
                        .click_through_active
                        .store(desired_user_ct, Ordering::Relaxed);
                    let _ = app.emit_to("capsule", "window:click-through-changed", desired_user_ct);
                }

                // Periodically detect monitor hot-plug / resolution changes (every ~1.5s)
                if now.duration_since(last_display_check) >= Duration::from_millis(1500) {
                    last_display_check = now;
                    let cur_vs = unsafe {
                        (
                            GetSystemMetrics(SM_XVIRTUALSCREEN),
                            GetSystemMetrics(SM_YVIRTUALSCREEN),
                            GetSystemMetrics(SM_CXVIRTUALSCREEN),
                            GetSystemMetrics(SM_CYVIRTUALSCREEN),
                        )
                    };
                    if cur_vs != last_virtual_screen {
                        last_virtual_screen = cur_vs;
                        crate::backdrop_capture::invalidate_backdrop_cache(&app);
                        let _ = reposition_capsule_from_dock(&app, settings.dock_position);
                        cached_monitor_scale = window.scale_factor().unwrap_or(cached_monitor_scale);
                    }
                }

                let hit_rects_ready = state.hit_rects_initialized.load(Ordering::Relaxed);
                let win_scale = cached_monitor_scale.max(0.5);
                let win_origin = if revealed_and_visible && cursor_ok {
                    get_window_client_origin(hwnd)
                } else {
                    None
                };
                let win_rect = if revealed_and_visible && cursor_ok {
                    get_window_rect_win32(hwnd)
                } else {
                    None
                };
                let cursor_in_hwnd =
                    revealed_and_visible && cursor_ok && point_in_rect_padded(pt, win_rect, 12);
                let lbutton_down =
                    unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
                if !lbutton_down {
                    dragging_from_capsule = false;
                    if state.ole_drag_active.load(Ordering::Relaxed) {
                        state.ole_drag_active.store(false, Ordering::Relaxed);
                    }
                }
                let ole_drag_active = state.ole_drag_active.load(Ordering::Relaxed);
                let external_drag_for_shelf = settings.fun_drop_shelf_enabled
                    && lbutton_down
                    && prev_lbutton_down
                    && !dragging_from_capsule;
                let interactive_pad = compute_interactive_hit_pad_for_drag(
                    prev_cursor_on_visible_ui,
                    external_drag_for_shelf,
                );
                let need_hover_check = settings.visibility_mode == VisibilityMode::EdgeAutohide;
                let hover_fallback_in_win = if need_hover_check && revealed_and_visible && cursor_ok {
                    let window_pad = (18.0 * win_scale).round() as i32;
                    point_in_rect_padded(pt, win_rect, window_pad)
                } else {
                    false
                };
                // Single Mutex lock per tick for both click-through and EdgeAutohide hover-keep checks
                let (cursor_on_visible_ui, cursor_in_ui_hover) =
                    if revealed_and_visible && cursor_ok {
                        state
                            .hit_rects
                            .lock()
                            .map(|guard| {
                                let on_ui = is_cursor_in_hit_rects_or_fallback(
                                    pt.x,
                                    pt.y,
                                    win_origin,
                                    win_scale,
                                    hit_rects_ready,
                                    &guard,
                                    interactive_pad,
                                    cursor_in_hwnd,
                                );
                                let in_hover = if need_hover_check {
                                    is_cursor_in_hit_rects_or_fallback(
                                        pt.x,
                                        pt.y,
                                        win_origin,
                                        win_scale,
                                        hit_rects_ready,
                                        &guard,
                                        20.0,
                                        hover_fallback_in_win,
                                    )
                                } else {
                                    false
                                };
                                (on_ui, in_hover)
                            })
                            .unwrap_or((cursor_in_hwnd, hover_fallback_in_win))
                    } else {
                        (false, false)
                    };
                prev_cursor_on_visible_ui =
                    revealed_and_visible && hiding_started_at.is_none() && cursor_on_visible_ui;

                if lbutton_down && !prev_lbutton_down {
                    dragging_from_capsule = revealed_and_visible
                        && hiding_started_at.is_none()
                        && cursor_on_visible_ui
                        && !desired_user_ct;
                }
                prev_lbutton_down = lbutton_down;

                let shelf_drag_out = state.shelf_drag_out_passthrough.load(Ordering::Acquire);
                let desired_os_ct = shelf_drag_out
                    || compute_effective_os_click_through(
                        desired_user_ct,
                        revealed_and_visible,
                        hiding_started_at.is_some(),
                        cursor_on_visible_ui,
                        dragging_from_capsule || ole_drag_active,
                    );
                sync_os_ct(desired_os_ct);

                // 4. Always-visible vs Edge Auto-Hide
                if settings.visibility_mode == VisibilityMode::AlwaysVisible {
                    leave_started_at = None;
                    prev_in_hot_zone = false;
                    if hiding_started_at.take().is_some() {
                        state.is_revealed.store(true, Ordering::Relaxed);
                        show_capsule_no_activate(hwnd);
                        emit_visibility_to_capsule(&app, true);
                    } else if !currently_revealed || !os_visible {
                        // Re-verify game state immediately before reveal (also recovers from Win+D)
                        let pre_show_game = detect_game_input_state(
                            settings.game_auto_click_through,
                            cursor_moved || cursor_moved_since_game_check,
                            &mut cursor_hidden_tracker,
                            &mut game_detect_cache,
                            now,
                        );
                        cursor_moved_since_game_check = false;
                        cached_game_state = pre_show_game;
                        last_game_check = Some(now);
                        state
                            .game_click_through_active
                            .store(pre_show_game.auto_click_through, Ordering::Relaxed);
                        if pre_show_game.auto_click_through
                            && !state.click_through_active.load(Ordering::Relaxed)
                        {
                            state.click_through_active.store(true, Ordering::Relaxed);
                            let _ = app.emit_to("capsule", "window:click-through-changed", true);
                        }
                        if pre_show_game.auto_click_through {
                            sync_os_ct(true);
                        }

                        let _ = reposition_capsule_from_dock(&app, settings.dock_position);
                        cached_monitor_scale = window.scale_factor().unwrap_or(cached_monitor_scale);
                        show_capsule_no_activate(hwnd);
                        state.is_revealed.store(true, Ordering::Relaxed);
                        emit_visibility_to_capsule(&app, true);
                    }
                    let cursor_idle =
                        now.duration_since(last_cursor_move_at) >= Duration::from_secs(1);
                    let sleep_ms = if cursor_in_hwnd
                        || dragging_from_capsule
                        || ole_drag_active
                        || external_drag_for_shelf
                    {
                        16
                    } else if cursor_idle && !cached_game_state.auto_click_through {
                        110
                    } else if settings.click_through_key == ClickThroughKey::None
                        && !settings.game_auto_click_through
                    {
                        75
                    } else {
                        55
                    };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                    continue;
                }

                // EdgeAutohide mode
                if !cursor_ok {
                    std::thread::sleep(Duration::from_millis(40));
                    continue;
                }

                let dock_changed = last_dock != Some(settings.dock_position);
                let monitor_stale = cached_monitor
                    .as_ref()
                    .map(|m| now.duration_since(m.checked_at) >= Duration::from_secs(2))
                    .unwrap_or(true);

                let pop_active = state
                    .pop_until
                    .lock()
                    .ok()
                    .and_then(|g| *g)
                    .map(|until| now < until)
                    .unwrap_or(false);

                if cursor_moved || dock_changed || monitor_stale {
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

                // During active FPS cursor lock / hidden aiming, ignore accidental edge flicks
                // and hover-hold checks while still allowing track-change popups (`pop_active`).
                let in_hot_zone =
                    !cached_game_state.block_edge_hot_zone && cached_hot_zone_wa.is_some();
                let freshly_entered_hot_zone = in_hot_zone && !prev_in_hot_zone;
                prev_in_hot_zone = in_hot_zone;
                let in_reveal_grace = revealed_and_visible
                    && hiding_started_at.is_none()
                    && revealed_at
                        .map(|t| now.duration_since(t) < Duration::from_millis(650))
                        .unwrap_or(false)
                    && cursor_in_hwnd;
                let in_capsule = !cached_game_state.block_edge_hot_zone
                    && revealed_and_visible
                    && (cursor_in_ui_hover
                        || dragging_from_capsule
                        || ole_drag_active
                        || in_reveal_grace);

                let should_show = pop_active || in_hot_zone || in_capsule;

                if should_show {
                    leave_started_at = None;
                    if hiding_started_at.take().is_some() {
                        state.is_revealed.store(true, Ordering::Relaxed);
                        revealed_at = Some(now);
                        show_capsule_no_activate(hwnd);
                        emit_visibility_to_capsule(&app, true);
                    } else if !currently_revealed || !os_visible {
                        // Re-check game state right before reveal:
                        // 1) If cursor lock just engaged on an edge flick without `pop_active`, skip reveal.
                        // 2) Start click-through before `SWP_SHOWWINDOW` so newly revealed frames never steal clicks.
                        let pre_show_game = detect_game_input_state(
                            settings.game_auto_click_through,
                            cursor_moved || cursor_moved_since_game_check,
                            &mut cursor_hidden_tracker,
                            &mut game_detect_cache,
                            now,
                        );
                        cursor_moved_since_game_check = false;
                        cached_game_state = pre_show_game;
                        last_game_check = Some(now);
                        state
                            .game_click_through_active
                            .store(pre_show_game.auto_click_through, Ordering::Relaxed);

                        if pre_show_game.block_edge_hot_zone && !pop_active {
                            std::thread::sleep(Duration::from_millis(50));
                            continue;
                        }

                        if pre_show_game.auto_click_through
                            && !state.click_through_active.load(Ordering::Relaxed)
                        {
                            state.click_through_active.store(true, Ordering::Relaxed);
                            let _ = app.emit_to("capsule", "window:click-through-changed", true);
                        }
                        sync_os_ct(true);

                        if let Some(wa) =
                            cached_hot_zone_wa.filter(|_| !pre_show_game.block_edge_hot_zone)
                        {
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
                        revealed_at = Some(now);
                        emit_visibility_to_capsule(&app, true);
                    } else if freshly_entered_hot_zone {
                        // If another topmost popup buried the revealed capsule, re-promote it on edge touch.
                        ensure_topmost_no_activate(hwnd);
                    }
                } else if currently_revealed {
                    if !os_visible {
                        // Reconcile immediately if Windows already hid/minimized the capsule (e.g. Win+D).
                        sync_os_ct(true);
                        state.is_revealed.store(false, Ordering::Relaxed);
                        emit_visibility_to_capsule(&app, false);
                        hiding_started_at = None;
                        leave_started_at = None;
                        revealed_at = None;
                        prev_cursor_on_visible_ui = false;
                    } else if let Some(hiding_since) = hiding_started_at {
                        sync_os_ct(true);
                        // Allow 390ms for the viscous meniscus coalesce + suck-in animation to finish cleanly
                        if hiding_since.elapsed() >= Duration::from_millis(390) {
                            hide_capsule_window(hwnd);
                            state.is_revealed.store(false, Ordering::Relaxed);
                            crate::visualizer::set_capsule_visible(false);
                            hiding_started_at = None;
                            leave_started_at = None;
                            revealed_at = None;
                            prev_cursor_on_visible_ui = false;
                        }
                    } else {
                        let started = leave_started_at.get_or_insert(now);
                        if now.duration_since(*started) >= Duration::from_millis(420) {
                            // Immediately enable click-through the instant retraction begins.
                            sync_os_ct(true);
                            let _ = app.emit_to("capsule", "capsule-visibility-changed", false);
                            hiding_started_at = Some(now);
                            leave_started_at = None;
                            prev_cursor_on_visible_ui = false;
                        }
                    }
                }

                let sleep_ms = if (currently_revealed
                    && (cursor_in_hwnd
                        || dragging_from_capsule
                        || ole_drag_active
                        || external_drag_for_shelf))
                    || (should_show && !currently_revealed)
                    || (external_drag_for_shelf && cached_near_edge)
                {
                    16
                } else if currently_revealed
                    || should_show
                    || hiding_started_at.is_some()
                    || leave_started_at.is_some()
                {
                    32
                } else if cached_near_edge && !cached_game_state.block_edge_hot_zone {
                    24
                } else if !cursor_moved {
                    120
                } else {
                    55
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

/// Lazily creates the Settings WebView window on demand so Capsule_P runs with
/// only a single WebView2 process at idle (~60-120MB RAM saved).
pub fn ensure_and_show_settings_window(app: &AppHandle) -> Result<(), String> {
    let window = if let Some(existing) = app.get_webview_window("settings") {
        existing
    } else {
        WebviewWindowBuilder::new(
            app,
            "settings",
            WebviewUrl::App("index.html#settings".into()),
        )
        .title("Capsule_P Settings")
        .inner_size(720.0, 640.0)
        .center()
        .visible(true)
        .build()
        .map_err(|e| format!("Failed to create settings window: {e}"))?
    };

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
    Ok(())
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    ensure_and_show_settings_window(&app)
}

#[tauri::command]
pub async fn close_settings_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn set_capsule_click_through(app: AppHandle, ignore: bool) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("capsule") {
        let effective = if let Some(state) = app.try_state::<WindowMgrState>() {
            state.manual_click_through.store(ignore, Ordering::Relaxed);
            ignore || state.game_click_through_active.load(Ordering::Relaxed)
        } else {
            ignore
        };
        if effective {
            #[cfg(target_os = "windows")]
            if let Ok(raw_hwnd) = window.hwnd() {
                set_capsule_click_through_win32(&app, HWND(raw_hwnd.0), true);
            }
            #[cfg(not(target_os = "windows"))]
            let _ = window.set_ignore_cursor_events(true);
            if let Some(state) = app.try_state::<WindowMgrState>() {
                state.os_click_through_active.store(true, Ordering::Relaxed);
            }
        } else {
            #[cfg(not(target_os = "windows"))]
            let _ = window.set_ignore_cursor_events(false);
        }
        if let Some(state) = app.try_state::<WindowMgrState>() {
            state
                .click_through_active
                .store(effective, Ordering::Relaxed);
        }
        let _ = app.emit_to("capsule", "window:click-through-changed", effective);
    }
    Ok(())
}

#[tauri::command]
pub fn update_capsule_hit_rects(app: AppHandle, rects: Vec<LogicalRect>) -> Result<(), String> {
    if let Some(state) = app.try_state::<WindowMgrState>() {
        let filtered: Vec<LogicalRect> = rects
            .into_iter()
            .filter(|r| {
                r.x.is_finite()
                    && r.y.is_finite()
                    && r.width.is_finite()
                    && r.height.is_finite()
                    && r.width >= 2.0
                    && r.height >= 2.0
            })
            .take(16)
            .collect();
        if filtered.is_empty() {
            return Ok(());
        }
        if let Ok(mut guard) = state.hit_rects.lock() {
            *guard = filtered;
        }
        state.hit_rects_initialized.store(true, Ordering::Relaxed);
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
                let promote_topmost = app
                    .try_state::<WindowMgrState>()
                    .map(|s| s.is_revealed.load(Ordering::Relaxed))
                    .unwrap_or(false);
                let (x, y) = compute_dock_position_for_hwnd(
                    &dock_position,
                    phys_w,
                    phys_h,
                    Some(hwnd),
                );
                // Single atomic SetWindowPos updates size and position together without a 1-frame jump.
                // While hidden (`promote_topmost == false`), uses SWP_NOZORDER so games aren't disturbed.
                if set_window_bounds_atomic(hwnd, x, y, phys_w, phys_h, promote_topmost) {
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
                let hwnd = HWND(raw_hwnd.0);
                set_capsule_click_through_win32(&app, hwnd, true);
                state.os_click_through_active.store(true, Ordering::Relaxed);
                hide_capsule_window(hwnd);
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
        for y in [1026, 1040, 1060, 1079, 1080] {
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
            1025,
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
    fn top_dock_hot_zone_uses_14px_scaled_edge() {
        assert!(is_cursor_in_hot_zone_for_rects(
            960,
            14,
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
            15,
            &DockPosition::TopCenter,
            1.0,
            0,
            0,
            1920,
            1040,
            0,
            1080,
        ));

        // 150% DPI -> 21px edge
        assert!(is_cursor_in_hot_zone_for_rects(
            100,
            21,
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
            22,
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

    #[test]
    fn borderless_fullscreen_detects_games_but_excludes_shell_and_maximized_desktop_apps() {
        let mon = (0, 0, 1920, 1080);
        let work = (0, 0, 1920, 1040);

        // Borderless fullscreen FPS game (no WS_CAPTION, covers full monitor including taskbar)
        assert!(is_borderless_fullscreen_candidate(
            mon,
            mon,
            work,
            false,
            false,
            "UnrealWindow"
        ));

        // Normal maximized browser covering only work area -> NOT fullscreen
        assert!(!is_borderless_fullscreen_candidate(
            work,
            mon,
            work,
            true,
            true,
            "Chrome_WidgetWin_1"
        ));

        // Maximized captioned app when taskbar is auto-hidden (work == mon) -> NOT fullscreen
        assert!(!is_borderless_fullscreen_candidate(
            mon,
            mon,
            mon,
            true,
            true,
            "Chrome_WidgetWin_1"
        ));

        // Windows desktop / taskbar shell windows -> NEVER fullscreen
        for shell in ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"] {
            assert!(!is_borderless_fullscreen_candidate(
                mon, mon, work, false, false, shell
            ));
        }
    }

    #[test]
    fn cursor_confinement_detects_fps_clip_cursor_on_single_and_multi_monitor() {
        let single_virtual = (0, 0, 1920, 1080);
        let dual_virtual = (0, 0, 3840, 1080);

        // Unclipped cursor spans full virtual screen
        assert!(!is_cursor_confined_to_subregion(
            single_virtual,
            single_virtual
        ));
        assert!(!is_cursor_confined_to_subregion(dual_virtual, dual_virtual));

        // FPS center-lock box (e.g. 2x2 rect at screen center)
        assert!(is_cursor_confined_to_subregion(
            (959, 539, 961, 541),
            single_virtual
        ));

        // Clipped to primary monitor on dual-monitor setup: confined vs virtual, NOT vs single monitor
        assert!(is_cursor_confined_to_subregion(
            (0, 0, 1920, 1080),
            dual_virtual
        ));
        assert!(!is_cursor_confined_to_subregion(
            (0, 0, 1920, 1080),
            single_virtual
        ));
    }

    #[test]
    fn cursor_hidden_tracker_ignores_typing_vanish_and_latches_fps_aiming() {
        let mut tracker = CursorHiddenTracker::default();

        // Typing in Notepad hides cursor without mouse motion and without fullscreen -> ignore
        assert!(!tracker.update(true, false, false));
        // Moving mouse in Notepad immediately restores cursor -> still false
        assert!(!tracker.update(false, true, false));

        // Windowed FPS hides cursor while aiming (mouse moves) -> latches true
        assert!(tracker.update(true, true, false));
        // Holding an angle stationary in FPS -> stays latched true
        assert!(tracker.update(true, false, false));
        // Opening ESC menu restores cursor -> immediately clears
        assert!(!tracker.update(false, false, false));

        // Borderless fullscreen FPS stationary from frame 1 -> immediately latches true
        assert!(tracker.update(true, false, true));
        assert!(!tracker.update(false, false, true));
    }

    #[test]
    fn game_input_state_keeps_overlay_ghosted_in_games_without_false_edge_blocks() {
        // Active FPS aiming (cursor hidden or tightly clipped): ghost click-through + block edge flicks
        let fps = evaluate_game_input_state(true, false, false, true, true, true, true);
        assert!(fps.auto_click_through);
        assert!(fps.block_edge_hot_zone);

        // Windowed FPS with tight ClipCursor only
        let windowed_fps = evaluate_game_input_state(true, false, false, false, true, true, false);
        assert!(windowed_fps.auto_click_through);
        assert!(windowed_fps.block_edge_hot_zone);

        // Multi-monitor single-monitor clip with visible cursor (e.g. game menu / RTS):
        // auto click-through stays enabled, edge hot-zone stays reachable
        let monitor_clip = evaluate_game_input_state(true, false, false, false, false, true, false);
        assert!(monitor_clip.auto_click_through);
        assert!(!monitor_clip.block_edge_hot_zone);

        // QUNS_BUSY fullscreen (e.g. fullscreen YouTube / borderless video): never blocks edge summon
        let quns_busy = evaluate_game_input_state(true, false, true, true, false, false, false);
        assert!(quns_busy.auto_click_through);
        assert!(!quns_busy.block_edge_hot_zone);

        // Exclusive D3D fullscreen: ghost click-through + blocks accidental edge flicks
        let d3d = evaluate_game_input_state(true, true, false, false, false, false, false);
        assert!(d3d.auto_click_through);
        assert!(d3d.block_edge_hot_zone);

        // Normal desktop
        let desktop = evaluate_game_input_state(true, false, false, false, false, false, false);
        assert!(!desktop.auto_click_through);
        assert!(!desktop.block_edge_hot_zone);

        // Disabled via user setting
        let disabled = evaluate_game_input_state(false, true, true, true, true, true, true);
        assert!(!disabled.auto_click_through);
        assert!(!disabled.block_edge_hot_zone);
    }

    #[test]
    fn hit_rects_distinguish_visible_ui_from_transparent_window_air() {
        // Compact pill (272x48 at x=58, y=14) inside a 388x444 EdgeAutohide window anchored at (766, 0)
        let compact_pill = vec![LogicalRect {
            x: 58.0,
            y: 14.0,
            width: 272.0,
            height: 48.0,
        }];

        // Center of compact pill -> HIT
        assert!(is_point_in_hit_rects_screen(
            960,
            38,
            766,
            0,
            1.0,
            &compact_pill,
            4.0
        ));

        // Transparent empty space 140px below the compact pill (still inside 388x444 HWND!) -> MISS
        assert!(!is_point_in_hit_rects_screen(
            960,
            200,
            766,
            0,
            1.0,
            &compact_pill,
            4.0
        ));
        assert!(!is_point_in_hit_rects_screen(
            960,
            200,
            766,
            0,
            1.0,
            &compact_pill,
            16.0
        ));

        // Open SourceMenuPopover below compact pill (x=106, y=70, 224x140)
        let with_popover = vec![
            compact_pill[0],
            LogicalRect {
                x: 106.0,
                y: 70.0,
                width: 224.0,
                height: 140.0,
            },
        ];
        // Cursor inside popover -> HIT
        assert!(is_point_in_hit_rects_screen(
            960,
            150,
            766,
            0,
            1.0,
            &with_popover,
            4.0
        ));
        // Cursor in the 8px gap between pill (bottom=62) and popover (top=70) -> bridged by 4px pad
        assert!(is_point_in_hit_rects_screen(
            960,
            66,
            766,
            0,
            1.0,
            &with_popover,
            4.0
        ));
        // Cursor to the left of the popover in transparent air -> MISS
        assert!(!is_point_in_hit_rects_screen(
            800,
            150,
            766,
            0,
            1.0,
            &with_popover,
            4.0
        ));

        // 150% DPI scaling: x=58*1.5=87, y=14*1.5=21, w=408, h=72 -> screen x in [853..1261], y in [21..93]
        assert!(is_point_in_hit_rects_screen(
            1000,
            50,
            766,
            0,
            1.5,
            &compact_pill,
            4.0
        ));
        assert!(!is_point_in_hit_rects_screen(
            1000,
            150,
            766,
            0,
            1.5,
            &compact_pill,
            4.0
        ));

        // Empty rects (retracting/hidden) -> NEVER hit
        assert!(!is_point_in_hit_rects_screen(960, 38, 766, 0, 1.0, &[], 4.0));
    }

    #[test]
    fn effective_os_click_through_passes_transparent_air_and_retracting_states() {
        // Revealed, cursor on visible pill -> interactive (OS click-through OFF)
        assert!(!compute_effective_os_click_through(
            false, true, false, true, false
        ));

        // Revealed, cursor over transparent empty air -> OS click-through ON!
        assert!(compute_effective_os_click_through(
            false, true, false, false, false
        ));

        // Active slider drag that originated inside capsule -> stays interactive even if pointer drifts out
        assert!(!compute_effective_os_click_through(
            false, true, false, false, true
        ));

        // Retracting (`is_hiding == true`) -> IMMEDIATELY OS click-through ON even if cursor is on pill
        assert!(compute_effective_os_click_through(
            false, true, true, true, true
        ));

        // Hidden (`is_revealed_and_visible == false`) -> OS click-through ON
        assert!(compute_effective_os_click_through(
            false, false, false, true, false
        ));

        // User or game click-through enabled -> ALWAYS OS click-through ON
        assert!(compute_effective_os_click_through(
            true, true, false, true, true
        ));
    }

    #[test]
    fn interactive_hit_pad_uses_hysteresis_and_empty_rects_fall_back_safely() {
        assert_eq!(compute_interactive_hit_pad(false), 6.0);
        assert_eq!(compute_interactive_hit_pad(true), 18.0);

        let compact_pill = vec![LogicalRect {
            x: 58.0,
            y: 14.0,
            width: 272.0,
            height: 48.0,
        }];

        // Cursor at y=10 (4px above pill top=14): hits entering pad=6.0 so top-edge -> capsule is seamless
        assert!(is_cursor_in_hit_rects_or_fallback(
            960,
            10,
            Some((766, 0)),
            1.0,
            true,
            &compact_pill,
            compute_interactive_hit_pad(false),
            true,
        ));

        // Cursor drifts to y=76 (14px below pill bottom=62): misses enter pad=6.0, stays interactive on hold pad=18.0
        assert!(!is_cursor_in_hit_rects_or_fallback(
            960,
            76,
            Some((766, 0)),
            1.0,
            true,
            &compact_pill,
            compute_interactive_hit_pad(false),
            true,
        ));
        assert!(is_cursor_in_hit_rects_or_fallback(
            960,
            76,
            Some((766, 0)),
            1.0,
            true,
            &compact_pill,
            compute_interactive_hit_pad(true),
            true,
        ));

        // Transiently empty hit_rects while revealed falls back to window check instead of dropping hover
        assert!(is_cursor_in_hit_rects_or_fallback(
            960,
            38,
            Some((766, 0)),
            1.0,
            true,
            &[],
            20.0,
            true,
        ));
        assert!(!is_cursor_in_hit_rects_or_fallback(
            960,
            38,
            Some((766, 0)),
            1.0,
            true,
            &[],
            20.0,
            false,
        ));

        // External drag for Drop Shelf widens hit pad so top-edge approaches clear WS_EX_TRANSPARENT
        assert_eq!(compute_interactive_hit_pad_for_drag(false, false), 6.0);
        assert_eq!(compute_interactive_hit_pad_for_drag(true, false), 18.0);
        assert_eq!(compute_interactive_hit_pad_for_drag(false, true), 26.0);
        assert_eq!(compute_interactive_hit_pad_for_drag(true, true), 26.0);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn capsule_ex_style_preserves_noactivate_layered_and_toggles_only_transparent() {
        let initial: i32 = 0x0000_0008; // WS_EX_TOPMOST
        let click_through = compute_capsule_ex_style(initial, true);
        assert_ne!(click_through & (WS_EX_NOACTIVATE.0 as i32), 0);
        assert_ne!(click_through & (WS_EX_LAYERED.0 as i32), 0);
        assert_ne!(click_through & (WS_EX_TRANSPARENT.0 as i32), 0);
        assert_ne!(click_through & initial, 0);

        let interactive = compute_capsule_ex_style(click_through, false);
        assert_ne!(interactive & (WS_EX_NOACTIVATE.0 as i32), 0);
        assert_ne!(interactive & (WS_EX_LAYERED.0 as i32), 0);
        assert_eq!(interactive & (WS_EX_TRANSPARENT.0 as i32), 0);
        assert_ne!(interactive & initial, 0);
    }
}
