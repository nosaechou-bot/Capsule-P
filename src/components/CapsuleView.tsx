import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ChevronDown,
  Clock,
  Disc3,
  Music2,
  Pause,
  Play,
  Settings,
  SkipBack,
  SkipForward,
  Sliders,
  Volume2,
} from "lucide-react";
import {
  DEFAULT_APP_SETTINGS,
  IPC_EVENTS,
  type AppSettings,
  type DisplayMode,
  type InkMode,
  type MicroHudWidget,
  type ShelfNativeDropPayload,
} from "../types/ipc";
import {
  CAPSULE_EXPANDED_MAX_HEIGHT,
  CAPSULE_EXPANDED_MIN_HEIGHT,
  computeCapsuleWindowSize,
  computeExpandedCapsuleHeight,
  computeVolumeToastHorizontalAlign,
  dockFlexAlign,
  dockStackCrossAlign,
  evaluatePlaybackPopTransition,
  findMatchingAudioSession,
  formatSleepTimerStatus,
  isBottomEdgeDockPosition,
  isTopDockPosition,
  normalizeThumb,
} from "../utils/capsuleLogic";
import { IS_TAURI_RUNTIME } from "../utils/runtimeEnv";
import { useCapsuleBackend } from "../hooks/useCapsuleBackend";
import { useCapsuleHitRects } from "../hooks/useCapsuleHitRects";
import { useDynamicPalette } from "../hooks/useDynamicPalette";
import { usePomodoro, useStopwatch } from "../hooks/usePomodoro";
import { useViscousEdgeMotion } from "../hooks/useViscousEdgeMotion";
import { useWeeklyRecap } from "../hooks/useWeeklyRecap";
import { useI18n } from "../i18n";
import { configureBackdropRefreshRate, pollBackdropNow } from "./LiquidGlassWebGL";
import {
  LIQUID_MORPH_SPRING,
  LIQUID_POPOVER_SPRING,
  LiquidGlassButton,
  LiquidGlassSegmentedControl,
  LiquidGlassSurface,
  type SegmentedOption,
} from "./LiquidGlassSurface";
import { QuickMixerPanel } from "./QuickMixerPanel";
import { MarqueeText, MiniEqBars } from "./capsule/CapsuleWidgets";
import { MediaTimelineBar } from "./capsule/MediaTimelineBar";
import { MicroHudPanel } from "./capsule/MicroHudPanel";
import { WeeklyRecapDot } from "./capsule/WeeklyRecapDot";
import {
  extractShelfItemsFromDataTransfer,
  extractShelfItemsFromNativePayload,
  type ShelfItem,
} from "../utils/dropShelf";
import type { RealCapsuleBossState } from "./capsule/MiniRpgOverlay";

const loadSourceMenuPopover = () => import("./capsule/SourceMenuPopover");

const SourceMenuPopover = lazy(() =>
  loadSourceMenuPopover().then((m) => ({ default: m.SourceMenuPopover })),
);
const DropShelfPocket = lazy(() =>
  import("./capsule/DropShelfPocket").then((m) => ({ default: m.DropShelfPocket })),
);
const CompactCgrRings = lazy(() =>
  import("./capsule/HardwareMonitorMini").then((m) => ({ default: m.CompactCgrRings })),
);
const ExpandedCgrStrip = lazy(() =>
  import("./capsule/HardwareMonitorMini").then((m) => ({ default: m.ExpandedCgrStrip })),
);
const WeeklyRecapPopover = lazy(() =>
  import("./capsule/WeeklyRecapPopover").then((m) => ({ default: m.WeeklyRecapPopover })),
);
const MiniRpgOverlay = lazy(() =>
  import("./capsule/MiniRpgOverlay").then((m) => ({ default: m.MiniRpgOverlay })),
);
const RealCapsuleBossFx = lazy(() =>
  import("./capsule/RealCapsuleBossFx").then((m) => ({ default: m.RealCapsuleBossFx })),
);

export interface CapsuleViewProps {
  settings?: AppSettings;
  onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<void>;
}

