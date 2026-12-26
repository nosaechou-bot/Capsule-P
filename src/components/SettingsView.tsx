import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Palette,
  LayoutGrid,
  Sliders,
  AudioWaveform,
  Clock,
  Sparkles,
  Settings as SettingsIcon,
  Globe,
  Check,
} from "lucide-react";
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
import { PositionTab } from "./settings/PositionTab";
import { MixerTab } from "./settings/MixerTab";
import { EqTab } from "./settings/EqTab";
import { MicroHudTab } from "./settings/MicroHudTab";
import { FunTab } from "./settings/FunTab";
import { SystemTab } from "./settings/SystemTab";

interface SettingsViewProps {
  settings: AppSettings;
  isBackendConnected: boolean;
  appVersion: string;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onResetSettings: () => Promise<void>;
}

const NAV_GROUPS: {
  groupKey: "general" | "audio" | "extras";
  items: { id: TabId; icon: typeof Palette }[];
}[] = [
  {
    groupKey: "general",
    items: [
      { id: "appearance", icon: Palette },
      { id: "position", icon: LayoutGrid },
    ],
  },
  {
    groupKey: "audio",
    items: [
      { id: "mixer", icon: Sliders },
      { id: "eq", icon: AudioWaveform },
    ],
  },
  {
    groupKey: "extras",
    items: [
      { id: "microhud", icon: Clock },
      { id: "fun", icon: Sparkles },
      { id: "system", icon: SettingsIcon },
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
  const [activeTab, setActiveTab] = useState<TabId>("appearance");
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement | null>(null);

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
      const [vol, sess, devs, presets, media] = await Promise.allSettled([
        invoke<number>("get_master_volume"),
        invoke<AudioSessionItem[]>("get_audio_sessions"),
        invoke<AudioDeviceItem[]>("get_audio_devices"),
        invoke<MixerPreset[]>("get_mixer_presets"),
        invoke<MediaState>("get_media_state"),
      ]);
      if (vol.status === "fulfilled" && typeof vol.value === "number") {
        setMasterVolume(vol.value);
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

  // Refresh audio devices & sessions on entering mixer tab (sessions stay live via IPC events)
  useEffect(() => {
    if (activeTab !== "mixer") return;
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
    volumeSchedulerRef.current.scheduleMaster(clamped);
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

  const handleAddPerAppEq = async (app: string, presetId: string) => {
    const nextMap = {
      ...settings.eqPerAppPresets,
      [app]: presetId,
    };
    await onUpdateSettings({ eqPerAppPresets: nextMap });
  };

  const handleUpdatePerAppEq = async (app: string, presetId: string) => {
    const nextMap = {
      ...settings.eqPerAppPresets,
      [app]: presetId,
    };
    await onUpdateSettings({ eqPerAppPresets: nextMap });
  };

  const handleRemovePerAppEq = async (app: string) => {
    const nextMap = { ...settings.eqPerAppPresets };
    delete nextMap[app];
    await onUpdateSettings({ eqPerAppPresets: nextMap });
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
    <div className="flex h-full w-full overflow-hidden text-zinc-100">
      {/* Left Sidebar */}
      <aside className="mica-sidebar flex w-52 shrink-0 flex-col justify-between p-3">
        <div>
          <div className="mb-4 flex items-center gap-2.5 px-2.5 pt-1">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/20 bg-gradient-to-br from-sky-400/30 via-indigo-400/20 to-emerald-400/25 shadow-inner">
              <div className="h-2.5 w-4 rounded-full bg-white/90 shadow-[0_0_8px_rgba(255,255,255,0.8)]" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-white">
                Capsule_P
              </div>
              <div className="text-[10px] text-zinc-400">
                {t.settingsShell.subtitle}
              </div>
            </div>
          </div>

          <nav className="space-y-3.5">
            {NAV_GROUPS.map((group) => (
              <div key={group.groupKey}>
                <div className="mb-1 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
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
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-all ${
                          active
                            ? "bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                            : "text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
                        }`}
                      >
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? "text-sky-400" : "text-zinc-400"
                          }`}
                        />
                        <span className="truncate">
                          {t.settingsShell.nav[item.id]}
                        </span>
                        {active && (
                          <span className="ml-auto h-3 w-1 rounded-full bg-sky-400" />
                        )}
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
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
            >
              <span className="flex items-center gap-1.5 truncate">
                <Globe className="h-3.5 w-3.5 shrink-0 text-sky-400/90" />
                <span className="truncate">{currentLangLabel}</span>
              </span>
            </button>
            {langMenuOpen && (
              <div
                role="listbox"
                aria-label={t.system.languageTitle}
                className="absolute bottom-full left-0 right-0 z-40 mb-1.5 rounded-xl border border-white/15 bg-[#121622]/95 p-1 shadow-[0_14px_32px_rgba(0,0,0,0.55)] backdrop-blur-xl"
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
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                        selected
                          ? "bg-sky-500/20 font-medium text-white"
                          : "text-zinc-300 hover:bg-white/[0.08] hover:text-white"
                      }`}
                    >
                      <span>{opt.label}</span>
                      {selected && (
                        <Check className="h-3 w-3 shrink-0 text-sky-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-2 text-[11px] text-zinc-400">
            <div className="flex items-center justify-between">
              <span>{t.settingsShell.serviceLabel}</span>
              <span
                className={`flex items-center gap-1 ${
                  isBackendConnected ? "text-emerald-400" : "text-amber-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isBackendConnected ? "bg-emerald-400" : "bg-amber-300"
                  }`}
                />
                {isBackendConnected
                  ? t.settingsShell.connected
                  : t.settingsShell.previewMode}
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="custom-scrollbar flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-2xl space-y-5">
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
              sessions={sessions}
              devices={devices}
              mixerPresets={mixerPresets}
              activeMixerPresetId={activeMixerPresetId}
              refreshingAudio={refreshingAudio}
              onRefresh={loadAudioData}
              onMasterVolumeChange={handleMasterVolumeChange}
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
              onToggleEqEnabled={handleToggleEqEnabled}
              onAddPerAppEq={handleAddPerAppEq}
              onUpdatePerAppEq={handleUpdatePerAppEq}
              onRemovePerAppEq={handleRemovePerAppEq}
              onStatusMessage={setEqStatusMsg}
            />
          )}

          {activeTab === "microhud" && (
            <MicroHudTab
              settings={settings}
              onUpdateSettings={onUpdateSettings}
            />
          )}

          {activeTab === "fun" && (
            <FunTab
              settings={settings}
              onToggleWaterdrop={handleToggleWaterdrop}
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
        </div>
      </main>
    </div>
  );
}
