use std::sync::{OnceLock, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::models::MediaState;

#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::{Condvar, Mutex};
#[cfg(target_os = "windows")]
use std::time::Duration;

#[cfg(target_os = "windows")]
use base64::Engine as _;
#[cfg(target_os = "windows")]
use tauri::Emitter;
#[cfg(target_os = "windows")]
use windows::Foundation::{EventRegistrationToken, TypedEventHandler};
#[cfg(target_os = "windows")]
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession, GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
#[cfg(target_os = "windows")]
use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};

#[cfg(target_os = "windows")]
use crate::com_guard::ComGuard;
#[cfg(target_os = "windows")]
use crate::models::{MediaSourceInfo, MediaTimelineUpdate};

#[cfg(target_os = "windows")]
const EVENT_MEDIA_STATE_CHANGED: &str = "media:state-changed";
#[cfg(target_os = "windows")]
const EVENT_MEDIA_TIMELINE_CHANGED: &str = "media:timeline-changed";
#[cfg(target_os = "windows")]
const MAX_THUMBNAIL_BYTES: usize = 10 * 1024 * 1024;
const TICKS_PER_SEC: f64 = 10_000_000.0;
/// Exact 100ns tick offset between Windows FILETIME epoch (1601-01-01) and Unix epoch (1970-01-01).
const WIN_TO_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
const MAX_REASONABLE_EXTRAPOLATION_SECS: f64 = 86_400.0;

static MEDIA_STATE: OnceLock<RwLock<MediaState>> = OnceLock::new();
#[cfg(target_os = "windows")]
static SELECTED_SOURCE_ID: OnceLock<RwLock<Option<String>>> = OnceLock::new();
#[cfg(target_os = "windows")]
static THUMBNAIL_CACHE: OnceLock<RwLock<Option<(String, Option<String>)>>> = OnceLock::new();
#[cfg(target_os = "windows")]
static WATCHER_STARTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static STATE_INITIALIZED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static SMTC_WAKE: OnceLock<(Mutex<u64>, Condvar)> = OnceLock::new();
static TIMELINE_ANCHOR: OnceLock<std::sync::Mutex<TimelineAnchor>> = OnceLock::new();

/// Local monotonic anchor that bridges browser SMTC quirks:
/// - Chrome/Edge/Firefox report `Position` as a static snapshot with `LastUpdatedTime`
///   and do not emit per-second timeline ticks during playback.
/// - Some web players omit `LastUpdatedTime` (`== 0`) or fail to update `Position` on pause.
/// - Seeking from Capsule_P pins the anchor immediately until the browser acknowledges.
#[derive(Debug, Clone)]
struct TimelineAnchor {
    track_key: String,
    last_raw_pos: f64,
    last_raw_updated_ticks: i64,
    anchor_pos: f64,
    anchor_instant: Instant,
    was_playing: bool,
    pending_seek_until: Option<Instant>,
}

impl Default for TimelineAnchor {
    fn default() -> Self {
        Self {
            track_key: String::new(),
            last_raw_pos: 0.0,
            last_raw_updated_ticks: 0,
            anchor_pos: 0.0,
            anchor_instant: Instant::now(),
            was_playing: false,
            pending_seek_until: None,
        }
    }
}

fn timeline_anchor_lock() -> &'static std::sync::Mutex<TimelineAnchor> {
    TIMELINE_ANCHOR.get_or_init(|| std::sync::Mutex::new(TimelineAnchor::default()))
}

pub(crate) fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn now_winrt_universal_ticks() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| {
            let secs_ticks = (d.as_secs() as i64).saturating_mul(10_000_000);
            let subsec_ticks = (d.subsec_nanos() / 100) as i64;
            WIN_TO_UNIX_EPOCH_TICKS
                .saturating_add(secs_ticks)
                .saturating_add(subsec_ticks)
        })
        .unwrap_or(WIN_TO_UNIX_EPOCH_TICKS)
}

pub(crate) fn sanitize_playback_rate(raw: Option<f64>) -> f64 {
    match raw {
        Some(r) if r.is_finite() && r >= 0.25 && r <= 4.0 => r,
        _ => 1.0,
    }
}

