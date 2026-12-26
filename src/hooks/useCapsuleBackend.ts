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
  getNextEqPreset,
  mergeEqPresets,
  reconcileSleepTimerStatus,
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
  thumbnailBase64: null,
  availableSources: [],
};

export const EMPTY_SPECTRUM: SpectrumFrame = {
  bars: Array(16).fill(0),
  wave: Array(48).fill(0),
  bassEnergy: 0,
};

export type SpectrumListener = (frame: SpectrumFrame) => void;

export interface SpectrumStore {
  getSnapshot: () => SpectrumFrame;
  subscribe: (listener: SpectrumListener) => () => void;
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
    Math.abs(a.positionSecs - b.positionSecs) > 0.05 ||
    Math.abs(a.durationSecs - b.durationSecs) > 0.05 ||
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
  const prevMasterVolRef = useRef<number>(0.8);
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

  // Zero-rerender high-frequency spectrum store (30-60fps IPC frames bypass React state)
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

    const hydrate = async () => {
      try {
        const [ms, sess, mv, devs, mPresets, ePresets, vis, sleepSt] =
          await Promise.allSettled([
            invoke<MediaState>("get_media_state"),
            invoke<AudioSessionItem[]>("get_audio_sessions"),
            invoke<number>("get_master_volume"),
            invoke<AudioDeviceItem[]>("get_audio_devices"),
            invoke<MixerPreset[]>("get_mixer_presets"),
            invoke<EqPreset[]>("get_eq_presets"),
            invoke<boolean>("get_capsule_visibility"),
            invoke<SleepTimerStatus>("get_sleep_timer_status"),
          ]);

        if (!alive) return;

        if (ms.status === "fulfilled" && ms.value) {
          setMedia((prev) => (isSameMediaState(prev, ms.value) ? prev : ms.value));
        }
        if (sess.status === "fulfilled" && Array.isArray(sess.value)) {
          setAudioSessions((prev) =>
            isSameAudioSessions(prev, sess.value) ? prev : sess.value,
          );
        }
        if (mv.status === "fulfilled" && typeof mv.value === "number") {
          masterVolumeRef.current = mv.value;
          masterMutedRef.current = mv.value <= 0.001;
          setMasterVolumeState(mv.value);
          setMasterMuted(mv.value <= 0.001);
          if (mv.value > 0.01) prevMasterVolRef.current = mv.value;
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
      setMedia((prev) => (isSameMediaState(prev, next) ? prev : next));
    });

    bind<MediaTimelineUpdate>(IPC_EVENTS.MEDIA_TIMELINE_CHANGED, (tick) => {
      if (!tick) return;
      setMedia((prev) => {
        if (
          prev.isPlaying === tick.isPlaying &&
          Math.abs(prev.positionSecs - tick.positionSecs) < 0.2 &&
          Math.abs(prev.durationSecs - tick.durationSecs) < 0.05
        ) {
          return prev;
        }
        return {
          ...prev,
          isPlaying: tick.isPlaying,
          positionSecs: tick.positionSecs,
          durationSecs: tick.durationSecs,
        };
      });
    });

    bind<SpectrumFrame>(IPC_EVENTS.SPECTRUM_FRAME, (frame) => {
      if (!frame) return;
      spectrumRef.current = frame;
      if (typeof document !== "undefined" && document.hidden) return;
      for (const listener of spectrumListenersRef.current) {
        listener(frame);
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
  }, [updateSleepBackendActive]);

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
    masterVolumeRef.current = clamped;
    masterMutedRef.current = clamped <= 0.001;
    setMasterVolumeState(clamped);
    setMasterMuted(clamped <= 0.001);
    if (clamped > 0.01) prevMasterVolRef.current = clamped;
    volumeSchedulerRef.current.scheduleMaster(clamped);
  }, []);

  const toggleMasterMute = useCallback(() => {
    if (masterMutedRef.current) {
      const restore = prevMasterVolRef.current > 0.05 ? prevMasterVolRef.current : 0.65;
      setMasterVolume(restore);
    } else {
      if (masterVolumeRef.current > 0.05) prevMasterVolRef.current = masterVolumeRef.current;
      setMasterVolume(0);
    }
  }, [setMasterVolume]);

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
      const [mv, sess] = await Promise.all([
        invoke<number>("get_master_volume"),
        invoke<AudioSessionItem[]>("get_audio_sessions"),
      ]);
      if (typeof mv === "number") {
        masterVolumeRef.current = mv;
        masterMutedRef.current = mv <= 0.001;
        setMasterVolumeState(mv);
        setMasterMuted(mv <= 0.001);
        if (mv > 0.01) prevMasterVolRef.current = mv;
      }
      if (Array.isArray(sess)) {
        setAudioSessions((prev) => (isSameAudioSessions(prev, sess) ? prev : sess));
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

  const seekMedia = useCallback((secs: number) => {
    setMedia((prev) => ({ ...prev, positionSecs: secs }));
    invoke("media_seek", { positionSecs: secs }).catch(() => {});
  }, []);

  const refreshMixerData = useCallback(async () => {
    const [mv, sess, devs, mPresets] = await Promise.allSettled([
      invoke<number>("get_master_volume"),
      invoke<AudioSessionItem[]>("get_audio_sessions"),
      invoke<AudioDeviceItem[]>("get_audio_devices"),
      invoke<MixerPreset[]>("get_mixer_presets"),
    ]);
    if (mv.status === "fulfilled" && typeof mv.value === "number") {
      masterVolumeRef.current = mv.value;
      masterMutedRef.current = mv.value <= 0.001;
      setMasterVolumeState(mv.value);
      setMasterMuted(mv.value <= 0.001);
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
