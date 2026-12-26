import {
  BUILTIN_EQ_PRESETS,
  EQ_PRESET_LABELS,
  type AudioSessionItem,
  type DisplayMode,
  type DockPosition,
  type EqPreset,
  type InkMode,
  type MicroHudWidget,
  type SleepTimerStatus,
  type VisibilityMode,
} from "../types/ipc.ts";

// ============================================================================
// Formatting & Media Helpers
// ============================================================================

export function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "0:00";
  const total = Math.floor(secs);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function normalizeThumb(b64: string | null): string | null {
  if (!b64) return null;
  return b64.startsWith("data:") ? b64 : `data:image/png;base64,${b64}`;
}

export function isTopDockPosition(dock: DockPosition): boolean {
  return dock === "top-left" || dock === "top-center" || dock === "top-right";
}

export function isBottomEdgeDockPosition(dock: DockPosition): boolean {
  return dock === "bottom-left" || dock === "bottom-right";
}

export function dockFlexAlign(dock: DockPosition): string {
  switch (dock) {
    case "top-left":
      return "items-start justify-start";
    case "top-center":
      return "items-start justify-center";
    case "top-right":
      return "items-start justify-end";
    case "bottom-left":
      return "items-end justify-start";
    case "bottom-right":
      return "items-end justify-end";
  }
}

// ============================================================================
// Sleep Timer State Machine (Backend-Backed + Preset Preservation)
// ============================================================================

export type SleepTimerPresetKey = "off" | "eot" | "15m" | "30m";

export interface SleepTimerUiState {
  active: boolean;
  presetKey: SleepTimerPresetKey;
  remainingSecs: number;
  afterCurrentTrack: boolean;
  fadingOut: boolean;
}

export const INITIAL_SLEEP_TIMER_STATE: SleepTimerUiState = {
  active: false,
  presetKey: "off",
  remainingSecs: 0,
  afterCurrentTrack: false,
  fadingOut: false,
};

export function createSleepTimerStateForPreset(
  preset: SleepTimerPresetKey,
): SleepTimerUiState {
  switch (preset) {
    case "off":
      return INITIAL_SLEEP_TIMER_STATE;
    case "eot":
      return {
        active: true,
        presetKey: "eot",
        remainingSecs: 0,
        afterCurrentTrack: true,
        fadingOut: false,
      };
    case "15m":
      return {
        active: true,
        presetKey: "15m",
        remainingSecs: 15 * 60,
        afterCurrentTrack: false,
        fadingOut: false,
      };
    case "30m":
      return {
        active: true,
        presetKey: "30m",
        remainingSecs: 30 * 60,
        afterCurrentTrack: false,
        fadingOut: false,
      };
  }
}

/**
 * Reconciles a backend `SleepTimerStatus` event with the currently selected UI preset
 * so a 30-minute timer does not erroneously flip its active pill to "15m" once
 * remaining time drops below 16 minutes.
 */
export function reconcileSleepTimerStatus(
  prev: SleepTimerUiState,
  status: SleepTimerStatus,
): SleepTimerUiState {
  if (!status.active) {
    return INITIAL_SLEEP_TIMER_STATE;
  }

  let presetKey: SleepTimerPresetKey;
  if (status.afterCurrentTrack) {
    presetKey = "eot";
  } else if (prev.active && (prev.presetKey === "15m" || prev.presetKey === "30m")) {
    presetKey = prev.presetKey;
  } else {
    presetKey = status.remainingSecs > 16 * 60 ? "30m" : "15m";
  }

  return {
    active: true,
    presetKey,
    remainingSecs: Math.max(0, Math.round(status.remainingSecs)),
    afterCurrentTrack: status.afterCurrentTrack,
    fadingOut: status.fadingOut,
  };
}

export function formatSleepTimerStatus(state: SleepTimerUiState): string | null {
  if (!state.active) return null;
  if (state.fadingOut) return "正在柔和淡出音量並暫停…";
  if (state.afterCurrentTrack) return "將於本曲結束後淡出暫停";
  if (state.remainingSecs <= 60) {
    return `將於 ${Math.max(1, state.remainingSecs)} 秒後淡出暫停`;
  }
  const mins = Math.ceil(state.remainingSecs / 60);
  return `將於 ${mins} 分鐘後淡出暫停 (${formatTime(state.remainingSecs)})`;
}

// ============================================================================
// Pomodoro State Machine (Lifted Outside Collapsible Panels)
// ============================================================================

export const POMODORO_WORK_SECS = 25 * 60;
export const POMODORO_BREAK_SECS = 5 * 60;

export interface PomodoroState {
  secondsLeft: number;
  running: boolean;
  isBreak: boolean;
}

export function createInitialPomodoro(): PomodoroState {
  return {
    secondsLeft: POMODORO_WORK_SECS,
    running: false,
    isBreak: false,
  };
}

export function togglePomodoro(state: PomodoroState): PomodoroState {
  return { ...state, running: !state.running };
}

export function resetPomodoro(): PomodoroState {
  return createInitialPomodoro();
}