/// Extrapolates real playback position from a Windows SMTC timeline snapshot.
/// Uses `LastUpdatedTime` + `PlaybackRate` when valid (standard Chromium/Edge/Firefox path),
/// and falls back gracefully to a local monotonic anchor when a web player omits timestamps
/// or freezes `Position` on pause.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_live_position(
    track_key: &str,
    raw_rel_pos: f64,
    duration_secs: f64,
    last_updated_ticks: i64,
    now_ticks: i64,
    is_playing: bool,
    playback_rate: f64,
    now_instant: Instant,
    anchor: &mut TimelineAnchor,
) -> f64 {
    let rate = sanitize_playback_rate(Some(playback_rate));
    let dur = duration_secs.max(0.0);
    let clamp_pos = |p: f64| -> f64 {
        let non_neg = p.max(0.0);
        if dur > 0.0 {
            non_neg.min(dur)
        } else {
            non_neg
        }
    };

    let track_changed = anchor.track_key != track_key;
    let raw_pos_changed = (raw_rel_pos - anchor.last_raw_pos).abs() > 0.05;
    let raw_ts_changed = last_updated_ticks != anchor.last_raw_updated_ticks;
    let pending_seek_active = anchor
        .pending_seek_until
        .is_some_and(|until| now_instant < until);

    if track_changed {
        anchor.track_key = track_key.to_string();
        anchor.last_raw_pos = raw_rel_pos;
        anchor.last_raw_updated_ticks = last_updated_ticks;
        anchor.pending_seek_until = None;
        anchor.was_playing = is_playing;

        let initial = if is_playing && last_updated_ticks > 0 {
            let elapsed = ((now_ticks - last_updated_ticks) as f64 / TICKS_PER_SEC).max(0.0);
            if elapsed <= MAX_REASONABLE_EXTRAPOLATION_SECS {
                clamp_pos(raw_rel_pos + elapsed * rate)
            } else {
                clamp_pos(raw_rel_pos)
            }
        } else {
            clamp_pos(raw_rel_pos)
        };
        anchor.anchor_pos = initial;
        anchor.anchor_instant = now_instant;
        return initial;
    }

    // If the user just dragged the Capsule_P seek bar, keep optimistic position briefly
    // until the browser reports an updated snapshot or the short window expires.
    if pending_seek_active && !raw_pos_changed && !raw_ts_changed {
        let elapsed = if is_playing {
            now_instant
                .saturating_duration_since(anchor.anchor_instant)
                .as_secs_f64()
        } else {
            0.0
        };
        let pos = clamp_pos(anchor.anchor_pos + elapsed * rate);
        anchor.was_playing = is_playing;
        return pos;
    }
    if raw_pos_changed || raw_ts_changed {
        anchor.pending_seek_until = None;
    }

    // Standard WinRT SMTC path: `LastUpdatedTime` is present and valid.
    // Browsers update `(Position, LastUpdatedTime)` on play/pause/seek/rate-change and stay silent while playing.
    let has_valid_winrt_ts = last_updated_ticks > 0 && {
        let elapsed = (now_ticks - last_updated_ticks) as f64 / TICKS_PER_SEC;
        (-5.0..=MAX_REASONABLE_EXTRAPOLATION_SECS).contains(&elapsed)
    };

    let resolved = if is_playing {
        if has_valid_winrt_ts && (raw_rel_pos > 0.0 || dur > 0.0) {
            let elapsed = ((now_ticks - last_updated_ticks) as f64 / TICKS_PER_SEC).max(0.0);
            let extrapolated = clamp_pos(raw_rel_pos + elapsed * rate);
            anchor.anchor_pos = extrapolated;
            anchor.anchor_instant = now_instant;
            extrapolated
        } else if raw_pos_changed || raw_ts_changed || !anchor.was_playing {
            let base = if raw_pos_changed {
                clamp_pos(raw_rel_pos)
            } else {
                clamp_pos(anchor.anchor_pos.max(raw_rel_pos))
            };
            anchor.anchor_pos = base;
            anchor.anchor_instant = now_instant;
            base
        } else {
            let elapsed = now_instant
                .saturating_duration_since(anchor.anchor_instant)
                .as_secs_f64();
            clamp_pos(anchor.anchor_pos + elapsed * rate)
        }
    } else {
        // Paused: if the browser updated the snapshot on pause, trust it;
        // if the browser paused without refreshing Position, freeze at our last live position
        // instead of snapping backward to 0:00.
        let frozen = if raw_pos_changed || raw_ts_changed || !anchor.was_playing {
            clamp_pos(raw_rel_pos)
        } else {
            let elapsed = now_instant
                .saturating_duration_since(anchor.anchor_instant)
                .as_secs_f64();
            clamp_pos(anchor.anchor_pos + elapsed * rate)
        };
        anchor.anchor_pos = frozen;
        anchor.anchor_instant = now_instant;
        frozen
    };

    anchor.last_raw_pos = raw_rel_pos;
    anchor.last_raw_updated_ticks = last_updated_ticks;
    anchor.was_playing = is_playing;
    resolved
}

fn extrapolate_cached_media_state(mut state: MediaState) -> MediaState {
    if state.is_playing && state.timeline_updated_at_ms > 0 {
        let now_ms = now_unix_ms();
        let elapsed_secs = ((now_ms - state.timeline_updated_at_ms) as f64 / 1000.0).max(0.0);
        if elapsed_secs <= MAX_REASONABLE_EXTRAPOLATION_SECS {
            let rate = sanitize_playback_rate(Some(state.playback_rate));
            let next = state.position_secs + elapsed_secs * rate;
            state.position_secs = if state.duration_secs > 0.0 {
                next.clamp(0.0, state.duration_secs)
            } else {
                next.max(0.0)
            };
            state.timeline_updated_at_ms = now_ms;
        }
    }
    state
}

#[cfg(target_os = "windows")]
fn smtc_wake_signal() -> &'static (Mutex<u64>, Condvar) {
    SMTC_WAKE.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

#[cfg(target_os = "windows")]
fn notify_smtc_wakeup() {
    let (lock, cvar) = smtc_wake_signal();
    if let Ok(mut seq) = lock.lock() {
        *seq = seq.wrapping_add(1);
    }
    cvar.notify_all();
}

fn state_lock() -> &'static RwLock<MediaState> {
    MEDIA_STATE.get_or_init(|| RwLock::new(MediaState::default()))
}

pub(crate) fn should_pop_on_media_transition(prev: &MediaState, next: &MediaState) -> bool {
    let has_identity = !next.title.trim().is_empty()
        || !next.artist.trim().is_empty()
        || !next.source_app_id.trim().is_empty();
    let has_track_identity = !next.title.trim().is_empty() || !next.artist.trim().is_empty();

    let track_changed =
        (prev.title != next.title || prev.artist != next.artist) && has_track_identity;
    let paused_now = prev.is_playing && !next.is_playing && has_track_identity;
    let started_or_resumed = !prev.is_playing && next.is_playing && has_identity;

    track_changed || paused_now || started_or_resumed
}

pub fn get_current_source_name() -> Option<String> {
    let guard = state_lock().read().ok()?;
    let name = guard.source_name.trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

pub fn is_currently_playing() -> bool {
    state_lock()
        .read()
        .map(|g| g.is_playing)
        .unwrap_or(false)
}

pub fn get_current_track_fingerprint() -> Option<String> {
    let guard = state_lock().read().ok()?;
    if guard.title.is_empty() && guard.artist.is_empty() {
        None
    } else {
        Some(format!("{}::{}", guard.title, guard.artist))
    }
}

#[cfg(target_os = "windows")]
fn selected_source_lock() -> &'static RwLock<Option<String>> {
    SELECTED_SOURCE_ID.get_or_init(|| RwLock::new(None))
}

