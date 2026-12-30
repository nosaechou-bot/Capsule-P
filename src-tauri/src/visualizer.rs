use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock, RwLock};

use base64::Engine as _;
use tauri::Emitter;

use crate::models::SpectrumFrame;

#[cfg(target_os = "windows")]
use std::f32::consts::PI;
#[cfg(target_os = "windows")]
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use rustfft::num_complex::Complex;
#[cfg(target_os = "windows")]
use rustfft::FftPlanner;
#[cfg(target_os = "windows")]
use windows::core::GUID;
#[cfg(target_os = "windows")]
use windows::Win32::Media::Audio::{
    eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
    WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};

#[cfg(target_os = "windows")]
use crate::com_guard::ComGuard;

const EVENT_SPECTRUM_COMPACT: &str = "visualizer:spectrum-compact";

const NUM_BARS: usize = 16;
const NUM_WAVE_SAMPLES: usize = 48;
#[cfg(target_os = "windows")]
const FFT_SIZE: usize = 1024;
#[cfg(target_os = "windows")]
const FRAME_INTERVAL_MS: u64 = 42; // ~24 fps (smooth bars, lower FFT/IPC load)
#[cfg(target_os = "windows")]
const SILENT_POLL_INTERVAL_MS: u64 = 160; // stays under 200ms loopback buffer
#[cfg(target_os = "windows")]
const SILENCE_SLEEP_TICKS: u32 = 36; // ~1.5s of silence before idling IPC emits
#[cfg(target_os = "windows")]
const DEVICE_CHECK_INTERVAL: Duration = Duration::from_secs(2);

#[cfg(target_os = "windows")]
const WAVE_FORMAT_PCM_TAG: u16 = 1;
#[cfg(target_os = "windows")]
const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 3;
#[cfg(target_os = "windows")]
const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;

#[cfg(target_os = "windows")]
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: GUID = GUID::from_values(
    0x0000_0003,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71],
);

static VISUALIZER_ENABLED: AtomicBool = AtomicBool::new(true);
static CAPSULE_VISIBLE: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static LOOP_STARTED: AtomicBool = AtomicBool::new(false);
static LATEST_SPECTRUM: OnceLock<RwLock<SpectrumFrame>> = OnceLock::new();
static WAKE_SIGNAL: OnceLock<(Mutex<()>, Condvar)> = OnceLock::new();

fn wake_signal() -> &'static (Mutex<()>, Condvar) {
    WAKE_SIGNAL.get_or_init(|| (Mutex::new(()), Condvar::new()))
}

fn notify_visualizer_wakeup() {
    let (lock, cvar) = wake_signal();
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    cvar.notify_all();
}

pub fn set_capsule_visible(visible: bool) {
    let prev = CAPSULE_VISIBLE.swap(visible, Ordering::SeqCst);
    if visible && !prev {
        notify_visualizer_wakeup();
    }
}

fn should_capture() -> bool {
    VISUALIZER_ENABLED.load(Ordering::Acquire) && CAPSULE_VISIBLE.load(Ordering::Acquire)
}

fn zero_frame() -> SpectrumFrame {
    SpectrumFrame {
        bars: vec![0.0; NUM_BARS],
        wave: vec![0.0; NUM_WAVE_SAMPLES],
        bass_energy: 0.0,
    }
}

fn spectrum_lock() -> &'static RwLock<SpectrumFrame> {
    LATEST_SPECTRUM.get_or_init(|| RwLock::new(zero_frame()))
}

