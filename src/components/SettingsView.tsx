import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Palette,
  LayoutGrid,
  Sliders,
  AudioWaveform,
  Sparkles,
  Settings as SettingsIcon,
  Globe,
  Check,
} from "lucide-react";
import {
  LIQUID_PILL_SPRING,
  LIQUID_POPOVER_SPRING,
} from "./liquid-glass/liquidGlassContext";
import {
  AppSettings,
  AudioDeviceItem,
  AudioSessionItem,
  BUILTIN_EQ_PRESETS,
  EqPreset,
  IPC_EVENTS,
  MediaState,
  MixerPreset,
} from "../types/ipc";
import { LANGUAGE_OPTIONS, useI18n } from "../i18n";
import { mergeEqPresets } from "../utils/capsuleLogic";
import { createVolumeIpcScheduler } from "../utils/volumeThrottle";
import { TabId } from "./settings/SettingsShared";
import { AppearanceTab } from "./settings/AppearanceTab";

const PositionTab = lazy(() =>
  import("./settings/PositionTab").then((m) => ({ default: m.PositionTab })),
);
const MixerTab = lazy(() =>
  import("./settings/MixerTab").then((m) => ({ default: m.MixerTab })),
);
const EqTab = lazy(() =>
  import("./settings/EqTab").then((m) => ({ default: m.EqTab })),
);
const FunTab = lazy(() =>
  import("./settings/FunTab").then((m) => ({ default: m.FunTab })),
);
const SystemTab = lazy(() =>
  import("./settings/SystemTab").then((m) => ({ default: m.SystemTab })),
);

interface SettingsViewProps {
  settings: AppSettings;
  isBackendConnected: boolean;
  appVersion: string;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onResetSettings: () => Promise<void>;
}

const NAV_GROUPS: {
  groupKey: "general" | "audio" | "extras";
  items: { id: TabId; icon: typeof Palette; activeBadgeClass: string }[];
}[] = [
  {
    groupKey: "general",
    items: [
      { id: "appearance", icon: Palette, activeBadgeClass: "bg-[#0A84FF] text-white" },
      { id: "position", icon: LayoutGrid, activeBadgeClass: "bg-[#5E5CE6] text-white" },
    ],
  },
  {
    groupKey: "audio",
    items: [
      { id: "mixer", icon: Sliders, activeBadgeClass: "bg-[#FF375F] text-white" },
      { id: "eq", icon: AudioWaveform, activeBadgeClass: "bg-[#BF5AF2] text-white" },
    ],
  },
  {
    groupKey: "extras",
    items: [
      { id: "fun", icon: Sparkles, activeBadgeClass: "bg-[#30D158] text-white" },
      { id: "system", icon: SettingsIcon, activeBadgeClass: "bg-[#8E8E93] text-white" },
    ],
  },
];

