use crate::models::SystemMetricsSample;

#[cfg(target_os = "windows")]
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::sync::Mutex;
#[cfg(target_os = "windows")]
use std::time::{Duration, Instant};

#[cfg(any(target_os = "windows", test))]
const MIN_CPU_DELTA_TICKS: u64 = 10_000; // 1ms in 100ns FILETIME units

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Clone, Copy, Default)]
struct CpuTimesState {
    prev: Option<(u64, u64)>,
    last_pct: u8,
}

#[cfg(any(target_os = "windows", test))]
fn compute_cpu_pct_step(state: &mut CpuTimesState, idle_u: u64, total_u: u64) -> u8 {
    if let Some((prev_idle, prev_total)) = state.prev {
        let d_total = total_u.saturating_sub(prev_total);
        if d_total < MIN_CPU_DELTA_TICKS {
            return state.last_pct;
        }
        let d_idle = idle_u.saturating_sub(prev_idle);
        let busy = d_total.saturating_sub(d_idle);
        let pct = ((busy.saturating_mul(100)) / d_total).min(100) as u8;
        state.prev = Some((idle_u, total_u));
        state.last_pct = pct;
        pct
    } else {
        state.prev = Some((idle_u, total_u));
        state.last_pct
    }
}

/// Strips the leading `pid_<digits>_` segment from a Windows PDH GPU Engine instance name
/// so all processes sharing the same `(luid, phys, eng, engtype)` are summed together,
/// matching Task Manager's GPU engine aggregation.
#[cfg(any(target_os = "windows", test))]
fn normalize_gpu_engine_key(instance_name: &str) -> &str {
    let bytes = instance_name.as_bytes();
    if bytes.len() > 5
        && (bytes[0] == b'p' || bytes[0] == b'P')
        && (bytes[1] == b'i' || bytes[1] == b'I')
        && (bytes[2] == b'd' || bytes[2] == b'D')
        && bytes[3] == b'_'
    {
        let mut idx = 4;
        let digits_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx > digits_start && idx < bytes.len() && bytes[idx] == b'_' {
            return &instance_name[idx + 1..];
        }
    }
    instance_name
}

#[cfg(any(target_os = "windows", test))]
fn aggregate_pdh_gpu_engine_samples(items: &[(&str, f64)]) -> Option<u8> {
    let mut engine_totals: HashMap<String, f64> = HashMap::new();
    for (name, value) in items {
        if !value.is_finite() || *value < 0.0 {
            continue;
        }
        let key = normalize_gpu_engine_key(name).to_ascii_lowercase();
        *engine_totals.entry(key).or_insert(0.0) += *value;
    }

    let max_util = engine_totals
        .values()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    if !max_util.is_finite() {
        return None;
    }
    Some(max_util.round().clamp(0.0, 100.0) as u8)
}