/// Encodes a `SpectrumFrame` into a compact fixed-size binary buffer (18 bytes without wave,
/// 66 bytes with 48-sample Pulse waveform) to cut 24fps IPC JSON serialization overhead by ~15x.
fn encode_compact_spectrum(frame: &SpectrumFrame, include_wave: bool) -> String {
    let mut buf = [0u8; 2 + NUM_BARS + NUM_WAVE_SAMPLES];
    buf[0] = if include_wave { 1 } else { 0 };
    buf[1] = (frame.bass_energy.clamp(0.0, 1.0) * 255.0).round() as u8;
    for (i, &v) in frame.bars.iter().take(NUM_BARS).enumerate() {
        buf[2 + i] = (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
    let len = if include_wave {
        for (i, &v) in frame.wave.iter().take(NUM_WAVE_SAMPLES).enumerate() {
            buf[2 + NUM_BARS + i] = ((v.clamp(-1.0, 1.0) + 1.0) * 127.5).round() as u8;
        }
        2 + NUM_BARS + NUM_WAVE_SAMPLES
    } else {
        2 + NUM_BARS
    };
    base64::engine::general_purpose::STANDARD.encode(&buf[..len])
}

fn emit_spectrum(app: &tauri::AppHandle, frame: &SpectrumFrame) {
    if let Ok(mut guard) = spectrum_lock().write() {
        if guard.bars.len() == frame.bars.len() {
            guard.bars.copy_from_slice(&frame.bars);
        } else {
            guard.bars.clear();
            guard.bars.extend_from_slice(&frame.bars);
        }
        if guard.wave.len() == frame.wave.len() {
            guard.wave.copy_from_slice(&frame.wave);
        } else {
            guard.wave.clear();
            guard.wave.extend_from_slice(&frame.wave);
        }
        guard.bass_energy = frame.bass_energy;
    }
    let compact = encode_compact_spectrum(frame, false);
    let _ = app.emit_to("capsule", EVENT_SPECTRUM_COMPACT, compact);
}

#[cfg(target_os = "windows")]
#[derive(Clone, Copy)]
struct AudioFormatInfo {
    sample_rate: u32,
    channels: usize,
    bits_per_sample: u16,
    is_float: bool,
}

#[cfg(target_os = "windows")]
unsafe fn parse_wave_format(ptr: *const WAVEFORMATEX) -> AudioFormatInfo {
    let wf = &*ptr;
    let channels = (wf.nChannels as usize).max(1);
    let sample_rate = wf.nSamplesPerSec.max(8000);
    let bits_per_sample = wf.wBitsPerSample;

    let is_float = match wf.wFormatTag {
        WAVE_FORMAT_IEEE_FLOAT_TAG => true,
        WAVE_FORMAT_PCM_TAG => false,
        WAVE_FORMAT_EXTENSIBLE_TAG => {
            let ext = &*(ptr as *const WAVEFORMATEXTENSIBLE);
            let sub_format = std::ptr::addr_of!(ext.SubFormat).read_unaligned();
            sub_format == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
        }
        _ => bits_per_sample == 32,
    };

    AudioFormatInfo {
        sample_rate,
        channels,
        bits_per_sample,
        is_float,
    }
}

#[cfg(target_os = "windows")]
unsafe fn decode_frames_to_mono(
    data_ptr: *const u8,
    num_frames: usize,
    fmt: AudioFormatInfo,
    out: &mut Vec<f32>,
) {
    let channels = fmt.channels;
    let inv_channels = 1.0 / channels as f32;
    out.reserve(num_frames);

    if fmt.is_float && fmt.bits_per_sample == 32 {
        let bytes_per_frame = channels * 4;
        let slice = std::slice::from_raw_parts(data_ptr, num_frames * bytes_per_frame);
        for frame in slice.chunks_exact(bytes_per_frame) {
            let mut sum = 0.0f32;
            for ch_bytes in frame.chunks_exact(4) {
                sum += f32::from_le_bytes([ch_bytes[0], ch_bytes[1], ch_bytes[2], ch_bytes[3]]);
            }
            let sample = (sum * inv_channels).clamp(-1.0, 1.0);
            out.push(if sample.is_finite() { sample } else { 0.0 });
        }
    } else if !fmt.is_float && fmt.bits_per_sample == 16 {
        let bytes_per_frame = channels * 2;
        let slice = std::slice::from_raw_parts(data_ptr, num_frames * bytes_per_frame);
        for frame in slice.chunks_exact(bytes_per_frame) {
            let mut sum = 0.0f32;
            for ch_bytes in frame.chunks_exact(2) {
                let s = i16::from_le_bytes([ch_bytes[0], ch_bytes[1]]);
                sum += s as f32 / 32768.0;
            }
            out.push((sum * inv_channels).clamp(-1.0, 1.0));
        }
    } else if !fmt.is_float && fmt.bits_per_sample == 32 {
        let bytes_per_frame = channels * 4;
        let slice = std::slice::from_raw_parts(data_ptr, num_frames * bytes_per_frame);
        for frame in slice.chunks_exact(bytes_per_frame) {
            let mut sum = 0.0f32;
            for ch_bytes in frame.chunks_exact(4) {
                let s = i32::from_le_bytes([ch_bytes[0], ch_bytes[1], ch_bytes[2], ch_bytes[3]]);
                sum += s as f32 / 2_147_483_648.0;
            }
            out.push((sum * inv_channels).clamp(-1.0, 1.0));
        }
    } else if !fmt.is_float && fmt.bits_per_sample == 24 {
        let bytes_per_frame = channels * 3;
        let slice = std::slice::from_raw_parts(data_ptr, num_frames * bytes_per_frame);
        for frame in slice.chunks_exact(bytes_per_frame) {
            let mut sum = 0.0f32;
            for ch in 0..channels {
                let b0 = frame[ch * 3] as i32;
                let b1 = frame[ch * 3 + 1] as i32;
                let b2 = frame[ch * 3 + 2] as i32;
                let raw = ((b2 << 24) | (b1 << 16) | (b0 << 8)) >> 8;
                sum += raw as f32 / 8_388_608.0;
            }
            out.push((sum * inv_channels).clamp(-1.0, 1.0));
        }
    } else {
        out.resize(out.len() + num_frames, 0.0);
    }
}

#[cfg(target_os = "windows")]
fn get_default_render_device_id(enumerator: &IMMDeviceEnumerator) -> Option<String> {
    unsafe {
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let id_pwstr = device.GetId().ok()?;
        let id = id_pwstr.to_string().ok();
        CoTaskMemFree(Some(id_pwstr.0 as *const _));
        id
    }
}

#[cfg(target_os = "windows")]
struct RingBuffer {
    buf: Vec<f32>,
    write_pos: usize,
}

#[cfg(target_os = "windows")]
impl RingBuffer {
    fn new(capacity: usize) -> Self {
        Self {
            buf: vec![0.0; capacity],
            write_pos: 0,
        }
    }

    fn push_slice(&mut self, samples: &[f32]) {
        let cap = self.buf.len();
        if samples.is_empty() {
            return;
        }
        let src = if samples.len() >= cap {
            &samples[samples.len() - cap..]
        } else {
            samples
        };
        let first_len = src.len().min(cap - self.write_pos);
        self.buf[self.write_pos..self.write_pos + first_len].copy_from_slice(&src[..first_len]);
        let rem = src.len() - first_len;
        if rem > 0 {
            self.buf[..rem].copy_from_slice(&src[first_len..]);
            self.write_pos = rem;
        } else {
            self.write_pos += first_len;
            if self.write_pos == cap {
                self.write_pos = 0;
            }
        }
    }

    fn push_zeros(&mut self, count: usize) {
        let cap = self.buf.len();
        let n = count.min(cap);
        if n == 0 {
            return;
        }
        let first_len = n.min(cap - self.write_pos);
        self.buf[self.write_pos..self.write_pos + first_len].fill(0.0);
        let rem = n - first_len;
        if rem > 0 {
            self.buf[..rem].fill(0.0);
            self.write_pos = rem;
        } else {
            self.write_pos += first_len;
            if self.write_pos == cap {
                self.write_pos = 0;
            }
        }
    }

    fn copy_latest(&self, dst: &mut [f32]) {
        let cap = self.buf.len();
        let n = dst.len().min(cap);
        if n == 0 {
            return;
        }
        let start = (self.write_pos + cap - n) % cap;
        let first_len = n.min(cap - start);
        dst[..first_len].copy_from_slice(&self.buf[start..start + first_len]);
        let rem = n - first_len;
        if rem > 0 {
            dst[first_len..n].copy_from_slice(&self.buf[..rem]);
        }
    }
}

#[cfg(target_os = "windows")]
struct SpectrumAnalyzer {
    fft: std::sync::Arc<dyn rustfft::Fft<f32>>,
    window: Vec<f32>,
    scratch: Vec<Complex<f32>>,
    fft_buf: Vec<Complex<f32>>,
    cached_sample_rate: u32,
    band_bins: [(usize, usize, f32, f32); NUM_BARS],
    prev_bars: [f32; NUM_BARS],
    prev_wave: [f32; NUM_WAVE_SAMPLES],
    prev_bass: f32,
    output_frame: SpectrumFrame,
}

#[cfg(target_os = "windows")]
impl SpectrumAnalyzer {
    fn new() -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let scratch_len = fft.get_inplace_scratch_len();
        let window = (0..FFT_SIZE)
            .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE as f32 - 1.0)).cos()))
            .collect();

        Self {
            fft,
            window,
            scratch: vec![Complex::new(0.0, 0.0); scratch_len],
            fft_buf: vec![Complex::new(0.0, 0.0); FFT_SIZE],
            cached_sample_rate: 0,
            band_bins: [(1, 2, 1.0, 1.0); NUM_BARS],
            prev_bars: [0.0; NUM_BARS],
            prev_wave: [0.0; NUM_WAVE_SAMPLES],
            prev_bass: 0.0,
            output_frame: zero_frame(),
        }
    }

    fn update_band_bins(&mut self, sample_rate: u32) {
        if self.cached_sample_rate == sample_rate {
            return;
        }
        self.cached_sample_rate = sample_rate;

        let nyquist = (sample_rate as f32 * 0.5).max(4000.0);
        let min_freq = 40.0f32;
        let max_freq = 16_000.0f32.min(nyquist * 0.95);
        let log_min = min_freq.ln();
        let log_max = max_freq.ln();
        let half = FFT_SIZE / 2;
        let bin_hz = sample_rate as f32 / FFT_SIZE as f32;

        for band in 0..NUM_BARS {
            let f0 = (log_min + (log_max - log_min) * (band as f32 / NUM_BARS as f32)).exp();
            let f1 =
                (log_min + (log_max - log_min) * ((band + 1) as f32 / NUM_BARS as f32)).exp();

            let mut b0 = ((f0 / bin_hz).floor() as usize).clamp(1, half - 1);
            let mut b1 = ((f1 / bin_hz).ceil() as usize).clamp(b0 + 1, half);
            if b0 >= b1 {
                b0 = b0.min(half - 2);
                b1 = b0 + 1;
            }
            let inv_count = 1.0 / (b1 - b0) as f32;
            let tilt = 1.0 + (band as f32 / NUM_BARS as f32) * 0.25;
            self.band_bins[band] = (b0, b1, inv_count, tilt);
        }
    }

    /// Computes spectrum into the pre-allocated `self.output_frame` with zero heap allocations.
    /// Returns `true` if any output value changed compared to the previous frame.
    fn compute(&mut self, samples: &[f32; FFT_SIZE], sample_rate: u32, include_wave: bool) -> bool {
        self.update_band_bins(sample_rate);

        for i in 0..FFT_SIZE {
            self.fft_buf[i] = Complex::new(samples[i] * self.window[i], 0.0);
        }

        self.fft
            .process_with_scratch(&mut self.fft_buf, &mut self.scratch);

        const INV_HALF_FFT: f32 = 1.0 / (FFT_SIZE as f32 * 0.5);
        const INV_HALF_FFT_SQ: f32 = INV_HALF_FFT * INV_HALF_FFT;

        let mut changed = false;

        for band in 0..NUM_BARS {
            let (b0, b1, inv_count, tilt) = self.band_bins[band];
            let mut energy_raw = 0.0f32;
            for bin in b0..b1 {
                energy_raw += self.fft_buf[bin].norm_sqr();
            }
            let rms = (energy_raw * INV_HALF_FFT_SQ * inv_count).sqrt();
            let db = 20.0 * (rms + 1e-6).log10();
            let raw = (((db + 62.0) / 54.0) * tilt).clamp(0.0, 1.0);

            let prev = self.prev_bars[band];
            let alpha = if raw > prev { 0.55 } else { 0.22 };
            let smoothed = prev + (raw - prev) * alpha;
            let clean = if smoothed < 0.005 { 0.0 } else { smoothed };
            if (clean - prev).abs() > 0.004 || (clean == 0.0 && prev != 0.0) {
                changed = true;
            }
            self.prev_bars[band] = clean;
            self.output_frame.bars[band] = clean;
        }

        let raw_bass = (self.prev_bars[0] + self.prev_bars[1] + self.prev_bars[2]) / 3.0;
        let bass_alpha = if raw_bass > self.prev_bass { 0.55 } else { 0.25 };
        let next_bass_raw =
            (self.prev_bass + (raw_bass - self.prev_bass) * bass_alpha).clamp(0.0, 1.0);
        let next_bass = if next_bass_raw < 0.005 { 0.0 } else { next_bass_raw };
        if (next_bass - self.prev_bass).abs() > 0.004 || (next_bass == 0.0 && self.prev_bass != 0.0) {
            changed = true;
        }
        self.prev_bass = next_bass;
        self.output_frame.bass_energy = next_bass;

        if include_wave {
            let wave_window = NUM_WAVE_SAMPLES * 8;
            let start = FFT_SIZE.saturating_sub(wave_window);
            for i in 0..NUM_WAVE_SAMPLES {
                let chunk_start = start + i * 8;
                let mut avg = 0.0f32;
                for j in 0..8 {
                    avg += samples[chunk_start + j];
                }
                let raw = ((avg * 0.125) * 1.4).clamp(-1.0, 1.0);
                let prev = self.prev_wave[i];
                let smoothed = prev * 0.35 + raw * 0.65;
                let clean = if smoothed.abs() < 0.003 { 0.0 } else { smoothed };
                if (clean - prev).abs() > 0.006 || (clean == 0.0 && prev != 0.0) {
                    changed = true;
                }
                self.prev_wave[i] = clean;
                self.output_frame.wave[i] = clean;
            }
        } else if self.prev_wave.iter().any(|&w| w != 0.0) {
            self.prev_wave.fill(0.0);
            self.output_frame.wave.fill(0.0);
        }

        changed
    }

    fn frame(&self) -> &SpectrumFrame {
        &self.output_frame
    }

    fn is_zero(&self, include_wave: bool) -> bool {
        self.prev_bass == 0.0
            && self.prev_bars.iter().all(|&b| b == 0.0)
            && (!include_wave || self.prev_wave.iter().all(|&w| w == 0.0))
    }

    fn reset(&mut self) {
        self.prev_bars = [0.0; NUM_BARS];
        self.prev_wave = [0.0; NUM_WAVE_SAMPLES];
        self.prev_bass = 0.0;
        self.output_frame.bars.fill(0.0);
        self.output_frame.wave.fill(0.0);
        self.output_frame.bass_energy = 0.0;
    }
}

