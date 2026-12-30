//! Windows Magnification API (`Magnification.dll`) backdrop capture engine.
//!
//! Used when `allow_screen_capture` is enabled in Liquid Glass mode:
//! - The capsule window stays at `WDA_NONE` so OBS, Snipping Tool, and Discord
//!   can record/screenshot it normally.
//! - `MagSetWindowFilterList(..., MW_FILTERMODE_EXCLUDE, [capsule_hwnd])`
//!   instructs DWM to exclude ONLY the capsule window inside this private
//!   magnifier capture channel, preventing self-capture while preserving live
//!   WebGL2 refraction during screen recording.

#[cfg(target_os = "windows")]
mod imp {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::{self, Receiver};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use windows::core::{GUID, PCWSTR};
    use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::HRGN;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        PostMessageW, RegisterClassW, SetLayeredWindowAttributes, SetWindowPos, TranslateMessage,
        CS_HREDRAW, CS_VREDRAW, LWA_ALPHA, MSG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER, WM_APP,
        WNDCLASSW, WS_CHILD, WS_EX_LAYERED, WS_POPUP, WS_VISIBLE,
    };

    const MW_FILTERMODE_EXCLUDE: u32 = 0;
    const WM_APP_CAPTURE: u32 = WM_APP + 1;

    // WIC 32bpp pixel format GUIDs returned in MAGIMAGEHEADER.format
    // GUID_WICPixelFormat32bppRGBA: {F5C7AD2D-6A8D-43DD-A7A8-A29935261AE9}
    const GUID_WIC_32BPP_RGBA: GUID = GUID::from_u128(0xf5c7ad2d_6a8d_43dd_a7a8_a29935261ae9);
    // GUID_WICPixelFormat32bppRGB:  {D98C6B95-3EFE-47D6-BB25-EB1748AB0CF1}
    const GUID_WIC_32BPP_RGB: GUID = GUID::from_u128(0xd98c6b95_3efe_47d6_bb25_eb1748ab0cf1);
    // GUID_WICPixelFormat32bppBGRA: {6FDDC324-4E03-4BFE-B185-3D77768DC90F}
    const GUID_WIC_32BPP_BGRA: GUID = GUID::from_u128(0x6fddc324_4e03_4bfe_b185_3d77768dc90f);
    // GUID_WICPixelFormat32bppBGR:  {6FDDC324-4E03-4BFE-B185-3D77768DC90E}
    const GUID_WIC_32BPP_BGR: GUID = GUID::from_u128(0x6fddc324_4e03_4bfe_b185_3d77768dc90e);

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MagImageHeader {
        width: u32,
        height: u32,
        format: GUID,
        stride: u32,
        offset: u32,
        cb_size: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MagTransform {
        v: [[f32; 3]; 3],
    }

    impl MagTransform {
        fn identity() -> Self {
            Self {
                v: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            }
        }
    }

    type MagImageScalingCallback = unsafe extern "system" fn(
        hwnd: HWND,
        srcdata: *mut c_void,
        srcheader: MagImageHeader,
        destdata: *mut c_void,
        destheader: MagImageHeader,
        unclipped: RECT,
        clipped: RECT,
        dirty: HRGN,
    ) -> i32;

    type FnMagInitialize = unsafe extern "system" fn() -> i32;
    type FnMagUninitialize = unsafe extern "system" fn() -> i32;
    type FnMagSetWindowSource = unsafe extern "system" fn(HWND, RECT) -> i32;
    type FnMagSetWindowFilterList = unsafe extern "system" fn(HWND, u32, i32, *mut HWND) -> i32;
    type FnMagSetImageScalingCallback =
        unsafe extern "system" fn(HWND, Option<MagImageScalingCallback>) -> i32;
    type FnMagSetWindowTransform = unsafe extern "system" fn(HWND, *mut MagTransform) -> i32;

    struct MagApi {
        initialize: FnMagInitialize,
        uninitialize: FnMagUninitialize,
        set_window_source: FnMagSetWindowSource,
        set_window_filter_list: FnMagSetWindowFilterList,
        set_image_scaling_callback: FnMagSetImageScalingCallback,
        set_window_transform: FnMagSetWindowTransform,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    }

    static MAG_API: OnceLock<Result<MagApi, String>> = OnceLock::new();

    fn load_mag_api() -> Result<&'static MagApi, String> {
        let res = MAG_API.get_or_init(|| unsafe {
            let dll_name: Vec<u16> = "Magnification.dll\0".encode_utf16().collect();
            let hmod = LoadLibraryW(dll_name.as_ptr());
            if hmod.is_null() {
                return Err("LoadLibraryW(Magnification.dll) failed".to_string());
            }

            macro_rules! load_fn {
                ($name:literal, $ty:ty) => {{
                    let ptr = GetProcAddress(hmod, concat!($name, "\0").as_ptr());
                    if ptr.is_null() {
                        return Err(format!("GetProcAddress({}) failed", $name));
                    }
                    std::mem::transmute::<*const c_void, $ty>(ptr)
                }};
            }

            Ok(MagApi {
                initialize: load_fn!("MagInitialize", FnMagInitialize),
                uninitialize: load_fn!("MagUninitialize", FnMagUninitialize),
                set_window_source: load_fn!("MagSetWindowSource", FnMagSetWindowSource),
                set_window_filter_list: load_fn!(
                    "MagSetWindowFilterList",
                    FnMagSetWindowFilterList
                ),
                set_image_scaling_callback: load_fn!(
                    "MagSetImageScalingCallback",
                    FnMagSetImageScalingCallback
                ),
                set_window_transform: load_fn!("MagSetWindowTransform", FnMagSetWindowTransform),
            })
        });
        match res {
            Ok(api) => Ok(api),
            Err(e) => Err(e.clone()),
        }
    }

    struct ActiveCaptureTarget {
        dst_w: usize,
        dst_h: usize,
        out_bgra: Vec<u8>,
        captured: bool,
        has_opaque_alpha: bool,
    }

    thread_local! {
        static ACTIVE_TARGET: RefCell<Option<ActiveCaptureTarget>> = const { RefCell::new(None) };
    }

    unsafe extern "system" fn mag_scaling_callback(
        _hwnd: HWND,
        srcdata: *mut c_void,
        srcheader: MagImageHeader,
        _destdata: *mut c_void,
        _destheader: MagImageHeader,
        _unclipped: RECT,
        _clipped: RECT,
        _dirty: HRGN,
    ) -> i32 {
        if srcdata.is_null() || srcheader.width == 0 || srcheader.height == 0 {
            return 1;
        }

        ACTIVE_TARGET.with(|cell| {
            let mut borrow = cell.borrow_mut();
            let Some(target) = borrow.as_mut() else {
                return;
            };

            let src_w = srcheader.width as usize;
            let src_h = srcheader.height as usize;
            let stride = if srcheader.stride as usize >= src_w * 4 {
                srcheader.stride as usize
            } else {
                src_w * 4
            };
            let offset = srcheader.offset as usize;
            let required = offset.saturating_add(stride.saturating_mul(src_h));
            if srcheader.cb_size > 0 && required > srcheader.cb_size {
                return;
            }

            let src_bytes = std::slice::from_raw_parts(srcdata as *const u8, required);
            // Detect DWM surface-allocation warmup frames where all sampled alpha bytes are 0.
            let sample_alpha = src_bytes
                .get(offset + 3)
                .copied()
                .unwrap_or(0)
                | src_bytes
                    .get(offset + (src_h / 2) * stride + (src_w / 2) * 4 + 3)
                    .copied()
                    .unwrap_or(0);
            let is_rgba = srcheader.format == GUID_WIC_32BPP_RGBA
                || srcheader.format == GUID_WIC_32BPP_RGB;
            let is_bgra = srcheader.format == GUID_WIC_32BPP_BGRA
                || srcheader.format == GUID_WIC_32BPP_BGR;
            // Default to RGBA swizzle when format is unrecognized, as Windows Mag API
            // predominantly outputs 32bpp RGBA.
            let swap_rb = is_rgba || !is_bgra;

            let dst_w = target.dst_w;
            let dst_h = target.dst_h;
            let out = &mut target.out_bgra;
            if out.len() != dst_w * dst_h * 4 {
                return;
            }

            if dst_w == src_w && dst_h == src_h {
                for y in 0..dst_h {
                    let row_start = offset + y * stride;
                    let dst_row = y * dst_w * 4;
                    if swap_rb {
                        for x in 0..dst_w {
                            let si = row_start + x * 4;
                            let di = dst_row + x * 4;
                            out[di] = src_bytes[si + 2];
                            out[di + 1] = src_bytes[si + 1];
                            out[di + 2] = src_bytes[si];
                            out[di + 3] = 255;
                        }
                    } else {
                        out[dst_row..dst_row + dst_w * 4]
                            .copy_from_slice(&src_bytes[row_start..row_start + dst_w * 4]);
                        for x in 0..dst_w {
                            out[dst_row + x * 4 + 3] = 255;
                        }
                    }
                }
            } else {
                // Fast nearest-neighbor downsample directly into BGRA buffer
                for dy in 0..dst_h {
                    let sy = ((dy * src_h) / dst_h).min(src_h - 1);
                    let row_start = offset + sy * stride;
                    let dst_row = dy * dst_w * 4;
                    if swap_rb {
                        for dx in 0..dst_w {
                            let sx = ((dx * src_w) / dst_w).min(src_w - 1);
                            let si = row_start + sx * 4;
                            let di = dst_row + dx * 4;
                            out[di] = src_bytes[si + 2];
                            out[di + 1] = src_bytes[si + 1];
                            out[di + 2] = src_bytes[si];
                            out[di + 3] = 255;
                        }
                    } else {
                        for dx in 0..dst_w {
                            let sx = ((dx * src_w) / dst_w).min(src_w - 1);
                            let si = row_start + sx * 4;
                            let di = dst_row + dx * 4;
                            out[di] = src_bytes[si];
                            out[di + 1] = src_bytes[si + 1];
                            out[di + 2] = src_bytes[si + 2];
                            out[di + 3] = 255;
                        }
                    }
                }
            }

            target.captured = true;
            target.has_opaque_alpha = sample_alpha > 0;
        });

        1
    }

    struct CaptureRequest {
        seq: u64,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        dst_w: i32,
        dst_h: i32,
        exclude_hwnd: usize,
        buf: Vec<u8>,
    }

    type CaptureReply = (u64, Result<Vec<u8>, String>, Option<Vec<u8>>);

    struct WorkerState {
        host_hwnd: usize,
        call_lock: Mutex<()>,
        next_seq: AtomicU64,
        pending: std::sync::Arc<Mutex<Option<CaptureRequest>>>,
        reply_rx: Mutex<Receiver<CaptureReply>>,
        recycle_buf: Mutex<Vec<u8>>,
    }

    static WORKER: OnceLock<Result<std::sync::Arc<WorkerState>, String>> = OnceLock::new();

    unsafe extern "system" fn host_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn ensure_worker() -> Result<&'static std::sync::Arc<WorkerState>, String> {
        let res = WORKER.get_or_init(|| {
            let api = load_mag_api()?;
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<usize, String>>(1);
            let (reply_tx, reply_rx) = mpsc::sync_channel::<CaptureReply>(2);
            let pending_shared = std::sync::Arc::new(Mutex::new(None::<CaptureRequest>));
            let pending_for_thread = pending_shared.clone();

            std::thread::Builder::new()
                .name("capsule-mag-capture".to_string())
                .spawn(move || unsafe {
                    if (api.initialize)() == 0 {
                        let _ = ready_tx.send(Err("MagInitialize failed".to_string()));
                        return;
                    }

                    let hinst = HINSTANCE(GetModuleHandleW(std::ptr::null()));
                    let class_name: Vec<u16> = "CapsulePMagHostClass\0".encode_utf16().collect();
                    let wc = WNDCLASSW {
                        style: CS_HREDRAW | CS_VREDRAW,
                        lpfnWndProc: Some(host_wnd_proc),
                        hInstance: hinst.into(),
                        lpszClassName: PCWSTR::from_raw(class_name.as_ptr()),
                        ..Default::default()
                    };
                    let _ = RegisterClassW(&wc);

                    let host_hwnd = match CreateWindowExW(
                        WS_EX_LAYERED,
                        PCWSTR::from_raw(class_name.as_ptr()),
                        PCWSTR::null(),
                        WS_POPUP,
                        0,
                        0,
                        64,
                        64,
                        HWND::default(),
                        None,
                        hinst,
                        None,
                    ) {
                        Ok(h) => h,
                        Err(e) => {
                            let _ = (api.uninitialize)();
                            let _ = ready_tx.send(Err(format!("CreateWindowExW(host) failed: {e}")));
                            return;
                        }
                    };

                    // Follow Chromium ScreenCapturerWinMagnifier pattern:
                    // host window is WS_EX_LAYERED with alpha=255 and remains HIDDEN (never ShowWindow),
                    // while the child Magnifier control has WS_CHILD | WS_VISIBLE.
                    let _ = SetLayeredWindowAttributes(host_hwnd, COLORREF(0), 255, LWA_ALPHA);

                    let mag_class: Vec<u16> = "Magnifier\0".encode_utf16().collect();
                    let mag_hwnd = match CreateWindowExW(
                        Default::default(),
                        PCWSTR::from_raw(mag_class.as_ptr()),
                        PCWSTR::null(),
                        WS_CHILD | WS_VISIBLE,
                        0,
                        0,
                        64,
                        64,
                        host_hwnd,
                        None,
                        hinst,
                        None,
                    ) {
                        Ok(h) => h,
                        Err(e) => {
                            let _ = DestroyWindow(host_hwnd);
                            let _ = (api.uninitialize)();
                            let _ = ready_tx.send(Err(format!("CreateWindowExW(Magnifier) failed: {e}")));
                            return;
                        }
                    };

                    let mut identity = MagTransform::identity();
                    let _ = (api.set_window_transform)(mag_hwnd, &mut identity);

                    if (api.set_image_scaling_callback)(mag_hwnd, Some(mag_scaling_callback)) == 0 {
                        let _ = DestroyWindow(mag_hwnd);
                        let _ = DestroyWindow(host_hwnd);
                        let _ = (api.uninitialize)();
                        let _ = ready_tx.send(Err(
                            "MagSetImageScalingCallback failed (unsupported on this system)"
                                .to_string(),
                        ));
                        return;
                    }

                    let _ = ready_tx.send(Ok(host_hwnd.0 as usize));

                    let mut cur_w: i32 = 64;
                    let mut cur_h: i32 = 64;
                    let mut cur_exclude: usize = 0;

                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                        if msg.message == WM_APP_CAPTURE {
                            let req = pending_for_thread
                                .lock()
                                .ok()
                                .and_then(|mut g| g.take());
                            if let Some(mut req) = req {
                                let seq = req.seq;
                                let mut work_buf = std::mem::take(&mut req.buf);
                                let res = (|| -> Result<Vec<u8>, String> {
                                    let mut resized = false;
                                    if req.src_w != cur_w || req.src_h != cur_h {
                                        let _ = SetWindowPos(
                                            host_hwnd,
                                            HWND::default(),
                                            0,
                                            0,
                                            req.src_w,
                                            req.src_h,
                                            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
                                        );
                                        let _ = SetWindowPos(
                                            mag_hwnd,
                                            HWND::default(),
                                            0,
                                            0,
                                            req.src_w,
                                            req.src_h,
                                            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
                                        );
                                        cur_w = req.src_w;
                                        cur_h = req.src_h;
                                        resized = true;
                                    }

                                    if req.exclude_hwnd != cur_exclude {
                                        if req.exclude_hwnd != 0 {
                                            let mut excluded = HWND(req.exclude_hwnd as *mut c_void);
                                            if (api.set_window_filter_list)(
                                                mag_hwnd,
                                                MW_FILTERMODE_EXCLUDE,
                                                1,
                                                &mut excluded,
                                            ) == 0
                                            {
                                                return Err(
                                                    "MagSetWindowFilterList failed".to_string()
                                                );
                                            }
                                        }
                                        cur_exclude = req.exclude_hwnd;
                                    }

                                    let dst_w = req.dst_w as usize;
                                    let dst_h = req.dst_h as usize;
                                    let expected_bytes = dst_w * dst_h * 4;
                                    if work_buf.len() != expected_bytes {
                                        work_buf.resize(expected_bytes, 0);
                                    }

                                    let src_rect = RECT {
                                        left: req.src_x,
                                        top: req.src_y,
                                        right: req.src_x + req.src_w,
                                        bottom: req.src_y + req.src_h,
                                    };

                                    // After a resize, DWM may emit a zeroed warmup frame on the first
                                    // MagSetWindowSource call while reallocating the magnifier surface.
                                    let max_passes = if resized { 2 } else { 1 };
                                    let mut captured_ok = false;
                                    for pass in 0..max_passes {
                                        let pass_buf = std::mem::take(&mut work_buf);
                                        ACTIVE_TARGET.with(|cell| {
                                            *cell.borrow_mut() = Some(ActiveCaptureTarget {
                                                dst_w,
                                                dst_h,
                                                out_bgra: pass_buf,
                                                captured: false,
                                                has_opaque_alpha: false,
                                            });
                                        });

                                        let ok = (api.set_window_source)(mag_hwnd, src_rect);
                                        let taken =
                                            ACTIVE_TARGET.with(|cell| cell.borrow_mut().take());
                                        if let Some(t) = taken {
                                            work_buf = t.out_bgra;
                                            if ok == 0 {
                                                return Err("MagSetWindowSource failed".to_string());
                                            }
                                            if t.captured && (t.has_opaque_alpha || pass + 1 == max_passes) {
                                                captured_ok = true;
                                                if t.has_opaque_alpha {
                                                    break;
                                                }
                                            }
                                        } else if ok == 0 {
                                            return Err("MagSetWindowSource failed".to_string());
                                        }
                                    }
                                    if captured_ok {
                                        Ok(std::mem::take(&mut work_buf))
                                    } else {
                                        Err("MagImageScalingCallback did not receive frame"
                                            .to_string())
                                    }
                                })();
                                let recycled = if work_buf.capacity() > 0 {
                                    Some(work_buf)
                                } else {
                                    None
                                };
                                let _ = reply_tx.try_send((seq, res, recycled));
                            }
                            continue;
                        }
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }

                    let _ = DestroyWindow(mag_hwnd);
                    let _ = DestroyWindow(host_hwnd);
                    let _ = (api.uninitialize)();
                })
                .map_err(|e| format!("Failed to spawn mag-capture thread: {e}"))?;

            let host_hwnd = ready_rx
                .recv_timeout(Duration::from_secs(3))
                .map_err(|_| "Timed out initializing Magnification worker".to_string())??;

            Ok(std::sync::Arc::new(WorkerState {
                host_hwnd,
                call_lock: Mutex::new(()),
                next_seq: AtomicU64::new(1),
                pending: pending_shared,
                reply_rx: Mutex::new(reply_rx),
                recycle_buf: Mutex::new(Vec::new()),
            }))
        });

        match res {
            Ok(w) => Ok(w),
            Err(e) => Err(e.clone()),
        }
    }

    /// Captures the desktop rectangle `(src_x, src_y, src_w, src_h)` excluding `exclude_hwnd`
    /// via Windows Magnification API, downsampled to `(dst_w, dst_h)` in top-down BGRA format.
    pub fn capture_desktop_excluding_hwnd(
        exclude_hwnd: HWND,
        src_x: i32,
        src_y: i32,
        src_w: i32,
        src_h: i32,
        dst_w: i32,
        dst_h: i32,
        out_slice: &mut [u8],
    ) -> Result<(), String> {
        let expected_len = (dst_w as usize) * (dst_h as usize) * 4;
        if out_slice.len() != expected_len {
            return Err("Output BGRA slice size mismatch".to_string());
        }

        let worker = ensure_worker()?;
        let _call_guard = worker
            .call_lock
            .lock()
            .map_err(|_| "Mag call mutex poisoned".to_string())?;
        let rx = worker
            .reply_rx
            .lock()
            .map_err(|_| "Mag reply mutex poisoned".to_string())?;
        // Drain any stale reply left over from a previous timed-out frame
        while let Ok((_, prev_res, prev_recycled)) = rx.try_recv() {
            if let Ok(mut slot) = worker.recycle_buf.lock() {
                if let Ok(b) = prev_res {
                    *slot = b;
                } else if let Some(b) = prev_recycled {
                    *slot = b;
                }
            }
        }

        let mut req_buf = worker
            .recycle_buf
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default();
        if req_buf.len() != expected_len {
            req_buf.resize(expected_len, 0);
        }

        let seq = worker.next_seq.fetch_add(1, Ordering::Relaxed);
        {
            let mut guard = worker
                .pending
                .lock()
                .map_err(|_| "Mag worker mutex poisoned".to_string())?;
            *guard = Some(CaptureRequest {
                seq,
                src_x,
                src_y,
                src_w,
                src_h,
                dst_w,
                dst_h,
                exclude_hwnd: exclude_hwnd.0 as usize,
                buf: req_buf,
            });
        }

        unsafe {
            PostMessageW(
                HWND(worker.host_hwnd as *mut c_void),
                WM_APP_CAPTURE,
                WPARAM(0),
                LPARAM(0),
            )
            .map_err(|e| format!("PostMessageW(WM_APP_CAPTURE) failed: {e}"))?;
        }

        let deadline = Instant::now() + Duration::from_millis(250);
        let bgra = loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("Magnification capture timed out".to_string());
            }
            let (reply_seq, reply_res, recycled) = rx
                .recv_timeout(remaining)
                .map_err(|_| "Magnification capture timed out".to_string())?;
            if reply_seq != seq {
                if let Ok(mut slot) = worker.recycle_buf.lock() {
                    if let Ok(b) = reply_res {
                        *slot = b;
                    } else if let Some(b) = recycled {
                        *slot = b;
                    }
                }
                continue;
            }
            match reply_res {
                Ok(buf) => break buf,
                Err(err) => {
                    if let Some(b) = recycled {
                        if let Ok(mut slot) = worker.recycle_buf.lock() {
                            *slot = b;
                        }
                    }
                    return Err(err);
                }
            }
        };

        out_slice.copy_from_slice(&bgra);
        if let Ok(mut slot) = worker.recycle_buf.lock() {
            *slot = bgra;
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn mag_api_captures_live_desktop_pixels() {
            // First check GDI BitBlt on the same region to verify the desktop has non-black pixels
            let dst_w = 160;
            let dst_h = 80;
            let mut buf = vec![0u8; (dst_w * dst_h * 4) as usize];
            for attempt in 1..=3 {
                let res = capture_desktop_excluding_hwnd(
                    HWND::default(),
                    400,
                    300,
                    320,
                    160,
                    dst_w,
                    dst_h,
                    &mut buf,
                );
                assert!(res.is_ok(), "Magnification capture failed: {:?}", res.err());
                let non_zero_rgb = buf
                    .chunks_exact(4)
                    .filter(|px| px[0] > 0 || px[1] > 0 || px[2] > 0)
                    .count();
                println!(
                    "Magnification API attempt {}: captured {}x{}, non_zero_rgb={}/{}",
                    attempt,
                    dst_w,
                    dst_h,
                    non_zero_rgb,
                    dst_w * dst_h
                );
                if non_zero_rgb > 0 {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            panic!("Magnification API returned completely black frame across 3 attempts");
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::capture_desktop_excluding_hwnd;