/// Converts Windows ACPI Thermal Zone samples (in 0.1 Kelvin) to Celsius while
/// rejecting out-of-range readings and common static BIOS dummy constants.
#[cfg(any(target_os = "windows", test))]
fn parse_acpi_thermal_celsius(tenths_kelvin: &[f64], single_zone_moved: bool) -> Option<u8> {
    let is_single = tenths_kelvin.len() == 1;
    let mut best_c: Option<f64> = None;

    for &raw_dk in tenths_kelvin {
        if !raw_dk.is_finite() || raw_dk <= 0.0 {
            continue;
        }
        let rounded_dk = raw_dk.round() as i64;
        if is_single
            && !single_zone_moved
            && matches!(rounded_dk, 3010 | 3000 | 2732)
        {
            continue;
        }
        let celsius = (raw_dk / 10.0) - 273.15;
        if celsius <= 10.0 || celsius >= 125.0 {
            continue;
        }
        best_c = Some(match best_c {
            Some(prev) => prev.max(celsius),
            None => celsius,
        });
    }

    best_c.map(|c| c.round().clamp(1.0, 125.0) as u8)
}

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::System::Threading::GetSystemTimes;

    const CACHE_TTL: Duration = Duration::from_millis(400);
    const INITIAL_WARMUP_SLEEP: Duration = Duration::from_millis(60);

    const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
    const PDH_CSTATUS_VALID_DATA: u32 = 0x0000_0000;
    const PDH_CSTATUS_NEW_DATA: u32 = 0x0000_0001;
    const PDH_MORE_DATA: i32 = 0x8000_07D2u32 as i32;
    const ERROR_SUCCESS: i32 = 0;

    const NVML_SUCCESS: i32 = 0;
    const NVML_TEMPERATURE_GPU: u32 = 0;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub(super) struct PdhFmtCounterValue {
        c_status: u32,
        _pad: u32,
        double_value: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub(super) struct PdhFmtCounterValueItemW {
        sz_name: *const u16,
        fmt_value: PdhFmtCounterValue,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct NvmlUtilization {
        gpu: u32,
        memory: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
        fn FreeLibrary(h_lib_module: *mut c_void) -> i32;
    }

    #[link(name = "pdh")]
    extern "system" {
        fn PdhOpenQueryW(
            sz_data_source: *const u16,
            dw_user_data: usize,
            ph_query: *mut isize,
        ) -> i32;
        fn PdhAddEnglishCounterW(
            h_query: isize,
            sz_full_counter_path: *const u16,
            dw_user_data: usize,
            ph_counter: *mut isize,
        ) -> i32;
        fn PdhCollectQueryData(h_query: isize) -> i32;
        fn PdhGetFormattedCounterArrayW(
            h_counter: isize,
            dw_format: u32,
            lpdw_buffer_size: *mut u32,
            lpdw_item_count: *mut u32,
            item_buffer: *mut PdhFmtCounterValueItemW,
        ) -> i32;
        fn PdhCloseQuery(h_query: isize) -> i32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn read_wide_lossy(ptr: *const u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while len < 512 && *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        String::from_utf16_lossy(slice)
    }

    struct NvmlApi {
        _module: *mut c_void,
        handles: Vec<*mut c_void>,
        get_utilization: unsafe extern "C" fn(*mut c_void, *mut NvmlUtilization) -> i32,
        get_temperature: unsafe extern "C" fn(*mut c_void, u32, *mut u32) -> i32,
    }

    // Safety: NVML functions are thread-safe and calls are serialized under MONITOR_STATE mutex.
    unsafe impl Send for NvmlApi {}
    unsafe impl Sync for NvmlApi {}

    impl NvmlApi {
        unsafe fn load() -> Option<Self> {
            let mut candidates: Vec<String> = vec!["nvml.dll".to_string()];
            if let Ok(pf) = std::env::var("ProgramFiles") {
                candidates.push(format!("{pf}\\NVIDIA Corporation\\NVSMI\\nvml.dll"));
            }

            let mut module: *mut c_void = std::ptr::null_mut();
            for path in candidates {
                let wide = to_wide_null(&path);
                let h = LoadLibraryW(wide.as_ptr());
                if !h.is_null() {
                    module = h;
                    break;
                }
            }
            if module.is_null() {
                return None;
            }

            let init_ptr = GetProcAddress(module, b"nvmlInit_v2\0".as_ptr());
            let count_ptr = GetProcAddress(module, b"nvmlDeviceGetCount_v2\0".as_ptr());
            let handle_ptr = GetProcAddress(module, b"nvmlDeviceGetHandleByIndex_v2\0".as_ptr());
            let util_ptr = GetProcAddress(module, b"nvmlDeviceGetUtilizationRates\0".as_ptr());
            let temp_ptr = GetProcAddress(module, b"nvmlDeviceGetTemperature\0".as_ptr());

            if init_ptr.is_null()
                || count_ptr.is_null()
                || handle_ptr.is_null()
                || util_ptr.is_null()
                || temp_ptr.is_null()
            {
                FreeLibrary(module);
                return None;
            }

            let init_fn: unsafe extern "C" fn() -> i32 = std::mem::transmute(init_ptr);
            if init_fn() != NVML_SUCCESS {
                FreeLibrary(module);
                return None;
            }

            let get_count: unsafe extern "C" fn(*mut u32) -> i32 = std::mem::transmute(count_ptr);
            let get_handle: unsafe extern "C" fn(u32, *mut *mut c_void) -> i32 =
                std::mem::transmute(handle_ptr);

            let mut count: u32 = 0;
            if get_count(&mut count) != NVML_SUCCESS || count == 0 {
                FreeLibrary(module);
                return None;
            }

            let mut handles = Vec::with_capacity(count.min(8) as usize);
            for i in 0..count.min(8) {
                let mut handle: *mut c_void = std::ptr::null_mut();
                if get_handle(i, &mut handle) == NVML_SUCCESS && !handle.is_null() {
                    handles.push(handle);
                }
            }

            if handles.is_empty() {
                FreeLibrary(module);
                return None;
            }

            Some(Self {
                _module: module,
                handles,
                get_utilization: std::mem::transmute(util_ptr),
                get_temperature: std::mem::transmute(temp_ptr),
            })
        }

        fn read(&self) -> (Option<u8>, Option<u8>) {
            let mut max_util: Option<u8> = None;
            let mut max_temp: Option<u8> = None;

            for &handle in &self.handles {
                let mut util = NvmlUtilization::default();
                if unsafe { (self.get_utilization)(handle, &mut util) } == NVML_SUCCESS {
                    let pct = util.gpu.min(100) as u8;
                    max_util = Some(max_util.map_or(pct, |prev| prev.max(pct)));
                }

                let mut temp: u32 = 0;
                if unsafe { (self.get_temperature)(handle, NVML_TEMPERATURE_GPU, &mut temp) }
                    == NVML_SUCCESS
                    && (1..=125).contains(&temp)
                {
                    let t = temp as u8;
                    max_temp = Some(max_temp.map_or(t, |prev| prev.max(t)));
                }
            }

            (max_util, max_temp)
        }
    }

    static NVML_API: OnceLock<Option<NvmlApi>> = OnceLock::new();

    struct PdhState {
        query: isize,
        gpu_counter: Option<isize>,
        thermal_hp_counter: Option<isize>,
        thermal_std_counter: Option<isize>,
        last_single_thermal_dk: Option<i64>,
        single_thermal_moved: bool,
        thermal_empty_streak: u8,
        thermal_disabled: bool,
        backing: Vec<u64>,
    }

    // Safety: Guarded exclusively by MONITOR_STATE Mutex.
    unsafe impl Send for PdhState {}

    impl Drop for PdhState {
        fn drop(&mut self) {
            if self.query != 0 {
                unsafe {
                    PdhCloseQuery(self.query);
                }
                self.query = 0;
            }
        }
    }

    impl PdhState {
        fn open(include_gpu_counter: bool) -> Option<Self> {
            let mut query: isize = 0;
            let status = unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) };
            if status != ERROR_SUCCESS || query == 0 {
                return None;
            }

            let add_counter = |path: &str| -> Option<isize> {
                let wide = to_wide_null(path);
                let mut counter: isize = 0;
                let st = unsafe { PdhAddEnglishCounterW(query, wide.as_ptr(), 0, &mut counter) };
                if st == ERROR_SUCCESS && counter != 0 {
                    Some(counter)
                } else {
                    None
                }
            };

            let gpu_counter = if include_gpu_counter {
                add_counter(r"\GPU Engine(*)\Utilization Percentage")
            } else {
                None
            };
            let thermal_hp_counter =
                add_counter(r"\Thermal Zone Information(*)\High Precision Temperature");
            let thermal_std_counter = if thermal_hp_counter.is_none() {
                add_counter(r"\Thermal Zone Information(*)\Temperature")
            } else {
                None
            };

            if gpu_counter.is_none()
                && thermal_hp_counter.is_none()
                && thermal_std_counter.is_none()
            {
                unsafe { PdhCloseQuery(query) };
                return None;
            }

            Some(Self {
                query,
                gpu_counter,
                thermal_hp_counter,
                thermal_std_counter,
                last_single_thermal_dk: None,
                single_thermal_moved: false,
                thermal_empty_streak: 0,
                thermal_disabled: false,
                backing: Vec::new(),
            })
        }

        fn has_active_work(&self, include_gpu: bool) -> bool {
            let need_gpu = include_gpu && self.gpu_counter.is_some();
            let need_thermal = !self.thermal_disabled
                && (self.thermal_hp_counter.is_some() || self.thermal_std_counter.is_some());
            need_gpu || need_thermal
        }

        fn collect(&self) -> bool {
            unsafe { PdhCollectQueryData(self.query) == ERROR_SUCCESS }
        }

        fn fetch_counter_items(&mut self, counter: isize) -> Option<usize> {
            let mut buf_size: u32 = 0;
            let mut item_count: u32 = 0;

            let first = unsafe {
                PdhGetFormattedCounterArrayW(
                    counter,
                    PDH_FMT_DOUBLE,
                    &mut buf_size,
                    &mut item_count,
                    std::ptr::null_mut(),
                )
            };
            if first != PDH_MORE_DATA || buf_size == 0 {
                return None;
            }

            // Cap buffer growth to 4 MiB to stay bounded on extreme process counts.
            if buf_size > 4 * 1024 * 1024 {
                return None;
            }

            // Reuse aligned u64 backing buffer so PdhFmtCounterValueItemW is always 8-byte aligned
            // without re-allocating up to 4 MiB on every 1.2s poll.
            let needed_words = (buf_size as usize).div_ceil(8);
            if self.backing.len() < needed_words {
                self.backing.resize(needed_words, 0);
            }
            let mut actual_size = (self.backing.len() * 8) as u32;
            let status = unsafe {
                PdhGetFormattedCounterArrayW(
                    counter,
                    PDH_FMT_DOUBLE,
                    &mut actual_size,
                    &mut item_count,
                    self.backing.as_mut_ptr() as *mut PdhFmtCounterValueItemW,
                )
            };
            if status != ERROR_SUCCESS || item_count == 0 {
                return None;
            }

            let max_fit = actual_size as usize / size_of::<PdhFmtCounterValueItemW>();
            Some((item_count as usize).min(max_fit))
        }

        fn read_counter_array(&mut self, counter: isize) -> Option<Vec<(String, f64)>> {
            let safe_count = self.fetch_counter_items(counter)?;
            let items_ptr = self.backing.as_ptr() as *const PdhFmtCounterValueItemW;

            let mut out = Vec::with_capacity(safe_count);
            for i in 0..safe_count {
                let item = unsafe { &*items_ptr.add(i) };
                let st = item.fmt_value.c_status;
                if st != PDH_CSTATUS_VALID_DATA && st != PDH_CSTATUS_NEW_DATA {
                    continue;
                }
                let val = item.fmt_value.double_value;
                if !val.is_finite() {
                    continue;
                }
                let name = unsafe { read_wide_lossy(item.sz_name) };
                out.push((name, val));
            }
            Some(out)
        }

        fn read_counter_values_only(&mut self, counter: isize, scale: f64) -> Vec<f64> {
            let Some(safe_count) = self.fetch_counter_items(counter) else {
                return Vec::new();
            };
            let items_ptr = self.backing.as_ptr() as *const PdhFmtCounterValueItemW;

            let mut out = Vec::with_capacity(safe_count);
            for i in 0..safe_count {
                let item = unsafe { &*items_ptr.add(i) };
                let st = item.fmt_value.c_status;
                if st != PDH_CSTATUS_VALID_DATA && st != PDH_CSTATUS_NEW_DATA {
                    continue;
                }
                let val = item.fmt_value.double_value;
                if !val.is_finite() {
                    continue;
                }
                out.push(val * scale);
            }
            out
        }

        fn read_gpu_and_cpu_temp(&mut self, include_gpu: bool) -> (Option<u8>, Option<u8>) {
            let gpu_pct = if include_gpu {
                if let Some(counter) = self.gpu_counter {
                    self.read_counter_array(counter).and_then(|raw| {
                        let refs: Vec<(&str, f64)> =
                            raw.iter().map(|(n, v)| (n.as_str(), *v)).collect();
                        aggregate_pdh_gpu_engine_samples(&refs)
                    })
                } else {
                    None
                }
            } else {
                None
            };

            let cpu_temp_c = if self.thermal_disabled {
                None
            } else {
                let raw_dk_values = if let Some(counter) = self.thermal_hp_counter {
                    self.read_counter_values_only(counter, 1.0)
                } else if let Some(counter) = self.thermal_std_counter {
                    self.read_counter_values_only(counter, 10.0)
                } else {
                    Vec::new()
                };

                if raw_dk_values.is_empty() {
                    self.thermal_empty_streak = self.thermal_empty_streak.saturating_add(1);
                    if self.thermal_empty_streak >= 5 {
                        self.thermal_disabled = true;
                    }
                    None
                } else {
                    self.thermal_empty_streak = 0;
                    if raw_dk_values.len() == 1 {
                        let cur = raw_dk_values[0].round() as i64;
                        if let Some(prev) = self.last_single_thermal_dk {
                            if cur != prev {
                                self.single_thermal_moved = true;
                            }
                        } else {
                            self.last_single_thermal_dk = Some(cur);
                        }
                    }
                    parse_acpi_thermal_celsius(&raw_dk_values, self.single_thermal_moved)
                }
            };

            (gpu_pct, cpu_temp_c)
        }
    }

    struct MonitorState {
        cpu: CpuTimesState,
        pdh: Option<PdhState>,
        pdh_init_attempted: bool,
        last_sample: Option<(Instant, SystemMetricsSample)>,
    }

    impl MonitorState {
        const fn new() -> Self {
            Self {
                cpu: CpuTimesState {
                    prev: None,
                    last_pct: 0,
                },
                pdh: None,
                pdh_init_attempted: false,
                last_sample: None,
            }
        }
    }

    static MONITOR_STATE: Mutex<MonitorState> = Mutex::new(MonitorState::new());

    fn filetime_to_u64(ft: FILETIME) -> u64 {
        ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
    }

    fn read_system_times() -> Option<(u64, u64)> {
        let mut idle = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        let ok = unsafe {
            GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_ok()
        };
        if !ok {
            return None;
        }
        let idle_u = filetime_to_u64(idle);
        let total_u = filetime_to_u64(kernel).saturating_add(filetime_to_u64(user));
        Some((idle_u, total_u))
    }

    fn read_memory_stats() -> (u8, f32, f32) {
        let mut mem = MEMORYSTATUSEX {
            dwLength: size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };

        let ok = unsafe { GlobalMemoryStatusEx(&mut mem).is_ok() };
        if !ok || mem.ullTotalPhys == 0 {
            return (0, 0.0, 0.0);
        }

        const BYTES_PER_GB: f64 = 1024.0 * 1024.0 * 1024.0;
        let total_gb = ((mem.ullTotalPhys as f64 / BYTES_PER_GB) * 10.0).round() as f32 / 10.0;
        let used_bytes = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys);
        let used_gb = (((used_bytes as f64 / BYTES_PER_GB) * 10.0).round() as f32 / 10.0)
            .min(total_gb);
        let ram_pct = (mem.dwMemoryLoad as u8).min(100);
        (ram_pct, used_gb, total_gb)
    }

    pub(super) fn sample_system_metrics() -> SystemMetricsSample {
        let mut guard = MONITOR_STATE.lock().unwrap_or_else(|e| e.into_inner());

        if let Some((ts, ref cached)) = guard.last_sample {
            if ts.elapsed() < CACHE_TTL {
                return cached.clone();
            }
        }

        let is_first_sample = guard.cpu.prev.is_none();

        // Initialize and query NVML *before* creating the PDH query so we never attach
        // `\GPU Engine(*)\Utilization Percentage` on NVIDIA systems where NVML reports GPU%.
        let nvml = NVML_API.get_or_init(|| unsafe { NvmlApi::load() });
        let (nvml_gpu_pct, nvml_gpu_temp_c) = match nvml {
            Some(api) => api.read(),
            None => (None, None),
        };
        let need_pdh_gpu = nvml_gpu_pct.is_none();

        if !guard.pdh_init_attempted {
            guard.pdh_init_attempted = true;
            guard.pdh = PdhState::open(need_pdh_gpu);
        }

        // First call primes both GetSystemTimes and PDH rate counters so callers
        // receive real CPU/GPU percentages immediately instead of 0%.
        if is_first_sample {
            if let Some((idle_u, total_u)) = read_system_times() {
                let _ = compute_cpu_pct_step(&mut guard.cpu, idle_u, total_u);
            }
            if let Some(ref pdh) = guard.pdh {
                if pdh.has_active_work(need_pdh_gpu) {
                    let _ = pdh.collect();
                }
            }
            drop(guard);
            std::thread::sleep(INITIAL_WARMUP_SLEEP);
            guard = MONITOR_STATE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((ts, ref cached)) = guard.last_sample {
                if ts.elapsed() < CACHE_TTL {
                    return cached.clone();
                }
            }
        }

        let cpu_pct = if let Some((idle_u, total_u)) = read_system_times() {
            compute_cpu_pct_step(&mut guard.cpu, idle_u, total_u)
        } else {
            guard.cpu.last_pct
        };

        let (pdh_gpu_pct, acpi_cpu_temp_c) = if let Some(ref mut pdh) = guard.pdh {
            if pdh.has_active_work(need_pdh_gpu) && pdh.collect() {
                pdh.read_gpu_and_cpu_temp(need_pdh_gpu)
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        let (gpu_pct, gpu_available) = match (nvml_gpu_pct, pdh_gpu_pct) {
            (Some(a), Some(b)) => (a.max(b), true),
            (Some(a), None) => (a, true),
            (None, Some(b)) => (b, true),
            (None, None) => (0, false),
        };

        let (ram_pct, ram_used_gb, ram_total_gb) = read_memory_stats();

        let sample = SystemMetricsSample {
            cpu_pct,
            gpu_pct,
            ram_pct,
            ram_used_gb,
            ram_total_gb,
            cpu_temp_c: acpi_cpu_temp_c,
            gpu_temp_c: nvml_gpu_temp_c,
            gpu_available,
        };
        guard.last_sample = Some((Instant::now(), sample.clone()));
        sample
    }
}

#[tauri::command]
pub async fn get_system_metrics() -> SystemMetricsSample {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(win::sample_system_metrics)
            .await
            .unwrap_or_else(|_| SystemMetricsSample {
                cpu_pct: 0,
                gpu_pct: 0,
                ram_pct: 0,
                ram_used_gb: 0.0,
                ram_total_gb: 0.0,
                cpu_temp_c: None,
                gpu_temp_c: None,
                gpu_available: false,
            })
    }

    #[cfg(not(target_os = "windows"))]
    {
        SystemMetricsSample {
            cpu_pct: 0,
            gpu_pct: 0,
            ram_pct: 0,
            ram_used_gb: 0.0,
            ram_total_gb: 0.0,
            cpu_temp_c: None,
            gpu_temp_c: None,
            gpu_available: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_delta_computes_and_guards_short_interval() {
        let mut state = CpuTimesState::default();
        assert_eq!(compute_cpu_pct_step(&mut state, 1_000, 10_000), 0);

        // Normal 100ms delta: 75ms idle -> 25% busy
        assert_eq!(
            compute_cpu_pct_step(&mut state, 1_000 + 750_000, 10_000 + 1_000_000),
            25
        );

        // Tiny delta (< 1ms) must preserve previous reading and not overwrite baseline
        assert_eq!(
            compute_cpu_pct_step(&mut state, 1_000 + 751_000, 10_000 + 1_002_000),
            25
        );

        // Subsequent normal delta measured from uncorrupted baseline: 0 idle -> 100% busy
        assert_eq!(
            compute_cpu_pct_step(&mut state, 1_000 + 750_000, 10_000 + 2_000_000),
            100
        );

        // Extreme bogus idle < prev_idle still clamps cleanly at 100%
        assert_eq!(compute_cpu_pct_step(&mut state, 0, 10_000 + 3_000_000), 100);
    }

    #[test]
    fn gpu_engine_aggregation_sums_per_engine_and_takes_max() {
        let samples = [
            ("pid_1234_luid_0x00000000_0x0000ABCD_phys_0_eng_0_engtype_3D", 18.4),
            ("pid_5678_luid_0x00000000_0x0000ABCD_phys_0_eng_0_engtype_3D", 23.2),
            ("pid_9999_luid_0x00000000_0x0000ABCD_phys_0_eng_1_engtype_Copy", 12.0),
            ("pid_1111_luid_0x00000000_0x0000ABCD_phys_0_eng_2_engtype_VideoDecode", f64::NAN),
            ("pid_2222_luid_0x00000000_0x0000ABCD_phys_0_eng_2_engtype_VideoDecode", -5.0),
        ];
        // 3D engine sums to 41.6 -> 42; Copy is 12 -> max is 42
        assert_eq!(aggregate_pdh_gpu_engine_samples(&samples), Some(42));

        // Clamp above 100%
        let over = [
            ("pid_1_eng_0_engtype_3D", 70.0),
            ("pid_2_eng_0_engtype_3D", 65.0),
        ];
        assert_eq!(aggregate_pdh_gpu_engine_samples(&over), Some(100));

        // All invalid -> None
        let invalid = [("pid_1_eng_0_engtype_3D", f64::INFINITY), ("pid_2_eng_0", -1.0)];
        assert_eq!(aggregate_pdh_gpu_engine_samples(&invalid), None);
        assert_eq!(aggregate_pdh_gpu_engine_samples(&[]), None);
    }

    #[test]
    fn acpi_thermal_parses_and_rejects_static_dummy_zones() {
        // Static single-zone BIOS dummy readings rejected
        assert_eq!(parse_acpi_thermal_celsius(&[3010.0], false), None);
        assert_eq!(parse_acpi_thermal_celsius(&[3000.0], false), None);
        assert_eq!(parse_acpi_thermal_celsius(&[2732.0], false), None);

        // Moving single zone is accepted: 3010 -> 27.85°C -> 28°C
        assert_eq!(parse_acpi_thermal_celsius(&[3010.0], true), Some(28));

        // Normal realistic multi-zone reading picks warmest valid zone
        // 3231.5 -> 50.0°C, 3381.5 -> 65.0°C, 4200.0 -> 146.85°C (rejected)
        assert_eq!(
            parse_acpi_thermal_celsius(&[3231.5, 3381.5, 4200.0, 2700.0], false),
            Some(65)
        );
    }

    #[cfg(all(target_os = "windows", target_pointer_width = "64"))]
    #[test]
    fn pdh_struct_abi_matches_win64() {
        assert_eq!(std::mem::size_of::<win::PdhFmtCounterValue>(), 16);
        assert_eq!(std::mem::size_of::<win::PdhFmtCounterValueItemW>(), 24);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_live_sample_smoke_test() {
        let sample = win::sample_system_metrics();
        assert!(sample.ram_total_gb > 0.0, "expected real RAM total > 0");
        assert!(sample.cpu_pct <= 100);
        assert!(sample.gpu_pct <= 100);
        assert!(sample.ram_pct <= 100);
        assert!(sample.ram_used_gb <= sample.ram_total_gb + 0.2);
        if !sample.gpu_available {
            assert_eq!(sample.gpu_pct, 0);
            assert_eq!(sample.gpu_temp_c, None);
        }
    }
}