#[cfg(target_os = "windows")]
fn run_capture_session(
    app: &tauri::AppHandle,
    analyzer: &mut SpectrumAnalyzer,
) -> windows::core::Result<()> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let active_device_id = get_default_render_device_id(&enumerator);
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let audio_client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;

        let mix_format_ptr = audio_client.GetMixFormat()?;
        let fmt = parse_wave_format(mix_format_ptr);

        let init_result = audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            2_000_000,
            0,
            mix_format_ptr,
            None,
        );
        CoTaskMemFree(Some(mix_format_ptr as *const _));
        init_result?;

        let capture_client: IAudioCaptureClient = audio_client.GetService()?;
        audio_client.Start()?;

        let mut ring = RingBuffer::new(FFT_SIZE * 2);
        let mut temp_mono: Vec<f32> = Vec::with_capacity(4096);
        let mut fft_input = [0.0f32; FFT_SIZE];
        let mut last_device_check = Instant::now();
        let mut empty_ticks: u32 = 0;
        let mut emitted_idle_zero = false;

        let result: windows::core::Result<()> = loop {
            if !should_capture() {
                if !emitted_idle_zero || !analyzer.is_zero(false) {
                    analyzer.reset();
                    emit_spectrum(app, analyzer.frame());
                }
                break Ok(());
            }

            let tick_start = Instant::now();
            let mut got_audio_frames = false;

            loop {
                let packet_frames = match capture_client.GetNextPacketSize() {
                    Ok(n) => n,
                    Err(e) => break Err(e),
                };
                if packet_frames == 0 {
                    break Ok(());
                }

                let mut data_ptr: *mut u8 = std::ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;

                if let Err(e) =
                    capture_client.GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None)
                {
                    break Err(e);
                }

                let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0;
                if is_silent || data_ptr.is_null() {
                    ring.push_zeros(num_frames as usize);
                } else {
                    temp_mono.clear();
                    decode_frames_to_mono(data_ptr, num_frames as usize, fmt, &mut temp_mono);
                    ring.push_slice(&temp_mono);
                    got_audio_frames = true;
                }

                if let Err(e) = capture_client.ReleaseBuffer(num_frames) {
                    break Err(e);
                }
            }?;

            if got_audio_frames {
                empty_ticks = 0;
                emitted_idle_zero = false;
            } else {
                empty_ticks = empty_ticks.saturating_add(1);
                if empty_ticks >= 4 {
                    ring.push_zeros(FFT_SIZE / 2);
                }
            }

            let is_silent_idle = empty_ticks >= SILENCE_SLEEP_TICKS && analyzer.is_zero(false);
            if is_silent_idle {
                if !emitted_idle_zero {
                    analyzer.reset();
                    emit_spectrum(app, analyzer.frame());
                    emitted_idle_zero = true;
                }
            } else {
                ring.copy_latest(&mut fft_input);
                let changed = analyzer.compute(&fft_input, fmt.sample_rate, false);
                if analyzer.is_zero(false) {
                    if !emitted_idle_zero {
                        emit_spectrum(app, analyzer.frame());
                        emitted_idle_zero = true;
                    }
                } else if changed {
                    emitted_idle_zero = false;
                    emit_spectrum(app, analyzer.frame());
                }
            }

            if last_device_check.elapsed() >= DEVICE_CHECK_INTERVAL {
                last_device_check = Instant::now();
                let current_id = get_default_render_device_id(&enumerator);
                if current_id != active_device_id {
                    break Ok(());
                }
            }

            let elapsed = tick_start.elapsed();
            let target = Duration::from_millis(if is_silent_idle {
                SILENT_POLL_INTERVAL_MS
            } else {
                FRAME_INTERVAL_MS
            });
            if elapsed < target {
                std::thread::sleep(target - elapsed);
            }
        };

        let _ = audio_client.Stop();
        result
    }
}