#[cfg(target_os = "windows")]
fn thumbnail_cache_lock() -> &'static RwLock<Option<(String, Option<String>)>> {
    THUMBNAIL_CACHE.get_or_init(|| RwLock::new(None))
}

#[cfg(target_os = "windows")]
fn friendly_source_name(app_id: &str) -> String {
    let lower = app_id.to_ascii_lowercase();
    if lower.contains("spotify") {
        return "Spotify".to_string();
    }
    if lower.contains("chrome") {
        return "Google Chrome".to_string();
    }
    if lower.contains("msedge") || lower.contains("microsoftedge") {
        return "Microsoft Edge".to_string();
    }
    if lower.contains("firefox") {
        return "Firefox".to_string();
    }
    if lower.contains("brave") {
        return "Brave".to_string();
    }
    if lower.contains("opera") {
        return "Opera".to_string();
    }
    if lower.contains("arc") {
        return "Arc".to_string();
    }
    if lower.contains("vivaldi") {
        return "Vivaldi".to_string();
    }
    if lower.contains("vlc") {
        return "VLC".to_string();
    }
    if lower.contains("applemusic") || lower.contains("apple.music") || lower.contains("itunes") {
        return "Apple Music".to_string();
    }
    if lower.contains("youtubemusic") || lower.contains("youtube") {
        return "YouTube Music".to_string();
    }
    if lower.contains("foobar") {
        return "foobar2000".to_string();
    }
    if lower.contains("musicbee") {
        return "MusicBee".to_string();
    }
    if lower.contains("potplayer") {
        return "PotPlayer".to_string();
    }
    if lower.contains("mpv") {
        return "mpv".to_string();
    }
    if lower.contains("zunemusic") || lower.contains("wmplayer") {
        return "Media Player".to_string();
    }
    if lower.contains("tidal") {
        return "TIDAL".to_string();
    }
    if lower.contains("qqmusic") {
        return "QQ Music".to_string();
    }
    if lower.contains("cloudmusic") {
        return "NetEase Cloud Music".to_string();
    }
    if lower.contains("kkbox") {
        return "KKBOX".to_string();
    }
    if lower.contains("discord") {
        return "Discord".to_string();
    }

    let trimmed = app_id
        .rsplit(['\\', '/', '!'])
        .next()
        .unwrap_or(app_id)
        .trim();
    let without_exe = trimmed
        .strip_suffix(".exe")
        .or_else(|| trimmed.strip_suffix(".EXE"))
        .unwrap_or(trimmed);

    // Strip UWP package publisher suffix like "AppName_8wekyb3d8bbwe"
    let base = without_exe.split('_').next().unwrap_or(without_exe);
    let last_dot = base.rsplit('.').next().unwrap_or(base).trim();
    if last_dot.is_empty() {
        if app_id.is_empty() {
            "Unknown".to_string()
        } else {
            app_id.to_string()
        }
    } else {
        let mut chars = last_dot.chars();
        match chars.next() {
            Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
            None => "Unknown".to_string(),
        }
    }
}

#[cfg(target_os = "windows")]
fn detect_image_mime(content_type: &str, bytes: &[u8]) -> &'static str {
    let lower = content_type.to_ascii_lowercase();
    if lower.contains("jpeg") || lower.contains("jpg") {
        return "image/jpeg";
    }
    if lower.contains("webp") {
        return "image/webp";
    }
    if lower.contains("png") {
        return "image/png";
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return "image/jpeg";
    }
    if bytes.len() >= 8
        && bytes[0] == 0x89
        && bytes[1] == 0x50
        && bytes[2] == 0x4E
        && bytes[3] == 0x47
    {
        return "image/png";
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    "image/png"
}

