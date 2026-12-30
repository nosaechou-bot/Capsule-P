import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import {
  Check,
  ChevronDown,
  Headphones,
  Layers,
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
  const reducedMotion = Boolean(useReducedMotion());
  // Defer shared-layout pill animation until after capsule unfold settles so pills
  // never fly in vertically from a stale or pre-expand Y coordinate when opening the tab.
  const [pillsReady, setPillsReady] = useState(false);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const presetMenuRef = useRef<HTMLDivElement | null>(null);
  const deviceMenuRef = useRef<HTMLDivElement | null>(null);
  const sessionsScrollRef = useRef<HTMLDivElement | null>(null);
  const presetScrollRef = useRef<HTMLDivElement | null>(null);
  const deviceScrollRef = useRef<HTMLDivElement | null>(null);
  const [sessionsDissolve, setSessionsDissolve] = useState("");
  const [presetDissolve, setPresetDissolve] = useState("");
  const [deviceDissolve, setDeviceDissolve] = useState("");
  const isLiquidGlass = theme === "liquid-glass";

  const computeScrollDissolve = useCallback((el: HTMLDivElement | null): string => {
    if (!el) return "";
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 2) return "";
    const canTop = el.scrollTop > 2;
    const canBottom = el.scrollTop < maxScroll - 2;
    if (canTop && canBottom) return "lg-scroll-dissolve-both";
    if (canTop) return "lg-scroll-dissolve-top";
    if (canBottom) return "lg-scroll-dissolve-bottom";
    return "";
  }, []);

  const syncSessionsDissolve = useCallback(() => {
    const next = computeScrollDissolve(sessionsScrollRef.current);
    setSessionsDissolve((prev) => (prev === next ? prev : next));
  }, [computeScrollDissolve]);

  const syncPresetDissolve = useCallback(() => {
    const next = computeScrollDissolve(presetScrollRef.current);
    setPresetDissolve((prev) => (prev === next ? prev : next));
  }, [computeScrollDissolve]);

  const syncDeviceDissolve = useCallback(() => {
    const next = computeScrollDissolve(deviceScrollRef.current);
    setDeviceDissolve((prev) => (prev === next ? prev : next));
  }, [computeScrollDissolve]);

  useEffect(() => {
    syncSessionsDissolve();
  }, [sessions.length, syncSessionsDissolve]);

  useEffect(() => {
    if (!presetMenuOpen) {
      setPresetDissolve("");
      return;
    }
    const raf = window.requestAnimationFrame(syncPresetDissolve);
    return () => window.cancelAnimationFrame(raf);
  }, [presetMenuOpen, mixerPresets.length, syncPresetDissolve]);

  useEffect(() => {
    if (!deviceMenuOpen) {
      setDeviceDissolve("");
      return;
    }
    const raf = window.requestAnimationFrame(syncDeviceDissolve);
    return () => window.cancelAnimationFrame(raf);
  }, [deviceMenuOpen, devices.length, syncDeviceDissolve]);

  useEffect(() => {
    const timer = window.setTimeout(() => setPillsReady(true), 340);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!presetMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (presetMenuRef.current && !presetMenuRef.current.contains(e.target as Node)) {
        setPresetMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPresetMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [presetMenuOpen]);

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
      ? mixerPresets.map((p) => ({
          id: p.id,
          label: presetLabelById[p.id] ?? p.name,
        }))
      : builtinMixerPills;
  const activePreset = presetPills.find((p) => p.id === activeMixerPresetId) ?? null;
  const activePresetLabel =
    activePreset?.label ?? presetPills[0]?.label ?? t.capsule.quickMixer.presets.default;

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
            aria-pressed={masterMuted}
            aria-label={t.capsule.masterMuteTitle}
            className="flex h-6 w-6 items-center justify-center justify-self-center rounded-full"
            title={t.capsule.masterMuteTitle}
          >
            {masterMuted ? (
              <VolumeX
                className={isLiquidGlass ? "h-3.5 w-3.5" : "h-3.5 w-3.5 text-rose-500"}
                style={isLiquidGlass ? { color: "var(--lg-destructive)" } : undefined}
              />
            ) : (
              <Volume2 className="h-3.5 w-3.5" style={{ color: accentColor }} />
            )}
          </LiquidGlassButton>
          <span
            className={`truncate whitespace-nowrap text-left text-[11px] font-semibold leading-none lg-text-primary ${
              isLiquidGlass ? "lg-track-11" : "tracking-[-0.01em]"
            }`}
          >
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
            ref={sessionsScrollRef}
            onScroll={syncSessionsDissolve}
            className={`capsule-no-scrollbar flex max-h-[144px] flex-col gap-1 overflow-x-hidden overflow-y-auto ${
              sessions.length > 5 ? `${sessionsDissolve} py-1.5` : "py-0.5"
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
                  aria-pressed={session.muted}
                  aria-label={`${session.name} ${session.muted ? t.capsule.quickMixer.unmute : t.capsule.quickMixer.mute}`}
                  className="flex h-6 w-6 items-center justify-center justify-self-center rounded-full"
                  title={session.muted ? t.capsule.quickMixer.unmute : t.capsule.quickMixer.mute}
                >
                  {session.muted ? (
                    <VolumeX
                      className={isLiquidGlass ? "h-3 w-3" : "h-3 w-3 text-rose-500"}
                      style={isLiquidGlass ? { color: "var(--lg-destructive)" } : undefined}
                    />
                  ) : (
                    <Volume2 className="h-3 w-3" />
                  )}
                </LiquidGlassButton>
                <span
                  className={`truncate text-left text-[10.5px] font-medium leading-none lg-text-secondary ${
                    isLiquidGlass ? "lg-track-11" : ""
                  }`}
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

        {/* Option 1: Apple Control Center Symmetric 2-Line Micro Tiles (Mixer Preset & EQ) */}
        <div
          className={`grid min-w-0 grid-cols-2 items-center gap-2 border-t pt-1.5 ${
            isLiquidGlass ? "lg-divider" : "border-white/[0.08]"
          }`}
        >
          <div ref={presetMenuRef} className="relative min-w-0">
            <LiquidGlassButton
              variant="pill"
              theme={theme}
              inkMode={inkMode}
              active={presetMenuOpen}
              noDropShadow
              refractEnabled={isLiquidGlass && refractEnabled}
              bezelWidth={9}
              refractScale={38}
              style={{ borderRadius: 12 }}
              onClick={() => {
                setDeviceMenuOpen(false);
                setPresetMenuOpen((open) => !open);
              }}
              aria-label={`${t.capsule.tabs.mixer}: ${activePresetLabel}`}
              aria-haspopup="listbox"
              aria-expanded={presetMenuOpen}
              className="flex h-[38px] w-full min-w-0 items-center gap-2 px-2 text-left"
              title={`${t.mixer.presetsSection}: ${activePresetLabel}`}
            >
              <span
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                style={{
                  backgroundColor: isLiquidGlass
                    ? "rgba(10, 132, 255, 0.15)"
                    : "rgba(255, 255, 255, 0.12)",
                  color: isLiquidGlass ? "#0A84FF" : accentColor,
                }}
              >
                <Layers className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span
                  className={`block truncate text-[10px] font-medium lg-text-muted ${
                    isLiquidGlass ? "lg-track-11" : ""
                  }`}
                >
                  {t.capsule.tabs.mixer}
                </span>
                <span className="block truncate text-[11.5px] font-semibold lg-text-primary">
                  {activePresetLabel}
                </span>
              </span>
            </LiquidGlassButton>

            <AnimatePresence>
              {presetMenuOpen && (
                <motion.div
                  data-capsule-hit-region="true"
                  data-capsule-hit-kind="preset-menu"
                  role="listbox"
                  aria-label={t.mixer.presetsSection}
                  initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                  transition={
                    reducedMotion
                      ? { duration: 0.08 }
                      : {
                          opacity: { duration: 0.14, ease: [0.22, 1, 0.36, 1] },
                          y: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
                        }
                  }
                  className="absolute bottom-full left-0 z-50 mb-1.5 w-full min-w-[168px]"
                >
                  <LiquidGlassSurface
                    theme={theme}
                    materialTier="panel"
                    inkModeOverride={inkMode}
                    surfaceVariant="embedded-popover"
                    dynamicPalette={palette}
                    borderRadius={16}
                    disableRefraction
                    className="w-full p-1.5"
                  >
                    <div className="mb-1 flex items-center justify-between px-2 pt-0.5">
                      <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] lg-text-muted">
                        {t.mixer.presetsSection}
                      </span>
                      {presetPills.length > 0 && (
                        <span className="text-[9.5px] tabular-nums lg-text-muted">
                          {presetPills.length}
                        </span>
                      )}
                    </div>
                    <div
                      ref={presetScrollRef}
                      onScroll={syncPresetDissolve}
                      className={`capsule-no-scrollbar flex max-h-40 flex-col gap-0.5 overflow-y-auto overflow-x-hidden ${presetDissolve}`}
                    >
                      {presetPills.map((preset) => {
                        const selected = preset.id === activeMixerPresetId;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => {
                              onApplyMixerPreset(preset.id);
                              setPresetMenuOpen(false);
                            }}
                            className={`flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-[10.5px] transition-colors ${
                              selected
                                ? "lg-chip-active font-semibold lg-text-primary"
                                : "lg-hover-surface lg-text-secondary"
                            }`}
                          >
                            <Layers
                              className="h-3 w-3 shrink-0"
                              style={{ color: selected ? accentColor : undefined }}
                            />
                            <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                            {selected && (
                              <Check
                                className="h-3 w-3 shrink-0"
                                style={{ color: accentColor }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </LiquidGlassSurface>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <LiquidGlassButton
            variant="pill"
            theme={theme}
            inkMode={inkMode}
            noDropShadow
            refractEnabled={isLiquidGlass && refractEnabled}
            bezelWidth={9}
            refractScale={38}
            style={{ borderRadius: 12 }}
            onClick={onCycleEqPreset}
            aria-label={`${t.settingsShell.nav.eq}: ${activeEqLabel}`}
            className="flex h-[38px] w-full min-w-0 items-center gap-2 px-2 text-left"
            title={t.capsule.quickMixer.cycleEqTitle}
          >
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
              style={{
                backgroundColor: isLiquidGlass
                  ? "rgba(94, 92, 230, 0.15)"
                  : "rgba(255, 255, 255, 0.12)",
                color: isLiquidGlass ? "#5E5CE6" : accentColor,
              }}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 leading-tight">
              <span
                className={`block truncate text-[10px] font-medium lg-text-muted ${
                  isLiquidGlass ? "lg-track-11" : ""
                }`}
              >
                {t.settingsShell.nav.eq}
              </span>
              <span className="block truncate text-[11.5px] font-semibold lg-text-primary">
                {activeEqLabel}
              </span>
            </span>
          </LiquidGlassButton>
        </div>

        {/* Custom Liquid Glass Output Device Selector & Backend-Synced Sleep Timer (2-col grid aligned with top tiles) */}
        <div className="grid min-w-0 grid-cols-2 items-center gap-2">
          <div ref={deviceMenuRef} className="relative min-w-0">
            <button
              type="button"
              onClick={() => {
                setPresetMenuOpen(false);
                setDeviceMenuOpen((open) => !open);
              }}
              aria-label={t.capsule.quickMixer.outputDevice}
              aria-haspopup="listbox"
              aria-expanded={deviceMenuOpen}
              className="lg-groove flex h-[26px] w-full min-w-0 items-center gap-1.5 rounded-[10px] px-2 text-left transition-opacity hover:opacity-95"
              title={activeDeviceLabel}
            >
              <Headphones className="h-3 w-3 shrink-0 lg-text-secondary" />
              <span className="min-w-0 flex-1 truncate text-[10px] font-medium lg-text-primary">
                {activeDeviceLabel}
              </span>
              <ChevronDown
                className={`h-2.5 w-2.5 shrink-0 will-change-transform lg-text-muted ${
                  reducedMotion ? "" : "transition-transform duration-200"
                } ${deviceMenuOpen ? "rotate-180" : ""}`}
              />
            </button>

            <AnimatePresence>
              {deviceMenuOpen && (
                <motion.div
                  data-capsule-hit-region="true"
                  data-capsule-hit-kind="device-menu"
                  role="listbox"
                  aria-label={t.capsule.quickMixer.outputDeviceListAria}
                  initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                  transition={
                    reducedMotion
                      ? { duration: 0.08 }
                      : {
                          opacity: { duration: 0.14, ease: [0.22, 1, 0.36, 1] },
                          y: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
                        }
                  }
                  style={{
                    bottom: "calc(100% + 6px)",
                  }}
                  className="absolute left-0 z-50 w-[216px]"
                >
                  <LiquidGlassSurface
                    theme={theme}
                    materialTier="panel"
                    inkModeOverride={inkMode}
                    surfaceVariant="embedded-popover"
                    dynamicPalette={palette}
                    borderRadius={16}
                    disableRefraction
                    className="w-full p-1.5"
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
                    <div
                      ref={deviceScrollRef}
                      onScroll={syncDeviceDissolve}
                      className={`capsule-no-scrollbar flex max-h-[116px] flex-col gap-0.5 overflow-y-auto overflow-x-hidden ${deviceDissolve}`}
                    >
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

          <div className="lg-groove flex h-[26px] w-full min-w-0 items-center gap-0.5 rounded-[10px] p-[2.5px] pl-1.5">
            <Moon className="mr-0.5 h-2.5 w-2.5 shrink-0 lg-text-muted" />
            {sleepPresetItems.map((item) => {
              const active = sleepTimer.presetKey === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSetSleepTimer(item.key)}
                  className={`relative z-10 flex h-full min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-[7.5px] px-1 text-[9.5px] font-medium transition-colors ${
                    active ? "lg-text-primary" : "lg-text-muted hover:opacity-100"
                  }`}
                >
                  {active && (
                    <motion.span
                      initial={false}
                      layout="position"
                      layoutId={`lg-mixer-sleep-pill-${layoutScopeId}`}
                      transition={
                        reducedMotion || !pillsReady
                          ? { duration: 0 }
                          : LIQUID_PILL_SPRING
                      }
                      className="lg-sliding-pill absolute inset-0 -z-10 rounded-[7.5px]"
                    />
                  )}
                  <span className="truncate">{item.label}</span>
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