/// Spawns the background WASAPI loopback visualizer thread (idempotent).
#[cfg(target_os = "windows")]
pub fn start_visualizer_loop(app: tauri::AppHandle) {
    if LOOP_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }

    let _ = std::thread::Builder::new()
        .name("wasapi-visualizer".to_string())
        .spawn(move || {
            let _com = ComGuard::init();
            let mut analyzer = SpectrumAnalyzer::new();

            loop {
                if !should_capture() {
                    let (lock, cvar) = wake_signal();
                    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                    while !should_capture() {
                        guard = cvar.wait(guard).unwrap_or_else(|e| e.into_inner());
                    }
                    continue;
                }

                if run_capture_session(&app, &mut analyzer).is_err() {
                    analyzer.reset();
                    emit_spectrum(&app, analyzer.frame());
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        });
}

#[cfg(not(target_os = "windows"))]
pub fn start_visualizer_loop(_app: tauri::AppHandle) {}

#[tauri::command]
pub async fn start_visualizer(app: tauri::AppHandle) -> Result<(), String> {
    VISUALIZER_ENABLED.store(true, Ordering::SeqCst);
    start_visualizer_loop(app);
    notify_visualizer_wakeup();
    Ok(())
}

#[tauri::command]
pub async fn stop_visualizer(app: tauri::AppHandle) -> Result<(), String> {
    VISUALIZER_ENABLED.store(false, Ordering::SeqCst);
    emit_spectrum(&app, &zero_frame());
    Ok(())
}

#[tauri::command]
pub async fn toggle_visualizer(app: tauri::AppHandle) -> Result<bool, String> {
    let was_enabled = VISUALIZER_ENABLED.load(Ordering::SeqCst);
    if was_enabled {
        VISUALIZER_ENABLED.store(false, Ordering::SeqCst);
        emit_spectrum(&app, &zero_frame());
        Ok(false)
    } else {
        VISUALIZER_ENABLED.store(true, Ordering::SeqCst);
        start_visualizer_loop(app);
        notify_visualizer_wakeup();
        Ok(true)
    }
}

#[tauri::command]
pub async fn get_latest_spectrum() -> Result<SpectrumFrame, String> {
    let frame = spectrum_lock()
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| zero_frame());
    Ok(frame)
}
