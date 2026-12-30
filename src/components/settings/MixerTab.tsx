import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Headphones,
  Pencil,
  PhoneCall,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { GlassBeadSlider } from "../LiquidGlassControls";
import {
  AppSettings,
  AudioDeviceItem,
  AudioSessionItem,
  AutoDuckAction,
  MixerPreset,
} from "../../types/ipc";
import { useI18n } from "../../i18n";
import { SettingRow, SettingsButton, ToggleSwitch } from "./SettingsShared";

const BUILTIN_MIXER_PRESET_IDS = [
  "focus",
  "gaming",
  "late-night",
  "default",
] as const;

type BuiltinPresetId = (typeof BUILTIN_MIXER_PRESET_IDS)[number];

const BUILTIN_MIXER_DEFAULTS: Record<BuiltinPresetId, MixerPreset> = {
  focus: {
    id: "focus",
    name: "專注工作",
    masterVolume: 0.8,
    appVolumes: {
      spotify: 0.6,
      "system sounds": 0,
    },
  },
  gaming: {
    id: "gaming",
    name: "遊戲模式",
    masterVolume: 1.0,
    appVolumes: {
      spotify: 0.3,
      steam: 1.0,
      discord: 0.85,
    },
  },
  "late-night": {
    id: "late-night",
    name: "深夜模式",
    masterVolume: 0.25,
    appVolumes: {},
  },
  default: {
    id: "default",
    name: "還原預設",
    masterVolume: 0.8,
    appVolumes: {
      spotify: 1.0,
      steam: 1.0,
      discord: 1.0,
      "system sounds": 1.0,
    },
  },
};

const APPLE_CARD_CLASS =
  "rounded-[14px] border-[0.5px] border-white/[0.085] bg-[#1C1C1E]";
const APPLE_SECTION_LABEL_CLASS =
  "px-1 text-[11px] font-semibold uppercase tracking-wider text-[#98989D]";
const APPLE_BLUE_SLIDER = "rgba(10, 132, 255, 0.95)";
const APPLE_RED_SLIDER = "rgba(255, 69, 58, 0.8)";

interface PresetDraft {
  mode: "create" | "edit";
  id: string | null;
  isBuiltin: boolean;
  builtinLabel?: string;
  name: string;
  masterVolume: number;
  appVolumes: Record<string, number>;
}

interface PresetStatusFeedback {
  kind: "success" | "error";
  message: string;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isBuiltinPresetId(id: string): id is BuiltinPresetId {
  return (BUILTIN_MIXER_PRESET_IDS as readonly string[]).includes(id);
}

function isBuiltinOverridden(
  preset: MixerPreset | undefined,
  id: BuiltinPresetId
): boolean {
  if (!preset) return false;
  const def = BUILTIN_MIXER_DEFAULTS[id];
  if (Math.abs(preset.masterVolume - def.masterVolume) > 0.005) return true;
  const curEntries = Object.entries(preset.appVolumes).map(([k, v]) => [
    k.toLowerCase(),
    v,
  ] as const);
  const defEntries = Object.entries(def.appVolumes).map(([k, v]) => [
    k.toLowerCase(),
    v,
  ] as const);
  if (curEntries.length !== defEntries.length) return true;
  const defMap = new Map(defEntries);
  for (const [k, v] of curEntries) {
    const dv = defMap.get(k);
    if (dv === undefined || Math.abs(v - dv) > 0.005) return true;
  }
  return false;
}

function buildLiveAppVolumes(
  sessions: AudioSessionItem[]
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const s of sessions) {
    const key = s.name.trim().toLowerCase();
    if (!key) continue;
    result[key] = s.muted ? 0 : Number(s.volume.toFixed(2));
  }
  return result;
}

function generateCustomPresetId(name: string, existingIds: Set<string>): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = slug && !isBuiltinPresetId(slug) ? `custom-${slug}` : "custom";
  if (!existingIds.has(base) && !isBuiltinPresetId(base)) return base;
  let suffix = 2;
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

