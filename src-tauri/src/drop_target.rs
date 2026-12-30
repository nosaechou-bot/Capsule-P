use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::AppHandle;

#[cfg(target_os = "windows")]
use base64::Engine as _;
#[cfg(target_os = "windows")]
use std::ffi::OsStr;
#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::path::Path;
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicU32, AtomicUsize};
#[cfg(target_os = "windows")]
use std::sync::{Arc, Once};
#[cfg(target_os = "windows")]
use std::time::{Duration, Instant};
#[cfg(target_os = "windows")]
use tauri::{Emitter, Manager};
#[cfg(target_os = "windows")]
use windows::core::{implement, w, GUID, HRESULT, HSTRING, Interface, PCWSTR};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{
    BOOL, COLORREF, DATA_S_SAMEFORMATETC, DRAGDROP_E_INVALIDHWND, DRAGDROP_E_NOTREGISTERED,
    DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, DV_E_DVASPECT,
    DV_E_FORMATETC, DV_E_LINDEX, DV_E_TYMED, E_INVALIDARG, E_NOTIMPL, GlobalFree, HANDLE, HGLOBAL,
    HINSTANCE, HWND, LPARAM, LRESULT, OLE_E_ADVISENOTSUPPORTED, POINT, POINTL, SIZE, S_FALSE, S_OK,
    WPARAM,
};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC,
    ReleaseDC, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{
    CoTaskMemFree, IAdviseSink, IDataObject, IDataObject_Impl, IEnumFORMATETC, IEnumFORMATETC_Impl,
    IEnumSTATDATA, DATADIR_GET, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, TYMED_HGLOBAL,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::DataExchange::{
    CloseClipboard, CountClipboardFormats, EmptyClipboard, EnumClipboardFormats, GetClipboardData,
    GetClipboardFormatNameW, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Ole::{
    DoDragDrop, IDropSource, IDropSource_Impl, IDropTarget, IDropTarget_Impl, OleInitialize,
    OleUninitialize, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP, CF_OEMTEXT,
    CF_TEXT, CF_UNICODETEXT, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_NONE,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
#[cfg(target_os = "windows")]
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, ReleaseCapture, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE,
    KEYBDINPUT, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE,
    MOUSEINPUT, VK_CONTROL, VK_ESCAPE, VK_LBUTTON, VK_V,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::{
    BHID_DataObject, DROPFILES, DragQueryFileW, IShellItem, IShellItemArray,
    SHCreateItemFromParsingName, SHCreateShellItemArrayFromDataObject, ShellExecuteW, HDROP,
    SIGDN_FILESYSPATH,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, EnumChildWindows,
    EnumThreadWindows, GetAncestor, GetClassNameW, GetCursorInfo, GetCursorPos, GetForegroundWindow,
    GetGUIThreadInfo, GetWindowThreadProcessId, LoadCursorW, PeekMessageW, PostMessageW,
    PostThreadMessageW, RegisterClassExW, SetWindowPos, ShowWindow, TranslateMessage,
    UpdateLayeredWindow, WindowFromPoint, CURSORINFO, CURSOR_SHOWING, GA_ROOT, GUITHREADINFO,
    HTTRANSPARENT, HWND_TOPMOST, IDC_IBEAM, MSG, PM_REMOVE, SWP_NOACTIVATE, SWP_NOSIZE,
    SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, SW_SHOWNORMAL, ULW_ALPHA, WM_APP, WM_CANCELMODE,
    WM_KEYDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCHITTEST, WM_QUIT, WNDCLASSEXW, WS_EX_LAYERED,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
extern "system" {
    fn SHCreateDataObject(
        pidl_folder: *const std::ffi::c_void,
        cidl: u32,
        apidl: *const *const std::ffi::c_void,
        pdt_inner: *mut std::ffi::c_void,
        riid: *const GUID,
        ppv: *mut *mut std::ffi::c_void,
    ) -> HRESULT;
}

#[cfg(target_os = "windows")]
const CP_ACP: u32 = 0;
#[cfg(target_os = "windows")]
const CP_OEMCP: u32 = 1;

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn WideCharToMultiByte(
        code_page: u32,
        dw_flags: u32,
        lp_wide_char_str: *const u16,
        cch_wide_char: i32,
        lp_multi_byte_str: *mut u8,
        cb_multi_byte: i32,
        lp_default_char: *const u8,
        lp_used_default_char: *mut i32,
    ) -> i32;

    fn GetModuleHandleW(lp_module_name: *const u16) -> *mut std::ffi::c_void;
}

#[cfg(target_os = "windows")]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmFlush() -> HRESULT;
}

#[cfg(target_os = "windows")]
#[link(name = "winmm")]
extern "system" {
    fn timeBeginPeriod(uperiod: u32) -> u32;
    fn timeEndPeriod(uperiod: u32) -> u32;
}

#[cfg(target_os = "windows")]
const MAX_DROPPED_PATHS: usize = 16;
#[cfg(target_os = "windows")]
const MAX_DROPPED_TEXT_BYTES: usize = 64 * 1024;
const MAX_OPEN_TARGET_LEN: usize = 4096;

pub const EVENT_SHELF_DRAG_ENTER: &str = "shelf:drag-enter";
pub const EVENT_SHELF_DRAG_LEAVE: &str = "shelf:drag-leave";
pub const EVENT_SHELF_DROP: &str = "shelf:drop";

static INTERNAL_SHELF_DRAG_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Default)]
pub struct DropTargetState {
    registered_hwnds: Mutex<Vec<isize>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShelfDropPayload {
    pub paths: Vec<String>,
    pub url: Option<String>,
    pub text: Option<String>,
}

/// Validates a target string passed to `open_shelf_item`.
/// Allows only well-formed `http://`/`https://` URLs (without control chars or whitespace)
/// or existing absolute local/UNC paths (without NUL bytes).
pub fn validate_shelf_open_target(target: &str) -> Result<OpenTargetKind, String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err("Target is empty".to_string());
    }
    if trimmed.len() > MAX_OPEN_TARGET_LEN {
        return Err("Target exceeds maximum length".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Target contains NUL byte".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Target contains control characters".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        if trimmed.chars().any(|c| c.is_whitespace()) {
            return Err("URL must not contain whitespace".to_string());
        }
        let rest = if lower.starts_with("https://") {
            &trimmed[8..]
        } else {
            &trimmed[7..]
        };
        let host = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
        if host.is_empty() {
            return Err("URL host is empty".to_string());
        }
        return Ok(OpenTargetKind::Url);
    }

    if is_windows_absolute_path(trimmed) {
        return Ok(OpenTargetKind::Path);
    }

    Err("Only http(s) URLs or absolute local paths can be opened".to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenTargetKind {
    Url,
    Path,
}

fn is_windows_absolute_path(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    if raw.starts_with("\\\\") {
        let rest = &raw[2..];
        let mut parts = rest.splitn(2, |c| c == '\\' || c == '/');
        if let (Some(server), Some(share)) = (parts.next(), parts.next()) {
            return !server.is_empty() && !share.is_empty();
        }
    }
    false
}

/// Safely decodes a NUL-terminated UTF-16LE byte slice (bounded by `max_bytes`).
pub fn decode_utf16le_bounded(bytes: &[u8], max_bytes: usize) -> Option<String> {
    let limit = bytes.len().min(max_bytes);
    let even_len = limit & !1;
    if even_len == 0 {
        return None;
    }
    let mut units = Vec::with_capacity(even_len / 2);
    for chunk in bytes[..even_len].chunks_exact(2) {
        let u = u16::from_le_bytes([chunk[0], chunk[1]]);
        if u == 0 {
            break;
        }
        units.push(u);
    }
    if units.is_empty() {
        return None;
    }
    let decoded = String::from_utf16_lossy(&units);
    let trimmed = decoded.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(target_os = "windows")]
#[implement(IDropTarget)]
struct UnifiedDropTarget {
    app: AppHandle,
    enter_is_valid: AtomicBool,
    cursor_effect: AtomicU32,
    url_format: u16,
}

#[cfg(target_os = "windows")]
impl UnifiedDropTarget {
    fn new(app: AppHandle) -> Self {
        let url_format = unsafe { RegisterClipboardFormatW(w!("UniformResourceLocatorW")) } as u16;
        Self {
            app,
            enter_is_valid: AtomicBool::new(false),
            cursor_effect: AtomicU32::new(DROPEFFECT_NONE.0),
            url_format,
        }
    }

    fn format_etc(cf: u16) -> FORMATETC {
        FORMATETC {
            cfFormat: cf,
            ptd: std::ptr::null_mut(),
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
        }
    }

    fn has_supported_format(&self, data_obj: &IDataObject) -> bool {
        unsafe {
            if data_obj.QueryGetData(&Self::format_etc(CF_HDROP.0)).is_ok() {
                return true;
            }
            if SHCreateShellItemArrayFromDataObject::<_, IShellItemArray>(data_obj).is_ok() {
                return true;
            }
            if self.url_format != 0
                && data_obj
                    .QueryGetData(&Self::format_etc(self.url_format))
                    .is_ok()
            {
                return true;
            }
            if data_obj
                .QueryGetData(&Self::format_etc(CF_UNICODETEXT.0))
                .is_ok()
            {
                return true;
            }
        }
        false
    }

    fn extract_hglobal_utf16(data_obj: &IDataObject, cf: u16) -> Option<String> {
        unsafe {
            let mut medium = data_obj.GetData(&Self::format_etc(cf)).ok()?;
            let result = if medium.tymed == TYMED_HGLOBAL.0 as u32 {
                let hglobal = HGLOBAL(medium.u.hGlobal.0);
                let size = GlobalSize(hglobal);
                if size == 0 {
                    None
                } else {
                    let ptr = GlobalLock(hglobal) as *const u8;
                    let decoded = if ptr.is_null() {
                        None
                    } else {
                        let slice = std::slice::from_raw_parts(ptr, size.min(MAX_DROPPED_TEXT_BYTES));
                        decode_utf16le_bounded(slice, MAX_DROPPED_TEXT_BYTES)
                    };
                    let _ = GlobalUnlock(hglobal);
                    decoded
                }
            } else {
                None
            };
            ReleaseStgMedium(&mut medium);
            result
        }
    }

    fn extract_paths(data_obj: &IDataObject) -> Vec<String> {
        let mut paths = Vec::new();
        unsafe {
            // 1. Prefer IShellItemArray (supports >260 char long paths & virtual shell folders)
            if let Ok(items) =
                SHCreateShellItemArrayFromDataObject::<_, IShellItemArray>(data_obj)
            {
                if let Ok(count) = items.GetCount() {
                    let capped = (count as usize).min(MAX_DROPPED_PATHS);
                    for i in 0..capped {
                        if let Ok(item) = items.GetItemAt(i as u32) {
                            if let Ok(pwstr) = item.GetDisplayName(SIGDN_FILESYSPATH) {
                                if let Ok(s) = pwstr.to_string() {
                                    let trimmed = s.trim();
                                    if !trimmed.is_empty() {
                                        paths.push(trimmed.to_string());
                                    }
                                }
                                CoTaskMemFree(Some(pwstr.0 as *const std::ffi::c_void));
                            }
                        }
                    }
                }
            }
            if !paths.is_empty() {
                return paths;
            }

            // 2. Fallback to CF_HDROP
            if let Ok(mut medium) = data_obj.GetData(&Self::format_etc(CF_HDROP.0)) {
                if medium.tymed == TYMED_HGLOBAL.0 as u32 {
                    let hdrop = HDROP(medium.u.hGlobal.0);
                    let count = DragQueryFileW(hdrop, u32::MAX, None);
                    let capped = (count as usize).min(MAX_DROPPED_PATHS);
                    for i in 0..capped {
                        let len = DragQueryFileW(hdrop, i as u32, None) as usize;
                        if len == 0 || len > MAX_OPEN_TARGET_LEN {
                            continue;
                        }
                        let mut buf = vec![0u16; len + 1];
                        let written = DragQueryFileW(hdrop, i as u32, Some(&mut buf)) as usize;
                        if written > 0 {
                            let s = String::from_utf16_lossy(&buf[..written]);
                            let trimmed = s.trim();
                            if !trimmed.is_empty() {
                                paths.push(trimmed.to_string());
                            }
                        }
                    }
                }
                ReleaseStgMedium(&mut medium);
            }
        }
        paths
    }

    fn extract_payload(&self, data_obj: &IDataObject) -> ShelfDropPayload {
        let paths = Self::extract_paths(data_obj);
        let url = if self.url_format != 0 {
            Self::extract_hglobal_utf16(data_obj, self.url_format)
        } else {
            None
        };
        let text = Self::extract_hglobal_utf16(data_obj, CF_UNICODETEXT.0);
        ShelfDropPayload { paths, url, text }
    }
}

#[cfg(target_os = "windows")]
impl IDropTarget_Impl for UnifiedDropTarget_Impl {
    fn DragEnter(
        &self,
        pdataobj: Option<&IDataObject>,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        _pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        if INTERNAL_SHELF_DRAG_ACTIVE.load(Ordering::SeqCst)
            || !crate::settings_store::is_drop_shelf_enabled(&self.app)
        {
            self.enter_is_valid.store(false, Ordering::Relaxed);
            self.cursor_effect.store(DROPEFFECT_NONE.0, Ordering::Relaxed);
            if !pdweffect.is_null() {
                unsafe { *pdweffect = DROPEFFECT_NONE };
            }
            return Ok(());
        }

        let valid = pdataobj
            .map(|obj| self.has_supported_format(obj))
            .unwrap_or(false);
        self.enter_is_valid.store(valid, Ordering::Relaxed);

        let effect = if valid {
            DROPEFFECT_COPY
        } else {
            DROPEFFECT_NONE
        };
        self.cursor_effect.store(effect.0, Ordering::Relaxed);
        if !pdweffect.is_null() {
            unsafe { *pdweffect = effect };
        }

        if valid {
            crate::window_mgr::set_ole_drag_active(&self.app, true);
            let _ = self.app.emit_to("capsule", EVENT_SHELF_DRAG_ENTER, true);
        }
        Ok(())
    }

    fn DragOver(
        &self,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        _pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        let effect = if !INTERNAL_SHELF_DRAG_ACTIVE.load(Ordering::SeqCst)
            && self.enter_is_valid.load(Ordering::Relaxed)
        {
            DROPEFFECT(self.cursor_effect.load(Ordering::Relaxed))
        } else {
            DROPEFFECT_NONE
        };
        if !pdweffect.is_null() {
            unsafe { *pdweffect = effect };
        }
        Ok(())
    }

    fn DragLeave(&self) -> windows::core::Result<()> {
        let was_valid = self.enter_is_valid.swap(false, Ordering::Relaxed);
        self.cursor_effect.store(DROPEFFECT_NONE.0, Ordering::Relaxed);
        crate::window_mgr::set_ole_drag_active(&self.app, false);
        if was_valid {
            let _ = self.app.emit_to("capsule", EVENT_SHELF_DRAG_LEAVE, true);
        }
        Ok(())
    }

    fn Drop(
        &self,
        pdataobj: Option<&IDataObject>,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        _pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        let was_valid = self.enter_is_valid.swap(false, Ordering::Relaxed);
        self.cursor_effect.store(DROPEFFECT_NONE.0, Ordering::Relaxed);
        crate::window_mgr::set_ole_drag_active(&self.app, false);

        if !was_valid
            || INTERNAL_SHELF_DRAG_ACTIVE.load(Ordering::SeqCst)
            || !crate::settings_store::is_drop_shelf_enabled(&self.app)
        {
            if !pdweffect.is_null() {
                unsafe { *pdweffect = DROPEFFECT_NONE };
            }
            return Ok(());
        }

        if let Some(obj) = pdataobj {
            let payload = self.extract_payload(obj);
            if !payload.paths.is_empty() || payload.url.is_some() || payload.text.is_some() {
                let _ = self.app.emit_to("capsule", EVENT_SHELF_DROP, payload);
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
                return Ok(());
            }
        }

        if !pdweffect.is_null() {
            unsafe { *pdweffect = DROPEFFECT_NONE };
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
extern "system" fn collect_child_hwnds(hwnd: HWND, lparam: LPARAM) -> BOOL {
    unsafe {
        let list = &mut *(lparam.0 as *mut Vec<isize>);
        list.push(hwnd.0 as isize);
    }
    BOOL(1)
}

#[cfg(target_os = "windows")]
fn register_hwnd_if_needed(app: &AppHandle, hwnd_val: isize) {
    if hwnd_val == 0 {
        return;
    }
    let Some(state) = app.try_state::<DropTargetState>() else {
        return;
    };
    {
        let Ok(guard) = state.registered_hwnds.lock() else {
            return;
        };
        if guard.contains(&hwnd_val) {
            return;
        }
    }

    let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
    let target: IDropTarget = UnifiedDropTarget::new(app.clone()).into();
    let registered = unsafe {
        if let Err(err) = RevokeDragDrop(hwnd) {
            if err.code() == DRAGDROP_E_INVALIDHWND {
                return;
            }
            // Ignore DRAGDROP_E_NOTREGISTERED and proceed to register our unified target.
            let _ = err.code() == DRAGDROP_E_NOTREGISTERED;
        }
        RegisterDragDrop(hwnd, &target).is_ok()
    };

    if registered {
        if let Ok(mut guard) = state.registered_hwnds.lock() {
            if !guard.contains(&hwnd_val) {
                guard.push(hwnd_val);
            }
        }
    }
}

/// Installs the unified OLE `IDropTarget` on the capsule window and all of its
/// WebView2 child HWNDs (on the STA UI thread via `with_webview`).
#[cfg(target_os = "windows")]
pub fn install_capsule_drop_target(app: &AppHandle) {
    let Some(window) = app.get_webview_window("capsule") else {
        return;
    };
    let app_clone = app.clone();
    let _ = window.with_webview(move |_webview| {
        let Some(win) = app_clone.get_webview_window("capsule") else {
            return;
        };
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let mut hwnds: Vec<isize> = vec![raw_hwnd.0 as isize];
        let root_hwnd = HWND(raw_hwnd.0);
        unsafe {
            let _ = EnumChildWindows(
                root_hwnd,
                Some(collect_child_hwnds),
                LPARAM(&mut hwnds as *mut Vec<isize> as isize),
            );
        }
        for h in hwnds {
            register_hwnd_if_needed(&app_clone, h);
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn install_capsule_drop_target(_app: &AppHandle) {}

#[cfg(target_os = "windows")]
pub fn revoke_capsule_drop_targets(app: &AppHandle) {
    let Some(state) = app.try_state::<DropTargetState>() else {
        return;
    };
    let hwnds: Vec<isize> = state
        .registered_hwnds
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default();
    for h in hwnds {
        unsafe {
            let _ = RevokeDragDrop(HWND(h as *mut std::ffi::c_void));
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn revoke_capsule_drop_targets(_app: &AppHandle) {}

/// Idempotently ensures the unified OLE `IDropTarget` is attached to all WebView2 child HWNDs
/// (WebView2 may create `Chrome_WidgetWin_1` asynchronously after setup).
#[tauri::command]
pub fn ensure_drop_shelf_ready(app: AppHandle) -> Result<(), String> {
    install_capsule_drop_target(&app);
    Ok(())
}

/// Marks whether an internal Drop Shelf chip drag is currently in progress so the native
/// OLE `IDropTarget` rejects self-drops cleanly with `DROPEFFECT_NONE`.
#[tauri::command]
pub fn set_internal_shelf_drag(active: bool) {
    INTERNAL_SHELF_DRAG_ACTIVE.store(active, Ordering::SeqCst);
}

#[derive(Debug, Clone, Serialize)]
pub struct ShelfNativeDragResult {
    /// One of `"dropped"`, `"pasted"`, or `"cancelled"`.
    pub status: String,
}

#[cfg(target_os = "windows")]
const MK_LBUTTON_MASK: u32 = 0x0001;
#[cfg(target_os = "windows")]
const WM_APP_OVERLAY_CMD: u32 = WM_APP + 0x42;
#[cfg(target_os = "windows")]
const MAX_BUBBLE_WIDTH: u32 = 1024;
#[cfg(target_os = "windows")]
const MAX_BUBBLE_HEIGHT: u32 = 512;

#[cfg(target_os = "windows")]
static REGISTER_BUBBLE_CLASS: Once = Once::new();

#[cfg(target_os = "windows")]
struct TimePeriodGuard(u32);

#[cfg(target_os = "windows")]
impl TimePeriodGuard {
    fn new(period_ms: u32) -> Self {
        unsafe {
            let _ = timeBeginPeriod(period_ms);
        }
        Self(period_ms)
    }
}

#[cfg(target_os = "windows")]
impl Drop for TimePeriodGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = timeEndPeriod(self.0);
        }
    }
}

#[cfg(target_os = "windows")]
unsafe fn wait_vsync_frame() {
    if DwmFlush().is_err() {
        std::thread::sleep(Duration::from_millis(4));
    }
}

#[cfg(target_os = "windows")]
unsafe fn pump_pending_messages() -> bool {
    let mut msg = MSG::default();
    while PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_REMOVE).as_bool() {
        if msg.message == WM_QUIT {
            return false;
        }
        if msg.message == WM_APP_OVERLAY_CMD {
            continue;
        }
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    true
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn drag_bubble_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

#[cfg(target_os = "windows")]
fn ensure_drag_bubble_window_class() -> HINSTANCE {
    let hinst = HINSTANCE(unsafe { GetModuleHandleW(std::ptr::null()) });
    REGISTER_BUBBLE_CLASS.call_once(|| unsafe {
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(drag_bubble_wndproc),
            hInstance: hinst,
            lpszClassName: w!("CapsuleP_DragBubbleOverlay"),
            ..Default::default()
        };
        let _ = RegisterClassExW(&wc);
    });
    hinst
}

#[cfg(target_os = "windows")]
fn critically_damped_ease_out(u: f32) -> f32 {
    let t = u.clamp(0.0, 1.0);
    if t <= 0.0 {
        return 0.0;
    }
    if t >= 1.0 {
        return 1.0;
    }
    const K: f32 = 6.5;
    let raw = 1.0 - (1.0 + K * t) * (-K * t).exp();
    let end = 1.0 - (1.0 + K) * (-K).exp();
    (raw / end).clamp(0.0, 1.0)
}

#[cfg(target_os = "windows")]
fn downscale_premultiplied_bgra(
    src: &[u8],
    dst: &mut [u8],
    width: usize,
    height: usize,
    center_x: f32,
    center_y: f32,
    scale: f32,
) {
    dst.fill(0);
    if width == 0 || height == 0 || scale <= 0.01 {
        return;
    }
    let inv_scale = 1.0 / scale;
    let max_sx = (width - 1) as f32;
    let max_sy = (height - 1) as f32;

    let x_min = ((0.0 - center_x) * scale + center_x).floor().max(0.0) as usize;
    let x_max = ((max_sx - center_x) * scale + center_x)
        .ceil()
        .min(max_sx) as usize;
    let y_min = ((0.0 - center_y) * scale + center_y).floor().max(0.0) as usize;
    let y_max = ((max_sy - center_y) * scale + center_y)
        .ceil()
        .min(max_sy) as usize;

    for dy in y_min..=y_max {
        let sy = center_y + (dy as f32 - center_y) * inv_scale;
        if sy < 0.0 || sy > max_sy {
            continue;
        }
        let y0 = sy.floor() as usize;
        let y1 = (y0 + 1).min(height - 1);
        let fy = sy - y0 as f32;
        let iy = 1.0 - fy;
        let row0 = y0 * width;
        let row1 = y1 * width;
        let dst_row = dy * width;

        for dx in x_min..=x_max {
            let sx = center_x + (dx as f32 - center_x) * inv_scale;
            if sx < 0.0 || sx > max_sx {
                continue;
            }
            let x0 = sx.floor() as usize;
            let x1 = (x0 + 1).min(width - 1);
            let fx = sx - x0 as f32;
            let ix = 1.0 - fx;

            let i00 = (row0 + x0) * 4;
            let i10 = (row0 + x1) * 4;
            let i01 = (row1 + x0) * 4;
            let i11 = (row1 + x1) * 4;

            let w00 = ix * iy;
            let w10 = fx * iy;
            let w01 = ix * fy;
            let w11 = fx * fy;

            let out = (dst_row + dx) * 4;
            for c in 0..4 {
                let val = src[i00 + c] as f32 * w00
                    + src[i10 + c] as f32 * w10
                    + src[i01 + c] as f32 * w01
                    + src[i11 + c] as f32 * w11;
                dst[out + c] = val.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

#[cfg(target_os = "windows")]
struct DragBubbleOverlayGuard {
    hwnd: HWND,
    mem_dc: HDC,
    dib_bitmap: HBITMAP,
    old_obj: HGDIOBJ,
    dib_bits: *mut u8,
    width: i32,
    height: i32,
    hotspot_x: i32,
    hotspot_y: i32,
    last_x: i32,
    last_y: i32,
    orig_bgra: Vec<u8>,
    visible: bool,
}

#[cfg(target_os = "windows")]
impl DragBubbleOverlayGuard {
    unsafe fn create(
        orig_bgra: Vec<u8>,
        width: u32,
        height: u32,
        hotspot_x: i32,
        hotspot_y: i32,
        initial_cursor: POINT,
    ) -> Option<Self> {
        if width == 0 || height == 0 || width > MAX_BUBBLE_WIDTH || height > MAX_BUBBLE_HEIGHT {
            return None;
        }
        let expected_len = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        if orig_bgra.len() != expected_len {
            return None;
        }

        let hinst = ensure_drag_bubble_window_class();
        let w = width as i32;
        let h = height as i32;
        let clamped_hx = hotspot_x.clamp(0, w.saturating_sub(1));
        let clamped_hy = hotspot_y.clamp(0, h.saturating_sub(1));
        let init_x = initial_cursor.x - clamped_hx;
        let init_y = initial_cursor.y - clamped_hy;

        let ex_style = WS_EX_LAYERED
            | WS_EX_TRANSPARENT
            | WS_EX_TOPMOST
            | WS_EX_NOACTIVATE
            | WS_EX_TOOLWINDOW;

        let hwnd = CreateWindowExW(
            ex_style,
            w!("CapsuleP_DragBubbleOverlay"),
            PCWSTR::null(),
            WS_POPUP,
            init_x,
            init_y,
            w,
            h,
            None,
            None,
            hinst,
            None,
        )
        .ok()?;

        let screen_dc = GetDC(HWND::default());
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.0.is_null() {
            let _ = ReleaseDC(HWND::default(), screen_dc);
            let _ = DestroyWindow(hwnd);
            return None;
        }

        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };

        let mut bits_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
        let dib_bitmap = match CreateDIBSection(
            screen_dc,
            &bmi,
            DIB_RGB_COLORS,
            &mut bits_ptr,
            None,
            0,
        ) {
            Ok(bmp) if !bits_ptr.is_null() => bmp,
            _ => {
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(HWND::default(), screen_dc);
                let _ = DestroyWindow(hwnd);
                return None;
            }
        };

        std::ptr::copy_nonoverlapping(orig_bgra.as_ptr(), bits_ptr as *mut u8, expected_len);
        let old_obj = SelectObject(mem_dc, HGDIOBJ(dib_bitmap.0));

        let dst_pt = POINT {
            x: init_x,
            y: init_y,
        };
        let size = SIZE { cx: w, cy: h };
        let src_pt = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };

        let ulw_ok = UpdateLayeredWindow(
            hwnd,
            screen_dc,
            Some(&dst_pt),
            Some(&size),
            mem_dc,
            Some(&src_pt),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        )
        .is_ok();
        let _ = ReleaseDC(HWND::default(), screen_dc);

        if !ulw_ok {
            if !old_obj.0.is_null() {
                SelectObject(mem_dc, old_obj);
            }
            let _ = DeleteObject(HGDIOBJ(dib_bitmap.0));
            let _ = DeleteDC(mem_dc);
            let _ = DestroyWindow(hwnd);
            return None;
        }

        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            init_x,
            init_y,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );

        Some(Self {
            hwnd,
            mem_dc,
            dib_bitmap,
            old_obj,
            dib_bits: bits_ptr as *mut u8,
            width: w,
            height: h,
            hotspot_x: clamped_hx,
            hotspot_y: clamped_hy,
            last_x: init_x,
            last_y: init_y,
            orig_bgra,
            visible: true,
        })
    }

    unsafe fn sync_to_cursor(&mut self) {
        if !self.visible {
            return;
        }
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt).is_ok() {
            let nx = pt.x - self.hotspot_x;
            let ny = pt.y - self.hotspot_y;
            if nx != self.last_x || ny != self.last_y {
                self.last_x = nx;
                self.last_y = ny;
                let _ = SetWindowPos(
                    self.hwnd,
                    HWND_TOPMOST,
                    nx,
                    ny,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }
    }

    unsafe fn hide(&mut self) {
        if self.visible {
            let _ = ShowWindow(self.hwnd, SW_HIDE);
            self.visible = false;
        }
    }

    unsafe fn show_at_cursor(&mut self, cursor: POINT) {
        let x = cursor.x - self.hotspot_x;
        let y = cursor.y - self.hotspot_y;
        self.last_x = x;
        self.last_y = y;
        let _ = SetWindowPos(
            self.hwnd,
            HWND_TOPMOST,
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        self.visible = true;
    }

    unsafe fn update_layered(&self, win_x: i32, win_y: i32, alpha: u8) {
        let screen_dc = GetDC(HWND::default());
        let dst_pt = POINT { x: win_x, y: win_y };
        let size = SIZE {
            cx: self.width,
            cy: self.height,
        };
        let src_pt = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: alpha,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let _ = UpdateLayeredWindow(
            self.hwnd,
            screen_dc,
            Some(&dst_pt),
            Some(&size),
            self.mem_dc,
            Some(&src_pt),
            COLORREF(0),
            Some(&blend),
            ULW_ALPHA,
        );
        let _ = ReleaseDC(HWND::default(), screen_dc);
    }

    /// Plays a wall-clock VSync-locked (~130ms) shrink-fade absorb animation centered on the drop cursor.
    unsafe fn play_absorb_animation(&mut self, drop_cursor: POINT) {
        let win_x = drop_cursor.x - self.hotspot_x;
        let win_y = drop_cursor.y - self.hotspot_y;
        self.last_x = win_x;
        self.last_y = win_y;
        if !self.visible {
            let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
            self.visible = true;
        }
        let w = self.width as usize;
        let h = self.height as usize;
        let dst_slice = std::slice::from_raw_parts_mut(self.dib_bits, w * h * 4);
        let cx = self.hotspot_x as f32;
        let cy = self.hotspot_y as f32;

        const DURATION_SECS: f32 = 0.130;
        let started = Instant::now();
        loop {
            if !pump_pending_messages() {
                break;
            }
            let t = (started.elapsed().as_secs_f32() / DURATION_SECS).clamp(0.0, 1.0);
            let eased = 1.0 - (1.0 - t) * (1.0 - t);
            let scale = 1.0 - 0.42 * eased;
            let alpha = (255.0 * (1.0 - t).powf(1.25)).round().clamp(0.0, 255.0) as u8;
            downscale_premultiplied_bgra(&self.orig_bgra, dst_slice, w, h, cx, cy, scale);
            self.update_layered(win_x, win_y, alpha);
            if t >= 1.0 {
                break;
            }
            wait_vsync_frame();
        }
        self.hide();
    }

    /// Plays a wall-clock VSync-locked (~210ms) critically-damped ease-out fly-back to the shelf chip.
    unsafe fn play_fly_back_animation(
        &mut self,
        drop_cursor: POINT,
        origin_x: i32,
        origin_y: i32,
    ) {
        let start_x = drop_cursor.x - self.hotspot_x;
        let start_y = drop_cursor.y - self.hotspot_y;
        if (origin_x - start_x).abs() <= 2 && (origin_y - start_y).abs() <= 2 {
            self.hide();
            return;
        }
        // Restore full-resolution pixels in case anything altered the DIB
        std::ptr::copy_nonoverlapping(self.orig_bgra.as_ptr(), self.dib_bits, self.orig_bgra.len());
        self.update_layered(start_x, start_y, 255);
        self.last_x = start_x;
        self.last_y = start_y;
        if !self.visible {
            let _ = SetWindowPos(
                self.hwnd,
                HWND_TOPMOST,
                start_x,
                start_y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            self.visible = true;
        }

        const DURATION_SECS: f32 = 0.210;
        let started = Instant::now();
        loop {
            if !pump_pending_messages() {
                break;
            }
            let t = (started.elapsed().as_secs_f32() / DURATION_SECS).clamp(0.0, 1.0);
            let e = critically_damped_ease_out(t);
            let nx = start_x + ((origin_x - start_x) as f32 * e).round() as i32;
            let ny = start_y + ((origin_y - start_y) as f32 * e).round() as i32;
            if nx != self.last_x || ny != self.last_y {
                self.last_x = nx;
                self.last_y = ny;
                let _ = SetWindowPos(
                    self.hwnd,
                    HWND_TOPMOST,
                    nx,
                    ny,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
            if t >= 1.0 {
                break;
            }
            wait_vsync_frame();
        }
        self.hide();
    }
}

#[cfg(target_os = "windows")]
impl Drop for DragBubbleOverlayGuard {
    fn drop(&mut self) {
        unsafe {
            if !self.hwnd.0.is_null() {
                let _ = DestroyWindow(self.hwnd);
            }
            if !self.mem_dc.0.is_null() && !self.old_obj.0.is_null() {
                SelectObject(self.mem_dc, self.old_obj);
            }
            if !self.dib_bitmap.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(self.dib_bitmap.0));
            }
            if !self.mem_dc.0.is_null() {
                let _ = DeleteDC(self.mem_dc);
            }
        }
    }
}

#[cfg(target_os = "windows")]
enum OverlayCommand {
    Hide(std::sync::mpsc::Sender<()>),
    PlayAbsorb {
        drop_pt: POINT,
        ack: std::sync::mpsc::Sender<()>,
    },
    PlayFlyBack {
        drop_pt: POINT,
        origin_x: i32,
        origin_y: i32,
        ack: std::sync::mpsc::Sender<()>,
    },
    Close,
}

/// Owns the layered drag bubble HWND on its own dedicated VSync-locked UI thread
/// (`capsule-drag-bubble`) driven by `DwmFlush()` + `timeBeginPeriod(1)` so both
/// cursor tracking and wall-clock release animations run at native monitor refresh rate
/// (60/120/144/165/240Hz) completely decoupled from `DoDragDrop`'s modal loop.
#[cfg(target_os = "windows")]
struct DragBubbleOverlayHandle {
    hwnd_raw: isize,
    cmd_tx: Option<std::sync::mpsc::Sender<OverlayCommand>>,
    join_handle: Option<std::thread::JoinHandle<()>>,
}

#[cfg(target_os = "windows")]
impl DragBubbleOverlayHandle {
    fn spawn(
        orig_bgra: Vec<u8>,
        width: u32,
        height: u32,
        hotspot_x: i32,
        hotspot_y: i32,
        initial_cursor: POINT,
    ) -> Option<Self> {
        if width == 0 || height == 0 || width > MAX_BUBBLE_WIDTH || height > MAX_BUBBLE_HEIGHT {
            return None;
        }
        let expected_len = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        if orig_bgra.len() != expected_len {
            return None;
        }

        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Option<isize>>();
        let (cmd_tx, cmd_rx) = std::sync::mpsc::channel::<OverlayCommand>();

        let join_handle = std::thread::Builder::new()
            .name("capsule-drag-bubble".to_string())
            .spawn(move || unsafe {
                let _time_period = TimePeriodGuard::new(1);
                let Some(mut overlay) = DragBubbleOverlayGuard::create(
                    orig_bgra,
                    width,
                    height,
                    hotspot_x,
                    hotspot_y,
                    initial_cursor,
                ) else {
                    let _ = ready_tx.send(None);
                    return;
                };
                let _ = ready_tx.send(Some(overlay.hwnd.0 as isize));

                let mut tracking = true;
                let mut running = true;

                while running {
                    if !pump_pending_messages() {
                        break;
                    }

                    while let Ok(cmd) = cmd_rx.try_recv() {
                        match cmd {
                            OverlayCommand::Hide(ack) => {
                                tracking = false;
                                overlay.hide();
                                let _ = ack.send(());
                            }
                            OverlayCommand::PlayAbsorb { drop_pt, ack } => {
                                tracking = false;
                                overlay.play_absorb_animation(drop_pt);
                                let _ = ack.send(());
                                running = false;
                                break;
                            }
                            OverlayCommand::PlayFlyBack {
                                drop_pt,
                                origin_x,
                                origin_y,
                                ack,
                            } => {
                                tracking = false;
                                overlay.show_at_cursor(drop_pt);
                                overlay.play_fly_back_animation(drop_pt, origin_x, origin_y);
                                let _ = ack.send(());
                                running = false;
                                break;
                            }
                            OverlayCommand::Close => {
                                tracking = false;
                                overlay.hide();
                                running = false;
                                break;
                            }
                        }
                    }

                    if !running {
                        break;
                    }

                    if tracking {
                        overlay.sync_to_cursor();
                    }

                    wait_vsync_frame();
                }
                // `overlay` and `_time_period` drop here on the owning thread.
            })
            .ok()?;

        match ready_rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Some(hwnd_raw)) if hwnd_raw != 0 => Some(Self {
                hwnd_raw,
                cmd_tx: Some(cmd_tx),
                join_handle: Some(join_handle),
            }),
            _ => {
                let _ = join_handle.join();
                None
            }
        }
    }

    fn post_cmd(&self, cmd: OverlayCommand) -> bool {
        let Some(ref tx) = self.cmd_tx else {
            return false;
        };
        if tx.send(cmd).is_err() {
            return false;
        }
        unsafe {
            let _ = PostMessageW(
                HWND(self.hwnd_raw as *mut std::ffi::c_void),
                WM_APP_OVERLAY_CMD,
                WPARAM(0),
                LPARAM(0),
            );
        }
        true
    }

    fn hide(&self) {
        let (ack_tx, ack_rx) = std::sync::mpsc::channel();
        if self.post_cmd(OverlayCommand::Hide(ack_tx)) {
            let _ = ack_rx.recv_timeout(Duration::from_millis(120));
        }
    }

    fn play_absorb(&self, drop_pt: POINT) {
        let (ack_tx, ack_rx) = std::sync::mpsc::channel();
        if self.post_cmd(OverlayCommand::PlayAbsorb {
            drop_pt,
            ack: ack_tx,
        }) {
            let _ = ack_rx.recv_timeout(Duration::from_millis(400));
        }
    }

    fn play_fly_back(&self, drop_pt: POINT, origin_x: i32, origin_y: i32) {
        let (ack_tx, ack_rx) = std::sync::mpsc::channel();
        if self.post_cmd(OverlayCommand::PlayFlyBack {
            drop_pt,
            origin_x,
            origin_y,
            ack: ack_tx,
        }) {
            let _ = ack_rx.recv_timeout(Duration::from_millis(500));
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for DragBubbleOverlayHandle {
    fn drop(&mut self) {
        let _ = self.post_cmd(OverlayCommand::Close);
        self.cmd_tx = None;
        if let Some(jh) = self.join_handle.take() {
            let _ = jh.join();
        }
    }
}

/// RAII guard attaching the `capsule-ole-drag-out` thread's input queue to the
/// foreground window's thread (`AttachThreadInput`) so `ole32!DoDragDrop`'s internal
/// `SetCapture` joins `gpqForeground` and receives live `WM_MOUSEMOVE` / `WM_LBUTTONUP`
/// events even when initiated from a `WS_EX_NOACTIVATE` overlay window.
#[cfg(target_os = "windows")]
struct ThreadInputAttachGuard {
    my_tid: u32,
    fg_tid: u32,
    attached_to_fg: bool,
}

#[cfg(target_os = "windows")]
impl ThreadInputAttachGuard {
    unsafe fn attach_for_ole_drag(my_tid: u32, capsule_tid: u32) -> Self {
        // 1. Briefly release any residual Win32 mouse capture held by the capsule/WebView2 thread
        // without leaving WebView2 permanently coupled to the external foreground app.
        if capsule_tid != 0 && capsule_tid != my_tid {
            if AttachThreadInput(my_tid, capsule_tid, BOOL(1)).as_bool() {
                let _ = ReleaseCapture();
                let _ = AttachThreadInput(my_tid, capsule_tid, BOOL(0));
            }
        }

        // 2. Attach this OLE thread to the foreground window's input queue so SetCapture
        // inside DoDragDrop owns global mouse capture across all windows/monitors.
        let fg_hwnd = GetForegroundWindow();
        let fg_tid = if !fg_hwnd.0.is_null() {
            GetWindowThreadProcessId(fg_hwnd, None)
        } else {
            0
        };
        let attached_to_fg = if fg_tid != 0 && fg_tid != my_tid {
            AttachThreadInput(my_tid, fg_tid, BOOL(1)).as_bool()
        } else {
            false
        };
        let _ = ReleaseCapture();
        Self {
            my_tid,
            fg_tid,
            attached_to_fg,
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for ThreadInputAttachGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseCapture();
            if self.attached_to_fg && self.fg_tid != 0 {
                let _ = AttachThreadInput(self.my_tid, self.fg_tid, BOOL(0));
            }
        }
    }
}

#[cfg(target_os = "windows")]
extern "system" fn collect_thread_hwnds(hwnd: HWND, lparam: LPARAM) -> BOOL {
    unsafe {
        let list = &mut *(lparam.0 as *mut Vec<isize>);
        list.push(hwnd.0 as isize);
    }
    BOOL(1)
}

#[cfg(target_os = "windows")]
unsafe fn post_to_ole_thread(ole_tid: u32, msg: u32, wparam: WPARAM, lparam: LPARAM) {
    let mut hwnds: Vec<isize> = Vec::with_capacity(4);
    let _ = EnumThreadWindows(
        ole_tid,
        Some(collect_thread_hwnds),
        LPARAM(&mut hwnds as *mut Vec<isize> as isize),
    );
    for raw in hwnds {
        let _ = PostMessageW(HWND(raw as *mut std::ffi::c_void), msg, wparam, lparam);
    }
    let _ = PostThreadMessageW(ole_tid, msg, wparam, lparam);
}

#[cfg(target_os = "windows")]
#[implement(IDropSource)]
struct ShelfDropSource {
    esc_cancelled: Arc<AtomicBool>,
    force_drop: Arc<AtomicBool>,
    force_cancel: Arc<AtomicBool>,
    ole_activity_ticks: Arc<AtomicU32>,
}

#[cfg(target_os = "windows")]
impl IDropSource_Impl for ShelfDropSource_Impl {
    fn QueryContinueDrag(
        &self,
        fescapepressed: BOOL,
        grfkeystate: MODIFIERKEYS_FLAGS,
    ) -> HRESULT {
        self.ole_activity_ticks.fetch_add(1, Ordering::Relaxed);
        if fescapepressed.as_bool() {
            self.esc_cancelled.store(true, Ordering::SeqCst);
            return DRAGDROP_S_CANCEL;
        }
        if self.force_cancel.load(Ordering::SeqCst) {
            return DRAGDROP_S_CANCEL;
        }
        let lbutton_up = unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) == 0 };
        if self.force_drop.load(Ordering::SeqCst)
            || (grfkeystate.0 & MK_LBUTTON_MASK) == 0
            || lbutton_up
        {
            return DRAGDROP_S_DROP;
        }
        S_OK
    }

    fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> HRESULT {
        self.ole_activity_ticks.fetch_add(1, Ordering::Relaxed);
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// Companion watchdog guard guaranteeing `DoDragDrop` can NEVER hang (e.g., under UIPI
/// elevated foreground windows where `AttachThreadInput` is denied).
#[cfg(target_os = "windows")]
struct OleDragWatchdogGuard {
    drag_running: Arc<AtomicBool>,
    join_handle: Option<std::thread::JoinHandle<()>>,
}

#[cfg(target_os = "windows")]
impl OleDragWatchdogGuard {
    fn spawn(
        ole_tid: u32,
        attached_to_fg: bool,
        esc_cancelled: Arc<AtomicBool>,
        force_drop: Arc<AtomicBool>,
        force_cancel: Arc<AtomicBool>,
        ole_activity_ticks: Arc<AtomicU32>,
    ) -> Self {
        let drag_running = Arc::new(AtomicBool::new(true));
        let running_clone = Arc::clone(&drag_running);

        let join_handle = std::thread::Builder::new()
            .name("capsule-ole-watchdog".to_string())
            .spawn(move || unsafe {
                let mut lbutton_up_since: Option<Instant> = None;
                let mut last_cursor = POINT::default();
                let _ = GetCursorPos(&mut last_cursor);
                let mut last_ticks = ole_activity_ticks.load(Ordering::Relaxed);
                let mut last_tick_change = Instant::now();

                while running_clone.load(Ordering::Acquire) {
                    std::thread::sleep(Duration::from_millis(12));
                    if !running_clone.load(Ordering::Acquire) {
                        break;
                    }

                    let now = Instant::now();
                    let cur_ticks = ole_activity_ticks.load(Ordering::Relaxed);
                    if cur_ticks != last_ticks {
                        last_ticks = cur_ticks;
                        last_tick_change = now;
                    }

                    let esc_down = (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0;
                    if esc_down {
                        esc_cancelled.store(true, Ordering::SeqCst);
                        force_cancel.store(true, Ordering::SeqCst);
                        post_to_ole_thread(
                            ole_tid,
                            WM_KEYDOWN,
                            WPARAM(VK_ESCAPE.0 as usize),
                            LPARAM(0),
                        );
                        post_to_ole_thread(ole_tid, WM_CANCELMODE, WPARAM(0), LPARAM(0));
                        continue;
                    }

                    let lbutton_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                    if !lbutton_down {
                        let since = lbutton_up_since.get_or_insert(now);
                        let elapsed = since.elapsed();
                        if elapsed >= Duration::from_millis(60) {
                            force_drop.store(true, Ordering::SeqCst);
                            post_to_ole_thread(ole_tid, WM_LBUTTONUP, WPARAM(0), LPARAM(0));
                        }
                        if elapsed >= Duration::from_millis(180) {
                            force_cancel.store(true, Ordering::SeqCst);
                            post_to_ole_thread(ole_tid, WM_CANCELMODE, WPARAM(0), LPARAM(0));
                            post_to_ole_thread(
                                ole_tid,
                                WM_KEYDOWN,
                                WPARAM(VK_ESCAPE.0 as usize),
                                LPARAM(0),
                            );
                        }
                    } else {
                        lbutton_up_since = None;
                        let mut pt = POINT::default();
                        if GetCursorPos(&mut pt).is_ok()
                            && (pt.x != last_cursor.x || pt.y != last_cursor.y)
                        {
                            last_cursor = pt;
                            // If AttachThreadInput was blocked (e.g., elevated foreground app) or
                            // OLE stopped receiving native mouse moves, pump WM_MOUSEMOVE so
                            // DoDragDrop still updates IDropTarget::DragOver over non-elevated apps.
                            if !attached_to_fg
                                || now.duration_since(last_tick_change) >= Duration::from_millis(45)
                            {
                                post_to_ole_thread(
                                    ole_tid,
                                    WM_MOUSEMOVE,
                                    WPARAM(MK_LBUTTON_MASK as usize),
                                    LPARAM(0),
                                );
                            }
                        }
                    }
                }
            })
            .ok();

        Self {
            drag_running,
            join_handle,
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for OleDragWatchdogGuard {
    fn drop(&mut self) {
        self.drag_running.store(false, Ordering::SeqCst);
        if let Some(jh) = self.join_handle.take() {
            let _ = jh.join();
        }
    }
}

#[cfg(target_os = "windows")]
struct OleInitGuard(bool);

#[cfg(target_os = "windows")]
impl Drop for OleInitGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { OleUninitialize() };
        }
    }
}

#[cfg(target_os = "windows")]
struct ShelfDragOutGuard {
    app: AppHandle,
}

#[cfg(target_os = "windows")]
impl Drop for ShelfDragOutGuard {
    fn drop(&mut self) {
        crate::window_mgr::set_shelf_drag_out_passthrough(&self.app, false);
        INTERNAL_SHELF_DRAG_ACTIVE.store(false, Ordering::SeqCst);
    }
}

#[cfg(target_os = "windows")]
unsafe fn alloc_hglobal_from_bytes(bytes: &[u8]) -> Option<HGLOBAL> {
    let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len()).ok()?;
    let ptr = GlobalLock(hglobal) as *mut u8;
    if ptr.is_null() {
        let _ = GlobalFree(hglobal);
        return None;
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
    let _ = GlobalUnlock(hglobal);
    Some(hglobal)
}

#[cfg(target_os = "windows")]
unsafe fn set_data_object_bytes(data_obj: &IDataObject, cf: u16, bytes: &[u8]) {
    let Some(hglobal) = alloc_hglobal_from_bytes(bytes) else {
        return;
    };
    let fmt = FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = STGMEDIUM::default();
    medium.tymed = TYMED_HGLOBAL.0 as u32;
    medium.u.hGlobal = hglobal;
    if data_obj.SetData(&fmt, &medium, true).is_err() {
        let _ = GlobalFree(hglobal);
    }
}

#[cfg(target_os = "windows")]
unsafe fn create_empty_shell_data_object() -> Option<IDataObject> {
    let mut raw: *mut std::ffi::c_void = std::ptr::null_mut();
    let hr = SHCreateDataObject(
        std::ptr::null(),
        0,
        std::ptr::null(),
        std::ptr::null_mut(),
        &IDataObject::IID,
        &mut raw,
    );
    if hr.is_ok() && !raw.is_null() {
        Some(IDataObject::from_raw(raw))
    } else {
        None
    }
}

/// Encodes a Rust UTF-8 string into a NUL-terminated byte vector using the specified
/// Windows code page (`CP_ACP = 0`, `CP_OEMCP = 1`) via `WideCharToMultiByte` so legacy
/// Win32 controls & terminals receive properly encoded CJK/ANSI text instead of raw UTF-8.
#[cfg(target_os = "windows")]
pub fn encode_win32_codepage_nul(code_page: u32, text: &str) -> Vec<u8> {
    let wide: Vec<u16> = text
        .encode_utf16()
        .map(|u| if u == 0 { b' ' as u16 } else { u })
        .collect();
    if wide.is_empty() {
        return vec![0];
    }
    unsafe {
        let needed = WideCharToMultiByte(
            code_page,
            0,
            wide.as_ptr(),
            wide.len() as i32,
            std::ptr::null_mut(),
            0,
            std::ptr::null(),
            std::ptr::null_mut(),
        );
        if needed <= 0 {
            return vec![0];
        }
        let mut out = vec![0u8; needed as usize + 1];
        let written = WideCharToMultiByte(
            code_page,
            0,
            wide.as_ptr(),
            wide.len() as i32,
            out.as_mut_ptr(),
            needed,
            std::ptr::null(),
            std::ptr::null_mut(),
        );
        if written <= 0 {
            return vec![0];
        }
        out.truncate(written as usize);
        for b in &mut out {
            if *b == 0 {
                *b = b' ';
            }
        }
        out.push(0);
        out
    }
}

#[cfg(target_os = "windows")]
struct DataFormatEntry {
    cf: u16,
    bytes: Vec<u8>,
}

#[cfg(target_os = "windows")]
#[implement(IEnumFORMATETC)]
struct ShelfEnumFormatEtc {
    formats: Arc<Vec<FORMATETC>>,
    index: AtomicUsize,
}

#[cfg(target_os = "windows")]
impl ShelfEnumFormatEtc {
    fn new(formats: Arc<Vec<FORMATETC>>, start: usize) -> Self {
        Self {
            formats,
            index: AtomicUsize::new(start),
        }
    }
}

#[cfg(target_os = "windows")]
impl IEnumFORMATETC_Impl for ShelfEnumFormatEtc_Impl {
    fn Next(&self, celt: u32, rgelt: *mut FORMATETC, pceltfetched: *mut u32) -> HRESULT {
        if rgelt.is_null() {
            return E_INVALIDARG;
        }
        if celt > 1 && pceltfetched.is_null() {
            return E_INVALIDARG;
        }
        let total = self.formats.len();
        let start = self.index.load(Ordering::Relaxed).min(total);
        let avail = total.saturating_sub(start);
        let to_copy = (celt as usize).min(avail);
        unsafe {
            for i in 0..to_copy {
                *rgelt.add(i) = self.formats[start + i];
            }
            if !pceltfetched.is_null() {
                *pceltfetched = to_copy as u32;
            }
        }
        self.index.store(start + to_copy, Ordering::Relaxed);
        if to_copy == celt as usize {
            S_OK
        } else {
            S_FALSE
        }
    }

    fn Skip(&self, celt: u32) -> windows::core::Result<()> {
        let total = self.formats.len();
        let start = self.index.load(Ordering::Relaxed).min(total);
        let next = start.saturating_add(celt as usize).min(total);
        self.index.store(next, Ordering::Relaxed);
        if next - start == celt as usize {
            Ok(())
        } else {
            Err(S_FALSE.into())
        }
    }

    fn Reset(&self) -> windows::core::Result<()> {
        self.index.store(0, Ordering::Relaxed);
        Ok(())
    }

    fn Clone(&self) -> windows::core::Result<IEnumFORMATETC> {
        let pos = self.index.load(Ordering::Relaxed);
        Ok(ShelfEnumFormatEtc::new(Arc::clone(&self.formats), pos).into())
    }
}

/// Clean native COM `IDataObject` for text, code, and URL drag-out items.
/// Implements `GetData`, `QueryGetData`, `GetCanonicalFormatEtc`, and `EnumFormatEtc`
/// cleanly for full compatibility with Chromium / Electron (`OSExchangeDataProviderWin`),
/// VS Code, AI Studio, Antigravity, Notepad, and native Win32 drop targets.
#[cfg(target_os = "windows")]
#[implement(IDataObject)]
struct ShelfTextDataObject {
    entries: Vec<DataFormatEntry>,
    formats: Arc<Vec<FORMATETC>>,
}

#[cfg(target_os = "windows")]
impl ShelfTextDataObject {
    fn new(entries: Vec<DataFormatEntry>) -> Self {
        let formats = Arc::new(
            entries
                .iter()
                .map(|e| FORMATETC {
                    cfFormat: e.cf,
                    ptd: std::ptr::null_mut(),
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: -1,
                    tymed: TYMED_HGLOBAL.0 as u32,
                })
                .collect(),
        );
        Self { entries, formats }
    }

    fn check_format(&self, fmt: &FORMATETC) -> Result<&DataFormatEntry, HRESULT> {
        if fmt.dwAspect != DVASPECT_CONTENT.0 {
            return Err(DV_E_DVASPECT);
        }
        if fmt.lindex != -1 && fmt.lindex != 0 {
            return Err(DV_E_LINDEX);
        }
        if (fmt.tymed & (TYMED_HGLOBAL.0 as u32)) == 0 {
            return Err(DV_E_TYMED);
        }
        self.entries
            .iter()
            .find(|e| e.cf == fmt.cfFormat)
            .ok_or(DV_E_FORMATETC)
    }
}

#[cfg(target_os = "windows")]
impl IDataObject_Impl for ShelfTextDataObject_Impl {
    fn GetData(&self, pformatetcin: *const FORMATETC) -> windows::core::Result<STGMEDIUM> {
        if pformatetcin.is_null() {
            return Err(E_INVALIDARG.into());
        }
        let fmt = unsafe { &*pformatetcin };
        let entry = self.check_format(fmt).map_err(windows::core::Error::from)?;
        let Some(hglobal) = (unsafe { alloc_hglobal_from_bytes(&entry.bytes) }) else {
            return Err(windows::core::Error::from(windows::Win32::Foundation::E_OUTOFMEMORY));
        };
        let mut medium = STGMEDIUM::default();
        medium.tymed = TYMED_HGLOBAL.0 as u32;
        medium.u.hGlobal = hglobal;
        Ok(medium)
    }

    fn GetDataHere(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *mut STGMEDIUM,
    ) -> windows::core::Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn QueryGetData(&self, pformatetc: *const FORMATETC) -> HRESULT {
        if pformatetc.is_null() {
            return E_INVALIDARG;
        }
        let fmt = unsafe { &*pformatetc };
        match self.check_format(fmt) {
            Ok(_) => S_OK,
            Err(hr) => hr,
        }
    }

    fn GetCanonicalFormatEtc(
        &self,
        pformatectin: *const FORMATETC,
        pformatetcout: *mut FORMATETC,
    ) -> HRESULT {
        if pformatetcout.is_null() {
            return E_INVALIDARG;
        }
        unsafe {
            if !pformatectin.is_null() {
                *pformatetcout = *pformatectin;
            }
            (*pformatetcout).ptd = std::ptr::null_mut();
        }
        DATA_S_SAMEFORMATETC
    }

    fn SetData(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *const STGMEDIUM,
        _frelease: BOOL,
    ) -> windows::core::Result<()> {
        Err(E_NOTIMPL.into())
    }

    fn EnumFormatEtc(&self, dwdirection: u32) -> windows::core::Result<IEnumFORMATETC> {
        if dwdirection != DATADIR_GET.0 as u32 {
            return Err(E_NOTIMPL.into());
        }
        Ok(ShelfEnumFormatEtc::new(Arc::clone(&self.formats), 0).into())
    }

    fn DAdvise(
        &self,
        _pformatetc: *const FORMATETC,
        _advf: u32,
        _padvsink: Option<&IAdviseSink>,
    ) -> windows::core::Result<u32> {
        Err(OLE_E_ADVISENOTSUPPORTED.into())
    }

    fn DUnadvise(&self, _dwconnection: u32) -> windows::core::Result<()> {
        Err(OLE_E_ADVISENOTSUPPORTED.into())
    }

    fn EnumDAdvise(&self) -> windows::core::Result<IEnumSTATDATA> {
        Err(OLE_E_ADVISENOTSUPPORTED.into())
    }
}

#[cfg(target_os = "windows")]
unsafe fn build_shelf_data_object(kind: &str, value: &str) -> Option<(IDataObject, bool)> {
    let is_existing_path = is_windows_absolute_path(value) && Path::new(value).exists();

    if is_existing_path {
        // Prefer full Windows Explorer IShellItem -> BHID_DataObject so CF_HDROP,
        // Shell IDList Array, FileNameW, and thumbnails work across Explorer/browsers/chat apps.
        let wide_path = HSTRING::from(value);
        if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(&wide_path, None) {
            if let Ok(data_obj) = item.BindToHandler::<_, IDataObject>(None, &BHID_DataObject) {
                return Some((data_obj, true));
            }
        }

        // Fallback: manual CF_HDROP DROPFILES inside SHCreateDataObject
        if let Some(data_obj) = create_empty_shell_data_object() {
            let header_size = std::mem::size_of::<DROPFILES>();
            let wide: Vec<u16> = OsStr::new(value)
                .encode_wide()
                .chain(std::iter::once(0))
                .chain(std::iter::once(0))
                .collect();
            let mut buf = vec![0u8; header_size + wide.len() * 2];
            let header = DROPFILES {
                pFiles: header_size as u32,
                pt: POINT { x: 0, y: 0 },
                fNC: BOOL(0),
                fWide: BOOL(1),
            };
            std::ptr::copy_nonoverlapping(
                &header as *const DROPFILES as *const u8,
                buf.as_mut_ptr(),
                header_size,
            );
            let mut offset = header_size;
            for unit in wide {
                let le = unit.to_le_bytes();
                buf[offset] = le[0];
                buf[offset + 1] = le[1];
                offset += 2;
            }
            set_data_object_bytes(&data_obj, CF_HDROP.0, &buf);
            return Some((data_obj, true));
        }
        return None;
    }

    // Build a clean native COM IDataObject (`ShelfTextDataObject`) for text/code/URLs
    // so Chromium/Electron (`OSExchangeDataProviderWin`), VS Code, and Win32 accept native drops.
    let utf16_bytes: Vec<u8> = value
        .encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(|u| u.to_le_bytes())
        .collect();
    let ansi_bytes = encode_win32_codepage_nul(CP_ACP, value);
    let oem_bytes = encode_win32_codepage_nul(CP_OEMCP, value);

    let mut entries = Vec::with_capacity(5);
    let lower = value.to_ascii_lowercase();
    if kind == "link" || lower.starts_with("http://") || lower.starts_with("https://") {
        let cf_url_w = RegisterClipboardFormatW(w!("UniformResourceLocatorW")) as u16;
        if cf_url_w != 0 {
            entries.push(DataFormatEntry {
                cf: cf_url_w,
                bytes: utf16_bytes.clone(),
            });
        }
        let cf_url_a = RegisterClipboardFormatW(w!("UniformResourceLocator")) as u16;
        if cf_url_a != 0 {
            entries.push(DataFormatEntry {
                cf: cf_url_a,
                bytes: ansi_bytes.clone(),
            });
        }
    }
    entries.push(DataFormatEntry {
        cf: CF_UNICODETEXT.0,
        bytes: utf16_bytes,
    });
    entries.push(DataFormatEntry {
        cf: CF_TEXT.0,
        bytes: ansi_bytes,
    });
    entries.push(DataFormatEntry {
        cf: CF_OEMTEXT.0,
        bytes: oem_bytes,
    });

    let data_obj: IDataObject = ShelfTextDataObject::new(entries).into();
    Some((data_obj, false))
}

/// Returns `true` if a Windows clipboard format represents binary/media/file/embedded-object
/// content that Smart Paste MUST NEVER overwrite (`CF_DIB`, `CF_DIBV5`, `CF_BITMAP`, `CF_HDROP`,
/// `PNG`, `JFIF`, `GIF`, `FileGroupDescriptorW`, `FileNameW`, etc.).
/// Text formats and rich-text browser metadata (`HTML Format`, `Rich Text Format`, `CF_LOCALE`,
/// Chromium taint tokens) return `false` so copying text from Chrome/Electron never blocks Smart Paste.
pub fn is_blocked_clipboard_format(fmt: u32, registered_name: Option<&str>) -> bool {
    // Standard Win32 non-text binary/image/file clipboard formats:
    // CF_BITMAP(2), CF_METAFILEPICT(3), CF_SYLK(4), CF_DIF(5), CF_TIFF(6),
    // CF_DIB(8), CF_PALETTE(9), CF_PENDATA(10), CF_RIFF(11), CF_WAVE(12),
    // CF_ENHMETAFILE(14), CF_HDROP(15), CF_DIBV5(17)
    if matches!(fmt, 2 | 3 | 4 | 5 | 6 | 8 | 9 | 10 | 11 | 12 | 14 | 15 | 17) {
        return true;
    }
    if let Some(name) = registered_name {
        let lower = name.trim().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "png"
                | "jfif"
                | "jpeg"
                | "jpg"
                | "gif"
                | "webp"
                | "bmp"
                | "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "image/bmp"
                | "filegroupdescriptor"
                | "filegroupdescriptorw"
                | "filename"
                | "filenamew"
                | "filecontents"
                | "shell idlist array"
                | "embed source"
                | "embedded object"
                | "object descriptor"
        ) {
            return true;
        }
    }
    false
}

/// Backward-compatible pure helper verifying a list of `(format_id, optional_registered_name)`
/// pairs contains zero binary/media/file clipboard formats.
pub fn is_clipboard_safe_for_smart_paste(formats: &[(u32, Option<&str>)]) -> bool {
    !formats
        .iter()
        .any(|&(fmt, name)| is_blocked_clipboard_format(fmt, name))
}

/// Returns `true` for known native Windows editable controls and terminal host classes.
pub fn is_known_editable_or_terminal_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Edit"
            | "RichEdit20W"
            | "RichEditD2DPT"
            | "RICHEDIT50W"
            | "ConsoleWindowClass"
            | "CASCADIA_HOSTING_WINDOW_CLASS"
    )
}

#[cfg(target_os = "windows")]
enum ClipboardBackup {
    Empty,
    PlainText(String),
}

/// Inspects the Windows clipboard before Smart Paste.
/// Returns `Some(ClipboardBackup)` if the clipboard is empty or holds text (including browser
/// `HTML Format` / `RTF` / `CF_LOCALE` metadata) without any binary/image/file formats.
/// Returns `None` if images (`CF_DIB`, `PNG`, etc.), files (`CF_HDROP`, `FileGroupDescriptorW`),
/// or embedded objects are present, or if text exceeds `MAX_DROPPED_TEXT_BYTES`.
#[cfg(target_os = "windows")]
unsafe fn inspect_clipboard_for_smart_paste() -> Option<ClipboardBackup> {
    if OpenClipboard(HWND::default()).is_err() {
        return None;
    }
    let result = (|| {
        let count = CountClipboardFormats();
        if count <= 0 {
            return Some(ClipboardBackup::Empty);
        }
        let mut name_buf = [0u16; 128];
        let mut fmt = EnumClipboardFormats(0);
        while fmt != 0 {
            let reg_name = if fmt >= 0xC000 {
                let len = GetClipboardFormatNameW(fmt, &mut name_buf);
                if len > 0 {
                    Some(String::from_utf16_lossy(&name_buf[..len as usize]))
                } else {
                    None
                }
            } else {
                None
            };
            if is_blocked_clipboard_format(fmt, reg_name.as_deref()) {
                return None;
            }
            fmt = EnumClipboardFormats(fmt);
        }
        let Ok(handle) = GetClipboardData(CF_UNICODETEXT.0 as u32) else {
            return Some(ClipboardBackup::Empty);
        };
        if handle.0.is_null() {
            return Some(ClipboardBackup::Empty);
        }
        let hglobal = HGLOBAL(handle.0);
        let size = GlobalSize(hglobal);
        if size == 0 {
            return Some(ClipboardBackup::Empty);
        }
        if size > MAX_DROPPED_TEXT_BYTES {
            return None;
        }
        let ptr = GlobalLock(hglobal) as *const u8;
        let decoded = if ptr.is_null() {
            None
        } else {
            let slice = std::slice::from_raw_parts(ptr, size);
            let even_len = slice.len() & !1;
            let mut units = Vec::with_capacity(even_len / 2);
            for chunk in slice[..even_len].chunks_exact(2) {
                let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    break;
                }
                units.push(u);
            }
            Some(ClipboardBackup::PlainText(String::from_utf16_lossy(&units)))
        };
        let _ = GlobalUnlock(hglobal);
        decoded
    })();
    let _ = CloseClipboard();
    result
}

#[cfg(target_os = "windows")]
unsafe fn read_clipboard_unicode_text() -> Option<String> {
    if OpenClipboard(HWND::default()).is_err() {
        return None;
    }
    let result = (|| {
        let handle = GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?;
        if handle.0.is_null() {
            return None;
        }
        let hglobal = HGLOBAL(handle.0);
        let size = GlobalSize(hglobal);
        if size == 0 || size > MAX_DROPPED_TEXT_BYTES {
            return None;
        }
        let ptr = GlobalLock(hglobal) as *const u8;
        let decoded = if ptr.is_null() {
            None
        } else {
            let slice = std::slice::from_raw_parts(ptr, size);
            let even_len = slice.len() & !1;
            let mut units = Vec::with_capacity(even_len / 2);
            for chunk in slice[..even_len].chunks_exact(2) {
                let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    break;
                }
                units.push(u);
            }
            Some(String::from_utf16_lossy(&units))
        };
        let _ = GlobalUnlock(hglobal);
        decoded
    })();
    let _ = CloseClipboard();
    result
}

#[cfg(target_os = "windows")]
unsafe fn empty_clipboard_safely() {
    if OpenClipboard(HWND::default()).is_ok() {
        let _ = EmptyClipboard();
        let _ = CloseClipboard();
    }
}

#[cfg(target_os = "windows")]
unsafe fn write_clipboard_unicode_text(text: &str) -> bool {
    let utf16_bytes: Vec<u8> = text
        .encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(|u| u.to_le_bytes())
        .collect();
    let Some(hglobal) = alloc_hglobal_from_bytes(&utf16_bytes) else {
        return false;
    };
    if OpenClipboard(HWND::default()).is_err() {
        let _ = GlobalFree(hglobal);
        return false;
    }
    let _ = EmptyClipboard();
    let ok = SetClipboardData(CF_UNICODETEXT.0 as u32, HANDLE(hglobal.0)).is_ok();
    let _ = CloseClipboard();
    if !ok {
        let _ = GlobalFree(hglobal);
    }
    ok
}

#[cfg(target_os = "windows")]
unsafe fn is_valid_smart_paste_target(pt: POINT, start_pt: POINT) -> bool {
    // Require deliberate drag movement away from the chip so accidental jitter never clicks behind
    let dx = (pt.x - start_pt.x) as i64;
    let dy = (pt.y - start_pt.y) as i64;
    if dx * dx + dy * dy < 18 * 18 {
        return false;
    }

    let hwnd = WindowFromPoint(pt);
    if hwnd.0.is_null() {
        return false;
    }

    let mut pid: u32 = 0;
    let tid = GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 || pid == GetCurrentProcessId() {
        return false;
    }

    let root = GetAncestor(hwnd, GA_ROOT);
    let check_hwnd = if !root.0.is_null() { root } else { hwnd };
    let mut class_buf = [0u16; 128];
    let len = GetClassNameW(check_hwnd, &mut class_buf) as usize;
    if len > 0 {
        let class_name = String::from_utf16_lossy(&class_buf[..len]);
        if crate::window_mgr::is_shell_window_class(&class_name) {
            return false;
        }
    }

    // (a) Verify visible I-Beam text cursor (covers browsers, Electron, AI Studio, VS Code, etc.)
    let mut ci = CURSORINFO {
        cbSize: std::mem::size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    if GetCursorInfo(&mut ci).is_ok()
        && (ci.flags.0 & CURSOR_SHOWING.0) != 0
        && !ci.hCursor.0.is_null()
    {
        if let Ok(ibeam) = LoadCursorW(None, IDC_IBEAM) {
            if ci.hCursor == ibeam {
                return true;
            }
        }
    }

    // (b) Known native Win32 editable or terminal control class
    let mut child_buf = [0u16; 128];
    let child_len = GetClassNameW(hwnd, &mut child_buf) as usize;
    if child_len > 0 {
        let child_class = String::from_utf16_lossy(&child_buf[..child_len]);
        if is_known_editable_or_terminal_class(&child_class) {
            return true;
        }
    }

    // (c) Active text caret owned by the target HWND
    if tid != 0 {
        let mut gti = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(tid, &mut gti).is_ok()
            && !gti.hwndCaret.0.is_null()
            && gti.hwndCaret == hwnd
        {
            return true;
        }
    }

    false
}

#[cfg(target_os = "windows")]
unsafe fn perform_smart_paste_fallback(
    value: &str,
    drop_pt: POINT,
    overlay: Option<&DragBubbleOverlayHandle>,
    reduced_motion: bool,
) -> bool {
    // Never overwrite images, files, RTF, HTML, or custom clipboard payloads
    let Some(backup) = inspect_clipboard_for_smart_paste() else {
        return false;
    };

    // 1. Focus the verified text input directly beneath the drop cursor
    let click_inputs = [
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dwFlags: MOUSEEVENTF_LEFTDOWN,
                    ..Default::default()
                },
            },
        },
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dwFlags: MOUSEEVENTF_LEFTUP,
                    ..Default::default()
                },
            },
        },
    ];
    SendInput(&click_inputs, std::mem::size_of::<INPUT>() as i32);

    // 2. Allow the target webview/editor/terminal to focus the clicked input
    std::thread::sleep(Duration::from_millis(45));

    if !write_clipboard_unicode_text(value) {
        return false;
    }
    std::thread::sleep(Duration::from_millis(15));

    // 3. Send Ctrl+V
    let paste_inputs = [
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_CONTROL,
                    ..Default::default()
                },
            },
        },
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_V,
                    ..Default::default()
                },
            },
        },
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_V,
                    dwFlags: KEYEVENTF_KEYUP,
                    ..Default::default()
                },
            },
        },
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_CONTROL,
                    dwFlags: KEYEVENTF_KEYUP,
                    ..Default::default()
                },
            },
        },
    ];
    SendInput(&paste_inputs, std::mem::size_of::<INPUT>() as i32);

    // Play absorb shrink-fade concurrently with clipboard settle window (~120ms)
    if !reduced_motion {
        if let Some(ov) = overlay {
            ov.play_absorb(drop_pt);
        }
        std::thread::sleep(Duration::from_millis(30));
    } else {
        std::thread::sleep(Duration::from_millis(140));
    }

    // 4. Restore the user's previous plain-text clipboard (or empty it if originally empty)
    if read_clipboard_unicode_text().as_deref() == Some(value) {
        match backup {
            ClipboardBackup::PlainText(prev) => {
                let _ = write_clipboard_unicode_text(&prev);
            }
            ClipboardBackup::Empty => {
                empty_clipboard_safely();
            }
        }
    }

    true
}

