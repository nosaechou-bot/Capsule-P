import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  BUILTIN_EQ_PRESETS,
  IPC_EVENTS,
  type AudioDeviceItem,
  type AudioSessionItem,
  type EqPreset,
  type MediaState,
  type MediaTimelineUpdate,
  type MixerPreset,
  type SleepTimerStatus,
  type SpectrumFrame,
  type VisibilityMode,
} from "../types/ipc";
import {
  INITIAL_SLEEP_TIMER_STATE,
  createSleepTimerStateForPreset,
  decodeCompactSpectrumFrameInto,
  getNextEqPreset,
  mergeEqPresets,
  reconcileSleepTimerStatus,
  sanitizePlaybackRate,
  type MediaTimelineAnchor,
  type SleepTimerPresetKey,
  type SleepTimerUiState,
} from "../utils/capsuleLogic";
import { createVolumeIpcScheduler } from "../utils/volumeThrottle";

export const EMPTY_MEDIA: MediaState = {
  title: "",
  artist: "",
  album: "",
  sourceAppId: "",
  sourceName: "",
  isPlaying: false,
  positionSecs: 0,
  durationSecs: 0,
  playbackRate: 1.0,
  canSeek: true,
  timelineUpdatedAtMs: 0,
  thumbnailBase64: null,
  availableSources: [],
};

export const EMPTY_SPECTRUM: SpectrumFrame = {
  bars: Array(16).fill(0),
  wave: Array(48).fill(0),
  bassEnergy: 0,
};

export const EMPTY_TIMELINE_ANCHOR: MediaTimelineAnchor = {
  positionSecs: 0,
  durationSecs: 0,
  isPlaying: false,
  playbackRate: 1.0,
  canSeek: true,
  anchorNowMs: 0,
};

export type SpectrumListener = (frame: SpectrumFrame) => void;

export interface SpectrumStore {
  getSnapshot: () => SpectrumFrame;
  subscribe: (listener: SpectrumListener) => () => void;
}

export type TimelineListener = (anchor: MediaTimelineAnchor) => void;

export interface TimelineStore {
  getSnapshot: () => MediaTimelineAnchor;
  subscribe: (listener: TimelineListener) => () => void;
}

function buildTimelineAnchor(
  positionSecs: number,
  durationSecs: number,
  isPlaying: boolean,
  playbackRate?: number,
  canSeek?: boolean,
  timelineUpdatedAtMs?: number,
): MediaTimelineAnchor {
  const nowPerf = typeof performance !== "undefined" ? performance.now() : 0;
  let transitDelayMs = 0;
  if (
    typeof timelineUpdatedAtMs === "number" &&
    Number.isFinite(timelineUpdatedAtMs) &&
    timelineUpdatedAtMs > 0
  ) {
    const delta = Date.now() - timelineUpdatedAtMs;
    if (delta >= 0 && delta <= 1500) {
      transitDelayMs = delta;
    }
  }
  return {
    positionSecs: Number.isFinite(positionSecs) ? Math.max(0, positionSecs) : 0,
    durationSecs: Number.isFinite(durationSecs) ? Math.max(0, durationSecs) : 0,
    isPlaying: Boolean(isPlaying),
    playbackRate: sanitizePlaybackRate(playbackRate),
    canSeek: canSeek ?? true,
    anchorNowMs: nowPerf - transitDelayMs,
  };
}

function isSameMediaState(a: MediaState, b: MediaState): boolean {
  if (a === b) return true;
  if (
    a.title !== b.title ||
    a.artist !== b.artist ||
    a.album !== b.album ||
    a.sourceAppId !== b.sourceAppId ||
    a.sourceName !== b.sourceName ||
    a.isPlaying !== b.isPlaying ||
    Math.abs(a.durationSecs - b.durationSecs) > 0.05 ||
    (a.canSeek ?? true) !== (b.canSeek ?? true) ||
    Math.abs((a.playbackRate ?? 1) - (b.playbackRate ?? 1)) > 0.01 ||
    a.thumbnailBase64 !== b.thumbnailBase64 ||
    a.availableSources.length !== b.availableSources.length
  ) {
    return false;
  }
  for (let i = 0; i < a.availableSources.length; i++) {
    const sa = a.availableSources[i];
    const sb = b.availableSources[i];
    if (sa.id !== sb.id || sa.name !== sb.name || sa.isActive !== sb.isActive) {
      return false;
    }
  }
  return true;
}

