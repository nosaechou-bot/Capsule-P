import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Headphones,
  PhoneCall,
  RefreshCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { GlassBeadSlider, LiquidGlassButton } from "../LiquidGlassSurface";
import {
  AppSettings,
  AudioDeviceItem,
  AudioSessionItem,
  AutoDuckAction,
  MixerPreset,
} from "../../types/ipc";
import { useI18n } from "../../i18n";
import { SettingRow, ToggleSwitch } from "./SettingsShared";

const BUILTIN_MIXER_PRESET_IDS = [
  "focus",
  "gaming",
  "late-night",
  "default",
] as const;

type BuiltinPresetId = (typeof BUILTIN_MIXER_PRESET_IDS)[number];

interface MixerTabProps {
  settings: AppSettings;
  masterVolume: number;
  sessions: AudioSessionItem[];
  devices: AudioDeviceItem[];
  mixerPresets: MixerPreset[];
  activeMixerPresetId: string | null;
  refreshingAudio: boolean;
  onRefresh: () => void;
  onMasterVolumeChange: (val: number) => void;
  onSessionVolumeChange: (sessionId: string, val: number) => void;
  onSessionMuteToggle: (sessionId: string, muted: boolean) => void;
  onSelectDevice: (deviceId: string) => void;
  onApplyMixerPreset: (presetId: string) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export function MixerTab({
  settings,
  masterVolume,
  sessions,
  devices,
  mixerPresets,
  activeMixerPresetId,
  refreshingAudio,
  onRefresh,
  onMasterVolumeChange,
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

  useEffect(() => {
    setAutoDuckDraft(settings.autoDuckLevel);
  }, [settings.autoDuckLevel]);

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

  const builtinPresets = useMemo(
    () =>
      (
        [
          { id: "focus", ...t.mixer.presets.focus },
          { id: "gaming", ...t.mixer.presets.gaming },
          { id: "late-night", ...t.mixer.presets.lateNight },
          { id: "default", ...t.mixer.presets.default },
        ] as { id: BuiltinPresetId; label: string; desc: string }[]
      ),
    [t.mixer.presets]
  );

  const extraMixerPresets = useMemo(() => {
    const builtinIds = new Set<string>(BUILTIN_MIXER_PRESET_IDS);
    return mixerPresets.filter((p) => !builtinIds.has(p.id));
  }, [mixerPresets]);

  return (
    <>
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold tracking-tight text-white">
          {t.mixer.title}
        </h1>
        <LiquidGlassButton
          variant="pill"
          noDropShadow
          bezelWidth={10}
          refractScale={38}
          onClick={onRefresh}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${refreshingAudio ? "animate-spin" : ""}`}
          />
          {t.common.refresh}
        </LiquidGlassButton>
      </header>

      {/* Master Volume & Output Device */}
      <section
        className={`mica-card relative divide-y divide-white/[0.06] rounded-2xl ${
          deviceDropdownOpen ? "z-30" : "z-0"
        }`}
      >
        <div className="p-4">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
              <Volume2 className="h-4 w-4 text-sky-400" />
              {t.mixer.masterVolume}
            </div>
            <span className="w-11 shrink-0 whitespace-nowrap text-right font-mono text-xs tabular-nums text-sky-300">
              {Math.round(masterVolume * 100)}%
            </span>
          </div>
          <GlassBeadSlider
            min={0}
            max={1}
            step={0.01}
            size="lg"
            value={masterVolume}
            accentColor="rgba(56, 189, 248, 0.92)"
            onChange={onMasterVolumeChange}
            ariaLabel={t.mixer.masterVolume}
            className="w-full"
          />
        </div>

        <div className="p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-zinc-100">
            <Headphones className="h-4 w-4 text-sky-400" />
            {t.mixer.outputDevice}
          </div>
          <div ref={deviceDropdownRef} className="relative">
            <button
              type="button"
              onClick={() => setDeviceDropdownOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={deviceDropdownOpen}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.1] bg-zinc-900/75 px-3 py-2 text-left text-xs text-zinc-100 transition hover:border-white/20 focus:border-sky-400/70 focus:outline-none"
            >
              <span className="truncate">
                {activeDevice
                  ? `${activeDevice.name}${activeDevice.isDefault ? ` (${t.common.defaultBadge})` : ""}`
                  : t.mixer.noOutputDevice}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200 ${
                  deviceDropdownOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {deviceDropdownOpen && (
              <div
                role="listbox"
                aria-label={t.mixer.outputDeviceAria}
                className="custom-scrollbar absolute left-0 right-0 z-30 mt-1.5 max-h-48 overflow-y-auto rounded-xl border border-white/15 bg-[#121622]/95 p-1 shadow-[0_14px_32px_rgba(0,0,0,0.55)] backdrop-blur-xl"
              >
                {devices.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-zinc-400">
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
                            ? "bg-sky-500/20 font-medium text-white"
                            : "text-zinc-300 hover:bg-white/[0.08] hover:text-white"
                        }`}
                      >
                        <span className="truncate">
                          {d.name}
                          {d.isDefault ? ` (${t.common.defaultBadge})` : ""}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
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

      {/* Built-in Mixer Presets */}
      <div className="space-y-2">
        <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t.mixer.presetsSection}
        </h2>
        <section className="mica-card rounded-2xl p-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {builtinPresets.map((preset) => {
              const active = activeMixerPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onApplyMixerPreset(preset.id)}
                  className={`rounded-xl border p-2.5 text-left transition-all ${
                    active
                      ? "border-sky-400/70 bg-sky-400/15"
                      : "border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.05]"
                  }`}
                >
                  <div className="text-xs font-semibold text-white">
                    {preset.label}
                  </div>
                  <div className="mt-0.5 text-[10px] text-zinc-400">
                    {preset.desc}
                  </div>
                </button>
              );
            })}
          </div>

          {extraMixerPresets.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-white/[0.06] pt-2.5">
              {extraMixerPresets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onApplyMixerPreset(p.id)}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-white/10"
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Live Per-App Volume Mixer */}
      <div className="space-y-2">
        <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t.mixer.appsSection}
        </h2>
        <section className="mica-card rounded-2xl">
          {sessions.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-zinc-500">
              {t.mixer.noActiveApps}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center gap-3 px-4 py-3"
                >
                  <LiquidGlassButton
                    variant="circle"
                    noDropShadow
                    bezelWidth={9}
                    refractScale={36}
                    onClick={() => onSessionMuteToggle(s.id, !s.muted)}
                    title={s.muted ? t.mixer.unmute : t.mixer.mute}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                      s.muted ? "!text-rose-300" : ""
                    }`}
                    style={
                      s.muted
                        ? { background: "rgba(244, 63, 94, 0.22)" }
                        : undefined
                    }
                  >
                    {s.muted ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </LiquidGlassButton>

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
                      <span className="w-12 shrink-0 whitespace-nowrap text-right font-mono text-[11px] tabular-nums text-zinc-400">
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
                      accentColor="rgba(56, 189, 248, 0.92)"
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
        <h2 className="flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <PhoneCall className="h-3.5 w-3.5 text-sky-400" />
          {t.mixer.autoDuckSection}
        </h2>
        <section className="mica-card divide-y divide-white/[0.06] rounded-2xl px-4 py-3">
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
                <div className="flex rounded-lg border border-white/10 bg-black/30 p-0.5">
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
                          ? "bg-sky-500/85 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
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
                    <span className="w-10 shrink-0 whitespace-nowrap text-right font-mono tabular-nums text-sky-300">
                      {Math.round(autoDuckDraft * 100)}%
                    </span>
                  </div>
                  <GlassBeadSlider
                    min={0.05}
                    max={0.8}
                    step={0.05}
                    size="lg"
                    value={autoDuckDraft}
                    accentColor="rgba(56, 189, 248, 0.92)"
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