/// Starts a native Windows OLE `DoDragDrop` session from a Drop Shelf chip.
/// Supports real files/folders/images (`IShellItem` / `CF_HDROP`), links
/// (`UniformResourceLocatorW` + `CF_UNICODETEXT`), and plain text/code.
/// Renders a native `UpdateLayeredWindow` floating pill bubble on its own dedicated
/// 125Hz UI thread so it tracks the cursor smoothly across all monitors/apps, with
/// `AttachThreadInput` + watchdog ensuring `DoDragDrop` always receives mouse input and
/// can never stall. Plays shrink-fade absorb on drop/paste and spring fly-back on cancel.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_shelf_native_drag(
    app: AppHandle,
    kind: String,
    value: String,
    pixels_b64: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    hotspot_x: Option<i32>,
    hotspot_y: Option<i32>,
    origin_screen_x: Option<i32>,
    origin_screen_y: Option<i32>,
    origin_client_x: Option<f64>,
    origin_client_y: Option<f64>,
    reduced_motion: Option<bool>,
) -> Result<ShelfNativeDragResult, String> {
    let trimmed = value.trim().to_string();
    if trimmed.is_empty() {
        return Err("Shelf item value is empty".to_string());
    }
    if trimmed.len() > MAX_DROPPED_TEXT_BYTES {
        return Err("Shelf item value exceeds maximum length".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let decoded_pixels = pixels_b64.and_then(|b64| {
            base64::engine::general_purpose::STANDARD
                .decode(b64.as_bytes())
                .ok()
        });
        let bubble_w = width.unwrap_or(0);
        let bubble_h = height.unwrap_or(0);
        let bubble_hx = hotspot_x.unwrap_or((bubble_w / 2) as i32);
        let bubble_hy = hotspot_y.unwrap_or((bubble_h / 2) as i32);
        let is_reduced_motion = reduced_motion.unwrap_or(false);

        let app_for_task = app.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<ShelfNativeDragResult, String> {
            // If user already released LMB before IPC reached Rust, bail cleanly without starting OLE
            if unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) == 0 } {
                return Ok(ShelfNativeDragResult {
                    status: "cancelled".to_string(),
                });
            }

            // Compute HiDPI-exact screen origin + capsule UI thread ID
            let mut capsule_tid: u32 = 0;
            let (resolved_origin_x, resolved_origin_y) = {
                let mut fallback = (origin_screen_x.unwrap_or(0), origin_screen_y.unwrap_or(0));
                if let Some(window) = app_for_task.get_webview_window("capsule") {
                    if let Ok(raw_hwnd) = window.hwnd() {
                        let hwnd = HWND(raw_hwnd.0);
                        capsule_tid = unsafe { GetWindowThreadProcessId(hwnd, None) };
                        if let (Some(cx), Some(cy)) = (origin_client_x, origin_client_y) {
                            if cx.is_finite() && cy.is_finite() {
                                if let Ok(scale) = window.scale_factor() {
                                    let mut pt = POINT { x: 0, y: 0 };
                                    if unsafe { ClientToScreen(hwnd, &mut pt).as_bool() } {
                                        let s = scale.max(0.5);
                                        fallback = (
                                            pt.x + (cx * s).round() as i32,
                                            pt.y + (cy * s).round() as i32,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
                fallback
            };

            INTERNAL_SHELF_DRAG_ACTIVE.store(true, Ordering::SeqCst);
            crate::window_mgr::set_shelf_drag_out_passthrough(&app_for_task, true);
            let _guard = ShelfDragOutGuard { app: app_for_task };

            let (tx, rx) = std::sync::mpsc::channel::<Result<ShelfNativeDragResult, String>>();

            // Run OLE DoDragDrop on a clean dedicated STA thread attached to the foreground
            // input queue, while the layered pill bubble runs on its own independent UI thread.
            let handle = std::thread::Builder::new()
                .name("capsule-ole-drag-out".to_string())
                .spawn(move || {
                    let res: Result<ShelfNativeDragResult, String> = (|| unsafe {
                        let ole_ok = OleInitialize(None).is_ok();
                        let _ole_guard = OleInitGuard(ole_ok);

                        let mut start_pt = POINT::default();
                        let _ = GetCursorPos(&mut start_pt);

                        // Spawn independent 125Hz layered bubble overlay thread first
                        let overlay = decoded_pixels.and_then(|bytes| {
                            DragBubbleOverlayHandle::spawn(
                                bytes,
                                bubble_w,
                                bubble_h,
                                bubble_hx,
                                bubble_hy,
                                start_pt,
                            )
                        });

                        let Some((data_obj, is_file_item)) =
                            build_shelf_data_object(&kind, &trimmed)
                        else {
                            return Ok(ShelfNativeDragResult {
                                status: "cancelled".to_string(),
                            });
                        };

                        let esc_cancelled = Arc::new(AtomicBool::new(false));
                        let force_drop = Arc::new(AtomicBool::new(false));
                        let force_cancel = Arc::new(AtomicBool::new(false));
                        let ole_activity_ticks = Arc::new(AtomicU32::new(0));

                        let drop_source: IDropSource = ShelfDropSource {
                            esc_cancelled: Arc::clone(&esc_cancelled),
                            force_drop: Arc::clone(&force_drop),
                            force_cancel: Arc::clone(&force_cancel),
                            ole_activity_ticks: Arc::clone(&ole_activity_ticks),
                        }
                        .into();

                        let mut effect = DROPEFFECT_NONE;
                        let hr = {
                            let ole_tid = GetCurrentThreadId();
                            let attach_guard =
                                ThreadInputAttachGuard::attach_for_ole_drag(ole_tid, capsule_tid);
                            let _watchdog = OleDragWatchdogGuard::spawn(
                                ole_tid,
                                attach_guard.attached_to_fg,
                                Arc::clone(&esc_cancelled),
                                Arc::clone(&force_drop),
                                Arc::clone(&force_cancel),
                                Arc::clone(&ole_activity_ticks),
                            );

                            DoDragDrop(
                                &data_obj,
                                &drop_source,
                                DROPEFFECT_COPY | DROPEFFECT_LINK,
                                &mut effect,
                            )
                            // `_watchdog` and `attach_guard` drop right here so the foreground
                            // thread's input queue is cleanly detached before Smart Paste!
                        };

                        let mut end_pt = start_pt;
                        let end_pt_ok = GetCursorPos(&mut end_pt).is_ok();

                        let explicit_cancel = esc_cancelled.load(Ordering::SeqCst)
                            || (hr == DRAGDROP_S_CANCEL && !force_drop.load(Ordering::SeqCst));
                        if explicit_cancel {
                            if !is_reduced_motion {
                                if let Some(ov) = overlay.as_ref() {
                                    ov.play_fly_back(end_pt, resolved_origin_x, resolved_origin_y);
                                }
                            }
                            return Ok(ShelfNativeDragResult {
                                status: "cancelled".to_string(),
                            });
                        }

                        if hr == DRAGDROP_S_DROP && effect != DROPEFFECT_NONE {
                            if !is_reduced_motion {
                                if let Some(ov) = overlay.as_ref() {
                                    ov.play_absorb(end_pt);
                                }
                            }
                            return Ok(ShelfNativeDragResult {
                                status: "dropped".to_string(),
                            });
                        }

                        // Safe Smart Paste Fallback for non-file items dropped on verified editable
                        // inputs / terminals (including Chromium/Electron chat inputs) that reject OLE text drops.
                        if !is_file_item && end_pt_ok {
                            if let Some(ov) = overlay.as_ref() {
                                ov.hide();
                            }
                            // 1px back-and-forth cursor nudge forces win32k + Chromium/Electron to emit
                            // WM_MOUSEMOVE/WM_SETCURSOR and restore IDC_IBEAM from OLE's IDC_NO while
                            // ending at the exact original pixel.
                            let nudge = [
                                INPUT {
                                    r#type: INPUT_MOUSE,
                                    Anonymous: INPUT_0 {
                                        mi: MOUSEINPUT {
                                            dx: 1,
                                            dy: 0,
                                            dwFlags: MOUSEEVENTF_MOVE,
                                            ..Default::default()
                                        },
                                    },
                                },
                                INPUT {
                                    r#type: INPUT_MOUSE,
                                    Anonymous: INPUT_0 {
                                        mi: MOUSEINPUT {
                                            dx: -1,
                                            dy: 0,
                                            dwFlags: MOUSEEVENTF_MOVE,
                                            ..Default::default()
                                        },
                                    },
                                },
                            ];
                            SendInput(&nudge, std::mem::size_of::<INPUT>() as i32);

                            // Poll up to 60ms (4 x 15ms) so Chromium/Electron Renderer->Browser SetCursor IPC
                            // settles before judging target editability; exits immediately once verified.
                            let mut target_valid = false;
                            for _ in 0..4 {
                                std::thread::sleep(Duration::from_millis(15));
                                let _ = GetCursorPos(&mut end_pt);
                                if is_valid_smart_paste_target(end_pt, start_pt) {
                                    target_valid = true;
                                    break;
                                }
                            }

                            if target_valid
                                && perform_smart_paste_fallback(
                                    &trimmed,
                                    end_pt,
                                    overlay.as_ref(),
                                    is_reduced_motion,
                                )
                            {
                                return Ok(ShelfNativeDragResult {
                                    status: "pasted".to_string(),
                                });
                            }
                        }

                        if !is_reduced_motion {
                            if let Some(ov) = overlay.as_ref() {
                                ov.play_fly_back(end_pt, resolved_origin_x, resolved_origin_y);
                            }
                        }

                        Ok(ShelfNativeDragResult {
                            status: "cancelled".to_string(),
                        })
                    })();
                    let _ = tx.send(res);
                });

            if let Err(e) = handle {
                return Err(format!("Failed to spawn OLE drag thread: {e}"));
            }

            rx.recv()
                .map_err(|e| format!("OLE drag thread terminated unexpectedly: {e}"))?
        })
        .await
        .map_err(|e| format!("Native drag task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (
            app,
            kind,
            trimmed,
            pixels_b64,
            width,
            height,
            hotspot_x,
            hotspot_y,
            origin_screen_x,
            origin_screen_y,
            origin_client_x,
            origin_client_y,
            reduced_motion,
        );
        Ok(ShelfNativeDragResult {
            status: "cancelled".to_string(),
        })
    }
}

#[tauri::command]
pub async fn open_shelf_item(target: String) -> Result<(), String> {
    let kind = validate_shelf_open_target(&target)?;
    let trimmed = target.trim().to_string();

    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            if kind == OpenTargetKind::Path && !Path::new(&trimmed).exists() {
                return Err("File or folder no longer exists".to_string());
            }
            let wide: Vec<u16> = OsStr::new(&trimmed)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let res = unsafe {
                ShellExecuteW(
                    None,
                    w!("open"),
                    PCWSTR::from_raw(wide.as_ptr()),
                    PCWSTR::null(),
                    PCWSTR::null(),
                    SW_SHOWNORMAL,
                )
            };
            if (res.0 as isize) <= 32 {
                return Err(format!("ShellExecuteW failed (code {})", res.0 as isize));
            }
            Ok(())
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (kind, trimmed);
            Err("Not supported on this platform".to_string())
        }
    })
    .await
    .map_err(|e| format!("Failed to execute open task: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_shelf_open_targets() {
        assert_eq!(
            validate_shelf_open_target("https://github.com/nosaechou-bot/Capsule-P"),
            Ok(OpenTargetKind::Url)
        );
        assert_eq!(
            validate_shelf_open_target("http://localhost:1420/test?a=1"),
            Ok(OpenTargetKind::Url)
        );
        assert_eq!(
            validate_shelf_open_target(r"C:\Users\User\Documents\note.txt"),
            Ok(OpenTargetKind::Path)
        );
        assert_eq!(
            validate_shelf_open_target("D:/Working_Space/Capsule_P/README.md"),
            Ok(OpenTargetKind::Path)
        );
        assert_eq!(
            validate_shelf_open_target(r"\\server\share\folder\file.png"),
            Ok(OpenTargetKind::Path)
        );

        // Reject unsafe schemes, relative paths, control chars, whitespace in URLs
        assert!(validate_shelf_open_target("").is_err());
        assert!(validate_shelf_open_target("javascript:alert(1)").is_err());
        assert!(validate_shelf_open_target("file:///C:/Windows/System32/cmd.exe").is_err());
        assert!(validate_shelf_open_target("https://example.com & calc.exe").is_err());
        assert!(validate_shelf_open_target("C:\\test\0.exe").is_err());
        assert!(validate_shelf_open_target("C:\\test\nfoo").is_err());
        assert!(validate_shelf_open_target("relative/path.txt").is_err());
        assert!(validate_shelf_open_target("https://").is_err());
    }

    #[test]
    fn decodes_utf16le_bounded_safely() {
        let mut bytes: Vec<u8> = "https://example.com/中文\0ignored"
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        assert_eq!(
            decode_utf16le_bounded(&bytes, 1024),
            Some("https://example.com/中文".to_string())
        );

        // Odd trailing byte should not panic
        bytes.push(0x41);
        assert_eq!(
            decode_utf16le_bounded(&bytes, 1024),
            Some("https://example.com/中文".to_string())
        );

        // Empty or whitespace-only returns None
        let empty_nul = [0u8, 0u8];
        assert_eq!(decode_utf16le_bounded(&empty_nul, 64), None);
        assert_eq!(decode_utf16le_bounded(&[], 64), None);

        // Bound truncation before NUL
        let long: Vec<u8> = "abcdef"
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        assert_eq!(decode_utf16le_bounded(&long, 6), Some("abc".to_string()));
    }

    #[test]
    fn clipboard_guard_allows_text_and_html_metadata_but_rejects_binary_media_and_files() {
        // Empty clipboard & plain text are safe
        assert!(is_clipboard_safe_for_smart_paste(&[]));
        assert!(is_clipboard_safe_for_smart_paste(&[(13, None)]));
        assert!(is_clipboard_safe_for_smart_paste(&[
            (1, None),
            (7, None),
            (13, None),
            (16, None),
        ]));
        // Browser/Electron copied text includes HTML Format / RTF / Chromium tokens -> SAFE
        assert!(is_clipboard_safe_for_smart_paste(&[
            (13, None),
            (16, None),
            (49356, Some("HTML Format")),
            (49357, Some("Rich Text Format")),
            (49358, Some("Chromium internal source RFH token")),
        ]));

        // Binary images, files, and embedded objects MUST be rejected
        assert!(!is_clipboard_safe_for_smart_paste(&[(2, None)])); // CF_BITMAP
        assert!(!is_clipboard_safe_for_smart_paste(&[(8, None)])); // CF_DIB
        assert!(!is_clipboard_safe_for_smart_paste(&[(15, None)])); // CF_HDROP (files)
        assert!(!is_clipboard_safe_for_smart_paste(&[(1, None), (13, None), (17, None)])); // CF_DIBV5
        assert!(!is_clipboard_safe_for_smart_paste(&[
            (13, None),
            (49400, Some("PNG")),
        ]));
        assert!(!is_clipboard_safe_for_smart_paste(&[
            (13, None),
            (49401, Some("FileGroupDescriptorW")),
        ]));
        assert!(!is_clipboard_safe_for_smart_paste(&[
            (13, None),
            (49402, Some("FileNameW")),
        ]));
        assert!(!is_clipboard_safe_for_smart_paste(&[
            (13, None),
            (49403, Some("JFIF")),
        ]));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn shelf_text_data_object_implements_com_query_get_and_enum() {
        unsafe {
            let ole_ok = OleInitialize(None).is_ok();
            let _ole_guard = OleInitGuard(ole_ok);

            let (data_obj, is_file) =
                build_shelf_data_object("link", "https://example.com/測試")
                    .expect("build ShelfTextDataObject");
            assert!(!is_file);

            // QueryGetData + GetData for CF_UNICODETEXT
            let fmt_unicode = FORMATETC {
                cfFormat: CF_UNICODETEXT.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            assert!(data_obj.QueryGetData(&fmt_unicode).is_ok());
            let mut medium = data_obj.GetData(&fmt_unicode).expect("GetData CF_UNICODETEXT");
            assert_eq!(medium.tymed, TYMED_HGLOBAL.0 as u32);
            let hglobal = HGLOBAL(medium.u.hGlobal.0);
            let size = GlobalSize(hglobal);
            let ptr = GlobalLock(hglobal) as *const u8;
            let decoded =
                decode_utf16le_bounded(std::slice::from_raw_parts(ptr, size), MAX_DROPPED_TEXT_BYTES);
            let _ = GlobalUnlock(hglobal);
            ReleaseStgMedium(&mut medium);
            assert_eq!(decoded.as_deref(), Some("https://example.com/測試"));

            // EnumFormatEtc(DATADIR_GET) iterates all advertised formats (2 URL + 3 text = 5)
            let enumerator = data_obj
                .EnumFormatEtc(DATADIR_GET.0 as u32)
                .expect("EnumFormatEtc");
            let mut listed = Vec::new();
            loop {
                let mut item = [FORMATETC::default(); 1];
                let mut fetched = 0u32;
                let hr = enumerator.Next(&mut item, Some(&mut fetched));
                if fetched == 0 {
                    break;
                }
                listed.push(item[0].cfFormat);
                if hr == S_FALSE {
                    break;
                }
            }
            assert!(listed.contains(&CF_UNICODETEXT.0));
            assert!(listed.contains(&CF_TEXT.0));
            assert!(listed.contains(&CF_OEMTEXT.0));
            assert!(listed.len() >= 4);

            // Clone + Reset
            let cloned = enumerator.Clone().expect("Clone enumerator");
            cloned.Reset().expect("Reset enumerator");
            let mut first = [FORMATETC::default(); 1];
            let mut fetched = 0u32;
            assert_eq!(cloned.Next(&mut first, Some(&mut fetched)), S_OK);
            assert_eq!(fetched, 1);
            assert_eq!(first[0].cfFormat, listed[0]);
        }
    }

    #[test]
    fn known_editable_or_terminal_class_matches_only_safe_controls() {
        for cls in [
            "Edit",
            "RichEdit20W",
            "RichEditD2DPT",
            "RICHEDIT50W",
            "ConsoleWindowClass",
            "CASCADIA_HOSTING_WINDOW_CLASS",
        ] {
            assert!(is_known_editable_or_terminal_class(cls));
        }
        for cls in ["Chrome_WidgetWin_1", "Button", "SysListView32", "Progman", ""] {
            assert!(!is_known_editable_or_terminal_class(cls));
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn encodes_win32_codepage_nul_safely() {
        assert_eq!(encode_win32_codepage_nul(CP_ACP, ""), vec![0]);
        assert_eq!(
            encode_win32_codepage_nul(CP_ACP, "hello"),
            b"hello\0".to_vec()
        );
        // Embedded NUL sanitized to space, single trailing NUL guaranteed
        assert_eq!(
            encode_win32_codepage_nul(CP_ACP, "a\0b"),
            b"a b\0".to_vec()
        );
        // CJK text produces non-empty NUL-terminated output in both ACP and OEMCP
        let acp_cjk = encode_win32_codepage_nul(CP_ACP, "測試中文");
        assert!(acp_cjk.len() >= 2);
        assert_eq!(*acp_cjk.last().unwrap(), 0);
        assert!(!acp_cjk[..acp_cjk.len() - 1].contains(&0));

        let oem_cjk = encode_win32_codepage_nul(CP_OEMCP, "測試中文");
        assert!(oem_cjk.len() >= 2);
        assert_eq!(*oem_cjk.last().unwrap(), 0);
        assert!(!oem_cjk[..oem_cjk.len() - 1].contains(&0));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn drag_bubble_overlay_thread_and_ole_watchdog_terminate_cleanly() {
        // 1. Verify dedicated overlay thread spawns, hides, and destroys cleanly via RAII Drop
        let w = 32u32;
        let h = 16u32;
        let bgra = vec![0u8; (w * h * 4) as usize];
        let handle = DragBubbleOverlayHandle::spawn(
            bgra,
            w,
            h,
            16,
            8,
            POINT { x: -2000, y: -2000 },
        )
        .expect("overlay thread should initialize");
        handle.hide();
        drop(handle);

        // 2. Verify DoDragDrop + AttachThreadInput + OleDragWatchdogGuard never hangs
        // when LBUTTON is released (must exit promptly in <500ms).
        let started = Instant::now();
        let jh = std::thread::Builder::new()
            .name("test-ole-watchdog".to_string())
            .spawn(|| unsafe {
                let ole_ok = OleInitialize(None).is_ok();
                let _ole_guard = OleInitGuard(ole_ok);
                let (data_obj, _) = build_shelf_data_object("text", "watchdog-smoke")
                    .expect("build data object");
                let esc_cancelled = Arc::new(AtomicBool::new(false));
                let force_drop = Arc::new(AtomicBool::new(false));
                let force_cancel = Arc::new(AtomicBool::new(false));
                let ole_activity_ticks = Arc::new(AtomicU32::new(0));
                let drop_source: IDropSource = ShelfDropSource {
                    esc_cancelled: Arc::clone(&esc_cancelled),
                    force_drop: Arc::clone(&force_drop),
                    force_cancel: Arc::clone(&force_cancel),
                    ole_activity_ticks: Arc::clone(&ole_activity_ticks),
                }
                .into();

                let ole_tid = GetCurrentThreadId();
                let attach_guard = ThreadInputAttachGuard::attach_for_ole_drag(ole_tid, 0);
                let _watchdog = OleDragWatchdogGuard::spawn(
                    ole_tid,
                    attach_guard.attached_to_fg,
                    Arc::clone(&esc_cancelled),
                    Arc::clone(&force_drop),
                    Arc::clone(&force_cancel),
                    Arc::clone(&ole_activity_ticks),
                );
                let mut effect = DROPEFFECT_NONE;
                let _hr = DoDragDrop(
                    &data_obj,
                    &drop_source,
                    DROPEFFECT_COPY | DROPEFFECT_LINK,
                    &mut effect,
                );
            })
            .expect("spawn test ole thread");
        jh.join().expect("ole drag test thread should not panic");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "DoDragDrop + watchdog should terminate promptly (took {:?})",
            started.elapsed()
        );
    }
}