function isSameAudioSessions(a: AudioSessionItem[], b: AudioSessionItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const sa = a[i];
    const sb = b[i];
    if (
      sa.id !== sb.id ||
      sa.pid !== sb.pid ||
      sa.name !== sb.name ||
      sa.muted !== sb.muted ||
      sa.isCommunication !== sb.isCommunication ||
      Math.abs(sa.volume - sb.volume) > 0.002
    ) {
      return false;
    }
  }
  return true;
}

function isSameSleepTimer(a: SleepTimerUiState, b: SleepTimerUiState): boolean {
  return (
    a.active === b.active &&
    a.presetKey === b.presetKey &&
    a.remainingSecs === b.remainingSecs &&
    a.afterCurrentTrack === b.afterCurrentTrack &&
    a.fadingOut === b.fadingOut
  );
}

interface UseCapsuleBackendOptions {
  initialVisibilityMode: VisibilityMode;
  onVisibilityChange?: (visible: boolean) => void;
}

export function useCapsuleBackend({
  initialVisibilityMode,
  onVisibilityChange,
}: UseCapsuleBackendOptions) {
  const [media, setMedia] = useState<MediaState>(EMPTY_MEDIA);
  const [audioSessions, setAudioSessions] = useState<AudioSessionItem[]>([]);
  const [masterVolume, setMasterVolumeState] = useState<number>(0.8);
  const [masterMuted, setMasterMuted] = useState<boolean>(false);
  const masterVolumeRef = useRef<number>(0.8);
  const masterMutedRef = useRef<boolean>(false);
  const [devices, setDevices] = useState<AudioDeviceItem[]>([]);
  const [mixerPresets, setMixerPresets] = useState<MixerPreset[]>([]);
  const [activeMixerPresetId, setActiveMixerPresetId] = useState<string>("");
  const [eqPresets, setEqPresets] = useState<EqPreset[]>(BUILTIN_EQ_PRESETS);
  const [sleepTimer, setSleepTimer] = useState<SleepTimerUiState>(
    INITIAL_SLEEP_TIMER_STATE,
  );
  const [capsuleVisible, setCapsuleVisible] = useState<boolean>(
    initialVisibilityMode !== "edge-autohide",
  );

  // Zero-rerender high-frequency spectrum store (24fps compact IPC frames bypass React state)
  const spectrumRef = useRef<SpectrumFrame>(EMPTY_SPECTRUM);
  const spectrumListenersRef = useRef<Set<SpectrumListener>>(new Set());
  const spectrumStore = useMemo<SpectrumStore>(
    () => ({
      getSnapshot: () => spectrumRef.current,
      subscribe: (listener: SpectrumListener) => {
        spectrumListenersRef.current.add(listener);
        return () => {
          spectrumListenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );

  // Zero-rerender monotonic timeline store (browser audio extrapolation bypasses CapsuleView re-renders)
  const timelineRef = useRef<MediaTimelineAnchor>(EMPTY_TIMELINE_ANCHOR);
  const timelineListenersRef = useRef<Set<TimelineListener>>(new Set());
  const publishTimeline = useCallback((nextAnchor: MediaTimelineAnchor) => {
    timelineRef.current = nextAnchor;
    for (const listener of timelineListenersRef.current) {
      listener(nextAnchor);
    }
  }, []);
  const timelineStore = useMemo<TimelineStore>(
    () => ({
      getSnapshot: () => timelineRef.current,
      subscribe: (listener: TimelineListener) => {
        timelineListenersRef.current.add(listener);
        return () => {
          timelineListenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );

  // Track whether Rust backend sleep timer is live (false in browser preview)
  const [sleepBackendActive, setSleepBackendActive] = useState<boolean>(false);
  const sleepBackendActiveRef = useRef<boolean>(false);
  const updateSleepBackendActive = useCallback((active: boolean) => {
    sleepBackendActiveRef.current = active;
    setSleepBackendActive(active);
  }, []);
  const onVisibilityChangeRef = useRef(onVisibilityChange);
  onVisibilityChangeRef.current = onVisibilityChange;

  const audioSessionsRef = useRef<AudioSessionItem[]>([]);
  audioSessionsRef.current = audioSessions;

  const volumeSchedulerRef = useRef(
    createVolumeIpcScheduler({
      sendMaster: (volume) => invoke("set_master_volume", { volume }),
      sendSession: (sessionId, volume) =>
        invoke("set_session_volume", { sessionId, volume }),
    }),
  );

  // Single hydration & canonical event listener registration (race-safe cleanup)
  useEffect(() => {
    let alive = true;

    const pushSpectrumFrame = (frame: SpectrumFrame) => {
      spectrumRef.current = frame;
      if (typeof document !== "undefined" && document.hidden) return;
      for (const listener of spectrumListenersRef.current) {
        listener(frame);
      }
    };

    const hydrate = async () => {
      try {
        const [ms, sess, mv, mm, devs, mPresets, ePresets, vis, sleepSt] =
          await Promise.allSettled([
            invoke<MediaState>("get_media_state"),
            invoke<AudioSessionItem[]>("get_audio_sessions"),
            invoke<number>("get_master_volume"),
            invoke<boolean>("get_master_mute"),
            invoke<AudioDeviceItem[]>("get_audio_devices"),
            invoke<MixerPreset[]>("get_mixer_presets"),
            invoke<EqPreset[]>("get_eq_presets"),
            invoke<boolean>("get_capsule_visibility"),
            invoke<SleepTimerStatus>("get_sleep_timer_status"),
          ]);

        if (!alive) return;

        if (ms.status === "fulfilled" && ms.value) {
          publishTimeline(
            buildTimelineAnchor(
              ms.value.positionSecs,
              ms.value.durationSecs,
              ms.value.isPlaying,
              ms.value.playbackRate,
              ms.value.canSeek,
              ms.value.timelineUpdatedAtMs,
            ),
          );
          setMedia((prev) => (isSameMediaState(prev, ms.value) ? prev : ms.value));
        }
        if (sess.status === "fulfilled" && Array.isArray(sess.value)) {
          setAudioSessions((prev) =>
            isSameAudioSessions(prev, sess.value) ? prev : sess.value,
          );
        }
        if (mv.status === "fulfilled" && typeof mv.value === "number") {
          masterVolumeRef.current = mv.value;
          setMasterVolumeState(mv.value);
          if (mm.status !== "fulfilled") {
            const inferredMuted = mv.value <= 0.001;
            masterMutedRef.current = inferredMuted;
            setMasterMuted(inferredMuted);
          }
        }
        if (mm.status === "fulfilled" && typeof mm.value === "boolean") {
          masterMutedRef.current = mm.value;
          setMasterMuted(mm.value);
        }
        if (devs.status === "fulfilled" && Array.isArray(devs.value)) {
          setDevices(devs.value);
        }
        if (mPresets.status === "fulfilled" && Array.isArray(mPresets.value)) {
          setMixerPresets(mPresets.value);
        }
        if (ePresets.status === "fulfilled" && Array.isArray(ePresets.value)) {
          setEqPresets(mergeEqPresets(ePresets.value));
        }
        if (vis.status === "fulfilled" && typeof vis.value === "boolean") {
          setCapsuleVisible(vis.value);
        } else if (vis.status === "rejected") {
          setCapsuleVisible(true);
        }
        if (sleepSt.status === "fulfilled" && sleepSt.value) {
          updateSleepBackendActive(sleepSt.value.active);
          setSleepTimer((prev) => {
            const next = reconcileSleepTimerStatus(prev, sleepSt.value);
            return isSameSleepTimer(prev, next) ? prev : next;
          });
        }

        invoke("start_visualizer").catch(() => {});
      } catch {
        if (alive) setCapsuleVisible(true);
      }
    };

    hydrate();

    const unlisteners: (() => void)[] = [];
    const bind = <T,>(eventName: string, handler: (payload: T) => void) => {
      listen<T>(eventName, (ev) => {
        if (alive) handler(ev.payload);
      })
        .then((fn) => {
          if (!alive) {
            fn();
          } else {
            unlisteners.push(fn);
          }
        })
        .catch(() => {});
    };

    bind<MediaState>(IPC_EVENTS.MEDIA_STATE_CHANGED, (next) => {
      if (!next) return;
      publishTimeline(
        buildTimelineAnchor(
          next.positionSecs,
          next.durationSecs,
          next.isPlaying,
          next.playbackRate,
          next.canSeek,
          next.timelineUpdatedAtMs,
        ),
      );
      setMedia((prev) => {
        const resolved: MediaState = next.thumbnailUnchanged
          ? {
              ...next,
              thumbnailBase64: prev.thumbnailBase64,
              thumbnailUnchanged: false,
            }
          : next;
        return isSameMediaState(prev, resolved) ? prev : resolved;
      });
    });

    bind<MediaTimelineUpdate>(IPC_EVENTS.MEDIA_TIMELINE_CHANGED, (tick) => {
      if (!tick) return;
      publishTimeline(
        buildTimelineAnchor(
          tick.positionSecs,
          tick.durationSecs,
          tick.isPlaying,
          tick.playbackRate,
          tick.canSeek,
          tick.timelineUpdatedAtMs,
        ),
      );
      // Only trigger React state update if playback state, duration, seekability, or rate changed
      setMedia((prev) => {
        if (
          prev.isPlaying === tick.isPlaying &&
          Math.abs(prev.durationSecs - tick.durationSecs) < 0.05 &&
          (prev.canSeek ?? true) === (tick.canSeek ?? true) &&
          Math.abs((prev.playbackRate ?? 1) - (tick.playbackRate ?? 1)) < 0.01
        ) {
          return prev;
        }
        return {
          ...prev,
          isPlaying: tick.isPlaying,
          positionSecs: tick.positionSecs,
          durationSecs: tick.durationSecs,
          playbackRate: tick.playbackRate ?? prev.playbackRate ?? 1.0,
          canSeek: tick.canSeek ?? prev.canSeek ?? true,
          timelineUpdatedAtMs: tick.timelineUpdatedAtMs ?? prev.timelineUpdatedAtMs ?? 0,
        };
      });
    });

    const liveSpectrumFrame: SpectrumFrame = {
      bars: new Array<number>(16).fill(0),
      wave: EMPTY_SPECTRUM.wave,
      bassEnergy: 0,
    };
    const liveWaveScratch = new Array<number>(48).fill(0);

    bind<string>(IPC_EVENTS.SPECTRUM_COMPACT, (encoded) => {
      if (typeof encoded !== "string") return;
      if (decodeCompactSpectrumFrameInto(encoded, liveSpectrumFrame, liveWaveScratch)) {
        pushSpectrumFrame(liveSpectrumFrame);
      }
    });

    bind<AudioSessionItem[]>(IPC_EVENTS.AUDIO_SESSIONS_CHANGED, (sess) => {
      if (!Array.isArray(sess)) return;
      setAudioSessions((prev) => (isSameAudioSessions(prev, sess) ? prev : sess));
    });

    bind<SleepTimerStatus>(IPC_EVENTS.SLEEP_TIMER_STATUS, (status) => {
      if (!status) return;
      updateSleepBackendActive(status.active);
      setSleepTimer((prev) => {
        const next = reconcileSleepTimerStatus(prev, status);
        return isSameSleepTimer(prev, next) ? prev : next;
      });
    });

    bind<boolean>(IPC_EVENTS.CAPSULE_VISIBILITY_CHANGED, (vis) => {
      const nextVis = Boolean(vis);
      setCapsuleVisible((prev) => (prev === nextVis ? prev : nextVis));
      onVisibilityChangeRef.current?.(nextVis);
    });

    const handleVisibilityChange = () => {
      if (!alive || typeof document === "undefined" || document.hidden) return;
      const snapshot = spectrumRef.current;
      for (const listener of spectrumListenersRef.current) {
        listener(snapshot);
      }
      const tlSnapshot = timelineRef.current;
      for (const listener of timelineListenersRef.current) {
        listener(tlSnapshot);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      alive = false;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      volumeSchedulerRef.current.flushAndDispose();
      while (unlisteners.length > 0) {
        unlisteners.pop()?.();
      }
    };
  }, [publishTimeline, updateSleepBackendActive]);

  // Local 1s fallback countdown when running in non-Tauri browser preview
  useEffect(() => {
    if (
      !sleepTimer.active ||
      sleepTimer.afterCurrentTrack ||
      sleepBackendActive
    ) {
      return;
    }
    const id = window.setInterval(() => {
      if (sleepBackendActiveRef.current) return;
      setSleepTimer((prev) => {
        if (!prev.active || prev.afterCurrentTrack) return prev;
        if (prev.remainingSecs <= 1) {
          return INITIAL_SLEEP_TIMER_STATE;
        }
        return { ...prev, remainingSecs: prev.remainingSecs - 1 };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimer.active, sleepTimer.afterCurrentTrack, sleepBackendActive]);

  const setMasterVolume = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    const shouldUnmute = masterMutedRef.current && clamped > 0.001;
    masterVolumeRef.current = clamped;
    setMasterVolumeState(clamped);
    if (shouldUnmute) {
      masterMutedRef.current = false;
      setMasterMuted(false);
      invoke("set_master_mute", { muted: false }).catch(() => {});
    }
    volumeSchedulerRef.current.scheduleMaster(clamped);
  }, []);

  const toggleMasterMute = useCallback(() => {
    const nextMuted = !masterMutedRef.current;
    masterMutedRef.current = nextMuted;
    setMasterMuted(nextMuted);
    invoke("set_master_mute", { muted: nextMuted }).catch(() => {});
  }, []);

  const setSessionVolume = useCallback((sessionId: string, volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    const target = audioSessionsRef.current.find((s) => s.id === sessionId);
    const shouldUnmute = Boolean(target?.muted && clamped > 0.001);
    if (shouldUnmute) {
      audioSessionsRef.current = audioSessionsRef.current.map((s) =>
        s.id === sessionId ? { ...s, volume: clamped, muted: false } : s,
      );
      invoke("set_session_mute", { sessionId, muted: false }).catch(() => {});
    }
    setAudioSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId ? { ...s, volume: clamped, muted: clamped <= 0.001 } : s,
      ),
    );
    volumeSchedulerRef.current.scheduleSession(sessionId, clamped);
  }, []);

  const setSessionMute = useCallback((sessionId: string, muted: boolean) => {
    setAudioSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, muted } : s)),
    );
    invoke("set_session_mute", { sessionId, muted }).catch(() => {});
  }, []);

  const applyMixerPreset = useCallback(async (presetId: string) => {
    setActiveMixerPresetId(presetId);
    try {
      await invoke("apply_mixer_preset", { presetId });
      const [mv, mm, sess] = await Promise.allSettled([
        invoke<number>("get_master_volume"),
        invoke<boolean>("get_master_mute"),
        invoke<AudioSessionItem[]>("get_audio_sessions"),
      ]);
      if (mv.status === "fulfilled" && typeof mv.value === "number") {
        masterVolumeRef.current = mv.value;
        setMasterVolumeState(mv.value);
      }
      if (mm.status === "fulfilled" && typeof mm.value === "boolean") {
        masterMutedRef.current = mm.value;
        setMasterMuted(mm.value);
      }
      if (sess.status === "fulfilled" && Array.isArray(sess.value)) {
        setAudioSessions((prev) =>
          isSameAudioSessions(prev, sess.value) ? prev : sess.value,
        );
      }
    } catch {
      // Safe ignore in browser preview
    }
  }, []);

  const selectDevice = useCallback((deviceId: string) => {
    setDevices((prev) => prev.map((d) => ({ ...d, isDefault: d.id === deviceId })));
    invoke("set_default_audio_device", { deviceId }).catch(() => {});
  }, []);

  const cycleEqPreset = useCallback(
    (activeEqPresetId: string, eqApoEnabled: boolean): EqPreset | null => {
      const next = getNextEqPreset(eqPresets, activeEqPresetId);
      if (!next) return null;
      if (eqApoEnabled) {
        invoke("apply_eq_preset", { preset: next }).catch(() => {});
      }
      return next;
    },
    [eqPresets],
  );

  const setSleepTimerPreset = useCallback(async (preset: SleepTimerPresetKey) => {
    if (preset === "off") {
      updateSleepBackendActive(false);
      setSleepTimer(INITIAL_SLEEP_TIMER_STATE);
      await invoke("cancel_sleep_timer").catch(() => {});
      return;
    }

    const optimistic = createSleepTimerStateForPreset(preset);
    setSleepTimer(optimistic);

    try {
      await invoke("start_sleep_timer", {
        minutes: preset === "30m" ? 30 : preset === "15m" ? 15 : 0,
        afterCurrentTrack: preset === "eot",
      });
      updateSleepBackendActive(true);
    } catch {
      // Fallback to local countdown in non-Tauri browser preview
      updateSleepBackendActive(false);
    }
  }, [updateSleepBackendActive]);

  const seekMedia = useCallback(
    (secs: number) => {
      const cur = timelineRef.current;
      const clamped =
        cur.durationSecs > 0
          ? Math.max(0, Math.min(cur.durationSecs, secs))
          : Math.max(0, secs);
      publishTimeline({
        ...cur,
        positionSecs: clamped,
        anchorNowMs: typeof performance !== "undefined" ? performance.now() : 0,
      });
      invoke("media_seek", { positionSecs: clamped }).catch(() => {});
    },
    [publishTimeline],
  );

  const refreshMixerData = useCallback(async () => {
    const [mv, mm, sess, devs, mPresets] = await Promise.allSettled([
      invoke<number>("get_master_volume"),
      invoke<boolean>("get_master_mute"),
      invoke<AudioSessionItem[]>("get_audio_sessions"),
      invoke<AudioDeviceItem[]>("get_audio_devices"),
      invoke<MixerPreset[]>("get_mixer_presets"),
    ]);
    if (mv.status === "fulfilled" && typeof mv.value === "number") {
      masterVolumeRef.current = mv.value;
      setMasterVolumeState(mv.value);
    }
    if (mm.status === "fulfilled" && typeof mm.value === "boolean") {
      masterMutedRef.current = mm.value;
      setMasterMuted(mm.value);
    }
    if (sess.status === "fulfilled" && Array.isArray(sess.value)) {
      setAudioSessions((prev) =>
        isSameAudioSessions(prev, sess.value) ? prev : sess.value,
      );
    }
    if (devs.status === "fulfilled" && Array.isArray(devs.value)) {
      setDevices(devs.value);
    }
    if (mPresets.status === "fulfilled" && Array.isArray(mPresets.value)) {
      setMixerPresets(mPresets.value);
    }
  }, []);

  return useMemo(
    () => ({
      media,
      setMedia,
      spectrumStore,
      timelineStore,
      audioSessions,
      masterVolume,
      masterMuted,
      devices,
      mixerPresets,
      activeMixerPresetId,
      eqPresets,
      sleepTimer,
      capsuleVisible,
      setMasterVolume,
      toggleMasterMute,
      setSessionVolume,
      setSessionMute,
      applyMixerPreset,
      selectDevice,
      cycleEqPreset,
      setSleepTimerPreset,
      seekMedia,
      refreshMixerData,
    }),
    [
      media,
      spectrumStore,
      timelineStore,
      audioSessions,
      masterVolume,
      masterMuted,
      devices,
      mixerPresets,
      activeMixerPresetId,
      eqPresets,
      sleepTimer,
      capsuleVisible,
      setMasterVolume,
      toggleMasterMute,
      setSessionVolume,
      setSessionMute,
      applyMixerPreset,
      selectDevice,
      cycleEqPreset,
      setSleepTimerPreset,
      seekMedia,
      refreshMixerData,
    ],
  );
}
