import {
  BUILTIN_EQ_PRESETS,
  EQ_PRESET_LABELS,
  type AudioSessionItem,
  type BackdropRefreshRate,
  type DisplayMode,
  type DockPosition,
  type EqPreset,
  type InkMode,
  type MicroHudWidget,
  type SleepTimerStatus,
  type ThemeMode,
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

export function dockStackCrossAlign(
  dock: DockPosition,
): "items-start" | "items-center" | "items-end" {
  switch (dock) {
    case "top-left":
    case "bottom-left":
      return "items-start";
    case "top-right":
    case "bottom-right":
      return "items-end";
    case "top-center":
      return "items-center";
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

export function createInitialPomodoro(workSecs = POMODORO_WORK_SECS): PomodoroState {
  return {
    secondsLeft: Math.max(60, Math.round(workSecs)),
    running: false,
    isBreak: false,
  };
}

export function togglePomodoro(state: PomodoroState): PomodoroState {
  return { ...state, running: !state.running };
}

export function resetPomodoro(workSecs = POMODORO_WORK_SECS): PomodoroState {
  return createInitialPomodoro(workSecs);
}

export function tickPomodoro(
  state: PomodoroState,
  workSecs = POMODORO_WORK_SECS,
  breakSecs = POMODORO_BREAK_SECS,
): PomodoroState {
  if (!state.running) return state;
  if (state.secondsLeft <= 1) {
    const nextBreak = !state.isBreak;
    return {
      secondsLeft: Math.max(60, Math.round(nextBreak ? breakSecs : workSecs)),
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
  hasHardwareMonitor?: boolean;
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
  const {
    expandedTab,
    sessionCount,
    hasSleepStatus,
    hudWidget,
    hasHardwareMonitor = false,
  } = params;
  if (expandedTab === "music") {
    return hasHardwareMonitor ? 284 : 208;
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
  // Base 224 accounts for Option 1 Apple Control Center 38px Mixer/EQ micro-tiles (+12px over legacy 26px pills)
  return Math.max(
    CAPSULE_EXPANDED_MIN_HEIGHT,
    Math.min(CAPSULE_EXPANDED_MAX_HEIGHT, 224 + sessionsBlockH + sleepStatusH),
  );
}

export interface CapsuleWindowSizeParams {
  effectiveMode: DisplayMode;
  expandedTab: "music" | "mixer" | "hud";
  sourceMenuOpen: boolean;
  hasVolumeToast: boolean;
  visibilityMode: VisibilityMode;
  dockPosition?: DockPosition;
  hasDropShelf?: boolean;
  weeklyRecapOpen?: boolean;
  hasMiniRpg?: boolean;
  hasCompactHardwareRings?: boolean;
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
    hasDropShelf = false,
    weeklyRecapOpen = false,
    hasMiniRpg = false,
    hasCompactHardwareRings = false,
  } = params;

  const isEdgeAutohide = visibilityMode === "edge-autohide";
  const isBottomDock = dockPosition ? isBottomEdgeDockPosition(dockPosition) : false;
  // Max SourceMenuPopover height (~192px) + 8px gap + 36px shadow + 16px anchor padding = 252px beyond capsule body:
  // - compact (48px): 48 + 252 = 300 -> 304
  // - music / hud (<=208px): 208 + 252 = 460 -> 464 (+76 when ExpandedCgrStrip is visible)
  // - mixer (<=396px): 396 + 252 = 648 -> 652
  const expandedHwExtraH =
    effectiveMode === "expanded" &&
    expandedTab === "music" &&
    hasCompactHardwareRings
      ? 76
      : 0;
  const compactPopoverH = 304;
  const expandedPopoverH =
    expandedTab === "mixer" ? 652 : 464 + expandedHwExtraH;

  const extraAttachmentH =
    (hasDropShelf ? 68 : 0) +
    (hasMiniRpg ? 224 : 0);
  const recapMinH = weeklyRecapOpen
    ? effectiveMode === "expanded"
      ? expandedTab === "mixer"
        ? 796
        : 608
      : effectiveMode === "compact"
        ? 448
        : 0
    : 0;

  const applyAttachments = (base: { width: number; height: number }) => {
    const isCapsuleLike = effectiveMode === "compact" || effectiveMode === "expanded";
    if (!isCapsuleLike) return base;
    const minW =
      hasDropShelf || hasCompactHardwareRings || hasMiniRpg || weeklyRecapOpen
        ? 412
        : base.width;
    const minH = Math.max(base.height + extraAttachmentH, recapMinH);
    return {
      width: Math.max(base.width, minW),
      height: minH,
    };
  };

  if (
    isEdgeAutohide &&
    (effectiveMode === "compact" || effectiveMode === "expanded")
  ) {
    // Bottom-docked edge-autohide pre-allocates 480px height so opening the upward
    // source menu (compact/music/hud) or switching tabs never moves the window's top Y;
    // only tall mixer + source menu grows above 480px so the popover is never clipped.
    if (isBottomDock) {
      if (
        effectiveMode === "expanded" &&
        sourceMenuOpen &&
        (expandedTab === "mixer" || expandedHwExtraH > 0)
      ) {
        return applyAttachments({ width: 388, height: expandedPopoverH });
      }
      return applyAttachments({ width: 388, height: 480 });
    }
    if (effectiveMode === "expanded") {
      if (sourceMenuOpen) return applyAttachments({ width: 388, height: expandedPopoverH });
      if (expandedTab === "mixer" && hasVolumeToast) {
        return applyAttachments({ width: 388, height: 476 });
      }
    }
    return applyAttachments({
      width: 388,
      height: 444,
    });
  }

  switch (effectiveMode) {
    case "compact":
      return applyAttachments({
        width: 388,
        height: sourceMenuOpen ? compactPopoverH : hasVolumeToast ? 120 : 96,
      });
    case "expanded":
      if (sourceMenuOpen) return applyAttachments({ width: 388, height: expandedPopoverH });
      if (expandedTab === "mixer") {
        // CAPSULE_EXPANDED_MAX_HEIGHT (396) + vertical rootPaddingStyle (48) = 444
        return applyAttachments({ width: 388, height: hasVolumeToast ? 476 : 444 });
      }
      return applyAttachments({
        width: 388,
        height: (hasVolumeToast ? 290 : 260) + expandedHwExtraH,
      });
    case "waterdrop":
      return { width: 228, height: 148 };
  }
}

export function computeVolumeToastHorizontalAlign(
  _effectiveMode: DisplayMode,
  dockPosition: DockPosition,
): "left" | "center" | "right" {
  if (dockPosition === "top-center") {
    return "center";
  }
  if (dockPosition === "top-left" || dockPosition === "bottom-left") {
    return "left";
  }
  return "right";
}

/**
 * Zero-allocation variant of `computeEqBarScales` writing directly into caller-owned
 * `Float32Array` scratch/output buffers for smooth rAF EQ animation.
 */
export function computeEqBarScalesInto(
  bars: readonly number[],
  count: number,
  pooledBuf: Float32Array,
  outBuf: Float32Array,
): Float32Array {
  const safeCount = Number.isFinite(count)
    ? Math.max(0, Math.min(Math.floor(count), pooledBuf.length, outBuf.length))
    : 0;
  if (safeCount <= 0) return outBuf;
  if (!Array.isArray(bars) || bars.length === 0) {
    outBuf.fill(0.08, 0, safeCount);
    return outBuf;
  }

  const len = bars.length;
  let sensSum = 0;

  for (let i = 0; i < safeCount; i++) {
    const start = Math.floor((i * len) / safeCount);
    const end = Math.min(len, Math.max(start + 1, Math.floor(((i + 1) * len) / safeCount)));
    let bucketMax = 0;
    let bucketSum = 0;
    for (let j = start; j < end; j++) {
      const raw = bars[j];
      const v = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
      if (v > bucketMax) bucketMax = v;
      bucketSum += v;
    }
    const bucketMean = bucketSum / (end - start);
    const blended = bucketMax * 0.65 + bucketMean * 0.35;
    const sens = Math.pow(blended, 0.72);
    pooledBuf[i] = sens;
    sensSum += sens;
  }

  const mean = sensSum / safeCount;
  if (mean <= 0.0001) {
    outBuf.fill(0.08, 0, safeCount);
    return outBuf;
  }

  const contrastGain = 1.35 - 0.35 * mean;
  for (let i = 0; i < safeCount; i++) {
    const contrasted = Math.max(0, mean + (pooledBuf[i] - mean) * contrastGain);
    const compressed =
      contrasted <= 0.72
        ? contrasted
        : 0.72 + (0.24 * (contrasted - 0.72)) / (0.24 + (contrasted - 0.72));
    outBuf[i] = Math.max(0.08, Math.min(0.96, 0.08 + compressed * 0.92));
  }
  return outBuf;
}

export function computeEqBarScales(bars: number[], count: number): number[] {
  const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
  if (safeCount <= 0) return [];
  const pooledBuf = new Float32Array(safeCount);
  const outBuf = new Float32Array(safeCount);
  computeEqBarScalesInto(bars, safeCount, pooledBuf, outBuf);
  const out = new Array<number>(safeCount);
  for (let i = 0; i < safeCount; i++) {
    out[i] = outBuf[i];
  }
  return out;
}

export interface PlaybackPopEvaluation {
  nextKey: string;
  nextIsPlaying: boolean;
  shouldPop: boolean;
}

export function evaluatePlaybackPopTransition(
  prevKey: string,
  prevIsPlaying: boolean,
  media: {
    title: string;
    artist: string;
    sourceAppId?: string;
    isPlaying: boolean;
  },
  popOnTrackChange: boolean,
): PlaybackPopEvaluation {
  const title = media.title.trim();
  const artist = media.artist.trim();
  const sourceAppId = (media.sourceAppId ?? "").trim();
  const hasTrackMetadata = Boolean(title || artist);
  const hasIdentity = Boolean(hasTrackMetadata || sourceAppId);
  const nextKey = hasTrackMetadata ? `${media.title}::${media.artist}` : "";
  const nextIsPlaying = media.isPlaying;

  if (!popOnTrackChange) {
    return { nextKey, nextIsPlaying, shouldPop: false };
  }

  const trackChanged = Boolean(prevKey && nextKey && prevKey !== nextKey);
  const pausedNow = prevIsPlaying && !nextIsPlaying && hasTrackMetadata;
  const startedOrResumed = !prevIsPlaying && nextIsPlaying && hasIdentity;

  return {
    nextKey,
    nextIsPlaying,
    shouldPop: trackChanged || pausedNow || startedOrResumed,
  };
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

// ============================================================================
// GitHub Releases Semver & URL Validation Helpers (Mirrors Rust updater.rs)
// ============================================================================

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export function parseSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (s.startsWith("v") || s.startsWith("V")) {
    s = s.slice(1);
  }
  const plusIdx = s.indexOf("+");
  if (plusIdx !== -1) {
    s = s.slice(0, plusIdx);
  }
  let prerelease: string | null = null;
  const dashIdx = s.indexOf("-");
  if (dashIdx !== -1) {
    prerelease = s.slice(dashIdx + 1);
    if (prerelease.length === 0) return null;
    s = s.slice(0, dashIdx);
  }
  const parts = s.split(".");
  if (parts.length !== 3) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;
  const major = Number.parseInt(parts[0], 10);
  const minor = Number.parseInt(parts[1], 10);
  const patch = Number.parseInt(parts[2], 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch, prerelease };
}

function comparePrerelease(a: string, b: string): number {
  const aParts = a.split(".");
  const bParts = b.split(".");
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    if (i >= aParts.length) return -1;
    if (i >= bParts.length) return 1;
    const pa = aParts[i];
    const pb = bParts[i];
    const aNum = /^\d+$/.test(pa);
    const bNum = /^\d+$/.test(pb);
    if (aNum && bNum) {
      const na = Number.parseInt(pa, 10);
      const nb = Number.parseInt(pb, 10);
      if (na !== nb) return na < nb ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (pa !== pb) {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerVersion(current: string, latest: string): boolean {
  const cur = parseSemver(current);
  const lat = parseSemver(latest);
  if (!cur || !lat) return false;
  if (lat.major !== cur.major) return lat.major > cur.major;
  if (lat.minor !== cur.minor) return lat.minor > cur.minor;
  if (lat.patch !== cur.patch) return lat.patch > cur.patch;
  if (cur.prerelease !== null && lat.prerelease === null) return true;
  if (cur.prerelease === null) return false;
  return comparePrerelease(cur.prerelease, lat.prerelease!) < 0;
}

export function isAllowedGithubReleaseUrl(url: string): boolean {
  if (typeof url !== "string" || url.length === 0 || /\s/.test(url)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "github.com") {
    return (
      parsed.pathname === "/nosaechou-bot/Capsule-P/releases" ||
      parsed.pathname.startsWith("/nosaechou-bot/Capsule-P/releases/")
    );
  }
  if (host === "api.github.com") {
    return parsed.pathname === "/repos/nosaechou-bot/Capsule-P/releases/latest";
  }
  if (
    host === "objects.githubusercontent.com" ||
    host === "release-assets.githubusercontent.com"
  ) {
    return parsed.pathname.startsWith("/");
  }
  return false;
}

// ============================================================================
// Adaptive Backdrop Capture Polling Schedule (30Hz / 60Hz / Display Max, 10Hz Idle)
// ============================================================================

export const BACKDROP_IDLE_HZ = 10;
export const BACKDROP_IDLE_INTERVAL_MS = 100;
export const BACKDROP_IDLE_HOLD_MS = 400;

export interface BackdropPollSchedule {
  targetHz: number;
  intervalMs: number;
  useRaf: boolean;
}

export function resolveActiveBackdropHz(
  mode: BackdropRefreshRate,
  displayMaxHz: number,
): number {
  const safeDisplayHz = Number.isFinite(displayMaxHz)
    ? Math.max(30, Math.min(360, Math.round(displayMaxHz)))
    : 60;
  if (mode === "30hz") return 30;
  if (mode === "60hz") return 60;
  return safeDisplayHz;
}

export function computeBackdropPollSchedule(input: {
  mode: BackdropRefreshRate;
  displayMaxHz: number;
  isMotionBoost: boolean;
  msSinceLastChange: number;
  hasLiveBackdrop: boolean;
}): BackdropPollSchedule {
  const isActive =
    !input.hasLiveBackdrop ||
    input.isMotionBoost ||
    input.msSinceLastChange < BACKDROP_IDLE_HOLD_MS;

  if (!isActive) {
    return {
      targetHz: BACKDROP_IDLE_HZ,
      intervalMs: BACKDROP_IDLE_INTERVAL_MS,
      useRaf: false,
    };
  }

  const activeHz = resolveActiveBackdropHz(input.mode, input.displayMaxHz);
  const intervalMs = Math.max(4, Math.round(1000 / activeHz));
  return {
    targetHz: activeHz,
    intervalMs,
    useRaf: input.mode === "auto",
  };
}

// ============================================================================
// Floating Popover Optical Surface Tokens (Glare-Free & Ink-Synchronized)
// ============================================================================

export interface PopoverGlassVisuals {
  effectiveInkMode: InkMode;
  background: string;
  backdropFilter?: string;
  boxShadow: string;
  outerElevationShadow: string;
  sheenBackground: string;
  spotlightBackground: string;
  spotlightIdleOpacity: number;
  spotlightActiveOpacity: number;
}

/**
 * Resolves optical surface tokens for lightweight non-WebGL floating popovers
 * (SourceMenuPopover, Output Device menu, Volume Toast). Keeps opacity high
 * enough to prevent bright white desktop windows from washing out text, syncs
 * `effectiveInkMode` with the parent capsule, caps sheen/spotlight intensity,
 * and uses tucked negative-spread elevation shadows (`embedded: true` uses an
 * extra-compact footprint so menus inside an `overflow-hidden` capsule shell
 * never get hard-clipped along the side edge).
 */
export function resolvePopoverGlassVisuals(params: {
  theme: ThemeMode;
  inkMode: InkMode;
  reducedTransparency: boolean;
  highContrast: boolean;
  dynamicRim?: string;
  embedded?: boolean;
}): PopoverGlassVisuals {
  const { theme, inkMode, reducedTransparency, highContrast, dynamicRim, embedded = false } = params;
  const effectiveInkMode: InkMode = theme === "liquid-glass" ? inkMode : "light";

  if (theme === "spotify") {
    return {
      effectiveInkMode: "light",
      background: reducedTransparency
        ? "rgba(14, 16, 15, 0.98)"
        : "linear-gradient(164deg, rgba(20, 23, 21, 0.94) 0%, rgba(10, 12, 11, 0.97) 100%)",
      boxShadow: highContrast
        ? "inset 0 0 0 1.5px #1DB954"
        : [
            "inset 0 1px 0.5px rgba(29, 185, 84, 0.48)",
            "inset 0 -1px 1px rgba(255, 255, 255, 0.10)",
            "inset 0 0 0 1px rgba(29, 185, 84, 0.30)",
          ].join(", "),
      outerElevationShadow: embedded
        ? "0 5px 12px -4px rgba(0, 0, 0, 0.44), 0 1px 3px -1px rgba(0, 0, 0, 0.24)"
        : "0 8px 18px -6px rgba(0, 0, 0, 0.44), 0 0 12px -5px rgba(29, 185, 84, 0.18)",
      sheenBackground:
        "radial-gradient(120% 90% at 15% 0%, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 45%, transparent 75%)",
      spotlightBackground:
        "radial-gradient(circle 135px at var(--mx) var(--my), rgba(29, 185, 84, 0.14), transparent 68%)",
      spotlightIdleOpacity: 0,
      spotlightActiveOpacity: 0.8,
    };
  }

  if (theme === "dynamic") {
    const rim = dynamicRim ?? "rgba(255, 255, 255, 0.24)";
    return {
      effectiveInkMode: "light",
      background: reducedTransparency
        ? "rgba(16, 18, 26, 0.98)"
        : "linear-gradient(164deg, rgba(22, 24, 34, 0.92) 0%, rgba(12, 14, 22, 0.96) 100%)",
      boxShadow: highContrast
        ? `inset 0 0 0 1.5px ${rim}`
        : [
            `inset 0 1px 0.5px ${rim}`,
            "inset 0 -1px 1px rgba(255, 255, 255, 0.08)",
            "inset 0 0 0 0.75px rgba(255, 255, 255, 0.14)",
          ].join(", "),
      outerElevationShadow: embedded
        ? "0 5px 12px -4px rgba(0, 0, 0, 0.36), 0 1px 3px -1px rgba(0, 0, 0, 0.20)"
        : "0 8px 18px -6px rgba(0, 0, 0, 0.38), 0 2px 6px -2px rgba(0, 0, 0, 0.20)",
      sheenBackground:
        "radial-gradient(120% 90% at 15% 0%, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 45%, transparent 75%)",
      spotlightBackground:
        "radial-gradient(circle 140px at var(--mx) var(--my), rgba(255, 255, 255, 0.07), transparent 70%)",
      spotlightIdleOpacity: 0,
      spotlightActiveOpacity: 0.8,
    };
  }

  // theme === "liquid-glass"
  if (reducedTransparency) {
    return effectiveInkMode === "dark"
      ? {
          effectiveInkMode: "dark",
          background: "rgba(236, 240, 248, 0.98)",
          boxShadow: "inset 0 0 0 1px rgba(15, 23, 42, 0.22)",
          outerElevationShadow: embedded
            ? "0 5px 12px -4px rgba(15, 23, 42, 0.14), 0 1px 3px -1px rgba(15, 23, 42, 0.08)"
            : "0 8px 18px -6px rgba(15, 23, 42, 0.15), 0 2px 6px -2px rgba(15, 23, 42, 0.08)",
          sheenBackground: "none",
          spotlightBackground: "none",
          spotlightIdleOpacity: 0,
          spotlightActiveOpacity: 0,
        }
      : {
          effectiveInkMode: "light",
          background: "rgba(14, 18, 28, 0.96)",
          boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.24)",
          outerElevationShadow: embedded
            ? "0 5px 12px -4px rgba(0, 0, 0, 0.34), 0 1px 3px -1px rgba(0, 0, 0, 0.20)"
            : "0 8px 18px -6px rgba(0, 0, 0, 0.36), 0 2px 6px -2px rgba(0, 0, 0, 0.20)",
          sheenBackground: "none",
          spotlightBackground: "none",
          spotlightIdleOpacity: 0,
          spotlightActiveOpacity: 0,
        };
  }

  if (effectiveInkMode === "dark") {
    const perimeter = highContrast ? "rgba(15, 23, 42, 0.55)" : "rgba(15, 23, 42, 0.14)";
    return {
      effectiveInkMode: "dark",
      background:
        "linear-gradient(164deg, rgba(232, 237, 246, 0.93) 0%, rgba(220, 227, 239, 0.96) 100%)",
      boxShadow: [
        "inset 0 1px 0.5px 0 rgba(255, 255, 255, 0.72)",
        "inset 0 -1px 0.5px 0 rgba(15, 23, 42, 0.09)",
        `inset 0 0 0 ${highContrast ? "1.5px" : "0.75px"} ${perimeter}`,
        "inset 0 0 14px 0 rgba(255, 255, 255, 0.12)",
      ].join(", "),
      outerElevationShadow: embedded
        ? "0 5px 12px -4px rgba(15, 23, 42, 0.14), 0 1px 3px -1px rgba(15, 23, 42, 0.08)"
        : "0 8px 18px -6px rgba(15, 23, 42, 0.15), 0 2px 6px -2px rgba(15, 23, 42, 0.08)",
      sheenBackground:
        "radial-gradient(120% 90% at 15% 0%, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.03) 45%, transparent 75%)",
      spotlightBackground:
        "radial-gradient(circle 145px at var(--mx) var(--my), rgba(15, 23, 42, 0.045), transparent 72%)",
      spotlightIdleOpacity: 0,
      spotlightActiveOpacity: 0.85,
    };
  }

  const perimeter = highContrast ? "rgba(255, 255, 255, 0.72)" : "rgba(255, 255, 255, 0.16)";
  return {
    effectiveInkMode: "light",
    background:
      "linear-gradient(164deg, rgba(20, 24, 34, 0.92) 0%, rgba(13, 16, 24, 0.96) 100%)",
    boxShadow: [
      "inset 0 1px 0.5px 0 rgba(255, 255, 255, 0.34)",
      "inset 0 -1px 0.5px 0 rgba(255, 255, 255, 0.10)",
      `inset 0 0 0 ${highContrast ? "1.5px" : "0.75px"} ${perimeter}`,
      "inset 0 0 14px 0 rgba(255, 255, 255, 0.05)",
    ].join(", "),
    outerElevationShadow: embedded
      ? "0 5px 12px -4px rgba(0, 0, 0, 0.34), 0 1px 3px -1px rgba(0, 0, 0, 0.20)"
      : "0 8px 18px -6px rgba(0, 0, 0, 0.34), 0 2px 6px -2px rgba(0, 0, 0, 0.18)",
    sheenBackground:
      "radial-gradient(120% 90% at 15% 0%, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 45%, transparent 75%)",
    spotlightBackground:
      "radial-gradient(circle 145px at var(--mx) var(--my), rgba(255, 255, 255, 0.07), rgba(186, 230, 253, 0.02) 42%, transparent 72%)",
    spotlightIdleOpacity: 0,
    spotlightActiveOpacity: 0.85,
  };
}

// ============================================================================
// Marquee & Drop-Shelf Stable Layout Helpers (Zero Jitter / Zero Self-Trap)
// ============================================================================

/**
 * Computes integer pixel horizontal overflow for `MarqueeText` from raw unpadded
 * text width vs container width, with a 2px deadband so subpixel layout jitter
 * never oscillates marquee scrolling on/off or restarts animations on 1px noise.
 */
export function computeMarqueeOverflowPx(
  containerWidth: number,
  rawTextWidth: number,
  prevOverflowPx = 0,
): number {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(rawTextWidth) ||
    containerWidth <= 0 ||
    rawTextWidth <= 0
  ) {
    return 0;
  }
  const delta = Math.ceil(rawTextWidth - containerWidth);
  if (delta <= 2) return 0;
  if (prevOverflowPx > 0 && Math.abs(delta - prevOverflowPx) <= 2) {
    return prevOverflowPx;
  }
  return delta;
}

export const DROP_SHELF_MAX_WIDTH_PX = 356;

/**
 * Evaluates whether Drop Shelf chips exceed the available horizontal shelf budget
 * without reading back the shelf container's own `clientWidth` (which would shrink
 * to the compact capsule width once `overflow-x: auto` collapses flex min-content).
 */
export function computeDropShelfOverflow(
  trackWidth: number,
  viewportWidth?: number,
  maxShelfWidth = DROP_SHELF_MAX_WIDTH_PX,
): { hasOverflow: boolean; budgetWidth: number } {
  const safeMax = Number.isFinite(maxShelfWidth) && maxShelfWidth > 0
    ? maxShelfWidth
    : DROP_SHELF_MAX_WIDTH_PX;
  const budgetWidth =
    typeof viewportWidth === "number" && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.min(safeMax, Math.max(240, Math.floor(viewportWidth - 52)))
      : safeMax;
  const safeTrack = Number.isFinite(trackWidth) ? Math.max(0, trackWidth) : 0;
  return {
    hasOverflow: safeTrack > budgetWidth + 1,
    budgetWidth,
  };
}

// ============================================================================
// Visible UI Hit-Region Normalization (Transparent Window Click-Through Sync)
// ============================================================================

export interface CapsuleHitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Sanitizes, clamps (optionally against the current window viewport), rounds outward
 * to enclosing integer CSS pixels, and deterministically sorts visible interactive
 * UI rectangles reported to the native Win32 hit-test monitor.
 */
export function normalizeCapsuleHitRects(
  rects: readonly CapsuleHitRect[],
  viewport?: { width: number; height: number },
): CapsuleHitRect[] {
  const hasViewport =
    Boolean(viewport) &&
    Number.isFinite(viewport!.width) &&
    Number.isFinite(viewport!.height) &&
    viewport!.width > 0 &&
    viewport!.height > 0;
  const maxW = hasViewport ? viewport!.width : Number.POSITIVE_INFINITY;
  const maxH = hasViewport ? viewport!.height : Number.POSITIVE_INFINITY;

  const out: CapsuleHitRect[] = [];
  for (const r of rects) {
    if (
      !Number.isFinite(r.x) ||
      !Number.isFinite(r.y) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height) ||
      r.width < 2 ||
      r.height < 2
    ) {
      continue;
    }
    const left = Math.max(0, Math.floor(r.x));
    const top = Math.max(0, Math.floor(r.y));
    const right = Math.min(maxW, Math.ceil(r.x + r.width));
    const bottom = Math.min(maxH, Math.ceil(r.y + r.height));
    const width = right - left;
    const height = bottom - top;
    if (width < 2 || height < 2) continue;
    out.push({ x: left, y: top, width, height });
  }

  out.sort((a, b) => a.y - b.y || a.x - b.x || a.width - b.width || a.height - b.height);
  return out;
}

/**
 * Compares two normalized hit-rect lists within a small pixel tolerance to avoid
 * redundant IPC traffic when layout geometry has not meaningfully changed.
 */
export function areCapsuleHitRectsEqual(
  a: readonly CapsuleHitRect[],
  b: readonly CapsuleHitRect[],
  tolerancePx = 1,
): boolean {
  if (a.length !== b.length) return false;
  const tol = Math.max(0, tolerancePx);
  for (let i = 0; i < a.length; i++) {
    const ra = a[i];
    const rb = b[i];
    if (
      Math.abs(ra.x - rb.x) > tol ||
      Math.abs(ra.y - rb.y) > tol ||
      Math.abs(ra.width - rb.width) > tol ||
      Math.abs(ra.height - rb.height) > tol
    ) {
      return false;
    }
  }
  return true;
}

// ============================================================================
// Monotonic Media Timeline Extrapolation (Zero-Drift Browser Audio Support)
// ============================================================================

export interface MediaTimelineAnchor {
  isPlaying: boolean;
  positionSecs: number;
  durationSecs: number;
  playbackRate: number;
  canSeek: boolean;
  /** Local monotonic `performance.now()` timestamp (ms) when `positionSecs` was anchored. */
  anchorNowMs: number;
}

export function sanitizePlaybackRate(rate?: number): number {
  if (typeof rate === "number" && Number.isFinite(rate) && rate >= 0.25 && rate <= 4.0) {
    return rate;
  }
  return 1.0;
}

/**
 * True when an active media session has no finite duration (e.g., Twitch, YouTube Live,
 * or web audio players that do not publish `MediaSession.setPositionState` duration).
 */
export function isLiveOrIndeterminateStream(input: {
  durationSecs: number;
  isPlaying: boolean;
  title?: string;
  sourceAppId?: string;
}): boolean {
  const hasMedia =
    input.isPlaying ||
    Boolean(input.title?.trim()) ||
    Boolean(input.sourceAppId?.trim());
  return hasMedia && (!Number.isFinite(input.durationSecs) || input.durationSecs <= 0);
}

/**
 * Computes the real-time playback position from a monotonic anchor without accumulating
 * `setInterval` drift or failing when browsers only emit static SMTC snapshots.
 */
export function computeExtrapolatedMediaPosition(
  anchor: MediaTimelineAnchor,
  nowMs: number,
): number {
  const basePos = Number.isFinite(anchor.positionSecs) ? Math.max(0, anchor.positionSecs) : 0;
  const dur = Number.isFinite(anchor.durationSecs) ? Math.max(0, anchor.durationSecs) : 0;

  if (!anchor.isPlaying) {
    return dur > 0 ? Math.min(dur, basePos) : basePos;
  }

  const rate = sanitizePlaybackRate(anchor.playbackRate);
  const elapsedSecs = Number.isFinite(nowMs) && Number.isFinite(anchor.anchorNowMs)
    ? Math.max(0, (nowMs - anchor.anchorNowMs) / 1000)
    : 0;
  const next = basePos + elapsedSecs * rate;
  return dur > 0 ? Math.min(dur, next) : next;
}

// ============================================================================
// Compact Binary FFT Spectrum Decoder (65-byte u8 payload -> SpectrumFrame)
// ============================================================================

export interface DecodedSpectrumFrame {
  bars: number[];
  wave: number[];
  bassEnergy: number;
}

const SHARED_EMPTY_WAVE_48: number[] = Object.freeze(
  new Array<number>(48).fill(0),
) as number[];

const SPECTRUM_SCRATCH_BYTES = new Uint8Array(66);

function decodeBase64IntoScratch(base64: string): number {
  if (!base64 || typeof base64 !== "string") return 0;
  try {
    const bin = atob(base64);
    const len = Math.min(bin.length, SPECTRUM_SCRATCH_BYTES.length);
    for (let i = 0; i < len; i++) {
      SPECTRUM_SCRATCH_BYTES[i] = bin.charCodeAt(i);
    }
    return len;
  } catch {
    return 0;
  }
}

/**
 * Zero-allocation decoder for hot 24fps IPC spectrum streams.
 * Writes directly into `out.bars` (length 16) and `out.wave` (shared empty wave or `waveScratch` length 48).
 * Returns `true` if `base64` decoded cleanly into `out`.
 */
export function decodeCompactSpectrumFrameInto(
  base64: string,
  out: DecodedSpectrumFrame,
  waveScratch: number[],
): boolean {
  const len = decodeBase64IntoScratch(base64);
  if (len < 18) return false;

  const flags = SPECTRUM_SCRATCH_BYTES[0];
  out.bassEnergy = SPECTRUM_SCRATCH_BYTES[1] / 255;
  const bars = out.bars;
  for (let i = 0; i < 16; i++) {
    bars[i] = SPECTRUM_SCRATCH_BYTES[2 + i] / 255;
  }

  if ((flags & 1) !== 0 && len >= 66) {
    for (let i = 0; i < 48; i++) {
      waveScratch[i] = SPECTRUM_SCRATCH_BYTES[18 + i] / 127.5 - 1;
    }
    out.wave = waveScratch;
  } else {
    out.wave = SHARED_EMPTY_WAVE_48;
  }
  return true;
}

/**
 * Decodes a compact base64-encoded binary spectrum frame:
 * - byte 0: flags (bit 0 = has 48-sample waveform)
 * - byte 1: bassEnergy quantized to 0..255
 * - bytes 2..18: 16 EQ bars quantized to 0..255
 * - bytes 18..66 (optional): 48 signed waveform samples mapped [-1, 1] -> 0..255
 */
export function decodeCompactSpectrumFrame(base64: string): DecodedSpectrumFrame | null {
  const len = decodeBase64IntoScratch(base64);
  if (len < 18) return null;

  const flags = SPECTRUM_SCRATCH_BYTES[0];
  const bassEnergy = SPECTRUM_SCRATCH_BYTES[1] / 255;
  const bars = new Array<number>(16);
  for (let i = 0; i < 16; i++) {
    bars[i] = SPECTRUM_SCRATCH_BYTES[2 + i] / 255;
  }

  let wave: number[] = SHARED_EMPTY_WAVE_48;
  if ((flags & 1) !== 0 && len >= 66) {
    wave = new Array<number>(48);
    for (let i = 0; i < 48; i++) {
      wave[i] = SPECTRUM_SCRATCH_BYTES[18 + i] / 127.5 - 1;
    }
  }

  return { bars, wave, bassEnergy };
}