export const CapsuleView: React.FC<CapsuleViewProps> = ({
  settings: propSettings,
  onUpdateSettings,
}) => {
  const settings = propSettings ?? DEFAULT_APP_SETTINGS;
  const t = useI18n(settings.language);
  const reducedMotion = Boolean(useReducedMotion());

  const [inkMode, setInkMode] = useState<InkMode>("light");
  const [isLiveWebGL, setIsLiveWebGL] = useState<boolean>(false);
  const isLiveWebGLRef = useRef<boolean>(false);
  isLiveWebGLRef.current = isLiveWebGL;
  const displayMaxHzRef = useRef<number>(60);

  useEffect(() => {
    let active = true;
    configureBackdropRefreshRate(settings.backdropRefreshRate, displayMaxHzRef.current);
    invoke<number>("get_display_max_refresh_rate")
      .then((hz) => {
        if (!active || !Number.isFinite(hz) || hz < 30) return;
        displayMaxHzRef.current = Math.round(hz);
        configureBackdropRefreshRate(settings.backdropRefreshRate, displayMaxHzRef.current);
      })
      .catch(() => {
        // Keep fallback 60Hz outside Tauri runtime
      });
    return () => {
      active = false;
    };
  }, [settings.backdropRefreshRate]);

  // Interactive UI states
  const [isHovered, setIsHovered] = useState(false);
  const [hoverExpanded, setHoverExpanded] = useState(false);
  const [expandedTab, setExpandedTab] = useState<"music" | "mixer" | "hud">("music");
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [sourceMenuReady, setSourceMenuReady] = useState(false);
  const [isSleeping, setIsSleeping] = useState(false);
  const [trackPopActive, setTrackPopActive] = useState(false);
  const [hudWidget, setHudWidget] = useState<MicroHudWidget>(settings.microHudWidget);
  const [expandedUnfoldEl, setExpandedUnfoldEl] = useState<HTMLDivElement | null>(null);
  const [activeTabPanelEl, setActiveTabPanelEl] = useState<HTMLDivElement | null>(null);
  const measuredHeightsByTabRef = useRef<Partial<Record<"music" | "mixer" | "hud", number>>>({});
  const [measuredExpandedHeights, setMeasuredExpandedHeights] = useState<
    Partial<Record<"music" | "mixer" | "hud", number>>
  >({});
  const measuredExpandedHeight =
    measuredExpandedHeights[expandedTab] ??
    measuredHeightsByTabRef.current[expandedTab] ??
    null;

  // Lifted Pomodoro & Stopwatch timers survive collapse & tab switches
  const pomodoro = usePomodoro();
  const stopwatch = useStopwatch();

  // Optional Fun Modules state (each strictly gated by its own independent setting)
  const [weeklyRecapOpen, setWeeklyRecapOpen] = useState(false);
  const [capsuleDragOver, setCapsuleDragOver] = useState(false);
  const [shelfHasItems, setShelfHasItems] = useState(false);
  const [capsuleDropEvent, setCapsuleDropEvent] = useState<{
    id: number;
    items: ShelfItem[];
  } | null>(null);
  const dropSeqRef = useRef(0);
  const internalShelfDragRef = useRef(false);
  const internalShelfDragCooldownUntilRef = useRef(0);
  const postDropExpandLockUntilRef = useRef(0);
  const isInternalShelfDragSuppressed = () =>
    internalShelfDragRef.current || performance.now() < internalShelfDragCooldownUntilRef.current;
  const [bossState, setBossState] = useState<RealCapsuleBossState | null>(null);
  const [bossRecoilOffset, setBossRecoilOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });

  // Transient wheel volume HUD
  const [volumeToast, setVolumeToast] = useState<{ label: string; value: number } | null>(null);
  const volumeToastTimerRef = useRef<number | null>(null);

  // Waterdrop gesture tracking
  const dragStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const [waterdropOffset, setWaterdropOffset] = useState(0);
  const [waterdropFlash, setWaterdropFlash] = useState<"prev" | "next" | "toggle" | null>(null);
  const waterdropFlashTimerRef = useRef<number | null>(null);

  // Zero-clip window size coordination refs (0ms grow / 320ms delayed shrink)
  const currentWinSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const shrinkTimerRef = useRef<number | null>(null);

  // WebGL pause delay ref (keep rendering during 365ms viscous retract, then drop to 0% CPU/GPU)
  const [webglPaused, setWebglPaused] = useState(false);
  const pauseTimerRef = useRef<number | null>(null);

  // Motion nonce for 60/120fps WebGL UV tracking during spring morphs & emerge/retract
  const [motionNonce, setMotionNonce] = useState(0);
  const bumpMotionNonce = useCallback(() => {
    setMotionNonce((n) => n + 1);
  }, []);
  const replayViscousTriggerRef = useRef<() => void>(() => {});

  const lastTrackKeyRef = useRef<string>("");
  const trackDirRef = useRef<-1 | 0 | 1>(0);
  const prevIsPlayingRef = useRef<boolean>(false);
  const expandTimerRef = useRef<number | null>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const trackPopTimerRef = useRef<number | null>(null);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);
  const row1Ref = useRef<HTMLDivElement | null>(null);

  const rootContainerRef = useRef<HTMLDivElement | null>(null);
  const isHoveredRef = useRef<boolean>(isHovered);
  isHoveredRef.current = isHovered;

  const handleBackendVisibilityChange = useCallback((visible: boolean) => {
    if (expandTimerRef.current) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    if (!visible) {
      setSourceMenuOpen(false);
      setWeeklyRecapOpen(false);
      setHoverExpanded(false);
      setIsHovered(false);
    } else {
      setCapsuleDragOver(false);
      internalShelfDragRef.current = false;
      internalShelfDragCooldownUntilRef.current = 0;
      replayViscousTriggerRef.current();
    }
  }, []);

  const backend = useCapsuleBackend({
    initialVisibilityMode: settings.visibilityMode,
    onVisibilityChange: handleBackendVisibilityChange,
  });

  const {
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
  } = backend;

  // Direct DOM ref for zero-rerender bass pulse on waterdrop
  const waterdropPulseRef = useRef<HTMLDivElement | null>(null);

  // Weekly listening recap & Mini RPG are gated behind Developer Mode unlock
  const weeklyRecapActive = Boolean(
    settings.devModeUnlocked && settings.funWeeklyRecapEnabled,
  );
  const rpgActive = Boolean(
    settings.devModeUnlocked && settings.funMiniRpgEnabled,
  );
  const weeklyRecap = useWeeklyRecap(
    weeklyRecapActive,
    {
      title: media.title,
      artist: media.artist,
      isPlaying: media.isPlaying,
      isFocusActive: pomodoro.state.running && !pomodoro.state.isBreak,
    },
    weeklyRecapOpen,
  );

  // Close weekly recap automatically if its toggle is switched off
  useEffect(() => {
    if (!weeklyRecapActive && weeklyRecapOpen) {
      setWeeklyRecapOpen(false);
    }
  }, [weeklyRecapActive, weeklyRecapOpen]);

  // Native Win32 OLE unified IDropTarget bridge for files, folders, URLs, and text
  useEffect(() => {
    if (!settings.funDropShelfEnabled) {
      setCapsuleDragOver(false);
      internalShelfDragRef.current = false;
      internalShelfDragCooldownUntilRef.current = 0;
      if (IS_TAURI_RUNTIME) {
        invoke("set_internal_shelf_drag", { active: false }).catch(() => {});
      }
      return;
    }
    if (!IS_TAURI_RUNTIME) return;

    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    invoke("ensure_drop_shelf_ready").catch(() => {});

    const register = async () => {
      try {
        const uEnter = await listen<boolean>(IPC_EVENTS.SHELF_DRAG_ENTER, () => {
          if (cancelled || isInternalShelfDragSuppressed()) return;
          setCapsuleDragOver(true);
          cancelPendingCollapse();
          setIsHovered(true);
          setIsSleeping(false);
        });
        const uLeave = await listen<boolean>(IPC_EVENTS.SHELF_DRAG_LEAVE, () => {
          if (cancelled) return;
          setCapsuleDragOver(false);
        });
        const uDrop = await listen<ShelfNativeDropPayload>(
          IPC_EVENTS.SHELF_DROP,
          (event) => {
            if (cancelled) return;
            setCapsuleDragOver(false);
            if (isInternalShelfDragSuppressed()) return;
            const items = extractShelfItemsFromNativePayload(event.payload, Date.now());
            if (items.length > 0) {
              postDropExpandLockUntilRef.current = performance.now() + 650;
              if (expandTimerRef.current) {
                window.clearTimeout(expandTimerRef.current);
                expandTimerRef.current = null;
              }
              dropSeqRef.current += 1;
              setCapsuleDropEvent({ id: dropSeqRef.current, items });
            }
          },
        );
        if (cancelled) {
          uEnter();
          uLeave();
          uDrop();
          return;
        }
        unlisteners.push(uEnter, uLeave, uDrop);
      } catch {
        // Ignore outside Tauri IPC runtime
      }
    };

    void register();
    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [settings.funDropShelfEnabled]);

  // Real Capsule Boss recoil impulse whenever Hero lands a hit into the real music capsule!
  useEffect(() => {
    if (!rpgActive) {
      setBossState(null);
      setBossRecoilOffset({ x: 0, y: 0 });
      return;
    }
    if (!bossState || !bossState.isBossWave) {
      setBossRecoilOffset({ x: 0, y: 0 });
      return;
    }
    if (bossState.hitSeq === 0) return;
    const dir = bossState.hitSeq % 2 === 0 ? 1 : -1;
    setBossRecoilOffset({ x: dir * 5, y: -4 });
    const t1 = window.setTimeout(() => setBossRecoilOffset({ x: -dir * 2.5, y: 1.5 }), 65);
    const t2 = window.setTimeout(() => setBossRecoilOffset({ x: 0, y: 0 }), 140);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [rpgActive, bossState?.hitSeq, bossState?.isBossWave]);

  useEffect(() => {
    setHudWidget(settings.microHudWidget);
  }, [settings.microHudWidget]);

  useEffect(() => {
    return () => {
      if (expandTimerRef.current) window.clearTimeout(expandTimerRef.current);
      if (collapseTimerRef.current) window.clearTimeout(collapseTimerRef.current);
      if (trackPopTimerRef.current) window.clearTimeout(trackPopTimerRef.current);
      if (volumeToastTimerRef.current) window.clearTimeout(volumeToastTimerRef.current);
      if (waterdropFlashTimerRef.current !== null) {
        window.clearTimeout(waterdropFlashTimerRef.current);
      }
    };
  }, []);

  // Close source menu and weekly recap popover on outside pointerdown
  useEffect(() => {
    if (!sourceMenuOpen && !weeklyRecapOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(e.target as Node)) {
        setSourceMenuOpen(false);
        setWeeklyRecapOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [sourceMenuOpen, weeklyRecapOpen]);

  // Refresh mixer data when switching into the mixer tab
  useEffect(() => {
    if (expandedTab === "mixer") {
      void backend.refreshMixerData();
    }
  }, [expandedTab, backend.refreshMixerData]);

  const palette = useDynamicPalette(media.thumbnailBase64, settings.theme);

  // Track change, pause, and playback start/resume detection -> Pop/reveal capsule
  useEffect(() => {
    const { nextKey, nextIsPlaying, shouldPop } = evaluatePlaybackPopTransition(
      lastTrackKeyRef.current,
      prevIsPlayingRef.current,
      {
        title: media.title,
        artist: media.artist,
        sourceAppId: media.sourceAppId,
        isPlaying: media.isPlaying,
      },
      settings.popOnTrackChange,
    );

    lastTrackKeyRef.current = nextKey;
    prevIsPlayingRef.current = nextIsPlaying;

    if (shouldPop) {
      setTrackPopActive(true);
      setIsSleeping(false);
      if (trackPopTimerRef.current) window.clearTimeout(trackPopTimerRef.current);
      trackPopTimerRef.current = window.setTimeout(() => setTrackPopActive(false), 3200);
    }
  }, [media.title, media.artist, media.sourceAppId, media.isPlaying, settings.popOnTrackChange]);

  // Pause Auto-Sleep timer
  useEffect(() => {
    if (
      media.isPlaying ||
      isHovered ||
      sourceMenuOpen ||
      weeklyRecapOpen ||
      settings.pauseSleepSeconds <= 0
    ) {
      setIsSleeping(false);
      return;
    }
    const id = window.setTimeout(() => {
      setIsSleeping(true);
    }, settings.pauseSleepSeconds * 1000);
    return () => window.clearTimeout(id);
  }, [media.isPlaying, isHovered, sourceMenuOpen, weeklyRecapOpen, settings.pauseSleepSeconds]);

  const baseMode: DisplayMode = settings.funZeroUiWaterdrop ? "waterdrop" : settings.displayMode;
  const effectiveMode: DisplayMode = useMemo(() => {
    if (baseMode === "compact" && settings.expandOnHover && hoverExpanded) {
      return "expanded";
    }
    return baseMode;
  }, [baseMode, settings.expandOnHover, hoverExpanded]);

  const isExpanded = effectiveMode === "expanded";
  const isStandardCapsule = effectiveMode === "compact" || effectiveMode === "expanded";
  useEffect(() => {
    if (!isStandardCapsule && weeklyRecapOpen) {
      setWeeklyRecapOpen(false);
    }
  }, [isStandardCapsule, weeklyRecapOpen]);
  const isTopDock = isTopDockPosition(settings.dockPosition);
  const isBottomEdgeDock = isBottomEdgeDockPosition(settings.dockPosition);
  const isSlideHidden = !capsuleVisible && settings.visibilityMode === "edge-autohide";

  // Warm-preload source menu popover once expanded so opening it feels 0ms instant
  useEffect(() => {
    if (!isExpanded) return;
    void loadSourceMenuPopover();
  }, [isExpanded]);

  const { viscousWrapperRef, viscousRef, viscousFallback, replayViscous } =
    useViscousEdgeMotion({
      isSlideHidden,
      isTopDock,
      theme: settings.theme,
      isLiveWebGLRef,
      onMotionChange: bumpMotionNonce,
    });
  replayViscousTriggerRef.current = replayViscous;

  // Delay WebGL pause by 365ms on retract so coalescent bezel absorption finishes cleanly
  useEffect(() => {
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    if (isSlideHidden) {
      pauseTimerRef.current = window.setTimeout(() => {
        setWebglPaused(true);
      }, 365);
    } else {
      setWebglPaused(false);
    }
    return () => {
      if (pauseTimerRef.current) {
        window.clearTimeout(pauseTimerRef.current);
      }
    };
  }, [isSlideHidden]);

  // Bump motionNonce whenever layout/visibility transitions so WebGL tracks UVs smoothly
  useEffect(() => {
    setMotionNonce((n) => n + 1);
  }, [effectiveMode, expandedTab, capsuleVisible, sourceMenuOpen, settings.dockPosition]);

  const computeTargetWindowSize = useCallback(
    (modeOverride?: DisplayMode) =>
      computeCapsuleWindowSize({
        effectiveMode: modeOverride ?? effectiveMode,
        expandedTab,
        sourceMenuOpen,
        hasVolumeToast: Boolean(volumeToast),
        visibilityMode: settings.visibilityMode,
        dockPosition: settings.dockPosition,
        hasDropShelf: settings.funDropShelfEnabled && (shelfHasItems || capsuleDragOver),
        weeklyRecapOpen: weeklyRecapActive && weeklyRecapOpen,
        hasMiniRpg: rpgActive,
        hasCompactHardwareRings: settings.funHardwareMonitorEnabled,
      }),
    [
      effectiveMode,
      expandedTab,
      sourceMenuOpen,
      volumeToast,
      settings.visibilityMode,
      settings.dockPosition,
      settings.funDropShelfEnabled,
      shelfHasItems,
      capsuleDragOver,
      settings.funHardwareMonitorEnabled,
      weeklyRecapActive,
      rpgActive,
      weeklyRecapOpen,
    ],
  );

  const scheduleWindowShrinkIfOversized = useCallback(() => {
    const { width: targetW, height: targetH } = computeTargetWindowSize();
    const cur = currentWinSizeRef.current;
    if (targetW >= cur.w && targetH >= cur.h) return;
    if (shrinkTimerRef.current) {
      window.clearTimeout(shrinkTimerRef.current);
      shrinkTimerRef.current = null;
    }
    shrinkTimerRef.current = window.setTimeout(() => {
      shrinkTimerRef.current = null;
      // Do not shrink if hover-expand was re-armed before the timer fired
      if (expandTimerRef.current !== null) return;
      currentWinSizeRef.current = { w: targetW, h: targetH };
      invoke("resize_capsule", { width: targetW, height: targetH })
        .then(() => pollBackdropNow())
        .catch(() => {});
    }, 320);
  }, [computeTargetWindowSize]);

  // Zero-Clip Window Resize Coordination (0ms Grow / 320ms Delayed Shrink)
  // For bottom-docked source menus, wait for resize_capsule + 1 frame before mounting
  // the upward popover so WebView2 never jitters mid-resize.
  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;

    const { width: targetW, height: targetH } = computeTargetWindowSize();

    const cur = currentWinSizeRef.current;
    const sizeChanged = targetW !== cur.w || targetH !== cur.h;
    const isGrowing = targetW > cur.w || targetH > cur.h;

    if (!sourceMenuOpen) {
      setSourceMenuReady(false);
    }

    if (shrinkTimerRef.current) {
      window.clearTimeout(shrinkTimerRef.current);
      shrinkTimerRef.current = null;
    }

    if (!sizeChanged) {
      if (sourceMenuOpen) {
        setSourceMenuReady(true);
      }
      return;
    }

    if (isGrowing) {
      currentWinSizeRef.current = { w: targetW, h: targetH };
      invoke("resize_capsule", { width: targetW, height: targetH })
        .then(() => pollBackdropNow())
        .catch(() => {})
        .finally(() => {
          if (cancelled || !sourceMenuOpen) return;
          rafId = window.requestAnimationFrame(() => {
            if (!cancelled) setSourceMenuReady(true);
          });
        });
    } else {
      if (sourceMenuOpen) {
        setSourceMenuReady(true);
      }
      // Keep pre-expanded Win32 window alive while hover-expand timer is pending
      if (expandTimerRef.current === null) {
        shrinkTimerRef.current = window.setTimeout(() => {
          shrinkTimerRef.current = null;
          if (expandTimerRef.current !== null) return;
          currentWinSizeRef.current = { w: targetW, h: targetH };
          invoke("resize_capsule", { width: targetW, height: targetH })
            .then(() => pollBackdropNow())
            .catch(() => {});
        }, 320);
      }
    }

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (shrinkTimerRef.current) {
        window.clearTimeout(shrinkTimerRef.current);
        shrinkTimerRef.current = null;
      }
    };
  }, [computeTargetWindowSize, sourceMenuOpen]);

  const hitRectMeasureKey = `${effectiveMode}|${expandedTab}|${sourceMenuOpen ? 1 : 0}|${sourceMenuReady ? 1 : 0}|${settings.dockPosition}|${settings.visibilityMode}|${audioSessions.length}|${measuredExpandedHeight ?? ""}|${settings.funDropShelfEnabled ? 1 : 0}|${settings.funHardwareMonitorEnabled ? 1 : 0}|${weeklyRecapActive ? 1 : 0}|${rpgActive ? 1 : 0}|${weeklyRecapOpen ? 1 : 0}|${isHovered ? 1 : 0}|${trackPopActive ? 1 : 0}`;

  useCapsuleHitRects({
    isSlideHidden,
    wrapperRef: viscousWrapperRef,
    rootContainerRef,
    sourceMenuOpen,
    sourceMenuReady,
    measureTriggerKey: hitRectMeasureKey,
  });

  const isLiquidGlassTheme = settings.theme === "liquid-glass";
  // Never mount per-button SVG displacement filters in Tauri transparent windows (prevents Chromium readback storms)
  const buttonRefractEnabled = !IS_TAURI_RUNTIME && isLiquidGlassTheme && !isLiveWebGL;

  const accentColor = useMemo(() => {
    if (settings.theme === "spotify") return "#1DB954";
    if (settings.theme === "dynamic") return palette.primary;
    return inkMode === "dark" ? "#0066DB" : "#78BDFF";
  }, [settings.theme, palette, inkMode]);

  const glowColor = useMemo(() => {
    if (settings.theme === "spotify") return "rgba(29, 185, 84, 0.58)";
    if (settings.theme === "dynamic") return palette.glow;
    return inkMode === "dark" ? "rgba(0, 102, 219, 0.28)" : "rgba(120, 189, 255, 0.45)";
  }, [settings.theme, palette, inkMode]);

  const cancelPendingCollapse = useCallback(() => {
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const armHoverExpandIfEligible = useCallback(() => {
    if (
      internalShelfDragRef.current ||
      performance.now() < postDropExpandLockUntilRef.current ||
      baseMode !== "compact" ||
      !settings.expandOnHover ||
      sourceMenuOpen ||
      weeklyRecapOpen ||
      hoverExpanded ||
      expandTimerRef.current !== null
    ) {
      return;
    }
    // Pre-expand the transparent Win32 WebView2 window immediately during the 150ms hover
    // delay so SwapChain resize completes invisibly before Framer Motion starts the expand spring.
    if (shrinkTimerRef.current) {
      window.clearTimeout(shrinkTimerRef.current);
      shrinkTimerRef.current = null;
    }
    const { width: preW, height: preH } = computeTargetWindowSize("expanded");
    const cur = currentWinSizeRef.current;
    if (preW > cur.w || preH > cur.h) {
      currentWinSizeRef.current = { w: preW, h: preH };
      invoke("resize_capsule", { width: preW, height: preH })
        .then(() => pollBackdropNow())
        .catch(() => {});
    }
    expandTimerRef.current = window.setTimeout(() => {
      expandTimerRef.current = null;
      if (
        internalShelfDragRef.current ||
        performance.now() < postDropExpandLockUntilRef.current
      ) {
        scheduleWindowShrinkIfOversized();
        return;
      }
      setHoverExpanded(true);
    }, 150);
  }, [
    baseMode,
    settings.expandOnHover,
    sourceMenuOpen,
    weeklyRecapOpen,
    hoverExpanded,
    computeTargetWindowSize,
    scheduleWindowShrinkIfOversized,
  ]);

  useEffect(() => {
    if ((sourceMenuOpen || weeklyRecapOpen) && expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
  }, [sourceMenuOpen, weeklyRecapOpen]);

  const handleKeepExpanded = useCallback(() => {
    cancelPendingCollapse();
    setIsHovered(true);
    setIsSleeping(false);
    armHoverExpandIfEligible();
  }, [cancelPendingCollapse, armHoverExpandIfEligible]);

  const handleDropCompleted = useCallback(() => {
    postDropExpandLockUntilRef.current = performance.now() + 650;
    if (expandTimerRef.current) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
      scheduleWindowShrinkIfOversized();
    }
  }, [scheduleWindowShrinkIfOversized]);

  const handleMouseEnter = useCallback(() => {
    cancelPendingCollapse();
    setIsHovered(true);
    setIsSleeping(false);
    armHoverExpandIfEligible();
  }, [cancelPendingCollapse, armHoverExpandIfEligible]);

  const handlePointerMove = useCallback(() => {
    cancelPendingCollapse();
    if (!isHoveredRef.current) {
      setIsHovered(true);
      setIsSleeping(false);
    }
    armHoverExpandIfEligible();
  }, [cancelPendingCollapse, armHoverExpandIfEligible]);

  const handleMouseLeave = useCallback(() => {
    if (internalShelfDragRef.current) {
      return;
    }
    setIsHovered(false);
    if (expandTimerRef.current) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
    // If the window was pre-expanded on hover enter before hoverExpanded became true,
    // shrink it back to compact size after the standard shrink delay.
    scheduleWindowShrinkIfOversized();
    cancelPendingCollapse();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      setSourceMenuOpen(false);
      setHoverExpanded(false);
    }, 420);
  }, [cancelPendingCollapse, scheduleWindowShrinkIfOversized]);

  const handleOpenSettings = useCallback(() => {
    invoke("open_settings_window").catch(() => {
      window.location.hash = "#settings";
    });
  }, []);

  const handleOpenSettingsFromPopover = useCallback(() => {
    setSourceMenuOpen(false);
    handleOpenSettings();
  }, [handleOpenSettings]);

  const handleSettingsBtnPointerDown = useCallback<React.PointerEventHandler<HTMLButtonElement>>(
    (e) => {
      e.stopPropagation();
    },
    [],
  );

  const handleSettingsBtnClick = useCallback<React.MouseEventHandler<HTMLButtonElement>>(
    (e) => {
      e.stopPropagation();
      handleOpenSettings();
    },
    [handleOpenSettings],
  );

  const handleToggleSourceMenu = useCallback<React.MouseEventHandler<HTMLButtonElement>>(
    (e) => {
      e.stopPropagation();
      cancelPendingCollapse();
      if (expandTimerRef.current) {
        window.clearTimeout(expandTimerRef.current);
        expandTimerRef.current = null;
      }
      setWeeklyRecapOpen(false);
      setSourceMenuOpen((open) => !open);
    },
    [cancelPendingCollapse],
  );

  const handleCloseSourceMenu = useCallback(() => {
    setSourceMenuOpen(false);
  }, []);

  const handleToggleWeeklyRecap = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      cancelPendingCollapse();
      if (expandTimerRef.current) {
        window.clearTimeout(expandTimerRef.current);
        expandTimerRef.current = null;
      }
      setIsHovered(true);
      setIsSleeping(false);
      setSourceMenuOpen(false);
      setWeeklyRecapOpen((prev) => {
        const next = !prev;
        if (next) {
          weeklyRecap.syncCurrentWeek();
          weeklyRecap.markSeen();
        }
        return next;
      });
    },
    [cancelPendingCollapse, weeklyRecap.syncCurrentWeek, weeklyRecap.markSeen],
  );

  const handleCloseWeeklyRecap = useCallback(() => {
    setWeeklyRecapOpen(false);
  }, []);

  const handleInternalDragChange = useCallback(
    (dragging: boolean) => {
      internalShelfDragRef.current = dragging;
      internalShelfDragCooldownUntilRef.current = dragging ? 0 : performance.now() + 250;
      if (IS_TAURI_RUNTIME) {
        invoke("set_internal_shelf_drag", { active: dragging }).catch(() => {});
      }
      if (!dragging) {
        setCapsuleDragOver(false);
        setIsHovered(false);
        if (expandTimerRef.current) {
          window.clearTimeout(expandTimerRef.current);
          expandTimerRef.current = null;
        }
        cancelPendingCollapse();
        collapseTimerRef.current = window.setTimeout(() => {
          collapseTimerRef.current = null;
          setSourceMenuOpen(false);
          setHoverExpanded(false);
        }, 420);
      }
    },
    [cancelPendingCollapse],
  );

  const handleCapsuleDragOver = useCallback<React.DragEventHandler<HTMLDivElement>>(
    (e) => {
      if (!settings.funDropShelfEnabled || isInternalShelfDragSuppressed()) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setCapsuleDragOver((prev) => (prev ? prev : true));
    },
    [settings.funDropShelfEnabled],
  );

  const handleCapsuleDragLeave = useCallback(() => {
    setCapsuleDragOver((prev) => (prev ? false : prev));
  }, []);

  const handleCapsuleDrop = useCallback<React.DragEventHandler<HTMLDivElement>>(
    (e) => {
      if (!settings.funDropShelfEnabled) return;
      e.preventDefault();
      setCapsuleDragOver(false);
      if (isInternalShelfDragSuppressed()) return;
      const items = extractShelfItemsFromDataTransfer(e.dataTransfer);
      if (items.length > 0) {
        handleDropCompleted();
        dropSeqRef.current += 1;
        setCapsuleDropEvent({ id: dropSeqRef.current, items });
      }
    },
    [settings.funDropShelfEnabled, handleDropCompleted],
  );

  const handleContextMenu = useCallback<React.MouseEventHandler<HTMLDivElement>>(
    (e) => {
      e.preventDefault();
      handleOpenSettings();
    },
    [handleOpenSettings],
  );

  const showVolumeToast = useCallback((label: string, value: number) => {
    setVolumeToast({ label, value });
    if (volumeToastTimerRef.current) window.clearTimeout(volumeToastTimerRef.current);
    volumeToastTimerRef.current = window.setTimeout(() => setVolumeToast(null), 1200);
  }, []);

  const wheelCtxRef = useRef({
    audioSessions,
    sourceName: media.sourceName,
    sourceAppId: media.sourceAppId,
    masterVolume,
    masterVolumeLabel: t.capsule.masterVolume,
    setSessionVolume: backend.setSessionVolume,
    setMasterVolume: backend.setMasterVolume,
  });
  wheelCtxRef.current = {
    audioSessions,
    sourceName: media.sourceName,
    sourceAppId: media.sourceAppId,
    masterVolume,
    masterVolumeLabel: t.capsule.masterVolume,
    setSessionVolume: backend.setSessionVolume,
    setMasterVolume: backend.setMasterVolume,
  };

  const handleWheel = useCallback<React.WheelEventHandler<HTMLDivElement>>(
    (e) => {
      if (effectiveMode === "expanded" && expandedTab === "mixer") return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      const ctx = wheelCtxRef.current;

      const matchedSession = findMatchingAudioSession(
        ctx.audioSessions,
        ctx.sourceName,
        ctx.sourceAppId,
      );

      if (matchedSession) {
        const nextVol = Math.max(0, Math.min(1, matchedSession.volume + delta));
        ctx.setSessionVolume(matchedSession.id, nextVol);
        showVolumeToast(matchedSession.name, nextVol);
      } else {
        const nextVol = Math.max(0, Math.min(1, ctx.masterVolume + delta));
        ctx.setMasterVolume(nextVol);
        showVolumeToast(ctx.masterVolumeLabel, nextVol);
      }
    },
    [effectiveMode, expandedTab, showVolumeToast],
  );

  const handlePlayPause = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    invoke("media_play_pause").catch(() => {});
  }, []);

  const handleNext = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    trackDirRef.current = 1;
    invoke("media_next").catch(() => {});
  }, []);

  const handlePrev = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    trackDirRef.current = -1;
    invoke("media_previous").catch(() => {});
  }, []);

  const handleSeekCommit = useCallback(
    (secs: number) => {
      backend.seekMedia(secs);
    },
    [backend.seekMedia],
  );

  const handleSelectSource = useCallback((sourceId: string) => {
    setSourceMenuOpen(false);
    invoke("media_select_source", { sourceId }).catch(() => {});
  }, []);

  const handleSelectHudWidget = useCallback(
    (w: MicroHudWidget) => {
      setHudWidget(w);
      onUpdateSettings?.({ microHudWidget: w }).catch(() => {});
    },
    [onUpdateSettings],
  );

  const handleCycleEqPreset = useCallback(() => {
    const next = backend.cycleEqPreset(settings.eqActivePresetId, settings.eqApoEnabled);
    if (next) {
      onUpdateSettings?.({ eqActivePresetId: next.id }).catch(() => {});
    }
  }, [backend.cycleEqPreset, settings.eqActivePresetId, settings.eqApoEnabled, onUpdateSettings]);

  const handlePreventDragStart = useCallback<React.DragEventHandler<HTMLDivElement>>((e) => {
    e.preventDefault();
  }, []);

  // Waterdrop gesture handlers (prevent native HTML5 image drag ghosting)
  const handleWaterdropDown = useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  }, []);

  const handleWaterdropMove = useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    setWaterdropOffset(Math.max(-22, Math.min(22, dx * 0.45)));
  }, []);

  const handleWaterdropCancel = useCallback<React.PointerEventHandler<HTMLDivElement>>(() => {
    dragStartRef.current = null;
    setWaterdropOffset(0);
  }, []);

  const handleWaterdropUp = useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    setWaterdropOffset(0);
    if (!start) return;

    const dx = e.clientX - start.x;
    const dt = Math.max(1, Date.now() - start.t);
    const velocity = Math.abs(dx) / dt;

    if (Math.abs(dx) < 9) {
      setWaterdropFlash("toggle");
      invoke("media_play_pause").catch(() => {});
    } else if (dx <= -28 || (dx < -16 && velocity > 0.35)) {
      setWaterdropFlash("next");
      invoke("media_next").catch(() => {});
    } else if (dx >= 28 || (dx > 16 && velocity > 0.35)) {
      setWaterdropFlash("prev");
      invoke("media_previous").catch(() => {});
    }
    if (waterdropFlashTimerRef.current !== null) {
      window.clearTimeout(waterdropFlashTimerRef.current);
    }
    waterdropFlashTimerRef.current = window.setTimeout(() => {
      waterdropFlashTimerRef.current = null;
      setWaterdropFlash(null);
    }, 320);
  }, []);

  const thumbUrl = useMemo(() => normalizeThumb(media.thumbnailBase64), [media.thumbnailBase64]);

  // Direct zero-rerender subscription for waterdrop scale pulse
  useEffect(() => {
    const needsWaterdrop = effectiveMode === "waterdrop";
    if (!media.isPlaying || isSlideHidden || !needsWaterdrop) {
      if (waterdropPulseRef.current) {
        waterdropPulseRef.current.style.transform = "scale(1)";
      }
      return;
    }

    let rafId: number | null = null;
    let latestBass = 0;

    const flush = () => {
      rafId = null;
      if (waterdropPulseRef.current) {
        waterdropPulseRef.current.style.transform = `scale(${(1 + latestBass * 0.08).toFixed(4)})`;
      }
    };

    const unsubscribe = spectrumStore.subscribe((frame) => {
      latestBass = Math.max(0, Math.min(1, frame.bassEnergy));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flush);
      }
    });

    return () => {
      unsubscribe();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [spectrumStore, media.isPlaying, isSlideHidden, effectiveMode]);

  const showSleepMicroHud = false;

  const rootPaddingStyle = useMemo<React.CSSProperties>(() => {
    if (effectiveMode === "waterdrop") return { padding: "16px 28px 32px 28px" };
    if (isTopDock) {
      const topPad = rpgActive && bossState?.isBossWave ? 22 : 14;
      return { padding: `${topPad}px 26px 34px 26px` };
    }
    return { padding: "32px 26px 16px 26px" };
  }, [effectiveMode, isTopDock, rpgActive, bossState?.isBossWave]);

  const rootAlignClass = useMemo(
    () => dockFlexAlign(settings.dockPosition),
    [settings.dockPosition],
  );

  const toastAlign = useMemo(
    () => computeVolumeToastHorizontalAlign(effectiveMode, settings.dockPosition),
    [effectiveMode, settings.dockPosition],
  );

  const toastAlignClass = useMemo(() => {
    switch (toastAlign) {
      case "left":
        return "w-max left-0 flex justify-start";
      case "right":
        return "w-max right-0 flex justify-end";
      case "center":
      default:
        return "w-max left-1/2 -translate-x-1/2 flex justify-center";
    }
  }, [toastAlign]);

  const hasSleepStatus = Boolean(formatSleepTimerStatus(sleepTimer));
  const estimatedExpandedHeight = useMemo(
    () =>
      computeExpandedCapsuleHeight({
        expandedTab,
        sessionCount: audioSessions.length,
        hasSleepStatus,
        hudWidget,
        hasHardwareMonitor: settings.funHardwareMonitorEnabled,
      }),
    [
      expandedTab,
      audioSessions.length,
      hasSleepStatus,
      hudWidget,
      settings.funHardwareMonitorEnabled,
    ],
  );

  const ART_BASE_SIZE = 46;
  const artSize = !isExpanded ? 36 : expandedTab === "music" ? 46 : 38;
  const artScale = artSize / ART_BASE_SIZE;
  const artRadius = !isExpanded ? 23 : expandedTab === "music" ? 16 : 17;

  useLayoutEffect(() => {
    if (!isExpanded || showSleepMicroHud || !expandedUnfoldEl) {
      return;
    }

    const measure = () => {
      const mountedTabEl = expandedUnfoldEl.querySelector<HTMLElement>(
        "[data-expanded-tab]",
      );
      if (!mountedTabEl || mountedTabEl.dataset.expandedTab !== expandedTab) return;
      if (mountedTabEl.offsetHeight <= 4) return;
      // Expanded content is anchored at fixed top = 12 (top pad) + artSize + 10 (gap), plus 12 bottom pad.
      const unfoldH = expandedUnfoldEl.offsetHeight;
      if (!Number.isFinite(unfoldH) || unfoldH <= 0) return;
      const totalH = Math.max(
        CAPSULE_EXPANDED_MIN_HEIGHT,
        Math.min(
          CAPSULE_EXPANDED_MAX_HEIGHT,
          Math.ceil(12 + artSize + 10 + unfoldH + 12),
        ),
      );
      const prevHeight = measuredHeightsByTabRef.current[expandedTab];
      if (prevHeight !== undefined && Math.abs(prevHeight - totalH) < 1) {
        return;
      }
      measuredHeightsByTabRef.current[expandedTab] = totalH;
      setMeasuredExpandedHeights((prev) =>
        prev[expandedTab] === totalH ? prev : { ...prev, [expandedTab]: totalH },
      );
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(expandedUnfoldEl);
    return () => ro.disconnect();
  }, [
    expandedUnfoldEl,
    activeTabPanelEl,
    isExpanded,
    artSize,
    showSleepMicroHud,
    expandedTab,
    hudWidget,
    audioSessions.length,
    hasSleepStatus,
    settings.funHardwareMonitorEnabled,
  ]);

  const capsuleWidth =
    isExpanded || settings.funHardwareMonitorEnabled ? 336 : 272;
  const capsuleHeight = !isExpanded
    ? 48
    : (measuredExpandedHeight ?? estimatedExpandedHeight);
  const capsuleRadius = isExpanded ? 28 : 24;

  useEffect(() => {
    setMotionNonce((n) => n + 1);
  }, [capsuleHeight, capsuleWidth]);

  const popoverOpensUp = isBottomEdgeDock;

  const primaryPlayBtnClass =
    settings.theme === "spotify"
      ? "bg-[#1DB954] text-zinc-950"
      : inkMode === "dark"
        ? "bg-slate-900 text-white"
        : "bg-white text-slate-950";

  const trackAnimKey = `${media.title || "Capsule_P"}::${media.artist || media.album || ""}::${media.sourceAppId || ""}`;
  const trackSlidePx = reducedMotion
    ? 0
    : trackDirRef.current === 0
      ? 6
      : trackDirRef.current * 8;

  useEffect(() => {
    trackDirRef.current = 0;
  }, [trackAnimKey]);

  const navTabOptions = useMemo<readonly SegmentedOption<"music" | "mixer" | "hud">[]>(
    () => [
      { id: "music", label: t.capsule.tabs.music, icon: Music2 },
      { id: "mixer", label: t.capsule.tabs.mixer, icon: Sliders },
      { id: "hud", label: t.capsule.tabs.hud, icon: Clock },
    ],
    [t.capsule.tabs.music, t.capsule.tabs.mixer, t.capsule.tabs.hud],
  );

  return (
    <div
      ref={rootContainerRef}
      className={`relative flex h-full w-full bg-transparent ${rootAlignClass}`}
      style={rootPaddingStyle}
    >
      <div
        ref={viscousWrapperRef}
        style={{
          pointerEvents: isSlideHidden ? "none" : "auto",
          transformOrigin: isTopDock ? "top center" : "bottom center",
        }}
        className="relative flex items-center justify-center"
      >
        <AnimatePresence mode="wait">
          {effectiveMode === "waterdrop" ? (
            <motion.div
              key="mode-waterdrop"
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{
                opacity: isSleeping ? 0.55 : 1,
                x: waterdropOffset,
                scale: 1,
              }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={LIQUID_MORPH_SPRING}
            >
              <div
                ref={waterdropPulseRef}
                data-capsule-hit-region="true"
                className="transition-transform duration-75 will-change-transform"
              >
                <LiquidGlassSurface
                  theme={settings.theme}
                  materialTier="clear"
                  dynamicPalette={palette}
                  albumArtUrl={thumbUrl}
                  spectrumStore={spectrumStore}
                  isPlaying={media.isPlaying}
                  borderRadius={999}
                  bezelWidth={22}
                  refractionScale={40}
                  frostRadius={3.6}
                  viscousRef={viscousRef}
                  viscousFallback={viscousFallback}
                  enableEdgeBleed
                  paused={webglPaused}
                  motionNonce={motionNonce}
                  onInkModeChange={setInkMode}
                  onLiveWebGLChange={setIsLiveWebGL}
                  onMouseEnter={handleMouseEnter}
                  onMouseLeave={handleMouseLeave}
                  onContextMenu={handleContextMenu}
                  onWheel={handleWheel}
                  onPointerDown={handleWaterdropDown}
                  onPointerMove={handleWaterdropMove}
                  onPointerUp={handleWaterdropUp}
                  onPointerCancel={handleWaterdropCancel}
                  onDragStart={handlePreventDragStart}
                  className="flex h-[64px] w-[64px] cursor-grab select-none touch-none items-center justify-center p-[10px] active:cursor-grabbing"
                >
                  <motion.div
                    animate={{
                      scale: waterdropFlash ? [1, 1.16, 1] : 1,
                      rotate: media.isPlaying ? 360 : 0,
                    }}
                    transition={
                      media.isPlaying
                        ? { rotate: { duration: 14, repeat: Infinity, ease: "linear" } }
                        : { duration: 0.3 }
                    }
                    className="pointer-events-none relative h-[44px] w-[44px] shrink-0 select-none overflow-hidden rounded-full"
                    style={{
                      boxShadow: "0 0 0 1px var(--lg-art-ring), 0 3px 12px rgba(0,0,0,0.34)",
                    }}
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt=""
                        draggable={false}
                        className="pointer-events-none h-full w-full select-none object-cover"
                      />
                    ) : (
                      <div
                        className="flex h-full w-full items-center justify-center"
                        style={{
                          background: `radial-gradient(circle at 30% 30%, ${accentColor}, rgba(14,18,28,0.88))`,
                        }}
                      >
                        <Disc3 className="h-4 w-4 text-white/90" />
                      </div>
                    )}
                  </motion.div>
                </LiquidGlassSurface>
              </div>
            </motion.div>
          ) : (
            <div
              key="mode-capsule-stack"
              className={`relative flex gap-2 ${dockStackCrossAlign(settings.dockPosition)} ${
                isBottomEdgeDock ? "flex-col-reverse" : "flex-col"
              }`}
            >
            <motion.div
              key="mode-capsule"
              ref={sourceMenuRef}
              data-capsule-hit-region="true"
              data-capsule-boss-active={bossState?.isBossWave ? "true" : "false"}
              style={{ borderRadius: capsuleRadius }}
              initial={
                reducedMotion
                  ? { opacity: 0, width: capsuleWidth, height: capsuleHeight }
                  : {
                      opacity: 0,
                      scale: 0.95,
                      width: capsuleWidth,
                      height: capsuleHeight,
                    }
              }
              animate={{
                opacity: isSleeping && !showSleepMicroHud ? 0.56 : 1,
                scale: reducedMotion
                  ? 1
                  : capsuleDragOver
                    ? 1.04
                    : isSleeping && !showSleepMicroHud
                      ? 0.97
                      : 1,
                x: bossRecoilOffset.x,
                y: bossRecoilOffset.y,
                width: capsuleWidth,
                height: capsuleHeight,
              }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
              transition={
                bossRecoilOffset.x !== 0 || bossRecoilOffset.y !== 0
                  ? { type: "spring", stiffness: 760, damping: 24 }
                  : reducedMotion
                    ? { duration: 0.01 }
                    : LIQUID_MORPH_SPRING
              }
              onMouseEnter={handleMouseEnter}
              onPointerMove={handlePointerMove}
              onMouseLeave={handleMouseLeave}
              onDragOver={handleCapsuleDragOver}
              onDragLeave={handleCapsuleDragLeave}
              onDrop={handleCapsuleDrop}
              className={`relative min-w-0 shrink-0 ${
                sourceMenuOpen || weeklyRecapOpen ? "z-40" : "z-20"
              }`}
            >
              {/* Real Capsule_P Boss Overlay (Pixel Horns + Boss HP Bar + Floating Damage right on the real music capsule!) */}
              {rpgActive && (
                <Suspense fallback={null}>
                  <RealCapsuleBossFx
                    boss={bossState}
                    borderRadius={capsuleRadius}
                    bossDirection={isBottomEdgeDock ? "down" : "up"}
                  />
                </Suspense>
              )}

              {/* Quiet Weekly Recap Dot (Zero Text!) */}
              <AnimatePresence>
                {weeklyRecapActive && (
                  <motion.div
                    key="weekly-recap-dot-slot"
                    data-capsule-hit-region="true"
                    data-capsule-hit-kind="weekly-recap-dot"
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
                    transition={
                      reducedMotion
                        ? { duration: 0.01 }
                        : { type: "spring", stiffness: 460, damping: 26 }
                    }
                    className="absolute -right-1 -top-1 z-40"
                  >
                    <WeeklyRecapDot
                      hasUnseen={weeklyRecap.summary.hasUnseenDot}
                      open={weeklyRecapOpen}
                      language={settings.language}
                      onClick={handleToggleWeeklyRecap}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
              <LiquidGlassSurface
                theme={settings.theme}
                materialTier={isExpanded ? "regular" : "regular-small"}
                dynamicPalette={palette}
                albumArtUrl={thumbUrl}
                spectrumStore={spectrumStore}
                isPlaying={media.isPlaying}
                borderRadius={capsuleRadius}
                bezelWidth={isExpanded ? 26 : Math.min(20, Math.round(capsuleHeight * 0.25))}
                refractionScale={isExpanded ? 42 : 34}
                frostRadius={isExpanded ? 4.8 : 4.2}
                viscousRef={viscousRef}
                viscousFallback={viscousFallback}
                enableEdgeBleed
                paused={webglPaused}
                motionNonce={motionNonce}
                onInkModeChange={setInkMode}
                onLiveWebGLChange={setIsLiveWebGL}
                onContextMenu={handleContextMenu}
                onWheel={handleWheel}
                wrapperClassName="h-full w-full"
                className="h-full w-full"
              >
                <div className="relative h-full w-full min-w-0">
                <motion.div
                  initial={false}
                  animate={{ padding: isExpanded ? 12 : 6 }}
                  transition={reducedMotion ? { duration: 0.01 } : LIQUID_MORPH_SPRING}
                  className="h-full w-full min-w-0"
                >
                  {showSleepMicroHud ? (
                    <MicroHudPanel
                      widget={hudWidget}
                      onSelectWidget={handleSelectHudWidget}
                      language={settings.language}
                      accentColor={accentColor}
                      inkMode={inkMode}
                      refractEnabled={buttonRefractEnabled}
                      mediaTitle={media.title}
                      pomodoro={pomodoro}
                      stopwatch={stopwatch}
                      compactInline
                      paused={isSlideHidden}
                    />
                  ) : (
                    <div
                      className={`flex flex-col justify-start ${isExpanded ? "" : "h-full"}`}
                    >
                      {/* Row 1: Concentric Album Art + Track Typography + Mini EQ + Source Pill */}
                      <motion.div
                        ref={row1Ref}
                        initial={false}
                        animate={{ height: artSize }}
                        transition={reducedMotion ? { duration: 0.01 } : LIQUID_MORPH_SPRING}
                        className="flex w-full shrink-0 items-center gap-2.5"
                      >
                        <motion.div
                          initial={false}
                          animate={{ width: artSize, height: artSize }}
                          transition={reducedMotion ? { duration: 0.01 } : LIQUID_MORPH_SPRING}
                          className="relative flex shrink-0 items-center justify-center"
                        >
                          <motion.div
                            initial={false}
                            animate={{ scale: artScale }}
                            transition={reducedMotion ? { duration: 0.01 } : LIQUID_MORPH_SPRING}
                            className="shrink-0 will-change-transform"
                            style={{ width: ART_BASE_SIZE, height: ART_BASE_SIZE }}
                          >
                          <motion.button
                            type="button"
                            onClick={handlePlayPause}
                            animate={{
                              scale: reducedMotion ? 1 : media.isPlaying ? 1 : 0.94,
                            }}
                            whileTap={reducedMotion ? undefined : { scale: 0.94 }}
                            transition={reducedMotion ? { duration: 0.01 } : LIQUID_MORPH_SPRING}
                            className="group relative flex h-full w-full overflow-hidden will-change-transform"
                            style={{
                              borderRadius: artRadius,
                              transition: reducedMotion
                                ? undefined
                                : "border-radius 200ms cubic-bezier(0.22, 1, 0.36, 1)",
                              boxShadow: isLiquidGlassTheme
                                ? "inset 0 0.75px 0.5px rgba(255,255,255,0.45), 0 0 0 0.75px var(--lg-art-ring), 0 4px 12px rgba(0, 0, 0, 0.28)"
                                : "0 0 0 1px var(--lg-art-ring), 0 2px 8px rgba(0, 0, 0, 0.22)",
                              backgroundColor: "var(--lg-chip-bg)",
                            }}
                            aria-label={media.isPlaying ? t.capsule.pause : t.capsule.play}
                          >
                            <AnimatePresence mode="wait" initial={false}>
                              {thumbUrl ? (
                                <motion.img
                                  key={thumbUrl}
                                  src={thumbUrl}
                                  alt=""
                                  draggable={false}
                                  initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
                                  animate={{ opacity: 1, scale: 1 }}
                                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 1.04 }}
                                  transition={
                                    reducedMotion
                                      ? { duration: 0.01 }
                                      : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }
                                  }
                                  className="pointer-events-none h-full w-full select-none object-cover"
                                />
                              ) : (
                                <motion.div
                                  key="art-fallback"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={reducedMotion ? { duration: 0.01 } : { duration: 0.16 }}
                                  className="flex h-full w-full items-center justify-center lg-text-secondary"
                                >
                                  <Disc3 className="h-4 w-4" />
                                </motion.div>
                              )}
                            </AnimatePresence>
                            <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 backdrop-blur-[1px] transition-opacity group-hover:opacity-100">
                              {media.isPlaying ? (
                                <Pause className="h-3.5 w-3.5 fill-white text-white" />
                              ) : (
                                <Play className="ml-0.5 h-3.5 w-3.5 fill-white text-white" />
                              )}
                            </div>
                          </motion.button>
                        </motion.div>
                      </motion.div>

                      <div className="min-w-0 flex-1 overflow-hidden">
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.div
                            key={trackAnimKey}
                            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, x: trackSlidePx }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -trackSlidePx }}
                            transition={
                              reducedMotion
                                ? { duration: 0.01 }
                                : { duration: 0.15, ease: [0.22, 1, 0.36, 1] }
                            }
                            className="min-w-0"
                          >
                            <MarqueeText
                              text={media.title || "Capsule_P"}
                              className={`text-[13px] font-semibold leading-[1.2] lg-text-primary ${
                                isLiquidGlassTheme ? "lg-track-13" : "tracking-[-0.014em]"
                              }`}
                            />
                            <div
                              className={`mt-0.5 truncate text-[10.5px] font-medium leading-[1.15] lg-text-secondary ${
                                isLiquidGlassTheme ? "lg-track-11" : ""
                              }`}
                            >
                              {media.artist ||
                                media.album ||
                                (media.isPlaying ? media.sourceName : t.capsule.standby)}
                            </div>
                          </motion.div>
                        </AnimatePresence>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {!isExpanded && settings.funHardwareMonitorEnabled && (
                          <Suspense fallback={null}>
                            <CompactCgrRings inkMode={inkMode} paused={isSlideHidden} />
                          </Suspense>
                        )}
                        <MiniEqBars
                          spectrumStore={spectrumStore}
                          isPlaying={media.isPlaying}
                          paused={isSlideHidden}
                          theme={settings.theme}
                          inkMode={inkMode}
                          palette={palette}
                          count={isExpanded ? 5 : 4}
                        />

                        <LiquidGlassButton
                          variant="pill"
                          inkMode={inkMode}
                          active={sourceMenuOpen}
                          noDropShadow
                          refractEnabled={buttonRefractEnabled}
                          bezelWidth={10}
                          refractScale={40}
                          onClick={handleToggleSourceMenu}
                          className="flex h-[26px] items-center gap-1 rounded-full px-2"
                          title={media.sourceName ? t.capsule.sourceTitle(media.sourceName) : t.capsule.switchSource}
                          aria-label={t.capsule.switchSource}
                          aria-haspopup="menu"
                          aria-expanded={sourceMenuOpen}
                        >
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: media.isPlaying
                                ? accentColor
                                : inkMode === "dark"
                                  ? "rgba(15, 23, 42, 0.36)"
                                  : "rgba(255, 255, 255, 0.55)",
                              boxShadow: media.isPlaying ? `0 0 6px ${glowColor}` : "none",
                            }}
                          />
                          <ChevronDown
                            className={`h-3 w-3 lg-text-secondary ${
                              reducedMotion ? "" : "transition-transform duration-200"
                            } ${sourceMenuOpen ? "rotate-180" : ""}`}
                          />
                        </LiquidGlassButton>
                      </div>
                    </motion.div>
                  </div>
                )}
                </motion.div>

                {/* Expanded Lower Controls: pinned at final integer top/x so text NEVER shifts subpixels during shell padding/Row 1 spring */}
                <AnimatePresence initial={false}>
                  {isExpanded && !showSleepMicroHud && (
                    <motion.div
                      key="expanded-unfold"
                      ref={setExpandedUnfoldEl}
                      initial={{ opacity: 0 }}
                      animate={{
                        opacity: 1,
                        transition: reducedMotion
                          ? { duration: 0.01 }
                          : { delay: 0.04, duration: 0.14, ease: [0.22, 1, 0.36, 1] },
                      }}
                      exit={{
                        opacity: 0,
                        transition: reducedMotion
                          ? { duration: 0.01 }
                          : { duration: 0.08, ease: [0.4, 0, 1, 1] },
                      }}
                      style={{
                        top: 12 + artSize + 10,
                        ...(settings.dockPosition === "top-center"
                          ? { left: "50%", marginLeft: -156 }
                          : settings.dockPosition === "top-right" ||
                              settings.dockPosition === "bottom-right"
                            ? { right: 12 }
                            : { left: 12 }),
                      }}
                      className="absolute flex w-[312px] flex-col"
                    >
                          <div className="flex w-[312px] shrink-0 flex-col">
                            <div className="min-w-0 overflow-visible">
                              <AnimatePresence mode="wait" initial={false}>
                                <motion.div
                                  key={expandedTab}
                                  ref={setActiveTabPanelEl}
                                  data-expanded-tab={expandedTab}
                                  initial={{ opacity: 0 }}
                                  animate={{
                                    opacity: 1,
                                    transition: reducedMotion
                                      ? { duration: 0.01 }
                                      : { duration: 0.14, ease: [0.22, 1, 0.36, 1] },
                                  }}
                                  exit={{
                                    opacity: 0,
                                    transition: reducedMotion
                                      ? { duration: 0.01 }
                                      : { duration: 0.09, ease: [0.4, 0, 1, 1] },
                                  }}
                                >
                                  {expandedTab === "mixer" ? (
                                    <QuickMixerPanel
                                      theme={settings.theme}
                                      language={settings.language}
                                      palette={palette}
                                      accentColor={accentColor}
                                      inkMode={inkMode}
                                      refractEnabled={buttonRefractEnabled}
                                      masterVolume={masterVolume}
                                      masterMuted={masterMuted}
                                      sessions={audioSessions}
                                      devices={devices}
                                      mixerPresets={mixerPresets}
                                      activeMixerPresetId={activeMixerPresetId}
                                      eqPresets={eqPresets}
                                      activeEqPresetId={settings.eqActivePresetId}
                                      sleepTimer={sleepTimer}
                                      onMasterChange={backend.setMasterVolume}
                                      onToggleMasterMute={backend.toggleMasterMute}
                                      onSessionVolume={backend.setSessionVolume}
                                      onSessionMute={backend.setSessionMute}
                                      onApplyMixerPreset={backend.applyMixerPreset}
                                      onSelectDevice={backend.selectDevice}
                                      onCycleEqPreset={handleCycleEqPreset}
                                      onSetSleepTimer={backend.setSleepTimerPreset}
                                    />
                                  ) : expandedTab === "hud" ? (
                                    <MicroHudPanel
                                      widget={hudWidget}
                                      onSelectWidget={handleSelectHudWidget}
                                      language={settings.language}
                                      accentColor={accentColor}
                                      inkMode={inkMode}
                                      refractEnabled={buttonRefractEnabled}
                                      mediaTitle={media.title}
                                      pomodoro={pomodoro}
                                      stopwatch={stopwatch}
                                      paused={isSlideHidden}
                                    />
                                  ) : (
                                  <div className="flex flex-col gap-1.5 px-0.5">
                                    <MediaTimelineBar
                                      timelineStore={timelineStore}
                                      accentColor={accentColor}
                                      inkMode={inkMode}
                                      language={settings.language}
                                      paused={isSlideHidden}
                                      onSeekCommit={handleSeekCommit}
                                    />

                                    <div className="flex items-center justify-center gap-4 pt-0.5">
                                      <LiquidGlassButton
                                        variant="circle"
                                        inkMode={inkMode}
                                        noDropShadow
                                        refractEnabled={buttonRefractEnabled}
                                        bezelWidth={11}
                                        refractScale={40}
                                        onClick={handlePrev}
                                        className="flex h-8 w-8 items-center justify-center rounded-full"
                                        aria-label={t.capsule.previous}
                                      >
                                        <SkipBack className="h-4 w-4 fill-current" />
                                      </LiquidGlassButton>
                                      {!isLiquidGlassTheme ? (
                                        <button
                                          type="button"
                                          onClick={handlePlayPause}
                                          className={`flex h-9 w-11 items-center justify-center rounded-full ${
                                            reducedMotion
                                              ? ""
                                              : "transition-transform duration-200 hover:scale-105 active:scale-95"
                                          } ${primaryPlayBtnClass}`}
                                          aria-label={media.isPlaying ? t.capsule.pause : t.capsule.play}
                                        >
                                          <AnimatePresence mode="wait" initial={false}>
                                            <motion.span
                                              key={media.isPlaying ? "pause" : "play"}
                                              initial={
                                                reducedMotion
                                                  ? { opacity: 0 }
                                                  : { scale: 0.62, opacity: 0 }
                                              }
                                              animate={{
                                                scale: 1,
                                                opacity: 1,
                                                transition: reducedMotion
                                                  ? { duration: 0.01 }
                                                  : {
                                                      type: "spring",
                                                      stiffness: 520,
                                                      damping: 28,
                                                    },
                                              }}
                                              exit={
                                                reducedMotion
                                                  ? { opacity: 0, transition: { duration: 0.01 } }
                                                  : {
                                                      scale: 0.62,
                                                      opacity: 0,
                                                      transition: { duration: 0.09 },
                                                    }
                                              }
                                              className="inline-flex items-center justify-center"
                                            >
                                              {media.isPlaying ? (
                                                <Pause className="h-4 w-4 fill-current" />
                                              ) : (
                                                <Play className="ml-0.5 h-4 w-4 fill-current" />
                                              )}
                                            </motion.span>
                                          </AnimatePresence>
                                        </button>
                                      ) : (
                                        <LiquidGlassButton
                                          variant="pill"
                                          emphasis="primary"
                                          inkMode={inkMode}
                                          noDropShadow
                                          refractEnabled={buttonRefractEnabled}
                                          bezelWidth={14}
                                          refractScale={48}
                                          onClick={handlePlayPause}
                                          className="flex h-9 w-12 items-center justify-center rounded-full"
                                          aria-label={media.isPlaying ? t.capsule.pause : t.capsule.play}
                                        >
                                          <AnimatePresence mode="wait" initial={false}>
                                            <motion.span
                                              key={media.isPlaying ? "pause" : "play"}
                                              initial={
                                                reducedMotion
                                                  ? { opacity: 0 }
                                                  : { scale: 0.62, opacity: 0 }
                                              }
                                              animate={{
                                                scale: 1,
                                                opacity: 1,
                                                transition: reducedMotion
                                                  ? { duration: 0.01 }
                                                  : {
                                                      type: "spring",
                                                      stiffness: 520,
                                                      damping: 28,
                                                    },
                                              }}
                                              exit={
                                                reducedMotion
                                                  ? { opacity: 0, transition: { duration: 0.01 } }
                                                  : {
                                                      scale: 0.62,
                                                      opacity: 0,
                                                      transition: { duration: 0.09 },
                                                    }
                                              }
                                              className="inline-flex items-center justify-center"
                                            >
                                              {media.isPlaying ? (
                                                <Pause className="h-4 w-4 fill-current" />
                                              ) : (
                                                <Play className="ml-0.5 h-4 w-4 fill-current" />
                                              )}
                                            </motion.span>
                                          </AnimatePresence>
                                        </LiquidGlassButton>
                                      )}
                                      <LiquidGlassButton
                                        variant="circle"
                                        inkMode={inkMode}
                                        noDropShadow
                                        refractEnabled={buttonRefractEnabled}
                                        bezelWidth={11}
                                        refractScale={40}
                                        onClick={handleNext}
                                        className="flex h-8 w-8 items-center justify-center rounded-full"
                                        aria-label={t.capsule.next}
                                      >
                                        <SkipForward className="h-4 w-4 fill-current" />
                                      </LiquidGlassButton>
                                    </div>

                                    {settings.funHardwareMonitorEnabled && (
                                      <Suspense fallback={null}>
                                        <ExpandedCgrStrip inkMode={inkMode} paused={isSlideHidden} />
                                      </Suspense>
                                    )}
                                  </div>
                                )}
                              </motion.div>
                            </AnimatePresence>
                          </div>

                          {/* Bottom Navigation Bar */}
                          <div className="lg-divider mt-2 flex shrink-0 items-center justify-between border-t pt-2">
                            <LiquidGlassSegmentedControl
                              options={navTabOptions}
                              value={expandedTab}
                              onChange={setExpandedTab}
                              compact
                              isLiquidGlassTheme={isLiquidGlassTheme}
                            />

                            <div className="flex items-center gap-1.5">
                              {media.sourceName && (
                                <span className="max-w-[80px] truncate px-1 text-[10px] font-medium lg-text-muted">
                                  {media.sourceName}
                                </span>
                              )}
                              <LiquidGlassButton
                                variant="circle"
                                inkMode={inkMode}
                                noDropShadow
                                refractEnabled={buttonRefractEnabled}
                                bezelWidth={10}
                                refractScale={38}
                                onPointerDown={handleSettingsBtnPointerDown}
                                onClick={handleSettingsBtnClick}
                                className="relative z-20 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full"
                                title={t.capsule.openSettings}
                                aria-label={t.capsule.openSettings}
                              >
                                <Settings className="h-3.5 w-3.5" />
                              </LiquidGlassButton>
                            </div>
                          </div>
                          </div>
                    </motion.div>
                  )}
                </AnimatePresence>
                </div>
              </LiquidGlassSurface>

              <Suspense fallback={null}>
                <AnimatePresence>
                  {sourceMenuOpen && sourceMenuReady && isStandardCapsule && (
                    <SourceMenuPopover
                      key="source-menu-popover"
                      theme={settings.theme}
                      inkMode={inkMode}
                      language={settings.language}
                      palette={palette}
                      accentColor={accentColor}
                      glowColor={glowColor}
                      popoverOpensUp={popoverOpensUp}
                      sources={media.availableSources}
                      onKeepExpanded={handleKeepExpanded}
                      onSelectSource={handleSelectSource}
                      onOpenSettings={handleOpenSettingsFromPopover}
                      onClose={handleCloseSourceMenu}
                    />
                  )}
                </AnimatePresence>
              </Suspense>

              {/* Liquid Glass Weekly Recap Popover */}
              {weeklyRecapActive && (
                <Suspense fallback={null}>
                  <WeeklyRecapPopover
                    open={weeklyRecapOpen}
                    summary={weeklyRecap.summary}
                    theme={settings.theme}
                    inkMode={inkMode}
                    palette={palette}
                    opensUp={popoverOpensUp}
                    language={settings.language}
                    alignLeft={
                      settings.dockPosition === "top-left" ||
                      settings.dockPosition === "bottom-left"
                    }
                    onKeepExpanded={handleKeepExpanded}
                    onReset={weeklyRecap.resetRecap}
                    onClose={handleCloseWeeklyRecap}
                  />
                </Suspense>
              )}
            </motion.div>

            {/* Independent Module: Magnetic Drop Shelf Pocket */}
            {settings.funDropShelfEnabled && (
              <Suspense fallback={null}>
                <DropShelfPocket
                  enabled={settings.funDropShelfEnabled}
                  theme={settings.theme}
                  inkMode={inkMode}
                  language={settings.language}
                  palette={palette}
                  paused={webglPaused}
                  motionNonce={motionNonce}
                  externalDragOver={capsuleDragOver}
                  externalDropEvent={capsuleDropEvent}
                  onKeepExpanded={handleKeepExpanded}
                  onMouseLeave={handleMouseLeave}
                  onInternalDragChange={handleInternalDragChange}
                  onVisibleChange={setShelfHasItems}
                  onDropCompleted={handleDropCompleted}
                />
              </Suspense>
            )}

            {/* Independent Module: 16-bit Pixel Mini RPG (Attacks REAL Capsule_P above during Boss Waves!) */}
            {rpgActive && (
              <Suspense fallback={null}>
                <MiniRpgOverlay
                  enabled={rpgActive}
                  theme={settings.theme}
                  inkMode={inkMode}
                  palette={palette}
                  mediaIsPlaying={media.isPlaying}
                  paused={isSlideHidden}
                  bossDirection={isBottomEdgeDock ? "down" : "up"}
                  language={settings.language}
                  onBossStateChange={setBossState}
                  onKeepExpanded={handleKeepExpanded}
                  onMouseLeaveArea={handleMouseLeave}
                />
              </Suspense>
            )}
            </div>
          )}
        </AnimatePresence>

        {/* Standalone Floating Wheel Volume HUD Pill (lightweight glass, no extra WebGL2 context) */}
        <AnimatePresence>
          {volumeToast && !isSlideHidden && (
            <div
              style={
                popoverOpensUp
                  ? { bottom: "calc(100% + 8px)" }
                  : { top: "calc(100% + 8px)" }
              }
              className={`pointer-events-none absolute z-40 ${toastAlignClass}`}
            >
              <motion.div
                initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.71 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.71 }}
                transition={
                  reducedMotion
                    ? { duration: 0.08 }
                    : {
                        scale: LIQUID_POPOVER_SPRING,
                        opacity: { duration: 0.12, ease: [0.22, 1, 0.36, 1] },
                      }
                }
                style={{
                  transformOrigin: `${popoverOpensUp ? "bottom" : "top"} ${toastAlign}`,
                }}
              >
                <LiquidGlassSurface
                  theme={settings.theme}
                  materialTier="panel"
                  inkModeOverride={inkMode}
                  surfaceVariant="popover"
                  dynamicPalette={palette}
                  borderRadius={999}
                  disableRefraction
                  className="px-2.5 py-1 text-[11px] lg-text-primary"
                >
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <Volume2 className="h-3 w-3 shrink-0" style={{ color: accentColor }} />
                    <span className="max-w-[60px] truncate leading-none lg-text-secondary">
                      {volumeToast.label}
                    </span>
                    <div
                      className="h-1.5 w-11 shrink-0 overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--lg-track-bg)" }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.round(volumeToast.value * 100)}%`,
                          backgroundColor: accentColor,
                        }}
                      />
                    </div>
                    <span className="min-w-[34px] shrink-0 whitespace-nowrap text-right font-medium leading-none tabular-nums lg-text-primary">
                      {Math.round(volumeToast.value * 100)}%
                    </span>
                  </div>
                </LiquidGlassSurface>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

export default CapsuleView;
