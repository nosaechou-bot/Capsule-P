import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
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
  type AppSettings,
  type DisplayMode,
  type InkMode,
  type MicroHudWidget,
} from "../types/ipc";
import {
  DEFAULT_DYNAMIC_PALETTE,
  extractPaletteFromBase64,
  isSameDynamicPalette,
  lerpDynamicPalette,
  type DynamicPalette,
} from "../utils/colorExtract";
import {
  blendViscousHandoff,
  evaluateViscousTimeline,
  VISCOUS_EMERGE_DURATION_MS,
  VISCOUS_RETRACT_DURATION_MS,
  type ViscousFrameState,
} from "../utils/liquidGlassOptics";
import {
  CAPSULE_EXPANDED_MAX_HEIGHT,
  CAPSULE_EXPANDED_MIN_HEIGHT,
  CAPSULE_EXPANDED_PADDING_Y,
  areCapsuleHitRectsEqual,
  computeCapsuleWindowSize,
  computeExpandedCapsuleHeight,
  computeVolumeToastHorizontalAlign,
  dockFlexAlign,
  evaluatePlaybackPopTransition,
  findMatchingAudioSession,
  formatSleepTimerStatus,
  formatTime,
  isBottomEdgeDockPosition,
  isTopDockPosition,
  normalizeCapsuleHitRects,
  normalizeThumb,
  type CapsuleHitRect,
} from "../utils/capsuleLogic";
import { useCapsuleBackend } from "../hooks/useCapsuleBackend";
import { usePomodoro } from "../hooks/usePomodoro";
import { useI18n } from "../i18n";
import {
  configureBackdropRefreshRate,
  type ViscousShaderParams,
} from "./LiquidGlassWebGL";
import {
  GlassBeadSlider,
  LIQUID_MORPH_SPRING,
  LIQUID_PILL_SPRING,
  LIQUID_POPOVER_SPRING,
  LIQUID_UNFOLD_TRANSITION,
  LiquidGlassButton,
  LiquidGlassSurface,
  type ViscousFallbackPreview,
} from "./LiquidGlassSurface";
import { QuickMixerPanel } from "./QuickMixerPanel";
import { MarqueeText, MiniEqBars, PulseWaveformSvg } from "./capsule/CapsuleWidgets";
import { MicroHudPanel } from "./capsule/MicroHudPanel";
import { SourceMenuPopover } from "./capsule/SourceMenuPopover";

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

  const [palette, setPalette] = useState<DynamicPalette>(DEFAULT_DYNAMIC_PALETTE);
  const paletteRef = useRef<DynamicPalette>(DEFAULT_DYNAMIC_PALETTE);
  const paletteRafRef = useRef<number | null>(null);
  const [inkMode, setInkMode] = useState<InkMode>("light");
  const [isLiveWebGL, setIsLiveWebGL] = useState<boolean>(false);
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
  const [localSeekPos, setLocalSeekPos] = useState<number | null>(null);
  const [isSleeping, setIsSleeping] = useState(false);
  const [trackPopActive, setTrackPopActive] = useState(false);
  const [hudWidget, setHudWidget] = useState<MicroHudWidget>(settings.microHudWidget);
  const [capsuleContentEl, setCapsuleContentEl] = useState<HTMLDivElement | null>(null);
  const [measuredExpandedHeight, setMeasuredExpandedHeight] = useState<number | null>(null);

  // Lifted Pomodoro timer survives collapse & tab switches
  const pomodoro = usePomodoro();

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

  // Viscous Screen-Edge Capillary Detachment Refs (60/120fps zero-rerender pipeline)
  const viscousWrapperRef = useRef<HTMLDivElement | null>(null);
  const viscousAnimRafRef = useRef<number | null>(null);
  const liveViscousFrameRef = useRef<ViscousFrameState | null>(null);
  const viscousRef = useRef<ViscousShaderParams>({
    edgeSide: -1,
    adhesion: 0,
    stretch: 0,
    siriGlow: 0,
  });
  const [viscousFallback, setViscousFallback] = useState<ViscousFallbackPreview | undefined>(
    undefined,
  );
  const prevSlideHiddenRef = useRef<boolean>(true);
  const replayViscousTriggerRef = useRef<() => void>(() => {});

  const lastTrackKeyRef = useRef<string>("");
  const prevIsPlayingRef = useRef<boolean>(false);
  const expandTimerRef = useRef<number | null>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const trackPopTimerRef = useRef<number | null>(null);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  const rootContainerRef = useRef<HTMLDivElement | null>(null);
  const lastSentHitRectsRef = useRef<CapsuleHitRect[] | null>(null);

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
      setHoverExpanded(false);
      setIsHovered(false);
    } else {
      replayViscousTriggerRef.current();
    }
  }, []);

  const backend = useCapsuleBackend({
    initialVisibilityMode: settings.visibilityMode,
    onVisibilityChange: handleBackendVisibilityChange,
  });

  const {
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
  } = backend;

  // Direct DOM refs for zero-rerender bass pulse on waterdrop & strip idle glow
  const waterdropPulseRef = useRef<HTMLDivElement | null>(null);
  const stripGlowRef = useRef<HTMLDivElement | null>(null);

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
      if (viscousAnimRafRef.current) window.cancelAnimationFrame(viscousAnimRafRef.current);
    };
  }, []);

  // Close source menu on outside pointerdown
  useEffect(() => {
    if (!sourceMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(e.target as Node)) {
        setSourceMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [sourceMenuOpen]);

  // Refresh mixer data when switching into the mixer tab
  useEffect(() => {
    if (expandedTab === "mixer") {
      void backend.refreshMixerData();
    }
  }, [expandedTab, backend.refreshMixerData]);

  // Extract dynamic palette when album art changes and smoothly interpolate colors
  useEffect(() => {
    let active = true;
    const cancelAnim = () => {
      if (paletteRafRef.current !== null) {
        window.cancelAnimationFrame(paletteRafRef.current);
        paletteRafRef.current = null;
      }
    };

    extractPaletteFromBase64(media.thumbnailBase64).then((target) => {
      if (!active) return;
      const start = paletteRef.current;
      if (isSameDynamicPalette(start, target)) return;

      cancelAnim();

      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (prefersReducedMotion) {
        paletteRef.current = target;
        setPalette(target);
        return;
      }

      const DURATION_MS = 650;
      const MIN_FRAME_MS = 48; // ~21fps palette interpolation (cuts full-tree re-renders ~3x)
      const startTime = performance.now();
      let lastCommitAt = startTime;

      const step = (now: number) => {
        if (!active) return;
        const rawT = Math.min(1, Math.max(0, (now - startTime) / DURATION_MS));
        if (rawT < 1 && now - lastCommitAt < MIN_FRAME_MS) {
          paletteRafRef.current = window.requestAnimationFrame(step);
          return;
        }
        lastCommitAt = now;
        // Cubic ease-out for silky color morphing on track switch
        const eased = 1 - Math.pow(1 - rawT, 3);
        const next = rawT >= 1 ? target : lerpDynamicPalette(start, target, eased);
        paletteRef.current = next;
        setPalette(next);

        if (rawT < 1) {
          paletteRafRef.current = window.requestAnimationFrame(step);
        } else {
          paletteRafRef.current = null;
        }
      };

      paletteRafRef.current = window.requestAnimationFrame(step);
    });

    return () => {
      active = false;
      cancelAnim();
    };
  }, [media.thumbnailBase64]);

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
    if (media.isPlaying || isHovered || sourceMenuOpen || settings.pauseSleepSeconds <= 0) {
      setIsSleeping(false);
      return;
    }
    const id = window.setTimeout(() => {
      setIsSleeping(true);
    }, settings.pauseSleepSeconds * 1000);
    return () => window.clearTimeout(id);
  }, [media.isPlaying, isHovered, sourceMenuOpen, settings.pauseSleepSeconds]);

  const baseMode: DisplayMode = settings.funZeroUiWaterdrop ? "waterdrop" : settings.displayMode;
  const effectiveMode: DisplayMode = useMemo(() => {
    if (baseMode === "compact" && settings.expandOnHover && hoverExpanded) {
      return "expanded";
    }
    return baseMode;
  }, [baseMode, settings.expandOnHover, hoverExpanded]);

  const showTimeline =
    effectiveMode === "strip" || (effectiveMode === "expanded" && expandedTab === "music");

  // Smooth local timeline progression while playing (only when timeline UI is displayed)
  useEffect(() => {
    const hiddenOffScreen = !capsuleVisible && settings.visibilityMode === "edge-autohide";
    if (!showTimeline || !media.isPlaying || localSeekPos !== null || hiddenOffScreen) return;
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setMedia((prev) => {
        if (!prev.isPlaying || prev.durationSecs <= 0) return prev;
        return {
          ...prev,
          positionSecs: Math.min(prev.durationSecs, prev.positionSecs + 0.5),
        };
      });
    }, 500);
    return () => window.clearInterval(id);
  }, [showTimeline, media.isPlaying, localSeekPos, capsuleVisible, settings.visibilityMode, setMedia]);

  const isExpanded = effectiveMode === "expanded";
  const isStandardCapsule = effectiveMode === "compact" || effectiveMode === "expanded";
  const isTopDock = isTopDockPosition(settings.dockPosition);
  const isBottomEdgeDock = isBottomEdgeDockPosition(settings.dockPosition);
  const isSlideHidden = !capsuleVisible && settings.visibilityMode === "edge-autohide";

  const shaderEdgeSide: -1 | 1 = isTopDock ? -1 : 1;
  const pullEdgeSign: 1 | -1 = isTopDock ? 1 : -1;
  const restBezelGapPx = isTopDock ? 14 : 16;

  // Drive 60/120fps Viscous Screen-Edge Emergence & Coalescent Retraction
  const runViscousTransition = useCallback(
    (phase: "emerging" | "retracting") => {
      const wasInFlight = viscousAnimRafRef.current !== null;
      const handoffFrom = wasInFlight ? liveViscousFrameRef.current : null;
      if (viscousAnimRafRef.current !== null) {
        window.cancelAnimationFrame(viscousAnimRafRef.current);
        viscousAnimRafRef.current = null;
      }

      const wrapper = viscousWrapperRef.current;
      const reducedMotion =
        typeof window !== "undefined" &&
        (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

      if (reducedMotion) {
        liveViscousFrameRef.current = null;
        viscousRef.current = {
          edgeSide: shaderEdgeSide,
          adhesion: 0,
          stretch: 0,
          siriGlow: 0,
        };
        setViscousFallback(undefined);
        if (wrapper) {
          wrapper.style.transform =
            phase === "retracting"
              ? `translate3d(0, ${-56 * pullEdgeSign}px, 0) scale(1, 1)`
              : "translate3d(0, 0px, 0) scale(1, 1)";
          wrapper.style.opacity = phase === "retracting" ? "0" : "1";
        }
        setMotionNonce((n) => n + 1);
        return;
      }

      const startAt = performance.now();
      const isLiquidGlass = settings.theme === "liquid-glass";

      if (!isLiquidGlass) {
        const stdDuration = phase === "emerging" ? 260 : 210;
        const fromY = handoffFrom
          ? handoffFrom.offsetY
          : phase === "emerging"
            ? -48 * pullEdgeSign
            : 0;
        const toY = phase === "emerging" ? 0 : -54 * pullEdgeSign;
        const fromOp = handoffFrom ? handoffFrom.opacity : phase === "emerging" ? 0 : 1;
        const toOp = phase === "emerging" ? 1 : 0;

        viscousRef.current = {
          edgeSide: shaderEdgeSide,
          adhesion: 0,
          stretch: 0,
          siriGlow: 0,
        };
        setViscousFallback(undefined);

        const applySimpleFrame = (now: number) => {
          const elapsed = Math.max(0, now - startAt);
          const u = Math.min(1, elapsed / stdDuration);
          const ease = 1 - Math.pow(1 - u, 3);
          const offsetY = fromY + (toY - fromY) * ease;
          const opacity = fromOp + (toOp - fromOp) * ease;
          const settled = u >= 1;

          liveViscousFrameRef.current = {
            offsetY,
            scaleX: 1,
            scaleY: 1,
            opacity,
            adhesion: 0,
            stretch: 0,
            siriGlow: 0,
            settled,
          };

          const el = viscousWrapperRef.current;
          if (el) {
            el.style.transform = `translate3d(0, ${offsetY.toFixed(2)}px, 0) scale(1, 1)`;
            el.style.opacity = opacity.toFixed(3);
          }

          if (!settled) {
            viscousAnimRafRef.current = window.requestAnimationFrame(applySimpleFrame);
          } else {
            viscousAnimRafRef.current = null;
          }
        };

        setMotionNonce((n) => n + 1);
        applySimpleFrame(startAt);
        return;
      }

      const totalDuration =
        phase === "emerging" ? VISCOUS_EMERGE_DURATION_MS : VISCOUS_RETRACT_DURATION_MS;
      let lastFallbackSync = -100;

      const applyFrame = (now: number) => {
        const elapsed = Math.max(0, now - startAt);
        const rawFrame = evaluateViscousTimeline(phase, elapsed, pullEdgeSign);
        const frame = handoffFrom
          ? blendViscousHandoff(handoffFrom, rawFrame, elapsed)
          : rawFrame;
        liveViscousFrameRef.current = frame;
        const el = viscousWrapperRef.current;

        if (el) {
          el.style.transform = `translate3d(0, ${frame.offsetY.toFixed(2)}px, 0) scale(${frame.scaleX.toFixed(4)}, ${frame.scaleY.toFixed(4)})`;
          el.style.opacity = frame.opacity.toFixed(3);
        }

        viscousRef.current = {
          edgeSide: shaderEdgeSide,
          adhesion: frame.adhesion,
          stretch: frame.stretch,
          siriGlow: frame.siriGlow,
        };

        if (now - lastFallbackSync >= 28 || frame.settled) {
          lastFallbackSync = now;
          if (frame.adhesion > 0.02 && !frame.settled) {
            setViscousFallback({
              edgeSide: shaderEdgeSide,
              adhesion: frame.adhesion,
              siriGlow: viscousRef.current.siriGlow,
              gapPx: Math.max(0, restBezelGapPx + frame.offsetY * pullEdgeSign),
            });
          } else {
            setViscousFallback(undefined);
          }
        }

        if (!frame.settled && elapsed < totalDuration + 16) {
          viscousAnimRafRef.current = window.requestAnimationFrame(applyFrame);
        } else {
          viscousAnimRafRef.current = null;
          liveViscousFrameRef.current = frame;
          if (phase === "emerging" && el) {
            el.style.transform = "translate3d(0, 0px, 0) scale(1, 1)";
            el.style.opacity = "1";
          }
          viscousRef.current = {
            edgeSide: shaderEdgeSide,
            adhesion: 0,
            stretch: 0,
            siriGlow: 0,
          };
          setViscousFallback(undefined);
        }
      };

      setMotionNonce((n) => n + 1);
      applyFrame(startAt);
    },
    [pullEdgeSign, restBezelGapPx, settings.theme, shaderEdgeSide],
  );

  replayViscousTriggerRef.current = () => {
    if (!isSlideHidden) {
      runViscousTransition("emerging");
    }
  };

  useEffect(() => {
    viscousRef.current.edgeSide = shaderEdgeSide;
  }, [shaderEdgeSide]);

  useEffect(() => {
    const wasHidden = prevSlideHiddenRef.current;
    prevSlideHiddenRef.current = isSlideHidden;

    if (isSlideHidden && !wasHidden) {
      runViscousTransition("retracting");
    } else if (!isSlideHidden && wasHidden) {
      runViscousTransition("emerging");
    } else if (isSlideHidden && viscousWrapperRef.current) {
      viscousWrapperRef.current.style.transform = `translate3d(0, ${-58 * pullEdgeSign}px, 0) scale(1.1, 0.82)`;
      viscousWrapperRef.current.style.opacity = "0";
    }
  }, [isSlideHidden, pullEdgeSign, runViscousTransition]);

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

  // Zero-Clip Window Resize Coordination (0ms Grow / 320ms Delayed Shrink)
  // For bottom-docked source menus, wait for resize_capsule + 1 frame before mounting
  // the upward popover so WebView2 never jitters mid-resize.
  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;

    const { width: targetW, height: targetH } = computeCapsuleWindowSize({
      effectiveMode,
      expandedTab,
      sourceMenuOpen,
      hasVolumeToast: Boolean(volumeToast),
      visibilityMode: settings.visibilityMode,
      dockPosition: settings.dockPosition,
    });

    const cur = currentWinSizeRef.current;
    const sizeChanged = targetW !== cur.w || targetH !== cur.h;
    const isGrowing = targetW > cur.w || targetH > cur.h;

    if (!sourceMenuOpen) {
      setSourceMenuReady(false);
    }

    if (!sizeChanged) {
      if (sourceMenuOpen) {
        setSourceMenuReady(true);
      }
      return;
    }

    if (shrinkTimerRef.current) {
      window.clearTimeout(shrinkTimerRef.current);
      shrinkTimerRef.current = null;
    }

    if (isGrowing) {
      currentWinSizeRef.current = { w: targetW, h: targetH };
      invoke("resize_capsule", { width: targetW, height: targetH })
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
      shrinkTimerRef.current = window.setTimeout(() => {
        currentWinSizeRef.current = { w: targetW, h: targetH };
        invoke("resize_capsule", { width: targetW, height: targetH }).catch(() => {});
        shrinkTimerRef.current = null;
      }, 320);
    }

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (shrinkTimerRef.current) {
        window.clearTimeout(shrinkTimerRef.current);
        shrinkTimerRef.current = null;
      }
    };
  }, [
    effectiveMode,
    expandedTab,
    sourceMenuOpen,
    volumeToast,
    settings.visibilityMode,
    settings.dockPosition,
  ]);

  // Synchronize exact visible interactive UI rectangles (in untransformed CSS viewport px)
  // to Rust so transparent window padding & empty space pass 100% of clicks through to apps behind.
  useLayoutEffect(() => {
    const sendHitRects = (rects: CapsuleHitRect[]) => {
      const prev = lastSentHitRectsRef.current;
      if (prev && areCapsuleHitRectsEqual(prev, rects, 1)) {
        return;
      }
      lastSentHitRectsRef.current = rects;
      invoke("update_capsule_hit_rects", { rects }).catch(() => {});
    };

    if (isSlideHidden) {
      sendHitRects([]);
      return;
    }

    const wrapper = viscousWrapperRef.current;
    if (!wrapper) return;

    const getUntransformedLayoutRect = (el: HTMLElement): CapsuleHitRect => {
      let x = 0;
      let y = 0;
      let cur: HTMLElement | null = el;
      while (cur) {
        x += cur.offsetLeft - cur.scrollLeft;
        y += cur.offsetTop - cur.scrollTop;
        cur = cur.offsetParent as HTMLElement | null;
      }
      return {
        x,
        y,
        width: el.offsetWidth,
        height: el.offsetHeight,
      };
    };

    let rafId: number | null = null;
    const observedEls = new Set<HTMLElement>();
    let resizeObserver: ResizeObserver | null = null;

    const measureAndSync = () => {
      rafId = null;
      const nodes = wrapper.querySelectorAll<HTMLElement>('[data-capsule-hit-region="true"]');
      const rawRects: CapsuleHitRect[] = [];
      const activeNodes = new Set<HTMLElement>();

      nodes.forEach((el) => {
        if (
          el.dataset.capsuleHitKind === "source-menu" &&
          (!sourceMenuOpen || !sourceMenuReady)
        ) {
          return;
        }
        activeNodes.add(el);
        rawRects.push(getUntransformedLayoutRect(el));
      });

      if (resizeObserver) {
        for (const oldEl of observedEls) {
          if (!activeNodes.has(oldEl) && oldEl !== rootContainerRef.current) {
            resizeObserver.unobserve(oldEl);
            observedEls.delete(oldEl);
          }
        }
        for (const el of activeNodes) {
          if (!observedEls.has(el)) {
            resizeObserver.observe(el);
            observedEls.add(el);
          }
        }
      }

      const viewport =
        typeof window !== "undefined"
          ? { width: window.innerWidth, height: window.innerHeight }
          : undefined;
      sendHitRects(normalizeCapsuleHitRects(rawRects, viewport));
    };

    const scheduleMeasure = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(measureAndSync);
      }
    };

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      if (rootContainerRef.current) {
        resizeObserver.observe(rootContainerRef.current);
        observedEls.add(rootContainerRef.current);
      }
    }

    measureAndSync();

    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(scheduleMeasure)
        : null;
    mutationObserver?.observe(wrapper, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-capsule-hit-region", "data-capsule-hit-kind"],
    });

    window.addEventListener("resize", scheduleMeasure);

    return () => {
      window.removeEventListener("resize", scheduleMeasure);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      observedEls.clear();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [
    isSlideHidden,
    effectiveMode,
    expandedTab,
    sourceMenuOpen,
    sourceMenuReady,
    isHovered,
    trackPopActive,
    settings.dockPosition,
    settings.visibilityMode,
    audioSessions.length,
    measuredExpandedHeight,
  ]);

  const isLiquidGlassTheme = settings.theme === "liquid-glass";
  // Skip redundant per-button SVG displacement filters when live WebGL2 backdrop is active
  const buttonRefractEnabled = isLiquidGlassTheme && !isLiveWebGL;

  const accentColor = useMemo(() => {
    if (settings.theme === "spotify") return "#1DB954";
    if (settings.theme === "dynamic") return palette.primary;
    return inkMode === "dark" ? "#1e293b" : "rgba(255, 255, 255, 0.92)";
  }, [settings.theme, palette, inkMode]);

  const glowColor = useMemo(() => {
    if (settings.theme === "spotify") return "rgba(29, 185, 84, 0.58)";
    if (settings.theme === "dynamic") return palette.glow;
    return inkMode === "dark" ? "rgba(15, 23, 42, 0.28)" : "rgba(255, 255, 255, 0.48)";
  }, [settings.theme, palette, inkMode]);

  const cancelPendingCollapse = useCallback(() => {
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const handleKeepExpanded = useCallback(() => {
    cancelPendingCollapse();
    setIsHovered(true);
    setIsSleeping(false);
  }, [cancelPendingCollapse]);

  const handleMouseEnter = () => {
    cancelPendingCollapse();
    setIsHovered(true);
    setIsSleeping(false);
    if (baseMode === "compact" && settings.expandOnHover && !sourceMenuOpen && !hoverExpanded) {
      if (expandTimerRef.current) window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = window.setTimeout(() => {
        expandTimerRef.current = null;
        setHoverExpanded(true);
      }, 150);
    }
  };

  const handlePointerMove = () => {
    cancelPendingCollapse();
    if (!isHovered) {
      setIsHovered(true);
      setIsSleeping(false);
    }
  };

  const handleMouseLeave = () => {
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
  };

  const handleOpenSettings = useCallback(() => {
    invoke("open_settings_window").catch(() => {});
  }, []);

  const handleOpenSettingsFromPopover = useCallback(() => {
    setSourceMenuOpen(false);
    handleOpenSettings();
  }, [handleOpenSettings]);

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

  const handleWheel = useCallback<React.WheelEventHandler<HTMLDivElement>>(
    (e) => {
      if (effectiveMode === "expanded" && expandedTab === "mixer") return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;

      const matchedSession = findMatchingAudioSession(
        audioSessions,
        media.sourceName,
        media.sourceAppId,
      );

      if (matchedSession) {
        const nextVol = Math.max(0, Math.min(1, matchedSession.volume + delta));
        backend.setSessionVolume(matchedSession.id, nextVol);
        showVolumeToast(matchedSession.name, nextVol);
      } else {
        const nextVol = Math.max(0, Math.min(1, masterVolume + delta));
        backend.setMasterVolume(nextVol);
        showVolumeToast(t.capsule.masterVolume, nextVol);
      }
    },
    [
      effectiveMode,
      expandedTab,
      audioSessions,
      media.sourceName,
      media.sourceAppId,
      masterVolume,
      backend,
      showVolumeToast,
      t.capsule.masterVolume,
    ],
  );

  const handlePlayPause = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    invoke("media_play_pause").catch(() => {});
  }, []);

  const handleNext = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    invoke("media_next").catch(() => {});
  }, []);

  const handlePrev = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    invoke("media_previous").catch(() => {});
  }, []);

  const handleSeekCommit = useCallback(
    (secs: number) => {
      setLocalSeekPos(null);
      backend.seekMedia(secs);
    },
    [backend],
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
  }, [backend, settings.eqActivePresetId, settings.eqApoEnabled, onUpdateSettings]);

  // Waterdrop gesture handlers (prevent native HTML5 image drag ghosting)
  const handleWaterdropDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  };

  const handleWaterdropMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    setWaterdropOffset(Math.max(-22, Math.min(22, dx * 0.45)));
  };

  const handleWaterdropCancel: React.PointerEventHandler<HTMLDivElement> = () => {
    dragStartRef.current = null;
    setWaterdropOffset(0);
  };

  const handleWaterdropUp: React.PointerEventHandler<HTMLDivElement> = (e) => {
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
  };

  const thumbUrl = useMemo(() => normalizeThumb(media.thumbnailBase64), [media.thumbnailBase64]);
  const progressRatio =
    media.durationSecs > 0
      ? Math.max(0, Math.min(1, (localSeekPos ?? media.positionSecs) / media.durationSecs))
      : 0;

  // Direct zero-rerender subscription for waterdrop scale pulse & strip glow
  useEffect(() => {
    const needsWaterdrop = effectiveMode === "waterdrop";
    const needsStripGlow = effectiveMode === "strip" && !isHovered && !trackPopActive;
    if (!media.isPlaying || isSlideHidden || (!needsWaterdrop && !needsStripGlow)) {
      if (waterdropPulseRef.current) {
        waterdropPulseRef.current.style.transform = "scale(1)";
      }
      if (stripGlowRef.current) {
        stripGlowRef.current.style.boxShadow = `0 0 8px ${glowColor}`;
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
      if (stripGlowRef.current) {
        stripGlowRef.current.style.boxShadow = `0 0 ${(8 + latestBass * 12).toFixed(1)}px ${glowColor}`;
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
  }, [spectrumStore, media.isPlaying, isSlideHidden, effectiveMode, isHovered, trackPopActive, glowColor]);

  const isIdle = !media.title && !media.isPlaying;
  const showSleepMicroHud = (isSleeping || isIdle) && settings.microHudEnabled && !isExpanded;

  const rootPaddingStyle = useMemo<React.CSSProperties>(() => {
    if (effectiveMode === "strip") return { padding: "12px 20px 16px 20px" };
    if (effectiveMode === "waterdrop") return { padding: "16px 28px 32px 28px" };
    if (isTopDock) return { padding: "14px 26px 34px 26px" };
    return { padding: "32px 26px 16px 26px" };
  }, [effectiveMode, isTopDock]);

  const rootAlignClass = useMemo(() => {
    if (effectiveMode === "strip") return "items-center justify-center";
    return dockFlexAlign(settings.dockPosition);
  }, [effectiveMode, settings.dockPosition]);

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
      }),
    [expandedTab, audioSessions.length, hasSleepStatus, hudWidget],
  );

  useLayoutEffect(() => {
    if (!isExpanded || showSleepMicroHud || !capsuleContentEl) {
      setMeasuredExpandedHeight(null);
      return;
    }

    const measure = () => {
      // offsetHeight is in untransformed CSS layout pixels (immune to Framer scale & absolute popovers)
      const contentH = capsuleContentEl.offsetHeight;
      if (!Number.isFinite(contentH) || contentH <= 0) return;
      const totalH = Math.max(
        CAPSULE_EXPANDED_MIN_HEIGHT,
        Math.min(
          CAPSULE_EXPANDED_MAX_HEIGHT,
          Math.ceil(contentH + CAPSULE_EXPANDED_PADDING_Y),
        ),
      );
      setMeasuredExpandedHeight((prev) =>
        prev !== null && Math.abs(prev - totalH) < 1 ? prev : totalH,
      );
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(capsuleContentEl);
    return () => ro.disconnect();
  }, [
    capsuleContentEl,
    isExpanded,
    showSleepMicroHud,
    expandedTab,
    hudWidget,
    audioSessions.length,
    hasSleepStatus,
  ]);

  const capsuleWidth = isExpanded ? 336 : 272;
  const capsuleHeight = !isExpanded
    ? 48
    : (measuredExpandedHeight ?? estimatedExpandedHeight);
  const capsuleRadius = isExpanded ? 28 : 24;

  useEffect(() => {
    setMotionNonce((n) => n + 1);
  }, [capsuleHeight]);

  const artSize = !isExpanded ? 36 : expandedTab === "music" ? 46 : 38;
  const artRadius = !isExpanded ? 18 : expandedTab === "music" ? 16 : 14;
  const popoverOpensUp = isBottomEdgeDock;

  const primaryPlayBtnClass =
    settings.theme === "spotify"
      ? "bg-[#1DB954] text-zinc-950"
      : inkMode === "dark"
        ? "bg-slate-900 text-white"
        : "bg-white text-slate-950";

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
          willChange: "transform, opacity",
        }}
        className="relative flex items-center justify-center"
      >
        <AnimatePresence mode="wait">
          {effectiveMode === "strip" ? (
            <motion.div
              key="mode-strip"
              initial={{ opacity: 0, scaleX: 0.85 }}
              animate={{ opacity: isSleeping ? 0.45 : 1, scaleX: 1 }}
              exit={{ opacity: 0, scaleX: 0.85 }}
              transition={LIQUID_MORPH_SPRING}
              onMouseEnter={handleMouseEnter}
              onMouseLeave={handleMouseLeave}
              onContextMenu={handleContextMenu}
              onWheel={handleWheel}
              className="flex h-[28px] w-[216px] items-center justify-center"
            >
              {isHovered || trackPopActive ? (
                <div data-capsule-hit-region="true" className="h-[28px] w-[216px]">
                <LiquidGlassSurface
                  theme={settings.theme}
                  dynamicPalette={palette}
                  albumArtUrl={thumbUrl}
                  borderRadius={14}
                  bezelWidth={11}
                  refractionScale={24}
                  frostRadius={3.8}
                  viscousRef={viscousRef}
                  viscousFallback={viscousFallback}
                  enableEdgeBleed
                  paused={webglPaused}
                  motionNonce={motionNonce}
                  onInkModeChange={setInkMode}
                  onLiveWebGLChange={setIsLiveWebGL}
                  className="h-[28px] w-[216px] px-[5px]"
                >
                  <div className="flex h-full items-center gap-1.5">
                    <LiquidGlassButton
                      variant="circle"
                      emphasis="primary"
                      inkMode={inkMode}
                      noDropShadow
                      refractEnabled={buttonRefractEnabled}
                      bezelWidth={7}
                      refractScale={32}
                      onClick={handlePlayPause}
                      className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full"
                      aria-label={media.isPlaying ? t.capsule.pause : t.capsule.play}
                    >
                      {media.isPlaying ? (
                        <Pause className="h-2.5 w-2.5 fill-current" />
                      ) : (
                        <Play className="ml-0.5 h-2.5 w-2.5 fill-current" />
                      )}
                    </LiquidGlassButton>
                    <MarqueeText
                      text={media.title || "Capsule_P"}
                      className="min-w-0 flex-1 text-[11px] font-medium lg-text-primary"
                    />
                    <div
                      className="mr-1 h-[3px] w-8 shrink-0 overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--lg-track-bg)" }}
                    >
                      <div
                        className="h-full w-full origin-left rounded-full transition-transform duration-300"
                        style={{
                          transform: `scaleX(${progressRatio.toFixed(4)})`,
                          backgroundColor: accentColor,
                        }}
                      />
                    </div>
                  </div>
                </LiquidGlassSurface>
                </div>
              ) : (
                <div
                  ref={stripGlowRef}
                  data-capsule-hit-region="true"
                  onClick={handlePlayPause}
                  className="relative h-[6px] w-[208px] cursor-pointer overflow-hidden rounded-full border border-white/25 bg-[#0d111c]/80"
                  style={{
                    boxShadow: `0 0 8px ${glowColor}`,
                  }}
                >
                  <div
                    className="h-full w-full origin-left rounded-full transition-transform duration-300"
                    style={{
                      transform: `scaleX(${Math.max(0.1, progressRatio).toFixed(4)})`,
                      background:
                        settings.theme === "dynamic"
                          ? `linear-gradient(90deg, ${palette.primary}, ${palette.secondary})`
                          : accentColor,
                    }}
                  />
                </div>
              )}
            </motion.div>
          ) : effectiveMode === "pulse" ? (
            <motion.div
              key="mode-pulse"
              data-capsule-hit-region="true"
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: isSleeping ? 0.48 : 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.92 }}
              transition={LIQUID_MORPH_SPRING}
            >
              <LiquidGlassSurface
                theme={settings.theme}
                dynamicPalette={palette}
                albumArtUrl={thumbUrl}
                spectrumStore={spectrumStore}
                isPlaying={media.isPlaying}
                borderRadius={28}
                bezelWidth={20}
                refractionScale={34}
                frostRadius={4.0}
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
                className="min-h-[56px] w-[308px] cursor-pointer px-3.5 py-2"
              >
                <div onClick={handlePlayPause} className="flex flex-col justify-center gap-1">
                  <PulseWaveformSvg
                    spectrumStore={spectrumStore}
                    isPlaying={media.isPlaying}
                    strokeColor={accentColor}
                    glowColor={glowColor}
                    width={280}
                    height={34}
                  />
                  <AnimatePresence initial={false}>
                    {(isHovered || trackPopActive) && media.title && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={LIQUID_UNFOLD_TRANSITION}
                        className="flex items-center justify-between gap-2 overflow-hidden pt-0.5 text-[10.5px]"
                      >
                        <MarqueeText text={media.title} className="font-medium lg-text-primary" />
                        <span className="max-w-[96px] shrink-0 truncate text-[10px] lg-text-secondary">
                          {media.artist}
                        </span>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </LiquidGlassSurface>
            </motion.div>
          ) : effectiveMode === "waterdrop" ? (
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
                  onDragStart={(e) => e.preventDefault()}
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
            <motion.div
              key="mode-capsule"
              ref={sourceMenuRef}
              data-capsule-hit-region="true"
              initial={{
                opacity: 0,
                scale: 0.95,
                width: capsuleWidth,
                height: capsuleHeight,
                borderRadius: capsuleRadius,
              }}
              animate={{
                opacity: isSleeping && !showSleepMicroHud ? 0.56 : 1,
                scale: isSleeping && !showSleepMicroHud ? 0.97 : 1,
                width: capsuleWidth,
                height: capsuleHeight,
                borderRadius: capsuleRadius,
              }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={LIQUID_MORPH_SPRING}
              onMouseEnter={handleMouseEnter}
              onPointerMove={handlePointerMove}
              onMouseLeave={handleMouseLeave}
              className="relative min-w-0 shrink-0"
            >
              <LiquidGlassSurface
                theme={settings.theme}
                dynamicPalette={palette}
                albumArtUrl={thumbUrl}
                spectrumStore={spectrumStore}
                isPlaying={media.isPlaying}
                borderRadius={capsuleRadius}
                bezelWidth={isExpanded ? 26 : 20}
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
                className={`h-full w-full transition-[padding] duration-200 ${
                  isExpanded ? "p-3" : "p-[6px]"
                }`}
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
                    masterVolume={masterVolume}
                    onMasterVolumeChange={backend.setMasterVolume}
                    pomodoro={pomodoro}
                    compactInline
                  />
                ) : (
                  <div
                    ref={setCapsuleContentEl}
                    className={`flex flex-col justify-start ${isExpanded ? "" : "h-full"}`}
                  >
                    {/* Row 1: Concentric Album Art + Track Typography + Mini EQ + Source Pill */}
                    <div
                      className="flex w-full shrink-0 items-center gap-2.5"
                      style={isExpanded ? { height: artSize } : undefined}
                    >
                      <div className="relative shrink-0">
                        {thumbUrl && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -inset-1 rounded-2xl bg-cover bg-center opacity-35 blur-md"
                            style={{ backgroundImage: `url(${thumbUrl})` }}
                          />
                        )}
                        <motion.button
                          type="button"
                          onClick={handlePlayPause}
                          animate={{
                            width: artSize,
                            height: artSize,
                            borderRadius: artRadius,
                          }}
                          transition={LIQUID_MORPH_SPRING}
                          className="group relative flex shrink-0 overflow-hidden transition-transform active:scale-95"
                          style={{
                            boxShadow:
                              "inset 0 0.75px 0.5px rgba(255,255,255,0.45), 0 0 0 0.75px var(--lg-art-ring), 0 4px 12px rgba(0, 0, 0, 0.28)",
                            backgroundColor: "var(--lg-chip-bg)",
                          }}
                          aria-label={media.isPlaying ? t.capsule.pause : t.capsule.play}
                        >
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt=""
                              draggable={false}
                              className="pointer-events-none h-full w-full select-none object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center lg-text-secondary">
                              <Disc3 className="h-4 w-4" />
                            </div>
                          )}
                          <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 backdrop-blur-[1px] transition-opacity group-hover:opacity-100">
                            {media.isPlaying ? (
                              <Pause className="h-3.5 w-3.5 fill-white text-white" />
                            ) : (
                              <Play className="ml-0.5 h-3.5 w-3.5 fill-white text-white" />
                            )}
                          </div>
                        </motion.button>
                      </div>

                      <div className="min-w-0 flex-1">
                        <MarqueeText
                          text={media.title || "Capsule_P"}
                          className={
                            isExpanded
                              ? "text-[13.5px] font-semibold leading-[1.2] tracking-[-0.015em] lg-text-primary"
                              : "text-[12.5px] font-semibold leading-[1.18] tracking-[-0.012em] lg-text-primary"
                          }
                        />
                        <div className="mt-0.5 truncate text-[10.5px] font-medium leading-[1.15] lg-text-secondary">
                          {media.artist ||
                            media.album ||
                            (media.isPlaying ? media.sourceName : t.capsule.standby)}
                        </div>
                      </div>

                      <div className={`flex shrink-0 items-center gap-1.5 ${!isExpanded ? "pr-1" : ""}`}>
                        <MiniEqBars
                          spectrumStore={spectrumStore}
                          isPlaying={media.isPlaying}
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
                          onClick={(e) => {
                            e.stopPropagation();
                            cancelPendingCollapse();
                            if (expandTimerRef.current) {
                              window.clearTimeout(expandTimerRef.current);
                              expandTimerRef.current = null;
                            }
                            setSourceMenuOpen((open) => !open);
                          }}
                          className="flex h-[26px] items-center gap-1 rounded-full px-2"
                          title={media.sourceName ? t.capsule.sourceTitle(media.sourceName) : t.capsule.switchSource}
                          aria-label={t.capsule.switchSource}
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
                            className={`h-3 w-3 lg-text-secondary transition-transform duration-200 ${
                              sourceMenuOpen ? "rotate-180" : ""
                            }`}
                          />
                        </LiquidGlassButton>
                      </div>
                    </div>

                    {/* Expanded Lower Controls */}
                    <AnimatePresence initial={false}>
                      {isExpanded && (
                        <motion.div
                          key="expanded-unfold"
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                          className="flex flex-col pt-2.5"
                        >
                          <div className="min-w-0 overflow-visible">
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
                                masterVolume={masterVolume}
                                onMasterVolumeChange={backend.setMasterVolume}
                                pomodoro={pomodoro}
                              />
                            ) : (
                              <div className="flex flex-col gap-1.5 px-0.5">
                                <div>
                                  <GlassBeadSlider
                                    value={localSeekPos ?? media.positionSecs}
                                    min={0}
                                    max={media.durationSecs > 0 ? media.durationSecs : 100}
                                    step={0.5}
                                    accentColor={accentColor}
                                    inkMode={inkMode}
                                    onChange={(v) => setLocalSeekPos(v)}
                                    onCommit={handleSeekCommit}
                                    ariaLabel={t.capsule.seekAria}
                                  />
                                  <div className="-mt-1 flex justify-between text-[10px] font-medium tabular-nums lg-text-muted">
                                    <span>{formatTime(localSeekPos ?? media.positionSecs)}</span>
                                    <span>{formatTime(media.durationSecs)}</span>
                                  </div>
                                </div>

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
                                      className={`flex h-9 w-11 items-center justify-center rounded-full transition-transform duration-200 hover:scale-105 active:scale-95 ${primaryPlayBtnClass}`}
                                      aria-label={media.isPlaying ? t.capsule.pause : t.capsule.play}
                                    >
                                      {media.isPlaying ? (
                                        <Pause className="h-4 w-4 fill-current" />
                                      ) : (
                                        <Play className="ml-0.5 h-4 w-4 fill-current" />
                                      )}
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
                                      {media.isPlaying ? (
                                        <Pause className="h-4 w-4 fill-current" />
                                      ) : (
                                        <Play className="ml-0.5 h-4 w-4 fill-current" />
                                      )}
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
                              </div>
                            )}
                          </div>

                          {/* Bottom Navigation Bar */}
                          <div className="lg-divider mt-2 flex shrink-0 items-center justify-between border-t pt-2">
                            <div className="lg-groove flex items-center gap-0.5 rounded-full p-[3px]">
                              {(
                                [
                                  { id: "music", label: t.capsule.tabs.music, icon: Music2 },
                                  { id: "mixer", label: t.capsule.tabs.mixer, icon: Sliders },
                                  { id: "hud", label: t.capsule.tabs.hud, icon: Clock },
                                ] as const
                              ).map(({ id, label, icon: Icon }) => {
                                const active = expandedTab === id;
                                return (
                                  <button
                                    key={id}
                                    type="button"
                                    onClick={() => setExpandedTab(id)}
                                    className={`relative z-10 flex h-[22px] items-center gap-1 rounded-full px-2.5 text-[10.5px] font-medium transition-colors ${
                                      active
                                        ? "lg-text-primary"
                                        : "lg-text-secondary hover:opacity-100"
                                    }`}
                                  >
                                    {active && (
                                      <motion.span
                                        layoutId="lg-capsule-nav-pill"
                                        transition={LIQUID_PILL_SPRING}
                                        className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                                      />
                                    )}
                                    <Icon className="h-2.5 w-2.5" />
                                    <span>{label}</span>
                                  </button>
                                );
                              })}
                            </div>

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
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenSettings();
                                }}
                                className="relative z-20 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full"
                                title={t.capsule.openSettings}
                                aria-label={t.capsule.openSettings}
                              >
                                <Settings className="h-3.5 w-3.5" />
                              </LiquidGlassButton>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
              </LiquidGlassSurface>

              <AnimatePresence>
                {sourceMenuOpen && sourceMenuReady && isStandardCapsule && (
                  <SourceMenuPopover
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
                  />
                )}
              </AnimatePresence>
            </motion.div>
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
                initial={{ opacity: 0, scale: 0.45 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.45 }}
                transition={LIQUID_POPOVER_SPRING}
                style={{
                  transformOrigin: `${popoverOpensUp ? "bottom" : "top"} ${toastAlign}`,
                }}
              >
                <LiquidGlassSurface
                  theme={settings.theme}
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