interface MixerTabProps {
  settings: AppSettings;
  masterVolume: number;
  masterMuted?: boolean;
  sessions: AudioSessionItem[];
  devices: AudioDeviceItem[];
  mixerPresets: MixerPreset[];
  activeMixerPresetId: string | null;
  refreshingAudio: boolean;
  onRefresh: () => void;
  onMasterVolumeChange: (val: number) => void;
  onToggleMasterMute?: () => void;
  onSessionVolumeChange: (sessionId: string, val: number) => void;
  onSessionMuteToggle: (sessionId: string, muted: boolean) => void;
  onSelectDevice: (deviceId: string) => void;
  onApplyMixerPreset: (presetId: string) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function MixerTab({
  settings,
  masterVolume,
  masterMuted = false,
  sessions,
  devices,
  mixerPresets,
  activeMixerPresetId,
  refreshingAudio,
  onRefresh,
  onMasterVolumeChange,
  onToggleMasterMute,
  onSessionVolumeChange,
  onSessionMuteToggle,
  onSelectDevice,
  onApplyMixerPreset,
  onUpdateSettings,
}: MixerTabProps) {
  const t = useI18n(settings.language);
  const [autoDuckDraft, setAutoDuckDraft] = useState<number>(
    settings.autoDuckLevel
  );
  const [deviceDropdownOpen, setDeviceDropdownOpen] = useState(false);
  const deviceDropdownRef = useRef<HTMLDivElement | null>(null);

  // Local fallback presets when running outside Tauri (browser preview)
  const [previewPresets, setPreviewPresets] = useState<MixerPreset[] | null>(
    null
  );
  const [editorDraft, setEditorDraft] = useState<PresetDraft | null>(null);
  const [newAppRuleName, setNewAppRuleName] = useState("");
  const [busyPresetAction, setBusyPresetAction] = useState(false);
  const [presetFeedback, setPresetFeedback] =
    useState<PresetStatusFeedback | null>(null);

  useEffect(() => {
    setAutoDuckDraft(settings.autoDuckLevel);
  }, [settings.autoDuckLevel]);

  useEffect(() => {
    if (!presetFeedback) return;
    const timer = window.setTimeout(() => setPresetFeedback(null), 3200);
    return () => window.clearTimeout(timer);
  }, [presetFeedback]);

  useEffect(() => {
    if (!deviceDropdownOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        deviceDropdownRef.current &&
        !deviceDropdownRef.current.contains(e.target as Node)
      ) {
        setDeviceDropdownOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDeviceDropdownOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [deviceDropdownOpen]);

  const activeDevice = useMemo(
    () => devices.find((d) => d.isDefault) ?? devices[0] ?? null,
    [devices]
  );

  const effectivePresets = useMemo(() => {
    if (previewPresets) return previewPresets;
    return mixerPresets;
  }, [mixerPresets, previewPresets]);

  const presetMap = useMemo(() => {
    const map = new Map<string, MixerPreset>();
    for (const p of effectivePresets) {
      map.set(p.id, p);
    }
    return map;
  }, [effectivePresets]);

  const builtinPresets = useMemo(
    () =>
      (
        [
          { id: "focus", ...t.mixer.presets.focus },
          { id: "gaming", ...t.mixer.presets.gaming },
          { id: "late-night", ...t.mixer.presets.lateNight },
          { id: "default", ...t.mixer.presets.default },
        ] as { id: BuiltinPresetId; label: string; desc: string }[]
      ).map((item) => {
        const live = presetMap.get(item.id) ?? BUILTIN_MIXER_DEFAULTS[item.id];
        return {
          ...item,
          data: live,
          overridden: isBuiltinOverridden(presetMap.get(item.id), item.id),
        };
      }),
    [t.mixer.presets, presetMap]
  );

  const customPresets = useMemo(() => {
    const builtinIds = new Set<string>(BUILTIN_MIXER_PRESET_IDS);
    return effectivePresets.filter((p) => !builtinIds.has(p.id));
  }, [effectivePresets]);

  const availableQuickAddSessions = useMemo(() => {
    if (!editorDraft) return [];
    const existingKeys = new Set(
      Object.keys(editorDraft.appVolumes).map((k) => k.toLowerCase())
    );
    const seen = new Set<string>();
    const list: AudioSessionItem[] = [];
    for (const s of sessions) {
      const key = s.name.trim().toLowerCase();
      if (!key || existingKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      list.push(s);
    }
    return list;
  }, [editorDraft, sessions]);

  const upsertPreviewPreset = (preset: MixerPreset) => {
    setPreviewPresets((prev) => {
      const base = prev ?? (mixerPresets.length > 0 ? [...mixerPresets] : Object.values(BUILTIN_MIXER_DEFAULTS));
      const idx = base.findIndex((p) => p.id === preset.id);
      if (idx >= 0) {
        const next = [...base];
        next[idx] = preset;
        return next;
      }
      return [...base, preset];
    });
  };

  const removePreviewPreset = (presetId: string) => {
    setPreviewPresets((prev) => {
      const base = prev ?? (mixerPresets.length > 0 ? [...mixerPresets] : Object.values(BUILTIN_MIXER_DEFAULTS));
      return base.filter((p) => p.id !== presetId);
    });
  };

  const persistPreset = async (
    preset: MixerPreset,
    displayName: string,
    mode: "saved" | "reset" = "saved"
  ): Promise<boolean> => {
    setBusyPresetAction(true);
    try {
      if (isTauriRuntime()) {
        await invoke("save_mixer_preset", { preset });
        onRefresh();
        setPresetFeedback({
          kind: "success",
          message:
            mode === "reset"
              ? t.mixer.presetStatus.reset(displayName)
              : t.mixer.presetStatus.saved(displayName),
        });
      } else {
        upsertPreviewPreset(preset);
        setPresetFeedback({
          kind: "success",
          message: t.mixer.presetStatus.savedPreview(displayName),
        });
      }
      return true;
    } catch (err) {
      setPresetFeedback({
        kind: "error",
        message: t.mixer.presetStatus.failed(String(err)),
      });
      return false;
    } finally {
      setBusyPresetAction(false);
    }
  };

  const handleSaveCurrentLive = async () => {
    const existingIds = new Set(effectivePresets.map((p) => p.id));
    const existingNames = new Set(
      effectivePresets.map((p) => p.name.trim().toLowerCase())
    );
    let idx = customPresets.length + 1;
    let candidateName = t.mixer.presetDefaultNewName(idx);
    while (existingNames.has(candidateName.trim().toLowerCase())) {
      idx += 1;
      candidateName = t.mixer.presetDefaultNewName(idx);
    }
    const preset: MixerPreset = {
      id: generateCustomPresetId(candidateName, existingIds),
      name: candidateName,
      masterVolume: masterMuted ? 0 : Number(masterVolume.toFixed(2)),
      appVolumes: buildLiveAppVolumes(sessions),
    };
    await persistPreset(preset, preset.name, "saved");
  };

  const openNewPresetEditor = () => {
    setNewAppRuleName("");
    setEditorDraft({
      mode: "create",
      id: null,
      isBuiltin: false,
      name: "",
      masterVolume: masterMuted ? 0 : Number(masterVolume.toFixed(2)),
      appVolumes: {},
    });
  };

  const openEditPresetEditor = (
    preset: MixerPreset,
    isBuiltin: boolean,
    builtinLabel?: string
  ) => {
    setNewAppRuleName("");
    setEditorDraft({
      mode: "edit",
      id: preset.id,
      isBuiltin,
      builtinLabel,
      name: preset.name,
      masterVolume: Number(preset.masterVolume.toFixed(2)),
      appVolumes: { ...preset.appVolumes },
    });
  };

  const handleAddAppRule = (rawName: string, initialVolume = 0.8) => {
    const trimmed = rawName.trim();
    if (!trimmed) return;
    setEditorDraft((prev) => {
      if (!prev) return prev;
      const lower = trimmed.toLowerCase();
      const existingKey = Object.keys(prev.appVolumes).find(
        (k) => k.toLowerCase() === lower
      );
      const targetKey = existingKey ?? lower;
      return {
        ...prev,
        appVolumes: {
          ...prev.appVolumes,
          [targetKey]: Number(Math.max(0, Math.min(1, initialVolume)).toFixed(2)),
        },
      };
    });
    setNewAppRuleName("");
  };

  const handleUpdateDraftAppVolume = (appKey: string, val: number) => {
    setEditorDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        appVolumes: {
          ...prev.appVolumes,
          [appKey]: Number(val.toFixed(2)),
        },
      };
    });
  };

  const handleRemoveDraftAppRule = (appKey: string) => {
    setEditorDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev.appVolumes };
      delete next[appKey];
      return { ...prev, appVolumes: next };
    });
  };

  const handleCaptureLiveIntoDraft = () => {
    setEditorDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        masterVolume: masterMuted ? 0 : Number(masterVolume.toFixed(2)),
        appVolumes: buildLiveAppVolumes(sessions),
      };
    });
  };

  const handleSaveDraft = async () => {
    if (!editorDraft) return;
    const trimmedName = editorDraft.name.trim();
    if (!editorDraft.isBuiltin && !trimmedName) {
      setPresetFeedback({
        kind: "error",
        message: t.mixer.presetStatus.nameRequired,
      });
      return;
    }

    const existingIds = new Set(effectivePresets.map((p) => p.id));
    const id =
      editorDraft.id ?? generateCustomPresetId(trimmedName, existingIds);
    const preset: MixerPreset = {
      id,
      name: editorDraft.isBuiltin ? editorDraft.name : trimmedName,
      masterVolume: Number(
        Math.max(0, Math.min(1, editorDraft.masterVolume)).toFixed(2)
      ),
      appVolumes: { ...editorDraft.appVolumes },
    };

    const displayName = editorDraft.builtinLabel ?? preset.name;
    const ok = await persistPreset(preset, displayName, "saved");
    if (ok) {
      setEditorDraft(null);
    }
  };

  const handleDeleteCustomPreset = async (preset: MixerPreset) => {
    if (isBuiltinPresetId(preset.id)) return;
    setBusyPresetAction(true);
    try {
      if (isTauriRuntime()) {
        await invoke("delete_mixer_preset", { presetId: preset.id });
        onRefresh();
        setPresetFeedback({
          kind: "success",
          message: t.mixer.presetStatus.deleted(preset.name),
        });
      } else {
        removePreviewPreset(preset.id);
        setPresetFeedback({
          kind: "success",
          message: t.mixer.presetStatus.savedPreview(preset.name),
        });
      }
      if (editorDraft?.id === preset.id) {
        setEditorDraft(null);
      }
    } catch (err) {
      setPresetFeedback({
        kind: "error",
        message: t.mixer.presetStatus.failed(String(err)),
      });
    } finally {
      setBusyPresetAction(false);
    }
  };

  const handleResetBuiltinPreset = async (
    id: BuiltinPresetId,
    displayName: string
  ) => {
    const ok = await persistPreset(
      {
        ...BUILTIN_MIXER_DEFAULTS[id],
        appVolumes: { ...BUILTIN_MIXER_DEFAULTS[id].appVolumes },
      },
      displayName,
      "reset"
    );
    if (ok && editorDraft?.id === id) {
      setEditorDraft(null);
    }
  };

  return (
    <>
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.mixer.title}
        </h1>
        <SettingsButton variant="secondary" size="md" onClick={onRefresh}>
          <RefreshCw
            className={`h-3.5 w-3.5 text-[#78BDFF] ${refreshingAudio ? "animate-spin" : ""}`}
          />
          {t.common.refresh}
        </SettingsButton>
      </header>

      {/* Master Volume & Output Device */}
      <section
        className={`${APPLE_CARD_CLASS} relative divide-y divide-white/[0.07] ${
          deviceDropdownOpen ? "z-30" : "z-0"
        }`}
      >
        <div className="p-4">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
              <SettingsButton
                variant={masterMuted ? "danger" : "secondary"}
                size="icon"
                onClick={onToggleMasterMute}
                ariaLabel={masterMuted ? t.mixer.unmute : t.mixer.mute}
                title={masterMuted ? t.mixer.unmute : t.mixer.mute}
                className={masterMuted ? "" : "text-[#78BDFF]"}
              >
                {masterMuted ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </SettingsButton>
              {t.mixer.masterVolume}
            </div>
            <span
              className={`w-12 shrink-0 whitespace-nowrap text-right font-mono text-xs tabular-nums ${
                masterMuted ? "text-[#FF6961]" : "text-[#78BDFF]"
              }`}
            >
              {masterMuted ? t.mixer.muted : `${Math.round(masterVolume * 100)}%`}
            </span>
          </div>
          <GlassBeadSlider
            min={0}
            max={1}
            step={0.01}
            size="lg"
            value={masterMuted ? 0 : masterVolume}
            accentColor={masterMuted ? APPLE_RED_SLIDER : APPLE_BLUE_SLIDER}
            onChange={onMasterVolumeChange}
            ariaLabel={t.mixer.masterVolume}
            className="w-full"
          />
        </div>

        <div className="p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-zinc-100">
            <Headphones className="h-4 w-4 text-[#78BDFF]" />
            {t.mixer.outputDevice}
          </div>
          <div ref={deviceDropdownRef} className="relative">
            <button
              type="button"
              onClick={() => setDeviceDropdownOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={deviceDropdownOpen}
              className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-white/[0.1] bg-[#2C2C2E]/80 px-3 py-2 text-left text-xs text-zinc-100 transition hover:border-white/20 focus:border-[#0A84FF] focus:outline-none"
            >
              <span className="truncate">
                {activeDevice
                  ? `${activeDevice.name}${activeDevice.isDefault ? ` (${t.common.defaultBadge})` : ""}`
                  : t.mixer.noOutputDevice}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-[#98989D] transition-transform duration-200 ${
                  deviceDropdownOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {deviceDropdownOpen && (
              <div
                role="listbox"
                aria-label={t.mixer.outputDeviceAria}
                className="custom-scrollbar absolute left-0 right-0 z-30 mt-1.5 max-h-48 overflow-y-auto rounded-[12px] border-[0.5px] border-white/[0.14] bg-[#242426] p-1 shadow-[0_14px_32px_rgba(0,0,0,0.55)]"
              >
                {devices.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-[#98989D]">
                    {t.mixer.noOutputDevice}
                  </div>
                ) : (
                  devices.map((d) => {
                    const selected = d.id === activeDevice?.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onSelectDevice(d.id);
                          setDeviceDropdownOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                          selected
                            ? "bg-[#0A84FF]/20 font-medium text-white"
                            : "text-zinc-300 hover:bg-white/[0.07] hover:text-white"
                        }`}
                      >
                        <span className="truncate">
                          {d.name}
                          {d.isDefault ? ` (${t.common.defaultBadge})` : ""}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[#78BDFF]" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Mixer Presets (Built-in + Custom + Inline Editor) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={APPLE_SECTION_LABEL_CLASS}>
            {t.mixer.presetsSection}
          </h2>
          <div className="flex items-center gap-1.5">
            <SettingsButton
              variant="secondary"
              size="sm"
              disabled={busyPresetAction}
              onClick={handleSaveCurrentLive}
            >
              <BookmarkPlus className="h-3 w-3 text-[#78BDFF]" />
              {t.mixer.saveCurrentPreset}
            </SettingsButton>
            <SettingsButton
              variant="primary"
              size="sm"
              disabled={busyPresetAction}
              onClick={openNewPresetEditor}
            >
              <Plus className="h-3 w-3" />
              {t.mixer.newPreset}
            </SettingsButton>
          </div>
        </div>

        <section className={`${APPLE_CARD_CLASS} p-3.5`}>
          {/* Built-in Presets Grid */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {builtinPresets.map((preset) => {
              const active = activeMixerPresetId === preset.id;
              const appCount = Object.keys(preset.data.appVolumes).length;
              return (
                <div
                  key={preset.id}
                  onClick={() => onApplyMixerPreset(preset.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onApplyMixerPreset(preset.id);
                    }
                  }}
                  className={`group relative cursor-pointer rounded-[11px] border p-2.5 text-left transition-all ${
                    active
                      ? "border-[#0A84FF]/75 bg-[#0A84FF]/15"
                      : "border-white/[0.07] bg-white/[0.03] hover:border-white/[0.16] hover:bg-white/[0.06]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-xs font-semibold text-white">
                        {preset.label}
                      </span>
                      {preset.overridden && (
                        <span className="shrink-0 rounded bg-[#0A84FF]/20 px-1 py-0.5 text-[9px] font-medium leading-none text-[#78BDFF]">
                          {t.mixer.editedBadge}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditPresetEditor(preset.data, true, preset.label);
                      }}
                      title={t.mixer.editPresetTitle}
                      aria-label={t.mixer.editBuiltinTitle(preset.label)}
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[#98989D] opacity-70 transition hover:bg-white/[0.1] hover:text-white group-hover:opacity-100"
                    >
                      <Pencil className="h-2.5 w-2.5" />
                    </button>
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-[#98989D]">
                    {preset.overridden
                      ? t.mixer.presetSummary(
                          Math.round(preset.data.masterVolume * 100),
                          appCount
                        )
                      : preset.desc}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Custom User Presets */}
          {customPresets.length > 0 && (
            <div className="mt-3 border-t border-white/[0.07] pt-3">
              <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[#98989D]">
                {t.mixer.customPresetsLabel}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {customPresets.map((p) => {
                  const active = activeMixerPresetId === p.id;
                  const appCount = Object.keys(p.appVolumes).length;
                  return (
                    <div
                      key={p.id}
                      onClick={() => onApplyMixerPreset(p.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onApplyMixerPreset(p.id);
                        }
                      }}
                      className={`group flex cursor-pointer items-center justify-between gap-2 rounded-[11px] border px-3 py-2 text-left transition-all ${
                        active
                          ? "border-[#0A84FF]/75 bg-[#0A84FF]/15"
                          : "border-white/[0.07] bg-white/[0.03] hover:border-white/[0.16] hover:bg-white/[0.06]"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-white">
                          {p.name}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-[#98989D]">
                          {t.mixer.presetSummary(
                            Math.round(p.masterVolume * 100),
                            appCount
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditPresetEditor(p, false);
                          }}
                          title={t.mixer.editPresetTitle}
                          aria-label={`${t.mixer.editPresetTitle} ${p.name}`}
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[#98989D] transition hover:bg-white/[0.1] hover:text-white"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={busyPresetAction}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteCustomPreset(p);
                          }}
                          title={t.mixer.presetDelete}
                          aria-label={`${t.mixer.presetDelete} ${p.name}`}
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[#98989D] transition hover:bg-[#FF453A]/15 hover:text-[#FF6961] disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inline Preset Editor Drawer */}
          {editorDraft && (
            <div className="mt-3.5 rounded-[12px] border-[0.5px] border-white/[0.1] bg-[#242426] p-3.5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-white">
                  {editorDraft.mode === "create"
                    ? t.mixer.newPresetTitle
                    : editorDraft.isBuiltin
                      ? t.mixer.editBuiltinTitle(
                          editorDraft.builtinLabel ?? editorDraft.name
                        )
                      : t.mixer.editPresetTitle}
                </div>
                <button
                  type="button"
                  onClick={() => setEditorDraft(null)}
                  aria-label={t.common.cancel}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-[#98989D] transition hover:bg-white/[0.08] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="space-y-3.5">
                {/* Preset Name (editable for custom presets) */}
                {!editorDraft.isBuiltin && (
                  <div>
                    <label className="mb-1.5 block text-[11px] font-medium text-[#98989D]">
                      {t.mixer.presetNameLabel}
                    </label>
                    <input
                      type="text"
                      value={editorDraft.name}
                      onChange={(e) =>
                        setEditorDraft((prev) =>
                          prev ? { ...prev, name: e.target.value } : prev
                        )
                      }
                      placeholder={t.mixer.presetNamePlaceholder}
                      className="w-full rounded-[9px] border border-white/[0.1] bg-[#1C1C1E] px-3 py-1.5 text-xs text-white placeholder:text-[#636366] focus:border-[#0A84FF] focus:outline-none"
                    />
                  </div>
                )}

                {/* Master Volume Slider */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-[11px] font-medium text-[#98989D]">
                      {t.mixer.presetMasterLabel}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#78BDFF]">
                      {Math.round(editorDraft.masterVolume * 100)}%
                    </span>
                  </div>
                  <GlassBeadSlider
                    min={0}
                    max={1}
                    step={0.01}
                    size="md"
                    value={editorDraft.masterVolume}
                    accentColor={APPLE_BLUE_SLIDER}
                    onChange={(val) =>
                      setEditorDraft((prev) =>
                        prev ? { ...prev, masterVolume: val } : prev
                      )
                    }
                    ariaLabel={t.mixer.presetMasterLabel}
                    className="w-full"
                  />
                </div>

                {/* Per-App Volume Rules */}
                <div className="space-y-2 border-t border-white/[0.07] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#98989D]">
                      {t.mixer.presetAppRulesLabel}
                    </span>
                    <button
                      type="button"
                      onClick={handleCaptureLiveIntoDraft}
                      className="flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium text-[#78BDFF] transition hover:bg-[#0A84FF]/15"
                    >
                      <BookmarkPlus className="h-3 w-3" />
                      {t.mixer.presetCaptureLive}
                    </button>
                  </div>

                  {Object.keys(editorDraft.appVolumes).length === 0 ? (
                    <div className="rounded-[9px] border border-dashed border-white/[0.09] px-3 py-2.5 text-center text-[11px] text-[#8E8E93]">
                      {t.mixer.presetNoAppRules}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {Object.entries(editorDraft.appVolumes).map(
                        ([appKey, vol]) => (
                          <div
                            key={appKey}
                            className="flex items-center gap-2.5 rounded-[9px] bg-[#1C1C1E] px-3 py-2"
                          >
                            <span
                              className="w-24 shrink-0 truncate text-xs font-medium text-zinc-200"
                              title={appKey}
                            >
                              {appKey}
                            </span>
                            <GlassBeadSlider
                              min={0}
                              max={1}
                              step={0.01}
                              size="md"
                              value={vol}
                              accentColor={
                                vol <= 0.001
                                  ? APPLE_RED_SLIDER
                                  : APPLE_BLUE_SLIDER
                              }
                              onChange={(v) =>
                                handleUpdateDraftAppVolume(appKey, v)
                              }
                              ariaLabel={t.mixer.appVolumeAria(appKey)}
                              className="min-w-0 flex-1"
                            />
                            <span
                              className={`w-10 shrink-0 text-right font-mono text-[11px] tabular-nums ${
                                vol <= 0.001
                                  ? "text-[#FF6961]"
                                  : "text-[#98989D]"
                              }`}
                            >
                              {vol <= 0.001
                                ? t.mixer.muted
                                : `${Math.round(vol * 100)}%`}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftAppRule(appKey)}
                              aria-label={`${t.common.remove} ${appKey}`}
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#8E8E93] transition hover:bg-[#FF453A]/15 hover:text-[#FF6961]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {/* Quick-add from currently active audio sessions */}
                  {availableQuickAddSessions.length > 0 && (
                    <div className="pt-1">
                      <div className="mb-1.5 text-[10px] text-[#8E8E93]">
                        {t.mixer.presetQuickAddActive}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {availableQuickAddSessions.map((s) => {
                          const liveVol = s.muted ? 0 : s.volume;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => handleAddAppRule(s.name, liveVol)}
                              className="flex items-center gap-1 rounded-full border border-white/[0.1] bg-[#1C1C1E] px-2.5 py-1 text-[11px] text-zinc-200 transition hover:border-[#0A84FF]/60 hover:bg-[#0A84FF]/15 hover:text-white"
                            >
                              <Plus className="h-2.5 w-2.5 text-[#78BDFF]" />
                              <span className="max-w-[110px] truncate">
                                {s.name}
                              </span>
                              <span className="font-mono text-[10px] text-[#98989D]">
                                {Math.round(liveVol * 100)}%
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Manual custom app name input */}
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={newAppRuleName}
                      onChange={(e) => setNewAppRuleName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddAppRule(newAppRuleName);
                        }
                      }}
                      placeholder={t.mixer.presetAppInputPlaceholder}
                      className="min-w-0 flex-1 rounded-[9px] border border-white/[0.1] bg-[#1C1C1E] px-3 py-1.5 text-xs text-white placeholder:text-[#636366] focus:border-[#0A84FF] focus:outline-none"
                    />
                    <SettingsButton
                      variant="secondary"
                      size="md"
                      disabled={!newAppRuleName.trim()}
                      onClick={() => handleAddAppRule(newAppRuleName)}
                      className="px-2.5"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {t.common.add}
                    </SettingsButton>
                  </div>
                </div>

                {/* Editor Footer Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
                  <div>
                    {editorDraft.mode === "edit" &&
                      editorDraft.isBuiltin &&
                      editorDraft.id &&
                      isBuiltinPresetId(editorDraft.id) && (
                        <SettingsButton
                          variant="ghost"
                          size="md"
                          disabled={busyPresetAction}
                          onClick={() =>
                            handleResetBuiltinPreset(
                              editorDraft.id as BuiltinPresetId,
                              editorDraft.builtinLabel ?? editorDraft.name
                            )
                          }
                          className="px-2.5"
                        >
                          <RotateCcw className="h-3 w-3" />
                          {t.mixer.presetResetDefault}
                        </SettingsButton>
                      )}
                    {editorDraft.mode === "edit" &&
                      !editorDraft.isBuiltin &&
                      editorDraft.id && (
                        <SettingsButton
                          variant="danger"
                          size="md"
                          disabled={busyPresetAction}
                          onClick={() => {
                            const target = customPresets.find(
                              (p) => p.id === editorDraft.id
                            );
                            if (target) handleDeleteCustomPreset(target);
                          }}
                          className="px-2.5"
                        >
                          <Trash2 className="h-3 w-3" />
                          {t.mixer.presetDelete}
                        </SettingsButton>
                      )}
                  </div>

                  <div className="flex items-center gap-2">
                    <SettingsButton
                      variant="secondary"
                      size="md"
                      onClick={() => setEditorDraft(null)}
                    >
                      {t.common.cancel}
                    </SettingsButton>
                    <SettingsButton
                      variant="primary"
                      size="md"
                      disabled={busyPresetAction}
                      onClick={handleSaveDraft}
                      className="px-3.5"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {t.mixer.presetSave}
                    </SettingsButton>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Status Feedback Toast */}
          {presetFeedback && (
            <div
              className={`mt-2.5 rounded-lg px-3 py-1.5 text-[11px] font-medium ${
                presetFeedback.kind === "error"
                  ? "bg-[#FF453A]/15 text-[#FF6961]"
                  : "bg-[#0A84FF]/15 text-[#78BDFF]"
              }`}
            >
              {presetFeedback.message}
            </div>
          )}
        </section>
      </div>

      {/* Live Per-App Volume Mixer */}
      <div className="space-y-2">
        <h2 className={APPLE_SECTION_LABEL_CLASS}>{t.mixer.appsSection}</h2>
        <section className={APPLE_CARD_CLASS}>
          {sessions.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#8E8E93]">
              {t.mixer.noActiveApps}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.07]">
              {sessions.map((s) => (
                <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                  <SettingsButton
                    variant={s.muted ? "danger" : "secondary"}
                    size="icon"
                    onClick={() => onSessionMuteToggle(s.id, !s.muted)}
                    title={s.muted ? t.mixer.unmute : t.mixer.mute}
                    ariaLabel={`${s.name} ${s.muted ? t.mixer.unmute : t.mixer.mute}`}
                  >
                    {s.muted ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </SettingsButton>

                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex min-h-[18px] items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-zinc-100">
                          {s.name}
                        </span>
                        {s.isCommunication && (
                          <span className="shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] leading-none text-amber-300">
                            {t.mixer.callBadge}
                          </span>
                        )}
                      </div>
                      <span className="w-12 shrink-0 whitespace-nowrap text-right font-mono text-[11px] tabular-nums text-[#98989D]">
                        {s.muted
                          ? t.mixer.muted
                          : `${Math.round(s.volume * 100)}%`}
                      </span>
                    </div>
                    <GlassBeadSlider
                      min={0}
                      max={1}
                      step={0.01}
                      size="md"
                      value={s.muted ? 0 : s.volume}
                      accentColor={APPLE_BLUE_SLIDER}
                      onChange={(val) => onSessionVolumeChange(s.id, val)}
                      ariaLabel={t.mixer.appVolumeAria(s.name)}
                      className="w-full"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Call Auto-Duck */}
      <div className="space-y-2">
        <h2
          className={`flex items-center gap-1.5 ${APPLE_SECTION_LABEL_CLASS}`}
        >
          <PhoneCall className="h-3.5 w-3.5 text-[#78BDFF]" />
          {t.mixer.autoDuckSection}
        </h2>
        <section
          className={`${APPLE_CARD_CLASS} divide-y divide-white/[0.07] px-4 py-3`}
        >
          <SettingRow
            title={t.mixer.autoDuckTitle}
            description={t.mixer.autoDuckDesc}
          >
            <ToggleSwitch
              checked={settings.autoDuckOnCall}
              onChange={(v) => onUpdateSettings({ autoDuckOnCall: v })}
              ariaLabel={t.mixer.autoDuckTitle}
            />
          </SettingRow>

          {settings.autoDuckOnCall && (
            <>
              <div className="flex items-center justify-between py-3">
                <span className="text-sm text-zinc-200">
                  {t.mixer.autoDuckActionLabel}
                </span>
                <div className="flex rounded-lg border border-white/[0.08] bg-black/30 p-0.5">
                  {(
                    [
                      { id: "duck", label: t.mixer.autoDuckActions.duck },
                      { id: "pause", label: t.mixer.autoDuckActions.pause },
                    ] as { id: AutoDuckAction; label: string }[]
                  ).map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ autoDuckAction: act.id })
                      }
                      className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                        settings.autoDuckAction === act.id
                          ? "bg-[#0A84FF] text-white"
                          : "text-[#98989D] hover:text-zinc-200"
                      }`}
                    >
                      {act.label}
                    </button>
                  ))}
                </div>
              </div>

              {settings.autoDuckAction === "duck" && (
                <div className="py-3.5">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="text-zinc-200">
                      {t.mixer.autoDuckLevelLabel}
                    </span>
                    <span className="w-10 shrink-0 whitespace-nowrap text-right font-mono tabular-nums text-[#78BDFF]">
                      {Math.round(autoDuckDraft * 100)}%
                    </span>
                  </div>
                  <GlassBeadSlider
                    min={0.05}
                    max={0.8}
                    step={0.05}
                    size="lg"
                    value={autoDuckDraft}
                    accentColor={APPLE_BLUE_SLIDER}
                    onChange={(val) => setAutoDuckDraft(val)}
                    onCommit={(val) =>
                      onUpdateSettings({
                        autoDuckLevel: Number(val.toFixed(2)),
                      })
                    }
                    ariaLabel={t.mixer.autoDuckLevelLabel}
                    className="w-full"
                  />
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </>
  );
}