#[cfg(target_os = "windows")]
fn read_thumbnail_base64(thumb_ref: &IRandomAccessStreamReference) -> Option<String> {
    let stream = thumb_ref.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()? as usize;
    if size == 0 || size > MAX_THUMBNAIL_BYTES {
        return None;
    }

    let content_type = stream
        .ContentType()
        .map(|s| s.to_string())
        .unwrap_or_default();

    let reader = DataReader::CreateDataReader(&stream).ok()?;
    let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()? as usize;
    if loaded == 0 {
        return None;
    }

    let mut bytes = vec![0u8; loaded];
    reader.ReadBytes(&mut bytes).ok()?;

    let mime = detect_image_mime(&content_type, &bytes);
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

/// Safe WinRT session enumeration using `Foundation_Collections` (`IVectorView`).
/// Propagates WinRT/COM errors from `GetSessions()` / `Size()` so the watcher can reconnect.
#[cfg(target_os = "windows")]
fn get_all_sessions(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
) -> windows::core::Result<Vec<GlobalSystemMediaTransportControlsSession>> {
    let view = manager.GetSessions()?;
    let count = view.Size()?;
    let mut sessions = Vec::with_capacity(count as usize);
    for idx in 0..count {
        if let Ok(sess) = view.GetAt(idx) {
            sessions.push(sess);
        }
    }
    Ok(sessions)
}

#[cfg(target_os = "windows")]
fn resolve_target_session(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
) -> windows::core::Result<
    Option<(
        GlobalSystemMediaTransportControlsSession,
        Vec<GlobalSystemMediaTransportControlsSession>,
    )>,
> {
    let all_sessions = get_all_sessions(manager)?;
    if all_sessions.is_empty() {
        return Ok(None);
    }

    let preferred = selected_source_lock()
        .read()
        .ok()
        .and_then(|guard| guard.clone());

    if let Some(ref target_id) = preferred {
        if let Some(found) = all_sessions.iter().find(|s| {
            s.SourceAppUserModelId()
                .map(|id| id.to_string() == *target_id)
                .unwrap_or(false)
        }) {
            return Ok(Some((found.clone(), all_sessions)));
        }
    }

    if let Ok(current) = manager.GetCurrentSession() {
        return Ok(Some((current, all_sessions)));
    }

    // Fallback: prefer any currently playing session, otherwise the first available session.
    if let Some(playing) = all_sessions.iter().find(|s| {
        s.GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            .unwrap_or(false)
    }) {
        return Ok(Some((playing.clone(), all_sessions)));
    }

    Ok(all_sessions
        .first()
        .cloned()
        .map(|first| (first, all_sessions)))
}

#[cfg(target_os = "windows")]
struct SubscribedSession {
    app_id: String,
    session: GlobalSystemMediaTransportControlsSession,
    media_token: Option<EventRegistrationToken>,
    playback_token: Option<EventRegistrationToken>,
    timeline_token: Option<EventRegistrationToken>,
}

#[cfg(target_os = "windows")]
impl SubscribedSession {
    fn unsubscribe(self) {
        if let Some(tok) = self.media_token {
            let _ = self.session.RemoveMediaPropertiesChanged(tok);
        }
        if let Some(tok) = self.playback_token {
            let _ = self.session.RemovePlaybackInfoChanged(tok);
        }
        if let Some(tok) = self.timeline_token {
            let _ = self.session.RemoveTimelinePropertiesChanged(tok);
        }
    }

    fn subscribe(app_id: String, session: GlobalSystemMediaTransportControlsSession) -> Self {
        let media_token = session
            .MediaPropertiesChanged(&TypedEventHandler::new(|_, _| {
                notify_smtc_wakeup();
                Ok(())
            }))
            .ok();
        let playback_token = session
            .PlaybackInfoChanged(&TypedEventHandler::new(|_, _| {
                notify_smtc_wakeup();
                Ok(())
            }))
            .ok();
        let timeline_token = session
            .TimelinePropertiesChanged(&TypedEventHandler::new(|_, _| {
                notify_smtc_wakeup();
                Ok(())
            }))
            .ok();
        Self {
            app_id,
            session,
            media_token,
            playback_token,
            timeline_token,
        }
    }
}

#[cfg(target_os = "windows")]
fn subscribe_manager_events(manager: &GlobalSystemMediaTransportControlsSessionManager) {
    let _ = manager.SessionsChanged(&TypedEventHandler::new(|_, _| {
        notify_smtc_wakeup();
        Ok(())
    }));
    let _ = manager.CurrentSessionChanged(&TypedEventHandler::new(|_, _| {
        notify_smtc_wakeup();
        Ok(())
    }));
}

/// Fetches media state using an existing WinRT `SessionManager`.
/// Extrapolates real-time playback position using `LastUpdatedTime` + `PlaybackRate`
/// so browser audio progress bars stay accurate even when Chromium/Firefox do not
/// emit per-second timeline ticks.
#[cfg(target_os = "windows")]
fn fetch_media_state_with_manager(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
    prev_thumb_key: Option<&str>,
) -> windows::core::Result<(
    MediaState,
    String,
    bool,
    Option<GlobalSystemMediaTransportControlsSession>,
)> {
    let Some((active_session, all_sessions)) = resolve_target_session(manager)? else {
        return Ok((
            MediaState::default(),
            String::new(),
            prev_thumb_key.is_some_and(|k| !k.is_empty()),
            None,
        ));
    };

    let active_app_id = active_session
        .SourceAppUserModelId()
        .map(|s| s.to_string())
        .unwrap_or_default();

    let mut available_sources: Vec<MediaSourceInfo> = Vec::with_capacity(all_sessions.len());
    for sess in &all_sessions {
        let id = sess
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();
        if id.is_empty() || available_sources.iter().any(|s| s.id == id) {
            continue;
        }
        let is_active = id == active_app_id;
        available_sources.push(MediaSourceInfo {
            name: friendly_source_name(&id),
            id,
            is_active,
        });
    }

    if !active_app_id.is_empty() && !available_sources.iter().any(|s| s.id == active_app_id) {
        available_sources.insert(
            0,
            MediaSourceInfo {
                name: friendly_source_name(&active_app_id),
                id: active_app_id.clone(),
                is_active: true,
            },
        );
    }

    let (title, artist, album, thumb_ref) = match active_session
        .TryGetMediaPropertiesAsync()
        .and_then(|op| op.get())
    {
        Ok(props) => (
            props.Title().map(|s| s.to_string()).unwrap_or_default(),
            props.Artist().map(|s| s.to_string()).unwrap_or_default(),
            props
                .AlbumTitle()
                .map(|s| s.to_string())
                .unwrap_or_default(),
            props.Thumbnail().ok(),
        ),
        Err(_) => (String::new(), String::new(), String::new(), None),
    };

    let (is_playing, playback_rate, controls_allow_seek) = match active_session.GetPlaybackInfo() {
        Ok(info) => {
            let playing = info
                .PlaybackStatus()
                .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                .unwrap_or(false);
            let rate = sanitize_playback_rate(
                info.PlaybackRate()
                    .ok()
                    .and_then(|r| r.Value().ok()),
            );
            let seekable = info
                .Controls()
                .and_then(|c| c.IsPlaybackPositionEnabled())
                .unwrap_or(true);
            (playing, rate, seekable)
        }
        Err(_) => (false, 1.0, true),
    };

    let cache_key = format!("{active_app_id}|{title}|{artist}|{album}");

    let (raw_rel_pos, duration_secs, last_updated_ticks, has_seek_range) =
        match active_session.GetTimelineProperties() {
            Ok(timeline) => {
                let start = timeline
                    .StartTime()
                    .map(|t| t.Duration as f64 / TICKS_PER_SEC)
                    .unwrap_or(0.0);
                let end = timeline
                    .EndTime()
                    .map(|t| t.Duration as f64 / TICKS_PER_SEC)
                    .unwrap_or(0.0);
                let pos = timeline
                    .Position()
                    .map(|t| t.Duration as f64 / TICKS_PER_SEC)
                    .unwrap_or(0.0);
                let min_seek = timeline
                    .MinSeekTime()
                    .map(|t| t.Duration as f64 / TICKS_PER_SEC)
                    .unwrap_or(start);
                let max_seek = timeline
                    .MaxSeekTime()
                    .map(|t| t.Duration as f64 / TICKS_PER_SEC)
                    .unwrap_or(end);
                let last_updated = timeline
                    .LastUpdatedTime()
                    .map(|dt| dt.UniversalTime)
                    .unwrap_or(0);
                let dur = (end - start).max(0.0);
                let rel_pos = (pos - start).max(0.0);
                let clamped_pos = if dur > 0.0 { rel_pos.min(dur) } else { rel_pos };
                let seek_range = dur > 0.0 && (max_seek - min_seek).max(dur) > 0.5;
                (clamped_pos, dur, last_updated, seek_range)
            }
            Err(_) => (0.0, 0.0, 0, false),
        };

    let now_ticks = now_winrt_universal_ticks();
    let now_instant = Instant::now();
    let position_secs = if let Ok(mut anchor) = timeline_anchor_lock().lock() {
        compute_live_position(
            &cache_key,
            raw_rel_pos,
            duration_secs,
            last_updated_ticks,
            now_ticks,
            is_playing,
            playback_rate,
            now_instant,
            &mut anchor,
        )
    } else {
        raw_rel_pos
    };
    let can_seek = controls_allow_seek && has_seek_range && duration_secs > 0.0;
    let timeline_updated_at_ms = now_unix_ms();

    let thumb_reused = prev_thumb_key == Some(cache_key.as_str());

    let (thumbnail_base64, thumb_changed) = if thumb_reused {
        (None, false)
    } else {
        let cached_thumb = thumbnail_cache_lock().read().ok().and_then(|guard| {
            guard
                .as_ref()
                .and_then(|(k, v)| if k == &cache_key { Some(v.clone()) } else { None })
        });

        let resolved = match cached_thumb {
            Some(cached) => cached,
            None => {
                let fresh = thumb_ref.as_ref().and_then(read_thumbnail_base64);
                if let Ok(mut guard) = thumbnail_cache_lock().write() {
                    *guard = Some((cache_key.clone(), fresh.clone()));
                }
                fresh
            }
        };
        (resolved, true)
    };

    Ok((
        MediaState {
            title,
            artist,
            album,
            source_name: friendly_source_name(&active_app_id),
            source_app_id: active_app_id,
            is_playing,
            position_secs,
            duration_secs,
            playback_rate,
            can_seek,
            timeline_updated_at_ms,
            thumbnail_base64,
            thumbnail_unchanged: false,
            available_sources,
        },
        cache_key,
        thumb_changed,
        Some(active_session),
    ))
}

#[cfg(target_os = "windows")]
fn fetch_media_state_blocking() -> MediaState {
    let Ok(_com) = ComGuard::init() else {
        return MediaState::default();
    };

    let manager = match GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .and_then(|op| op.get())
    {
        Ok(m) => m,
        Err(_) => return MediaState::default(),
    };

    fetch_media_state_with_manager(&manager, None)
        .map(|(st, _, _, _)| st)
        .unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn has_metadata_change(prev: &MediaState, next: &MediaState, thumb_changed: bool) -> bool {
    if thumb_changed
        || prev.title != next.title
        || prev.artist != next.artist
        || prev.album != next.album
        || prev.source_app_id != next.source_app_id
        || prev.source_name != next.source_name
        || prev.is_playing != next.is_playing
        || prev.can_seek != next.can_seek
        || (prev.playback_rate - next.playback_rate).abs() > 0.01
        || (prev.duration_secs - next.duration_secs).abs() > 0.25
    {
        return true;
    }

    if prev.available_sources.len() != next.available_sources.len() {
        return true;
    }

    prev.available_sources
        .iter()
        .zip(next.available_sources.iter())
        .any(|(a, b)| a.id != b.id || a.name != b.name || a.is_active != b.is_active)
}

#[cfg(target_os = "windows")]
fn has_timeline_change(prev: &MediaState, next: &MediaState) -> bool {
    if (prev.playback_rate - next.playback_rate).abs() > 0.01
        || prev.can_seek != next.can_seek
        || prev.is_playing != next.is_playing
    {
        return true;
    }

    // Extrapolate expected position from `prev` so smooth playback does not fire
    // redundant timeline IPC events on every safety heartbeat.
    let expected_pos = if prev.is_playing
        && prev.timeline_updated_at_ms > 0
        && next.timeline_updated_at_ms >= prev.timeline_updated_at_ms
    {
        let elapsed_secs =
            ((next.timeline_updated_at_ms - prev.timeline_updated_at_ms) as f64) / 1000.0;
        let rate = if prev.playback_rate > 0.0 {
            prev.playback_rate
        } else {
            1.0
        };
        let advanced = prev.position_secs + elapsed_secs * rate;
        if prev.duration_secs > 0.0 {
            advanced.clamp(0.0, prev.duration_secs)
        } else {
            advanced.max(0.0)
        }
    } else {
        prev.position_secs
    };

    let drift_threshold = if prev.is_playing { 1.2 } else { 0.4 };
    (expected_pos - next.position_secs).abs() >= drift_threshold
}

#[cfg(target_os = "windows")]
fn emit_media_state(app: &tauri::AppHandle, state: &MediaState) {
    let _ = app.emit_to("capsule", EVENT_MEDIA_STATE_CHANGED, state);
}

#[cfg(target_os = "windows")]
fn emit_timeline_update(app: &tauri::AppHandle, state: &MediaState) {
    let update = MediaTimelineUpdate {
        is_playing: state.is_playing,
        position_secs: state.position_secs,
        duration_secs: state.duration_secs,
        playback_rate: state.playback_rate,
        can_seek: state.can_seek,
        timeline_updated_at_ms: state.timeline_updated_at_ms,
    };
    let _ = app.emit_to("capsule", EVENT_MEDIA_TIMELINE_CHANGED, &update);
}

#[cfg(target_os = "windows")]
pub fn start_smtc_watcher(app: tauri::AppHandle) {
    if WATCHER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }

    let _ = std::thread::Builder::new()
        .name("smtc-watcher".to_string())
        .spawn(move || {
            let _com = ComGuard::init();

            let mut manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                .and_then(|op| op.get())
                .ok();
            if let Some(m) = manager.as_ref() {
                subscribe_manager_events(m);
            }

            let mut subscribed: Option<SubscribedSession> = None;

            let (mut last_state, mut last_thumb_key) = match manager.as_ref() {
                Some(m) => match fetch_media_state_with_manager(m, None) {
                    Ok((st, key, _, active_sess)) => {
                        if let Some(sess) = active_sess {
                            subscribed =
                                Some(SubscribedSession::subscribe(st.source_app_id.clone(), sess));
                        }
                        (st, key)
                    }
                    Err(_) => {
                        manager = None;
                        (MediaState::default(), String::new())
                    }
                },
                None => (MediaState::default(), String::new()),
            };

            if let Ok(mut guard) = state_lock().write() {
                *guard = last_state.clone();
            }
            STATE_INITIALIZED.store(true, Ordering::Release);
            emit_media_state(&app, &last_state);

            if !last_state.source_app_id.trim().is_empty()
                && !last_state.source_name.trim().is_empty()
            {
                let settings = crate::settings_store::get_current_settings(&app);
                let _ = crate::eq_apo::apply_eq_for_app_sync(&last_state.source_name, &settings);
            }

            let mut last_wake_seq = 0u64;

            loop {
                // Event-driven WinRT handlers wake this loop in <1ms on any track/playback/timeline change.
                // Relaxed safety timeouts only serve as drift-calibration & COM-recovery heartbeats.
                let sleep_ms = if last_state.is_playing {
                    4000
                } else if !last_state.source_app_id.is_empty() {
                    5000
                } else {
                    6000
                };

                {
                    let (lock, cvar) = smtc_wake_signal();
                    if let Ok(guard) = lock.lock() {
                        if *guard == last_wake_seq {
                            let (guard, _) = cvar
                                .wait_timeout(guard, Duration::from_millis(sleep_ms))
                                .unwrap_or_else(|e| e.into_inner());
                            last_wake_seq = *guard;
                        } else {
                            last_wake_seq = *guard;
                        }
                    } else {
                        std::thread::sleep(Duration::from_millis(sleep_ms));
                    }
                }

                if manager.is_none() {
                    manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                        .and_then(|op| op.get())
                        .ok();
                    if let Some(m) = manager.as_ref() {
                        subscribe_manager_events(m);
                    }
                }

                let (mut next_state, next_thumb_key, thumb_changed, active_sess) =
                    match manager.as_ref() {
                        Some(m) => match fetch_media_state_with_manager(m, Some(&last_thumb_key)) {
                            Ok(res) => res,
                            Err(_) => {
                                // Reset SessionManager on COM/RPC errors so subsequent ticks reconnect
                                if let Some(prev_sub) = subscribed.take() {
                                    prev_sub.unsubscribe();
                                }
                                manager = None;
                                (
                                    MediaState::default(),
                                    String::new(),
                                    !last_thumb_key.is_empty(),
                                    None,
                                )
                            }
                        },
                        None => (
                            MediaState::default(),
                            String::new(),
                            !last_thumb_key.is_empty(),
                            None,
                        ),
                    };

                // Re-subscribe WinRT session events whenever active session changes
                match (&subscribed, active_sess) {
                    (Some(cur), Some(new_sess)) if cur.app_id != next_state.source_app_id => {
                        if let Some(prev_sub) = subscribed.take() {
                            prev_sub.unsubscribe();
                        }
                        subscribed = Some(SubscribedSession::subscribe(
                            next_state.source_app_id.clone(),
                            new_sess,
                        ));
                    }
                    (None, Some(new_sess)) => {
                        subscribed = Some(SubscribedSession::subscribe(
                            next_state.source_app_id.clone(),
                            new_sess,
                        ));
                    }
                    (Some(_), None) => {
                        if let Some(prev_sub) = subscribed.take() {
                            prev_sub.unsubscribe();
                        }
                    }
                    _ => {}
                }

                let meta_changed = has_metadata_change(&last_state, &next_state, thumb_changed);
                let timeline_changed =
                    !meta_changed && has_timeline_change(&last_state, &next_state);

                if meta_changed {
                    // Carry over existing thumbnail without re-reading/re-cloning when track key matched
                    let thumb_reused = !thumb_changed && next_thumb_key == last_thumb_key;
                    if thumb_reused {
                        next_state.thumbnail_base64 = last_state.thumbnail_base64.take();
                    }

                    let should_pop = should_pop_on_media_transition(&last_state, &next_state);

                    let source_changed = (last_state.source_name != next_state.source_name
                        || last_state.source_app_id != next_state.source_app_id)
                        && !next_state.source_app_id.trim().is_empty()
                        && !next_state.source_name.trim().is_empty();

                    if let Ok(mut guard) = state_lock().write() {
                        if thumb_reused && guard.thumbnail_base64.is_some() {
                            let existing_thumb = guard.thumbnail_base64.take();
                            let saved_next_thumb = next_state.thumbnail_base64.take();
                            *guard = next_state.clone();
                            guard.thumbnail_base64 = existing_thumb;
                            next_state.thumbnail_base64 = saved_next_thumb;
                        } else {
                            *guard = next_state.clone();
                        }
                    }

                    if thumb_reused {
                        // Omit multi-MB Base64 cover art on same-track play/pause IPC updates;
                        // frontend preserves its current thumbnail when `thumbnailUnchanged` is true.
                        let saved_thumb = next_state.thumbnail_base64.take();
                        next_state.thumbnail_unchanged = true;
                        emit_media_state(&app, &next_state);
                        next_state.thumbnail_unchanged = false;
                        next_state.thumbnail_base64 = saved_thumb;
                    } else {
                        emit_media_state(&app, &next_state);
                    }

                    if should_pop {
                        crate::window_mgr::trigger_track_change_pop_internal(&app);
                    }

                    if source_changed {
                        let settings = crate::settings_store::get_current_settings(&app);
                        let _ = crate::eq_apo::apply_eq_for_app_sync(
                            &next_state.source_name,
                            &settings,
                        );
                    }

                    last_state = next_state;
                    last_thumb_key = next_thumb_key;
                } else if timeline_changed {
                    if let Ok(mut guard) = state_lock().write() {
                        guard.position_secs = next_state.position_secs;
                        guard.duration_secs = next_state.duration_secs;
                        guard.is_playing = next_state.is_playing;
                        guard.playback_rate = next_state.playback_rate;
                        guard.can_seek = next_state.can_seek;
                        guard.timeline_updated_at_ms = next_state.timeline_updated_at_ms;
                    }
                    emit_timeline_update(&app, &next_state);
                    last_state.position_secs = next_state.position_secs;
                    last_state.playback_rate = next_state.playback_rate;
                    last_state.can_seek = next_state.can_seek;
                    last_state.timeline_updated_at_ms = next_state.timeline_updated_at_ms;
                }
            }
        });
}

#[cfg(not(target_os = "windows"))]
pub fn start_smtc_watcher(_app: tauri::AppHandle) {}

#[cfg(target_os = "windows")]
fn with_active_session<F>(action: F) -> Result<(), String>
where
    F: FnOnce(&GlobalSystemMediaTransportControlsSession) -> Result<(), String>,
{
    let _com = ComGuard::init()?;

    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .and_then(|op| op.get())
        .map_err(|e| format!("SMTC manager unavailable: {e}"))?;

    let (session, _) = resolve_target_session(&manager)
        .map_err(|e| format!("SMTC session query failed: {e}"))?
        .ok_or_else(|| "No active media session".to_string())?;

    action(&session)
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn get_media_state() -> Result<MediaState, String> {
    if STATE_INITIALIZED.load(Ordering::Acquire) {
        if let Ok(guard) = state_lock().read() {
            return Ok(extrapolate_cached_media_state(guard.clone()));
        }
    }

    let state = tauri::async_runtime::spawn_blocking(fetch_media_state_blocking)
        .await
        .map_err(|e| format!("SMTC task join error: {e}"))?;

    if let Ok(mut guard) = state_lock().write() {
        *guard = state.clone();
    }
    STATE_INITIALIZED.store(true, Ordering::Release);

    Ok(state)
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn get_media_state() -> Result<MediaState, String> {
    Ok(extrapolate_cached_media_state(MediaState::default()))
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn media_play_pause() -> Result<(), String> {
    let res = tauri::async_runtime::spawn_blocking(|| {
        with_active_session(|session| {
            session
                .TryTogglePlayPauseAsync()
                .and_then(|op| op.get())
                .map(|_| ())
                .map_err(|e| format!("Play/pause failed: {e}"))
        })
    })
    .await
    .map_err(|e| format!("SMTC task join error: {e}"))?;
    notify_smtc_wakeup();
    res
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn media_play_pause() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn media_next() -> Result<(), String> {
    let res = tauri::async_runtime::spawn_blocking(|| {
        with_active_session(|session| {
            session
                .TrySkipNextAsync()
                .and_then(|op| op.get())
                .map(|_| ())
                .map_err(|e| format!("Skip next failed: {e}"))
        })
    })
    .await
    .map_err(|e| format!("SMTC task join error: {e}"))?;
    notify_smtc_wakeup();
    res
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn media_next() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn media_previous() -> Result<(), String> {
    let res = tauri::async_runtime::spawn_blocking(|| {
        with_active_session(|session| {
            session
                .TrySkipPreviousAsync()
                .and_then(|op| op.get())
                .map(|_| ())
                .map_err(|e| format!("Skip previous failed: {e}"))
        })
    })
    .await
    .map_err(|e| format!("SMTC task join error: {e}"))?;
    notify_smtc_wakeup();
    res
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn media_previous() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn media_seek(position_secs: f64) -> Result<(), String> {
    if !position_secs.is_finite() {
        return Err("Invalid seek position".to_string());
    }
    let clamped_req = position_secs.max(0.0);

    // Pin local anchor immediately so browser seek acknowledgement never snaps UI backward
    if let Ok(mut anchor) = timeline_anchor_lock().lock() {
        let now = Instant::now();
        anchor.anchor_pos = clamped_req;
        anchor.anchor_instant = now;
        anchor.pending_seek_until = Some(now + Duration::from_millis(1200));
    }

    let res = tauri::async_runtime::spawn_blocking(move || {
        with_active_session(|session| {
            let (start_ticks, end_ticks) = match session.GetTimelineProperties() {
                Ok(tl) => (
                    tl.StartTime().map(|t| t.Duration).unwrap_or(0),
                    tl.EndTime().map(|t| t.Duration).unwrap_or(0),
                ),
                Err(_) => (0, 0),
            };
            let offset_ticks = (clamped_req * TICKS_PER_SEC).round() as i64;
            let mut target_ticks = start_ticks.saturating_add(offset_ticks);
            if end_ticks > start_ticks {
                target_ticks = target_ticks.clamp(start_ticks, end_ticks);
            }
            session
                .TryChangePlaybackPositionAsync(target_ticks)
                .and_then(|op| op.get())
                .map(|_| ())
                .map_err(|e| format!("Seek failed: {e}"))
        })
    })
    .await
    .map_err(|e| format!("SMTC task join error: {e}"))?;
    notify_smtc_wakeup();
    res
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn media_seek(_position_secs: f64) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn media_select_source(app: tauri::AppHandle, source_id: String) -> Result<(), String> {
    if let Ok(mut guard) = selected_source_lock().write() {
        if source_id.trim().is_empty() {
            *guard = None;
        } else {
            *guard = Some(source_id);
        }
    }
    if let Ok(mut cache) = thumbnail_cache_lock().write() {
        *cache = None;
    }

    let state = tauri::async_runtime::spawn_blocking(fetch_media_state_blocking)
        .await
        .map_err(|e| format!("SMTC task join error: {e}"))?;

    if let Ok(mut guard) = state_lock().write() {
        *guard = state.clone();
    }
    emit_media_state(&app, &state);
    notify_smtc_wakeup();

    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn media_select_source(_app: tauri::AppHandle, _source_id: String) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn media(title: &str, artist: &str, source_app_id: &str, is_playing: bool) -> MediaState {
        MediaState {
            title: title.to_string(),
            artist: artist.to_string(),
            source_app_id: source_app_id.to_string(),
            is_playing,
            ..Default::default()
        }
    }

    #[test]
    fn extrapolates_browser_static_snapshot_using_last_updated_time_and_rate() {
        let mut anchor = TimelineAnchor::default();
        let t0 = Instant::now();
        let last_updated = WIN_TO_UNIX_EPOCH_TICKS + 1_000_000 * 10_000_000;
        // Browser reported Position=10s at t=last_updated, now is 20s later at 1.5x speed -> 40s
        let now_ticks = last_updated + 20 * 10_000_000;
        let pos = compute_live_position(
            "chrome|Video|Channel|",
            10.0,
            240.0,
            last_updated,
            now_ticks,
            true,
            1.5,
            t0,
            &mut anchor,
        );
        assert!((pos - 40.0).abs() < 0.01);

        // When paused without updating raw Position, freeze at extrapolated position instead of snapping back to 10s
        let paused_pos = compute_live_position(
            "chrome|Video|Channel|",
            10.0,
            240.0,
            last_updated,
            now_ticks + 5 * 10_000_000,
            false,
            1.5,
            t0,
            &mut anchor,
        );
        assert!((paused_pos - 40.0).abs() < 0.01);
    }

    #[test]
    fn extrapolates_clamped_to_duration_and_handles_missing_timestamp_via_monotonic_anchor() {
        let mut anchor = TimelineAnchor::default();
        let t0 = Instant::now();
        let p0 = compute_live_position(
            "edge|Song|Artist|",
            0.0,
            180.0,
            0,
            WIN_TO_UNIX_EPOCH_TICKS,
            true,
            1.0,
            t0,
            &mut anchor,
        );
        assert_eq!(p0, 0.0);

        let p1 = compute_live_position(
            "edge|Song|Artist|",
            0.0,
            180.0,
            0,
            WIN_TO_UNIX_EPOCH_TICKS,
            true,
            1.0,
            t0 + std::time::Duration::from_secs(12),
            &mut anchor,
        );
        assert!((p1 - 12.0).abs() < 0.01);

        // Clamps to duration
        let p2 = compute_live_position(
            "edge|Song|Artist|",
            0.0,
            180.0,
            0,
            WIN_TO_UNIX_EPOCH_TICKS,
            true,
            1.0,
            t0 + std::time::Duration::from_secs(999),
            &mut anchor,
        );
        assert_eq!(p2, 180.0);
    }

    #[test]
    fn start_or_resume_pops_when_identity_present() {
        let prev = media("Song A", "Artist A", "Spotify.exe", false);
        let next = media("Song A", "Artist A", "Spotify.exe", true);
        assert!(should_pop_on_media_transition(&prev, &next));

        let prev_empty_meta = media("", "", "", false);
        let next_source_only = media("", "", "Spotify.exe", true);
        assert!(should_pop_on_media_transition(&prev_empty_meta, &next_source_only));
    }

    #[test]
    fn pause_pops_when_track_identity_present() {
        let prev = media("Song A", "Artist A", "Spotify.exe", true);
        let next = media("Song A", "Artist A", "Spotify.exe", false);
        assert!(should_pop_on_media_transition(&prev, &next));
    }

    #[test]
    fn track_change_pops_when_playing_or_paused() {
        let prev = media("Song A", "Artist A", "Spotify.exe", true);
        let next = media("Song B", "Artist A", "Spotify.exe", true);
        assert!(should_pop_on_media_transition(&prev, &next));

        let prev_paused = media("Song A", "Artist A", "Spotify.exe", false);
        let next_paused = media("Song B", "Artist A", "Spotify.exe", false);
        assert!(should_pop_on_media_transition(&prev_paused, &next_paused));
    }

    #[test]
    fn idle_or_unchanged_state_does_not_pop() {
        let prev = media("Song A", "Artist A", "Spotify.exe", true);
        let next = media("Song A", "Artist A", "Spotify.exe", true);
        assert!(!should_pop_on_media_transition(&prev, &next));

        let idle_prev = media("", "", "", false);
        let idle_next = media("", "", "", false);
        assert!(!should_pop_on_media_transition(&idle_prev, &idle_next));
    }

    #[test]
    fn empty_identity_does_not_pop() {
        let prev = media("", "", "", false);
        let next = media("   ", "  ", "   ", true);
        assert!(!should_pop_on_media_transition(&prev, &next));

        let playing_prev = media("Song A", "Artist A", "Spotify.exe", true);
        let cleared_next = media("", "", "", false);
        assert!(!should_pop_on_media_transition(&playing_prev, &cleared_next));
    }
}