export default function SettingsView({
  settings,
  isBackendConnected,
  appVersion,
  onUpdateSettings,
  onResetSettings,
}: SettingsViewProps) {
  const t = useI18n(settings.language);
  const reducedMotion = Boolean(useReducedMotion());
  const [activeTab, setActiveTab] = useState<TabId>("appearance");
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const [tabContentEl, setTabContentEl] = useState<HTMLDivElement | null>(null);
  const [mainDissolveClass, setMainDissolveClass] = useState("");
  const devClickCountRef = useRef(0);
  const devClickResetTimerRef = useRef<number | null>(null);
  const devHintTimerRef = useRef<number | null>(null);
  const [devUnlockHint, setDevUnlockHint] = useState<string | null>(null);

  const syncMainScrollDissolve = useCallback(() => {
    const el = mainScrollRef.current;
    if (!el) {
      setMainDissolveClass("");
      return;
    }
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 4) {
      setMainDissolveClass("");
      return;
    }
    const canTop = el.scrollTop > 4;
    const canBottom = el.scrollTop < maxScroll - 4;
    const next =
      canTop && canBottom
        ? "lg-scroll-dissolve-both"
        : canTop
          ? "lg-scroll-dissolve-top"
          : canBottom
            ? "lg-scroll-dissolve-bottom"
            : "";
    setMainDissolveClass((prev) => (prev === next ? prev : next));
  }, []);

  useEffect(() => {
    const el = mainScrollRef.current;
    if (el) el.scrollTop = 0;
  }, [activeTab]);

  useEffect(() => {
    const scrollEl = mainScrollRef.current;
    const raf = window.requestAnimationFrame(syncMainScrollDissolve);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncMainScrollDissolve);
      if (scrollEl) ro.observe(scrollEl);
      if (tabContentEl) ro.observe(tabContentEl);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [activeTab, tabContentEl, syncMainScrollDissolve]);

  useEffect(() => {
    return () => {
      if (devClickResetTimerRef.current !== null) {
        window.clearTimeout(devClickResetTimerRef.current);
      }
      if (devHintTimerRef.current !== null) {
        window.clearTimeout(devHintTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!settings.devModeUnlocked) {
      if (devHintTimerRef.current !== null) {
        window.clearTimeout(devHintTimerRef.current);
        devHintTimerRef.current = null;
      }
      setDevUnlockHint((prev) =>
        prev === t.fun.devModeUnlockedToast ||
        prev === t.fun.devModeAlreadyUnlockedToast
          ? null
          : prev,
      );
    }
  }, [
    settings.devModeUnlocked,
    t.fun.devModeAlreadyUnlockedToast,
    t.fun.devModeUnlockedToast,
  ]);

  const showDevHint = useCallback((msg: string, durationMs = 2200) => {
    setDevUnlockHint(msg);
    if (devHintTimerRef.current !== null) {
      window.clearTimeout(devHintTimerRef.current);
    }
    devHintTimerRef.current = window.setTimeout(() => {
      setDevUnlockHint(null);
      devHintTimerRef.current = null;
    }, durationMs);
  }, []);

  const handleServiceStatusClick = useCallback(() => {
    if (settings.devModeUnlocked) {
      showDevHint(t.fun.devModeAlreadyUnlockedToast, 1600);
      return;
    }

    if (devClickResetTimerRef.current !== null) {
      window.clearTimeout(devClickResetTimerRef.current);
    }
    devClickCountRef.current += 1;
    const count = devClickCountRef.current;

    if (count >= 10) {
      devClickCountRef.current = 0;
      devClickResetTimerRef.current = null;
      void onUpdateSettings({ devModeUnlocked: true });
      showDevHint(t.fun.devModeUnlockedToast, 2800);
      return;
    }

    if (count >= 5) {
      showDevHint(t.fun.devUnlockProgress(10 - count), 1800);
    }

    devClickResetTimerRef.current = window.setTimeout(() => {
      devClickCountRef.current = 0;
      devClickResetTimerRef.current = null;
    }, 2500);
  }, [
    onUpdateSettings,
    settings.devModeUnlocked,
    showDevHint,
    t.fun.devModeAlreadyUnlockedToast,
    t.fun.devModeUnlockedToast,
    t.fun.devUnlockProgress,
  ]);

  useEffect(() => {
    if (!langMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        langMenuRef.current &&
        !langMenuRef.current.contains(e.target as Node)
      ) {
        setLangMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLangMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [langMenuOpen]);

  // Audio Mixer state
  const [masterVolume, setMasterVolume] = useState<number>(1);
  const [masterMuted, setMasterMuted] = useState<boolean>(false);
  const masterMutedRef = useRef<boolean>(false);
  const [sessions, setSessions] = useState<AudioSessionItem[]>([]);
  const sessionsRef = useRef<AudioSessionItem[]>([]);
  const volumeSchedulerRef = useRef(
    createVolumeIpcScheduler({
      sendMaster: (volume) => invoke("set_master_volume", { volume }),
      sendSession: (sessionId, volume) =>
        invoke("set_session_volume", { sessionId, volume }),
    }),
  );
  const [devices, setDevices] = useState<AudioDeviceItem[]>([]);
  const [mixerPresets, setMixerPresets] = useState<MixerPreset[]>([]);
  const [activeMixerPresetId, setActiveMixerPresetId] = useState<string | null>(
    null
  );
  const [refreshingAudio, setRefreshingAudio] = useState(false);

  // Equalizer APO state
  const [eqApoInstalled, setEqApoInstalled] = useState<boolean>(false);
  const [eqPresets, setEqPresets] = useState<EqPreset[]>(BUILTIN_EQ_PRESETS);
  const [editingBands, setEditingBands] = useState<number[]>(
    BUILTIN_EQ_PRESETS[0].bands
  );
  const [editingPreamp, setEditingPreamp] = useState<number>(0);
  const [eqStatusMsg, setEqStatusMsg] = useState<string | null>(null);
  const [knownApps, setKnownApps] = useState<string[]>([]);

  // System state
  const [autostartMsg, setAutostartMsg] = useState<string | null>(null);

  const loadAudioData = useCallback(async () => {
    setRefreshingAudio(true);
    try {
      const [vol, mutedRes, sess, devs, presets, media] = await Promise.allSettled([
        invoke<number>("get_master_volume"),
        invoke<boolean>("get_master_mute"),
        invoke<AudioSessionItem[]>("get_audio_sessions"),
        invoke<AudioDeviceItem[]>("get_audio_devices"),
        invoke<MixerPreset[]>("get_mixer_presets"),
        invoke<MediaState>("get_media_state"),
      ]);
      if (vol.status === "fulfilled" && typeof vol.value === "number") {
        setMasterVolume(vol.value);
      }
      if (mutedRes.status === "fulfilled" && typeof mutedRes.value === "boolean") {
        masterMutedRef.current = mutedRes.value;
        setMasterMuted(mutedRes.value);
      }
      if (sess.status === "fulfilled" && Array.isArray(sess.value)) {
        sessionsRef.current = sess.value;
        setSessions(sess.value);
      }
      if (devs.status === "fulfilled" && Array.isArray(devs.value)) {
        setDevices(devs.value);
      }
      if (presets.status === "fulfilled" && Array.isArray(presets.value)) {
        setMixerPresets(presets.value);
      }
      const appNames = new Set<string>();
      if (sess.status === "fulfilled" && Array.isArray(sess.value)) {
        sess.value.forEach((s) => s.name && appNames.add(s.name));
      }
      if (media.status === "fulfilled" && media.value) {
        if (media.value.sourceName) appNames.add(media.value.sourceName);
        media.value.availableSources?.forEach((src) => {
          if (src.name) appNames.add(src.name);
        });
      }
      setKnownApps(Array.from(appNames));
    } finally {
      setRefreshingAudio(false);
    }
  }, []);

  const loadEqData = useCallback(async () => {
    const [installedRes, presetsRes] = await Promise.allSettled([
      invoke<boolean>("is_eq_apo_installed"),
      invoke<EqPreset[]>("get_eq_presets"),
    ]);

    if (installedRes.status === "fulfilled") {
      setEqApoInstalled(Boolean(installedRes.value));
    }

    const remotePresets =
      presetsRes.status === "fulfilled" && Array.isArray(presetsRes.value)
        ? presetsRes.value
        : [];
    const merged = mergeEqPresets(remotePresets);
    setEqPresets(merged);

    const active =
      merged.find((p) => p.id === settings.eqActivePresetId) ?? merged[0];
    if (active) {
      setEditingBands(
        active.bands.length === 10
          ? [...active.bands]
          : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
      );
      setEditingPreamp(active.preampDb ?? 0);
    }
  }, [settings.eqActivePresetId]);

  useEffect(() => {
    let active = true;
    let unlistenFn: (() => void) | null = null;

    loadAudioData();
    loadEqData();

    listen<AudioSessionItem[]>(IPC_EVENTS.AUDIO_SESSIONS_CHANGED, (event) => {
      if (!active) return;
      if (Array.isArray(event.payload)) {
        sessionsRef.current = event.payload;
        setSessions(event.payload);
        setKnownApps((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const s of event.payload) {
            if (s.name && !next.has(s.name)) {
              next.add(s.name);
              changed = true;
            }
          }
          return changed ? Array.from(next) : prev;
        });
      }
    })
      .then((unlisten) => {
        if (!active) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlistenFn?.();
    };
  }, [loadAudioData, loadEqData]);

  // Refresh audio devices & sessions on entering mixer or eq tab (sessions stay live via IPC events)
  useEffect(() => {
    if (activeTab !== "mixer" && activeTab !== "eq") return;
    loadAudioData();
  }, [activeTab, loadAudioData]);

  // Flush and clear any pending throttled volume IPC calls on unmount
  useEffect(() => {
    const scheduler = volumeSchedulerRef.current;
    return () => {
      scheduler.flushAndDispose();
    };
  }, []);

  const handleMasterVolumeChange = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    setMasterVolume(clamped);
    if (masterMutedRef.current && clamped > 0.001) {
      masterMutedRef.current = false;
      setMasterMuted(false);
      invoke("set_master_mute", { muted: false }).catch(() => {});
    }
    volumeSchedulerRef.current.scheduleMaster(clamped);
  }, []);

  const handleToggleMasterMute = useCallback(() => {
    const nextMuted = !masterMutedRef.current;
    masterMutedRef.current = nextMuted;
    setMasterMuted(nextMuted);
    invoke("set_master_mute", { muted: nextMuted }).catch(() => {});
  }, []);

  const handleSessionVolumeChange = useCallback((sessionId: string, val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    const wasMuted = Boolean(
      sessionsRef.current.find((s) => s.id === sessionId)?.muted
    );
    const shouldUnmute = wasMuted && clamped > 0.001;

    setSessions((prev) => {
      const next = prev.map((s) =>
        s.id === sessionId
          ? { ...s, volume: clamped, muted: shouldUnmute ? false : s.muted }
          : s
      );
      sessionsRef.current = next;
      return next;
    });

    if (shouldUnmute) {
      invoke("set_session_mute", { sessionId, muted: false }).catch(() => {});
    }

    volumeSchedulerRef.current.scheduleSession(sessionId, clamped);
  }, []);

  const handleSessionMuteToggle = useCallback((sessionId: string, muted: boolean) => {
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === sessionId ? { ...s, muted } : s));
      sessionsRef.current = next;
      return next;
    });
    invoke("set_session_mute", { sessionId, muted }).catch(() => {});
  }, []);

  const handleSelectDevice = useCallback(async (deviceId: string) => {
    setDevices((prev) =>
      prev.map((d) => ({ ...d, isDefault: d.id === deviceId }))
    );
    try {
      await invoke("set_default_audio_device", { deviceId });
    } catch {
      // ignore if PolicyConfig unavailable
    }
  }, []);

  const handleApplyMixerPreset = useCallback(
    async (presetId: string) => {
      setActiveMixerPresetId(presetId);
      try {
        await invoke("apply_mixer_preset", { presetId });
        window.setTimeout(() => loadAudioData(), 250);
      } catch {
        // ignore
      }
    },
    [loadAudioData],
  );

  const handleSelectEqPreset = useCallback(
    async (preset: EqPreset) => {
      setEditingBands([...preset.bands]);
      setEditingPreamp(preset.preampDb);
      setEqStatusMsg(null);
      await onUpdateSettings({ eqActivePresetId: preset.id });
      const label = t.eq.presetLabels[preset.id] ?? preset.name;
      if (!isBackendConnected) {
        setEqStatusMsg(t.eq.status.previewPreset(label));
        return;
      }
      try {
        await invoke("apply_eq_preset", { preset });
        if (eqApoInstalled && settings.eqApoEnabled) {
          setEqStatusMsg(t.eq.status.appliedPreset(label));
        }
      } catch (err) {
        setEqStatusMsg(t.eq.status.applyFailed(String(err)));
      }
    },
    [
      onUpdateSettings,
      isBackendConnected,
      eqApoInstalled,
      settings.eqApoEnabled,
      t,
    ],
  );

  const handleEqBandChange = useCallback((index: number, db: number) => {
    setEditingBands((prev) => {
      const next = [...prev];
      next[index] = db;
      return next;
    });
  }, []);

  const handleApplyCustomEq = async () => {
    const active = eqPresets.find((p) => p.id === settings.eqActivePresetId);
    const preset: EqPreset = {
      id: active?.id ?? "custom",
      name: active?.name ?? t.eq.customPresetName,
      bands: editingBands,
      preampDb: editingPreamp,
    };
    setEqPresets((prev) => prev.map((p) => (p.id === preset.id ? preset : p)));
    if (!isBackendConnected) {
      setEqStatusMsg(t.eq.status.updatedPreview);
      return;
    }
    try {
      await invoke("apply_eq_preset", { preset });
      await invoke("save_eq_preset", { preset }).catch(() => {});
      setEqStatusMsg(t.eq.status.updated);
    } catch (err) {
      setEqStatusMsg(t.eq.status.applyFailed(String(err)));
    }
  };

  const handleToggleEqEnabled = async (enabled: boolean) => {
    setEqStatusMsg(null);
    if (!isBackendConnected) {
      await onUpdateSettings({ eqApoEnabled: enabled });
      setEqStatusMsg(
        enabled ? t.eq.status.enabledPreview : t.eq.status.disabledPreview
      );
      return;
    }
    // Call backend first so PermissionDenied or APO write failure never leaves UI toggle stuck ON
    try {
      await invoke("set_eq_enabled", { enabled });
      setEqStatusMsg(enabled ? t.eq.status.enabled : t.eq.status.disabled);
    } catch (err) {
      setEqStatusMsg(t.eq.status.toggleFailed(String(err)));
    }
  };

  const handleSaveEqPreset = async (preset: EqPreset) => {
    setEqStatusMsg(null);
    setEditingBands([...preset.bands]);
    setEditingPreamp(preset.preampDb);
    setEqPresets((prev) => {
      const exists = prev.some((p) => p.id === preset.id);
      return exists
        ? prev.map((p) => (p.id === preset.id ? preset : p))
        : [...prev, preset];
    });
    await onUpdateSettings({ eqActivePresetId: preset.id });
    if (!isBackendConnected) {
      setEqStatusMsg(t.eq.status.presetSavedPreview(preset.name));
      return;
    }
    try {
      await invoke("save_eq_preset", { preset });
      const remote = await invoke<EqPreset[]>("get_eq_presets").catch(() => null);
      if (Array.isArray(remote)) {
        setEqPresets(mergeEqPresets(remote));
      }
      if (eqApoInstalled && settings.eqApoEnabled) {
        await invoke("apply_eq_preset", { preset }).catch(() => {});
      }
      setEqStatusMsg(t.eq.status.presetSaved(preset.name));
    } catch (err) {
      setEqStatusMsg(t.eq.status.presetSaveFailed(String(err)));
    }
  };

  const handleDeleteEqPreset = async (presetId: string) => {
    setEqStatusMsg(null);
    const target = eqPresets.find((p) => p.id === presetId);
    const targetName = target?.name ?? presetId;
    if (isBackendConnected) {
      try {
        await invoke("delete_eq_preset", { presetId });
        const remote = await invoke<EqPreset[]>("get_eq_presets").catch(() => null);
        if (Array.isArray(remote)) {
          setEqPresets(mergeEqPresets(remote));
        } else {
          setEqPresets((prev) => prev.filter((p) => p.id !== presetId));
        }
      } catch (err) {
        setEqStatusMsg(t.eq.status.presetDeleteFailed(String(err)));
        return;
      }
    } else {
      setEqPresets((prev) => prev.filter((p) => p.id !== presetId));
    }

    const patch: Partial<AppSettings> = {};
    if (settings.eqActivePresetId === presetId) {
      const flat =
        eqPresets.find((p) => p.id === "flat") ?? BUILTIN_EQ_PRESETS[0];
      patch.eqActivePresetId = flat.id;
      setEditingBands([...flat.bands]);
      setEditingPreamp(flat.preampDb);
      if (isBackendConnected && eqApoInstalled && settings.eqApoEnabled) {
        await invoke("apply_eq_preset", { preset: flat }).catch(() => {});
      }
    }

    let perAppChanged = false;
    const nextPerApp: Record<string, string> = {};
    for (const [app, pid] of Object.entries(settings.eqPerAppPresets)) {
      if (pid === presetId) {
        nextPerApp[app] = "flat";
        perAppChanged = true;
      } else {
        nextPerApp[app] = pid;
      }
    }
    if (perAppChanged) {
      patch.eqPerAppPresets = nextPerApp;
    }
    if (Object.keys(patch).length > 0) {
      await onUpdateSettings(patch);
    }
    setEqStatusMsg(t.eq.status.presetDeleted(targetName));
  };

  const applyPerAppEqIfActive = async (app: string): Promise<boolean> => {
    if (!isBackendConnected || !eqApoInstalled || !settings.eqApoEnabled) {
      return false;
    }
    const media = await invoke<MediaState>("get_media_state").catch(() => null);
    const activeName = media?.sourceName?.trim() ?? "";
    const appLower = app.trim().toLowerCase();
    const activeLower = activeName.toLowerCase();
    if (
      !activeName ||
      !appLower ||
      (activeLower !== appLower && !activeLower.includes(appLower))
    ) {
      return false;
    }
    await invoke("apply_eq_for_app", { appName: activeName }).catch(() => {});
    return true;
  };

  const handleAddPerAppEq = async (app: string, presetId: string) => {
    const nextMap = {
      ...settings.eqPerAppPresets,
      [app]: presetId,
    };
    await onUpdateSettings({ eqPerAppPresets: nextMap });
    await applyPerAppEqIfActive(app);
  };

  const handleUpdatePerAppEq = async (app: string, presetId: string) => {
    const nextMap = {
      ...settings.eqPerAppPresets,
      [app]: presetId,
    };
    await onUpdateSettings({ eqPerAppPresets: nextMap });
    await applyPerAppEqIfActive(app);
  };

  const handleSavePerAppCustomEq = async (app: string, preset: EqPreset) => {
    setEqStatusMsg(null);
    setEqPresets((prev) => {
      const exists = prev.some((p) => p.id === preset.id);
      return exists
        ? prev.map((p) => (p.id === preset.id ? preset : p))
        : [...prev, preset];
    });
    const nextMap = {
      ...settings.eqPerAppPresets,
      [app]: preset.id,
    };
    if (!isBackendConnected) {
      await onUpdateSettings({ eqPerAppPresets: nextMap });
      setEqStatusMsg(t.eq.status.perAppCurveSaved(app));
      return;
    }
    try {
      await invoke("save_eq_preset", { preset });
      await onUpdateSettings({ eqPerAppPresets: nextMap });
      const remote = await invoke<EqPreset[]>("get_eq_presets").catch(() => null);
      if (Array.isArray(remote)) {
        setEqPresets(mergeEqPresets(remote));
      }
      const applied = await applyPerAppEqIfActive(app);
      setEqStatusMsg(
        applied
          ? t.eq.status.perAppCurveApplied(app)
          : t.eq.status.perAppCurveSaved(app),
      );
    } catch (err) {
      setEqStatusMsg(t.eq.status.presetSaveFailed(String(err)));
    }
  };

  const handleRemovePerAppEq = async (app: string) => {
    const removedPresetId = settings.eqPerAppPresets[app];
    const nextMap = { ...settings.eqPerAppPresets };
    delete nextMap[app];
    await onUpdateSettings({ eqPerAppPresets: nextMap });
    if (
      removedPresetId &&
      removedPresetId.startsWith("app-") &&
      !Object.values(nextMap).includes(removedPresetId)
    ) {
      setEqPresets((prev) => prev.filter((p) => p.id !== removedPresetId));
      if (isBackendConnected) {
        await invoke("delete_eq_preset", { presetId: removedPresetId }).catch(
          () => {},
        );
      }
    }
  };

  const handleToggleWaterdrop = async (enabled: boolean) => {
    if (enabled) {
      await onUpdateSettings({
        funZeroUiWaterdrop: true,
        displayMode: "waterdrop",
      });
    } else {
      await onUpdateSettings({
        funZeroUiWaterdrop: false,
        displayMode:
          settings.displayMode === "waterdrop"
            ? "compact"
            : settings.displayMode,
      });
    }
  };

  const handleToggleAutoStart = async (enabled: boolean) => {
    setAutostartMsg(null);
    if (!isBackendConnected) {
      await onUpdateSettings({ autoStart: enabled });
      setAutostartMsg(
        enabled
          ? t.system.autoStartStatus.enabledPreview
          : t.system.autoStartStatus.disabledPreview
      );
      return;
    }
    try {
      await invoke("set_autostart", { enabled });
      setAutostartMsg(
        enabled
          ? t.system.autoStartStatus.enabled
          : t.system.autoStartStatus.disabled
      );
    } catch (err) {
      setAutostartMsg(t.system.autoStartStatus.failed(String(err)));
    }
  };

  const currentLangLabel =
    LANGUAGE_OPTIONS.find((o) => o.id === settings.language)?.label ??
    "繁體中文";

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#0A0A0C] text-[#FAFBFF]">
      {/* Left Floating Rounded Liquid Glass Sidebar */}
      <aside className="mica-sidebar my-2.5 ml-2.5 flex w-[212px] shrink-0 flex-col justify-between rounded-[16px] p-3">
        <div>
          <div className="mb-4 flex items-center gap-2.5 px-2 pt-1">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/20 bg-gradient-to-br from-sky-400/30 via-indigo-400/20 to-emerald-400/25 shadow-inner">
              <div className="h-2.5 w-4 rounded-full bg-white/90 shadow-[0_0_8px_rgba(255,255,255,0.8)]" />
            </div>
            <div>
              <div className="text-[13px] font-semibold tracking-tight text-[#FAFBFF]">
                Capsule_P
              </div>
              <div className="text-[10px] text-[#98989D]">
                {t.settingsShell.subtitle}
              </div>
            </div>
          </div>

          <nav className="space-y-3.5">
            {NAV_GROUPS.map((group) => (
              <div key={group.groupKey}>
                <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-[0.04em] text-[#98989D]/75">
                  {t.settingsShell.navGroups[group.groupKey]}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveTab(item.id)}
                        className={`relative flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left text-[12px] font-medium transition-colors ${
                          active
                            ? "text-[#FAFBFF]"
                            : "text-[#98989D] hover:bg-white/[0.05] hover:text-[#FAFBFF]"
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="settings-sidebar-active-bg"
                            transition={reducedMotion ? { duration: 0 } : LIQUID_PILL_SPRING}
                            className="pointer-events-none absolute inset-0 -z-10 rounded-[9px] bg-white/[0.11] shadow-[inset_0_0.5px_0_rgba(255,255,255,0.16)]"
                          />
                        )}
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] transition-colors ${
                            active
                              ? `${item.activeBadgeClass} shadow-[inset_0_0.5px_0_rgba(255,255,255,0.28)]`
                              : "bg-white/[0.08] text-[#98989D]"
                          }`}
                        >
                          <Icon className="h-3 w-3" />
                        </span>
                        <span className="truncate">
                          {t.settingsShell.nav[item.id]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        <div className="space-y-1.5">
          {/* Compact Language Switcher */}
          <div ref={langMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setLangMenuOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={langMenuOpen}
              className="flex w-full items-center justify-between gap-2 rounded-[9px] border border-white/[0.085] bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-[#FAFBFF]/90 transition hover:bg-white/[0.08] hover:text-[#FAFBFF]"
            >
              <span className="flex items-center gap-2 truncate">
                <Globe className="h-3.5 w-3.5 shrink-0 text-[#78BDFF]" />
                <span className="truncate">{currentLangLabel}</span>
              </span>
            </button>
            <AnimatePresence>
              {langMenuOpen && (
                <motion.div
                  role="listbox"
                  aria-label={t.system.languageTitle}
                  initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.71, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.71, y: 5 }}
                  transition={
                    reducedMotion
                      ? { duration: 0.08 }
                      : {
                          scale: LIQUID_POPOVER_SPRING,
                          y: LIQUID_POPOVER_SPRING,
                          opacity: { duration: 0.13, ease: [0.22, 1, 0.36, 1] },
                        }
                  }
                  style={{ transformOrigin: "bottom center" }}
                  className="absolute bottom-full left-0 right-0 z-40 mb-1.5 rounded-[12px] border border-white/[0.12] bg-[#242426]/95 p-1 shadow-[0_14px_32px_rgba(0,0,0,0.6)] backdrop-blur-2xl"
                >
                  {LANGUAGE_OPTIONS.map((opt) => {
                    const selected = settings.language === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onUpdateSettings({ language: opt.id });
                          setLangMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-left text-xs transition ${
                          selected
                            ? "bg-[#0A84FF]/22 font-medium text-[#FAFBFF]"
                            : "text-[#D6D6DE] hover:bg-white/[0.08] hover:text-[#FAFBFF]"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {selected && (
                          <Check className="h-3 w-3 shrink-0 text-[#78BDFF]" />
                        )}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="relative">
            <AnimatePresence>
              {devUnlockHint && (
                <motion.div
                  key="dev-unlock-hint"
                  role="status"
                  aria-live="polite"
                  initial={
                    reducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: 4, scale: 0.96 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={
                    reducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: 2, scale: 0.97 }
                  }
                  transition={
                    reducedMotion
                      ? { duration: 0.08 }
                      : { duration: 0.16, ease: [0.22, 1, 0.36, 1] }
                  }
                  className="pointer-events-none absolute bottom-full left-0 right-0 z-30 mb-1.5 rounded-[10px] border border-[#FF9F0A]/30 bg-[#242426]/95 px-2.5 py-1.5 text-[10px] font-medium leading-snug text-[#FFD60A] shadow-[0_10px_24px_rgba(0,0,0,0.55)] backdrop-blur-xl"
                >
                  {devUnlockHint}
                </motion.div>
              )}
            </AnimatePresence>
            <button
              type="button"
              onClick={handleServiceStatusClick}
              className="w-full cursor-pointer select-none rounded-[9px] border border-white/[0.085] bg-white/[0.04] px-2.5 py-2 text-left text-[11px] text-[#98989D] transition-colors hover:bg-white/[0.07]"
            >
              <div className="flex items-center justify-between">
                <span>{t.settingsShell.serviceLabel}</span>
                <span
                  className={`flex items-center gap-1.5 ${
                    isBackendConnected ? "text-[#30D158]" : "text-[#FF9F0A]"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isBackendConnected ? "bg-[#30D158]" : "bg-[#FF9F0A]"
                    }`}
                  />
                  {isBackendConnected
                    ? t.settingsShell.connected
                    : t.settingsShell.previewMode}
                </span>
              </div>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main
        ref={mainScrollRef}
        onScroll={syncMainScrollDissolve}
        className={`custom-scrollbar flex-1 overflow-y-auto px-6 py-5 ${mainDissolveClass}`}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeTab}
            ref={setTabContentEl}
            initial={reducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={
              reducedMotion
                ? { duration: 0.01 }
                : { duration: 0.14, ease: [0.22, 1, 0.36, 1] }
            }
            onAnimationComplete={syncMainScrollDissolve}
            className="mx-auto max-w-2xl space-y-5"
          >
            <Suspense fallback={null}>
              {activeTab === "appearance" && (
                <AppearanceTab
                  settings={settings}
                  onUpdateSettings={onUpdateSettings}
                />
              )}

              {activeTab === "position" && (
                <PositionTab
                  settings={settings}
                  onUpdateSettings={onUpdateSettings}
                />
              )}

              {activeTab === "mixer" && (
                <MixerTab
                  settings={settings}
                  masterVolume={masterVolume}
                  masterMuted={masterMuted}
                  sessions={sessions}
                  devices={devices}
                  mixerPresets={mixerPresets}
                  activeMixerPresetId={activeMixerPresetId}
                  refreshingAudio={refreshingAudio}
                  onRefresh={loadAudioData}
                  onMasterVolumeChange={handleMasterVolumeChange}
                  onToggleMasterMute={handleToggleMasterMute}
                  onSessionVolumeChange={handleSessionVolumeChange}
                  onSessionMuteToggle={handleSessionMuteToggle}
                  onSelectDevice={handleSelectDevice}
                  onApplyMixerPreset={handleApplyMixerPreset}
                  onUpdateSettings={onUpdateSettings}
                />
              )}

              {activeTab === "eq" && (
                <EqTab
                  settings={settings}
                  isBackendConnected={isBackendConnected}
                  eqApoInstalled={eqApoInstalled}
                  eqPresets={eqPresets}
                  editingBands={editingBands}
                  editingPreamp={editingPreamp}
                  eqStatusMsg={eqStatusMsg}
                  knownApps={knownApps}
                  onReloadEq={loadEqData}
                  onSelectEqPreset={handleSelectEqPreset}
                  onEqBandChange={handleEqBandChange}
                  onEditingPreampChange={setEditingPreamp}
                  onApplyCustomEq={handleApplyCustomEq}
                  onSaveEqPreset={handleSaveEqPreset}
                  onDeleteEqPreset={handleDeleteEqPreset}
                  onToggleEqEnabled={handleToggleEqEnabled}
                  onAddPerAppEq={handleAddPerAppEq}
                  onUpdatePerAppEq={handleUpdatePerAppEq}
                  onSavePerAppCustomEq={handleSavePerAppCustomEq}
                  onRemovePerAppEq={handleRemovePerAppEq}
                  onStatusMessage={setEqStatusMsg}
                />
              )}

              {activeTab === "fun" && (
                <FunTab
                  settings={settings}
                  onToggleWaterdrop={handleToggleWaterdrop}
                  onUpdateSettings={onUpdateSettings}
                />
              )}

              {activeTab === "system" && (
                <SystemTab
                  settings={settings}
                  appVersion={appVersion}
                  autostartMsg={autostartMsg}
                  onToggleAutoStart={handleToggleAutoStart}
                  onUpdateSettings={onUpdateSettings}
                  onResetSettings={onResetSettings}
                />
              )}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
}
