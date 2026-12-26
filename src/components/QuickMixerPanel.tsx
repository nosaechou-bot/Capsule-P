import React, { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import {
  Check,
  ChevronDown,
  Headphones,
  Moon,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  EQ_PRESET_LABELS,
  type AppLanguage,
  type AudioDeviceItem,
  type AudioSessionItem,
  type EqPreset,
  type InkMode,
  type MixerPreset,
  type ThemeMode,
} from "../types/ipc";
import { useI18n } from "../i18n";
import type { DynamicPalette } from "../utils/colorExtract";
import {
  formatTime,
  type SleepTimerPresetKey,
  type SleepTimerUiState,
} from "../utils/capsuleLogic";
import {
  GlassBeadSlider,
  LIQUID_PILL_SPRING,
  LIQUID_POPOVER_SPRING,
  LiquidGlassButton,
  LiquidGlassSurface,
} from "./LiquidGlassSurface";

export interface QuickMixerPanelProps {
  theme?: ThemeMode;
  language?: AppLanguage;
  palette?: DynamicPalette;
  accentColor: string;
  inkMode?: InkMode;
  refractEnabled?: boolean;
  masterVolume: number;
  masterMuted: boolean;
  sessions: AudioSessionItem[];
  devices: AudioDeviceItem[];
  mixerPresets: MixerPreset[];
  activeMixerPresetId: string;
  eqPresets: EqPreset[];
  activeEqPresetId: string;
  sleepTimer: SleepTimerUiState;
  onMasterChange: (volume: number) => void;
  onToggleMasterMute: () => void;
  onSessionVolume: (sessionId: string, volume: number) => void;
  onSessionMute: (sessionId: string, muted: boolean) => void;
  onApplyMixerPreset: (presetId: string) => void;
  onSelectDevice: (deviceId: string) => void;
  onCycleEqPreset: () => void;
  onSetSleepTimer: (preset: SleepTimerPresetKey) => void;
}

/**
 * Shared 4-column grid for both Master and Per-App volume channels so mute buttons,
 * labels, slider tracks (start/end X), and percentage readouts align on exact vertical axes.
 */
const VOLUME_CHANNEL_ROW_CLASS =
  "grid min-w-0 shrink-0 grid-cols-[24px_56px_minmax(0,1fr)_34px] items-center gap-x-2 px-0.5";

export const QuickMixerPanel: React.FC<QuickMixerPanelProps> = React.memo(({
  theme = "liquid-glass",
  language,
  palette,
  accentColor,
  inkMode = "light",
  refractEnabled = true,
  masterVolume,
  masterMuted,
  sessions,
  devices,
  mixerPresets,
  activeMixerPresetId,
  eqPresets,
  activeEqPresetId,
  sleepTimer,
  onMasterChange,
  onToggleMasterMute,
  onSessionVolume,
  onSessionMute,
  onApplyMixerPreset,
  onSelectDevice,
  onCycleEqPreset,
  onSetSleepTimer,
}) => {
  const t = useI18n(language);
  const layoutScopeId = useId();
  // Defer shared-layout pill animation until after capsule unfold settles so pills
  // never fly in vertically from a stale or pre-expand Y coordinate when opening the tab.
  const [pillsReady, setPillsReady] = useState(false);
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const deviceMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setPillsReady(true), 340);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!deviceMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (deviceMenuRef.current && !deviceMenuRef.current.contains(e.target as Node)) {
        setDeviceMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDeviceMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [deviceMenuOpen]);

  const activeEq = eqPresets.find((p) => p.id === activeEqPresetId) ?? eqPresets[0];
  const activeEqLabel = activeEq
    ? t.eq.presetLabels[activeEq.id] ?? EQ_PRESET_LABELS[activeEq.id] ?? activeEq.name
    : "EQ";

  const presetLabelById: Record<string, string> = {
    focus: t.capsule.quickMixer.presets.focus,
    gaming: t.capsule.quickMixer.presets.gaming,
    "late-night": t.capsule.quickMixer.presets.lateNight,
    default: t.capsule.quickMixer.presets.default,
  };
  const builtinMixerPills: { id: string; label: string }[] = [
    { id: "focus", label: t.capsule.quickMixer.presets.focus },
    { id: "gaming", label: t.capsule.quickMixer.presets.gaming },
    { id: "late-night", label: t.capsule.quickMixer.presets.lateNight },
    { id: "default", label: t.capsule.quickMixer.presets.default },
  ];
  const sleepPresetItems: { key: SleepTimerPresetKey; label: string }[] = [
    { key: "eot", label: t.capsule.quickMixer.sleepPresets.eot },
    { key: "15m", label: t.capsule.quickMixer.sleepPresets.m15 },
    { key: "30m", label: t.capsule.quickMixer.sleepPresets.m30 },
    { key: "off", label: t.capsule.quickMixer.sleepPresets.off },
  ];

  const presetPills =
    mixerPresets.length > 0
      ? mixerPresets.slice(0, 4).map((p) => ({ id: p.id, label: presetLabelById[p.id] ?? p.name }))
      : builtinMixerPills;

  const activeDevice = devices.find((d) => d.isDefault) ?? devices[0] ?? null;
  const activeDeviceLabel = activeDevice?.name || t.capsule.quickMixer.systemDefaultOutput;
  const sleepStatusLabel = !sleepTimer.active
    ? null
    : sleepTimer.fadingOut
      ? t.capsule.quickMixer.sleepFading
      : sleepTimer.afterCurrentTrack
        ? t.capsule.quickMixer.sleepAfterTrack
        : t.capsule.quickMixer.sleepRemaining(formatTime(sleepTimer.remainingSecs));

  return (
    <LayoutGroup id={`quick-mixer-${layoutScopeId}`}>
      <div className="flex min-w-0 flex-col gap-1.5 pt-0.5 lg-text-primary">
        {/* Frameless Master Volume Channel */}
        <div className={VOLUME_CHANNEL_ROW_CLASS}>
          <LiquidGlassButton
            variant="circle"
            inkMode={inkMode}
            noDropShadow
            refractEnabled={refractEnabled}
            bezelWidth={9}
            refractScale={36}
            onClick={onToggleMasterMute}
            className="flex h-6 w-6 items-center justify-center justify-self-center rounded-full"
            title={t.capsule.masterMuteTitle}
          >
            {masterMuted ? (
              <VolumeX className="h-3.5 w-3.5 text-rose-500" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" style={{ color: accentColor }} />
            )}
          </LiquidGlassButton>
          <span className="truncate whitespace-nowrap text-left text-[11px] font-semibold leading-none tracking-[-0.01em] lg-text-primary">
            {t.capsule.quickMixer.masterVolume}
          </span>
          <GlassBeadSlider
            value={masterVolume}
            min={0}
            max={1}
            step={0.01}
            compact
            accentColor={accentColor}
            inkMode={inkMode}
            onChange={onMasterChange}
            ariaLabel={t.capsule.quickMixer.masterVolume}
            className="w-full min-w-0"
          />
          <span className="whitespace-nowrap text-right text-[10.5px] font-medium leading-none tabular-nums lg-text-secondary">
            {Math.round(masterVolume * 100)}%
          </span>
        </div>

        {/* Scrollable Per-App Volume Sliders (up to 5 visible without scrolling, zero native scrollbars) */}
        {sessions.length > 0 && (
          <div
            className={`capsule-no-scrollbar flex max-h-[144px] flex-col gap-1 overflow-x-hidden overflow-y-auto ${
              sessions.length > 5 ? "lg-scroll-edge-mask py-1.5" : "py-0.5"
            }`}
          >
            {sessions.map((session) => (
              <div key={session.id} className={VOLUME_CHANNEL_ROW_CLASS}>
                <LiquidGlassButton
                  variant="circle"
                  inkMode={inkMode}
                  noDropShadow
                  refractEnabled={refractEnabled}
                  bezelWidth={9}
                  refractScale={36}
                  onClick={() => onSessionMute(session.id, !session.muted)}
                  className="flex h-6 w-6 items-center justify-center justify-self-center rounded-full"
                  title={session.muted ? t.capsule.quickMixer.unmute : t.capsule.quickMixer.mute}
                >
                  {session.muted ? (
                    <VolumeX className="h-3 w-3 text-rose-500" />
                  ) : (
                    <Volume2 className="h-3 w-3" />
                  )}
                </LiquidGlassButton>
                <span
                  className="truncate text-left text-[10.5px] font-medium leading-none lg-text-secondary"
                  title={session.name}
                >
                  {session.name}
                </span>
                <GlassBeadSlider
                  value={session.muted ? 0 : session.volume}
                  min={0}
                  max={1}
                  step={0.01}
                  compact
                  accentColor={accentColor}
                  inkMode={inkMode}
                  onChange={(v) => onSessionVolume(session.id, v)}
                  ariaLabel={`${session.name} volume`}
                  className="w-full min-w-0"
                />
                <span className="whitespace-nowrap text-right text-[10.5px] font-medium leading-none tabular-nums lg-text-muted">
                  {session.muted ? "0%" : `${Math.round(session.volume * 100)}%`}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Scene Presets Segmented Groove + EQ Cycle Pill */}
        <div className="lg-divider flex min-w-0 items-center justify-between gap-1 border-t pt-1.5">
          <div className="lg-groove flex min-w-0 shrink items-center gap-0.5 rounded-full p-[2.5px]">
            {presetPills.map((pill) => {
              const active = activeMixerPresetId === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => onApplyMixerPreset(pill.id)}
                  className={`relative z-10 shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    active ? "lg-text-primary" : "lg-text-secondary hover:opacity-100"
                  }`}
                >
                  {active &&
                    (pillsReady ? (
                      <motion.span
                        initial={false}
                        layout="position"
                        layoutId={`lg-mixer-preset-pill-${layoutScopeId}`}
                        transition={LIQUID_PILL_SPRING}
                        className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                      />
                    ) : (
                      <span className="lg-sliding-pill absolute inset-0 -z-10 rounded-full" />
                    ))}
                  <span>{pill.label}</span>
                </button>
              );
            })}
          </div>

          <LiquidGlassButton
            variant="pill"
            inkMode={inkMode}
            noDropShadow
            refractEnabled={refractEnabled}
            bezelWidth={9}
            refractScale={38}
            onClick={onCycleEqPreset}
            className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10px] font-medium"
            title={t.capsule.quickMixer.cycleEqTitle}
          >
            <SlidersHorizontal className="h-2.5 w-2.5 shrink-0" style={{ color: accentColor }} />
            <span>{activeEqLabel}</span>
          </LiquidGlassButton>
        </div>

        {/* Custom Liquid Glass Output Device Selector & Backend-Synced Sleep Timer */}
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          <div ref={deviceMenuRef} className="relative min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setDeviceMenuOpen((open) => !open)}
              aria-label={t.capsule.quickMixer.outputDevice}
              aria-haspopup="listbox"
              aria-expanded={deviceMenuOpen}
              className="lg-groove flex h-[24px] w-full min-w-0 items-center gap-1.5 rounded-full px-2 text-left transition-opacity hover:opacity-95"
              title={activeDeviceLabel}
            >
              <Headphones className="h-3 w-3 shrink-0 lg-text-secondary" />
              <span className="min-w-0 flex-1 truncate text-[10px] font-medium lg-text-primary">
                {activeDeviceLabel}
              </span>
              <ChevronDown
                className={`h-2.5 w-2.5 shrink-0 lg-text-muted transition-transform duration-200 ${
                  deviceMenuOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            <AnimatePresence>
              {deviceMenuOpen && (
                <motion.div
                  role="listbox"
                  aria-label={t.capsule.quickMixer.outputDeviceListAria}
                  initial={{ opacity: 0, scale: 0.9, y: 4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.9, y: 4 }}
                  transition={LIQUID_POPOVER_SPRING}
                  style={{
                    transformOrigin: "bottom left",
                    bottom: "calc(100% + 6px)",
                  }}
                  className="absolute left-0 z-50 w-[216px]"
                >
                  <LiquidGlassSurface
                    theme={theme}
                    dynamicPalette={palette}
                    borderRadius={16}
                    disableRefraction
                    className="w-full p-1.5"
                    style={{
                      background:
                        inkMode === "dark"
                          ? "rgba(246, 249, 255, 0.92)"
                          : "rgba(18, 22, 32, 0.92)",
                      backdropFilter: "blur(18px) saturate(180%)",
                    }}
                  >
                    <div className="mb-1 flex items-center justify-between px-2 pt-0.5">
                      <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] lg-text-muted">
                        {t.capsule.quickMixer.outputDevice}
                      </span>
                      {devices.length > 0 && (
                        <span className="text-[9.5px] tabular-nums lg-text-muted">
                          {devices.length}
                        </span>
                      )}
                    </div>
                    <div className="capsule-no-scrollbar flex max-h-[116px] flex-col gap-0.5 overflow-y-auto overflow-x-hidden">
                      {devices.length === 0 ? (
                        <div className="flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-[10.5px] lg-text-muted">
                          <Headphones className="h-3 w-3 shrink-0" />
                          <span>{t.capsule.quickMixer.systemDefaultOutput}</span>
                        </div>
                      ) : (
                        devices.map((dev) => {
                          const selected = dev.id === activeDevice?.id;
                          return (
                            <button
                              key={dev.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              onClick={() => {
                                onSelectDevice(dev.id);
                                setDeviceMenuOpen(false);
                              }}
                              className={`flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-[10.5px] transition-colors ${
                                selected
                                  ? "lg-chip-active font-semibold lg-text-primary"
                                  : "lg-hover-surface lg-text-secondary"
                              }`}
                            >
                              <Headphones
                                className="h-3 w-3 shrink-0"
                                style={{ color: selected ? accentColor : undefined }}
                              />
                              <span className="min-w-0 flex-1 truncate">{dev.name}</span>
                              {selected && (
                                <Check
                                  className="h-3 w-3 shrink-0"
                                  style={{ color: accentColor }}
                                />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </LiquidGlassSurface>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="lg-groove flex h-[24px] shrink-0 items-center gap-0.5 rounded-full p-[2.5px] pl-1.5">
            <Moon className="mr-0.5 h-2.5 w-2.5 shrink-0 lg-text-muted" />
            {sleepPresetItems.map((item) => {
              const active = sleepTimer.presetKey === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onSetSleepTimer(item.key)}
                  className={`relative z-10 shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[9.5px] font-medium transition-colors ${
                    active ? "lg-text-primary" : "lg-text-muted hover:opacity-100"
                  }`}
                >
                  {active &&
                    (pillsReady ? (
                      <motion.span
                        initial={false}
                        layout="position"
                        layoutId={`lg-mixer-sleep-pill-${layoutScopeId}`}
                        transition={LIQUID_PILL_SPRING}
                        className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                      />
                    ) : (
                      <span className="lg-sliding-pill absolute inset-0 -z-10 rounded-full" />
                    ))}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {sleepStatusLabel && (
          <div className="flex min-w-0 items-center gap-1 px-1 text-[10px] lg-text-secondary">
            <Sparkles className="h-2.5 w-2.5 shrink-0" style={{ color: accentColor }} />
            <span className="truncate">{sleepStatusLabel}</span>
          </div>
        )}
      </div>
    </LayoutGroup>
  );
});

QuickMixerPanel.displayName = "QuickMixerPanel";

export default QuickMixerPanel;