export function tickPomodoro(state: PomodoroState): PomodoroState {
  if (!state.running) return state;
  if (state.secondsLeft <= 1) {
    const nextBreak = !state.isBreak;
    return {
      secondsLeft: nextBreak ? POMODORO_BREAK_SECS : POMODORO_WORK_SECS,
      running: false,
      isBreak: nextBreak,
    };
  }
  return {
    ...state,
    secondsLeft: state.secondsLeft - 1,
  };
}

// ============================================================================
// Capsule Window Geometry & Audio/EQ Helpers
// ============================================================================

export interface ExpandedCapsuleHeightParams {
  expandedTab: "music" | "mixer" | "hud";
  sessionCount: number;
  hasSleepStatus: boolean;
  hudWidget: MicroHudWidget;
}

export const CAPSULE_EXPANDED_MIN_HEIGHT = 160;
export const CAPSULE_EXPANDED_MAX_HEIGHT = 396;
export const CAPSULE_EXPANDED_PADDING_Y = 24; // p-3 (12px top + 12px bottom)

/**
 * Estimates the tight expanded capsule height (in CSS px) before DOM ResizeObserver
 * settles, avoiding oversized dead whitespace below Mixer and Micro-HUD content.
 */
export function computeExpandedCapsuleHeight(
  params: ExpandedCapsuleHeightParams,
): number {
  const { expandedTab, sessionCount, hasSleepStatus, hudWidget } = params;
  if (expandedTab === "music") {
    return 208;
  }
  if (expandedTab === "hud") {
    switch (hudWidget) {
      case "pomodoro":
        return 202;
      case "mixer":
        return 190;
      case "clock":
      default:
        return 196;
    }
  }
  const safeSessions = Number.isFinite(sessionCount)
    ? Math.max(0, Math.floor(sessionCount))
    : 0;
  // Matches QuickMixerPanel per-app list: py-0.5 (4px), h-6 rows (24px), gap-1 (4px), capped at max-h-[144px] (5 rows)
  const sessionsBlockH =
    safeSessions > 0
      ? 6 + Math.min(144, 4 + safeSessions * 24 + Math.max(0, safeSessions - 1) * 4)
      : 0;
  const sleepStatusH = hasSleepStatus ? 21 : 0;
  return Math.max(
    CAPSULE_EXPANDED_MIN_HEIGHT,
    Math.min(CAPSULE_EXPANDED_MAX_HEIGHT, 212 + sessionsBlockH + sleepStatusH),
  );
}

export interface CapsuleWindowSizeParams {
  effectiveMode: DisplayMode;
  expandedTab: "music" | "mixer" | "hud";
  sourceMenuOpen: boolean;
  hasVolumeToast: boolean;
  visibilityMode: VisibilityMode;
  dockPosition?: DockPosition;
}

export function computeCapsuleWindowSize(
  params: CapsuleWindowSizeParams,
): { width: number; height: number } {
  const {
    effectiveMode,
    expandedTab,
    sourceMenuOpen,
    hasVolumeToast,
    visibilityMode,
    dockPosition,
  } = params;

  const isEdgeAutohide = visibilityMode === "edge-autohide";
  const isBottomDock = dockPosition ? isBottomEdgeDockPosition(dockPosition) : false;
  const expandedPopoverH =
    expandedTab === "mixer" ? 480 : expandedTab === "hud" ? 388 : 372;

  if (
    isEdgeAutohide &&
    (effectiveMode === "compact" ||
      effectiveMode === "expanded" ||
      effectiveMode === "pulse")
  ) {
    // Bottom-docked edge-autohide pre-allocates 480px height so opening the upward
    // source menu or switching tabs never moves the window's top Y coordinate.
    if (isBottomDock) {
      return { width: 388, height: 480 };
    }
    return {
      width: 388,
      height: effectiveMode === "expanded" && sourceMenuOpen ? expandedPopoverH : 444,
    };
  }

  switch (effectiveMode) {
    case "compact":
      return { width: 388, height: sourceMenuOpen ? 236 : 96 };
    case "expanded":
      if (sourceMenuOpen) return { width: 388, height: expandedPopoverH };
      if (expandedTab === "mixer") {
        // CAPSULE_EXPANDED_MAX_HEIGHT (396) + vertical rootPaddingStyle (48) = 444
        return { width: 388, height: 444 };
      }
      return { width: 388, height: 260 };
    case "strip":
      return { width: 256, height: hasVolumeToast ? 104 : 56 };
    case "pulse":
      return { width: 364, height: hasVolumeToast ? 140 : 104 };
    case "waterdrop":
      return { width: 228, height: 148 };
  }
}

// ============================================================================
// Optical Backdrop Luminance EMA + Single-Frame White-Spike Guard
// ============================================================================

export const LUMA_EMA_KEEP = 0.78;
export const LUMA_EMA_NEW = 0.22;
export const INK_TO_DARK_THRESHOLD = 0.60;
export const INK_TO_LIGHT_THRESHOLD = 0.50;
export const LUMA_SPIKE_DELTA = 0.35;
export const LUMA_SPIKE_CONFIRM_FRAMES = 2;

export interface OpticalLumaState {
  avgLuma: number;
  inkMode: InkMode;
  pendingSpikeCount: number;
}

/**
 * Updates smoothed backdrop luminance and adaptive ink mode while rejecting
 * transient 1-frame bright-white DWM/focus capture spikes.
 */
export function stepOpticalLumaState(
  prev: OpticalLumaState,
  rawLuma: number,
  isFirstFrame: boolean,
): { state: OpticalLumaState; changed: boolean } {
  if (!Number.isFinite(rawLuma)) {
    return { state: prev, changed: false };
  }
  const clamped = Math.max(0, Math.min(1, rawLuma));

  if (isFirstFrame) {
    const nextInk: InkMode = clamped > 0.55 ? "dark" : "light";
    return {
      state: { avgLuma: clamped, inkMode: nextInk, pendingSpikeCount: 0 },
      changed: true,
    };
  }

  if (Math.abs(clamped - prev.avgLuma) > LUMA_SPIKE_DELTA) {
    const nextSpikeCount = prev.pendingSpikeCount + 1;
    if (nextSpikeCount < LUMA_SPIKE_CONFIRM_FRAMES) {
      return {
        state: { ...prev, pendingSpikeCount: nextSpikeCount },
        changed: false,
      };
    }
  }

  const nextLuma = prev.avgLuma * LUMA_EMA_KEEP + clamped * LUMA_EMA_NEW;
  let nextInk: InkMode = prev.inkMode;
  if (prev.inkMode === "light" && nextLuma > INK_TO_DARK_THRESHOLD) {
    nextInk = "dark";
  } else if (prev.inkMode === "dark" && nextLuma < INK_TO_LIGHT_THRESHOLD) {
    nextInk = "light";
  }

  const changed =
    Math.abs(nextLuma - prev.avgLuma) > 0.002 || nextInk !== prev.inkMode;
  return {
    state: { avgLuma: nextLuma, inkMode: nextInk, pendingSpikeCount: 0 },
    changed,
  };
}

export function findMatchingAudioSession(
  sessions: AudioSessionItem[],
  sourceName: string,
  sourceAppId: string,
): AudioSessionItem | undefined {
  const srcKey = (sourceName || sourceAppId || "").trim().toLowerCase();
  if (!srcKey) return undefined;

  return sessions.find((s) => {
    const nameLower = s.name.toLowerCase();
    const idLower = s.id.toLowerCase();
    return (
      nameLower.includes(srcKey) ||
      srcKey.includes(nameLower) ||
      idLower.includes(srcKey)
    );
  });
}

export function mergeEqPresets(backendPresets?: EqPreset[] | null): EqPreset[] {
  const byId = new Map<string, EqPreset>();
  for (const preset of BUILTIN_EQ_PRESETS) {
    byId.set(preset.id, { ...preset, bands: [...preset.bands] });
  }
  if (Array.isArray(backendPresets)) {
    for (const preset of backendPresets) {
      byId.set(preset.id, {
        ...preset,
        name: EQ_PRESET_LABELS[preset.id] ?? preset.name,
        bands:
          preset.bands.length === 10
            ? [...preset.bands]
            : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      });
    }
  }
  return Array.from(byId.values());
}

export function getNextEqPreset(
  presets: EqPreset[],
  currentPresetId: string,
): EqPreset | null {
  if (presets.length === 0) return null;
  const idx = presets.findIndex((p) => p.id === currentPresetId);
  return presets[(idx + 1) % presets.length];
}

// ============================================================================
// Continuous Liquid-Glass Slider Geometry (0%..100% Fill Inside Droplet)
// ============================================================================

export interface ContinuousSliderGeometry {
  /** Normalized progress ratio in [0, 1] */
  ratio: number;
  /** CSS fill extent along the track axis ("0%" .. "100%") */
  fillPercent: number;
  /** CSS offset of the thumb's leading edge ("calc((100% - Wpx) * ratio)") */
  thumbOffsetCss: string;
  /** Exact fill fraction inside the thumb [0, 1] for any trackLen > thumbLen */
  fillFractionInsideThumb: number;
}

/**
 * Computes continuous slider geometry where:
 * - Track fill ends at `ratio * trackLen`
 * - Thumb leading edge starts at `ratio * (trackLen - thumbLen)`
 * Therefore `(fillEnd - thumbStart) / thumbLen === ratio` for ALL ratios in [0, 1],
 * ensuring smooth 0% -> 100% fill inside the refractive glass droplet with zero
 * 3-state snapping (empty / half / full) and zero clipping at 0% or 100%.
 */
export function computeContinuousSliderGeometry(
  rawRatio: number,
  thumbAxisPx: number,
): ContinuousSliderGeometry {
  const ratio = Number.isFinite(rawRatio) ? Math.max(0, Math.min(1, rawRatio)) : 0;
  const fillPercent = ratio * 100;
  const safeThumb = Math.max(0, thumbAxisPx);
  const thumbOffsetCss = `calc((100% - ${safeThumb}px) * ${ratio.toFixed(6)})`;
  return {
    ratio,
    fillPercent,
    thumbOffsetCss,
    fillFractionInsideThumb: ratio,
  };
}

