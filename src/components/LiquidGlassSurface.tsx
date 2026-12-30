import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { InkMode, ThemeMode } from "../types/ipc";
import type { SpectrumStore } from "../hooks/useCapsuleBackend";
import type { DynamicPalette } from "../utils/colorExtract";
import { resolvePopoverGlassVisuals } from "../utils/capsuleLogic";
import { computeCapillaryWaistHalfWidth } from "../utils/liquidGlassOptics";
import {
  FIRST_FRAME_PRE_STEP_SEC,
  resolveMaterialTierSpec,
  stepAnalyticalSpring,
  type LiquidGlassMaterialTier,
  type SpringState,
} from "../utils/appleSpring";
import { prefersReducedMotionNow, useA11yMediaPrefs } from "../utils/runtimeEnv";
import { LiquidGlass } from "./LiquidGlass";
import {
  getBackdropOpticalSnapshot,
  LiquidGlassWebGL,
  type ContactLightHandle,
  type OpticalBackdropState,
  type ViscousShaderParams,
} from "./LiquidGlassWebGL";

import {
  LiquidGlassContactContext,
  type LiquidGlassContactContextValue,
} from "./liquid-glass/liquidGlassContext";

export {
  LIQUID_MORPH_SPRING,
  LIQUID_PILL_SPRING,
  LIQUID_POPOVER_SPRING,
  LiquidGlassContactContext,
  useLiquidGlassContact,
  useLiquidGlassTheme,
  type LiquidGlassContactContextValue,
} from "./liquid-glass/liquidGlassContext";

export interface ViscousFallbackPreview {
  edgeSide: -1 | 0 | 1;
  adhesion: number;
  siriGlow: number;
  gapPx: number;
}

interface LiquidGlassSurfaceProps {
  children: React.ReactNode;
  className?: string;
  wrapperClassName?: string;
  style?: React.CSSProperties;
  borderRadius?: number;
  bezelWidth?: number;
  refractionScale?: number;
  frostRadius?: number;
  theme?: ThemeMode;
  dynamicPalette?: DynamicPalette;
  albumArtUrl?: string | null;
  bassPulse?: number;
  spectrumStore?: SpectrumStore;
  isPlaying?: boolean;
  viscousRef?: React.MutableRefObject<ViscousShaderParams>;
  viscousFallback?: ViscousFallbackPreview;
  enableEdgeBleed?: boolean;
  paused?: boolean;
  motionNonce?: number;
  /** @deprecated FLIP layout disabled on shell to prevent Tauri window resize teleports */
  layout?: boolean | "position" | "size" | "preserve-aspect";
  disableRefraction?: boolean;
  /** Optional ink mode override for non-WebGL surfaces (popovers/toasts) to inherit parent capsule contrast */
  inkModeOverride?: InkMode;
  /** Optical surface role: `"popover"` uses glare-free frosted fill; `"embedded-popover"` fits inside an `overflow-hidden` capsule shell; `"chip"` uses tucked low-profile droplet elevation */
  surfaceVariant?: "capsule" | "popover" | "embedded-popover" | "chip";
  /** SKILL.md §2 Material Tier (defaults from surfaceVariant; explicit bezelWidth/frostRadius override tier defaults) */
  materialTier?: LiquidGlassMaterialTier;
  onInkModeChange?: (ink: InkMode) => void;
  onLiveWebGLChange?: (live: boolean) => void;
  onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
  onContextMenu?: React.MouseEventHandler<HTMLDivElement>;
  onWheel?: React.WheelEventHandler<HTMLDivElement>;
  onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  onPointerMove?: React.PointerEventHandler<HTMLDivElement>;
  onPointerUp?: React.PointerEventHandler<HTMLDivElement>;
  onPointerCancel?: React.PointerEventHandler<HTMLDivElement>;
  onDragStart?: React.DragEventHandler<HTMLDivElement>;
}



/**
 * Analytical Catenoid Meniscus SVG fallback rendered ONLY when live Win32 WebGL backdrop
 * is inactive (e.g. Vite browser preview or Settings interactive demo).
 */
const ViscousMeniscusFallbackSvg: React.FC<{
  preview: ViscousFallbackPreview;
}> = ({ preview }) => {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const { edgeSide, adhesion, siriGlow, gapPx } = preview;
  if (edgeSide === 0 || adhesion <= 0.02) return null;

  const halfW = 130;
  const footW = halfW * (0.25 + 0.62 * adhesion);
  const waistW = computeCapillaryWaistHalfWidth(halfW, adhesion);
  const span = Math.max(4, Math.min(34, gapPx + 12));
  const isTop = edgeSide < 0;

  // Build smooth Bezier hourglass catenoid path (or two receding meniscus droplets after pinch-off)
  let pathD = "";
  if (waistW > 0.8) {
    const attachW = Math.min(halfW * 0.78, waistW * 1.65 + 14);
    const y0 = isTop ? 0 : span;
    const y1 = isTop ? span : 0;
    const ym = span * 0.48;
    pathD = [
      `M ${150 - footW} ${y0}`,
      `C ${150 - waistW * 1.1} ${y0 + (ym - y0) * 0.55}, ${150 - waistW} ${ym - (ym - y0) * 0.25}, ${150 - waistW} ${ym}`,
      `C ${150 - waistW} ${ym + (y1 - ym) * 0.25}, ${150 - attachW * 0.92} ${y1 - (y1 - ym) * 0.35}, ${150 - attachW} ${y1}`,
      `L ${150 + attachW} ${y1}`,
      `C ${150 + attachW * 0.92} ${y1 - (y1 - ym) * 0.35}, ${150 + waistW} ${ym + (y1 - ym) * 0.25}, ${150 + waistW} ${ym}`,
      `C ${150 + waistW} ${ym - (ym - y0) * 0.25}, ${150 + waistW * 1.1} ${y0 + (ym - y0) * 0.55}, ${150 + footW} ${y0}`,
      "Z",
    ].join(" ");
  } else {
    // Receding bezel meniscus lip post-snap
    const lipH = Math.max(0.5, adhesion * 18);
    const y0 = isTop ? 0 : span;
    const yTip = isTop ? lipH : span - lipH;
    pathD = `M ${150 - footW * 0.65} ${y0} Q 150 ${yTip} ${150 + footW * 0.65} ${y0} Z`;
  }

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 300 ${span}`}
      preserveAspectRatio="none"
      className="pointer-events-none absolute left-1/2 z-0 w-full -translate-x-1/2 overflow-visible"
      style={
        isTop
          ? { top: -Math.max(2, gapPx), height: span }
          : { bottom: -Math.max(2, gapPx), height: span }
      }
    >
      <defs>
        <linearGradient id={`siri-neck-${gradId}`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="rgba(56, 189, 248, 0.52)" />
          <stop offset="36%" stopColor="rgba(168, 85, 247, 0.48)" />
          <stop offset="70%" stopColor="rgba(244, 63, 94, 0.46)" />
          <stop offset="100%" stopColor="rgba(251, 191, 36, 0.44)" />
        </linearGradient>
      </defs>
      <path
        d={pathD}
        fill="rgba(255, 255, 255, 0.14)"
        stroke="rgba(255, 255, 255, 0.45)"
        strokeWidth="0.8"
      />
      {siriGlow > 0.02 && (
        <path
          d={pathD}
          fill={`url(#siri-neck-${gradId})`}
          style={{ opacity: Math.min(0.85, siriGlow * 0.85), filter: "blur(1.5px)" }}
        />
      )}
    </svg>
  );
};

export const LiquidGlassSurface: React.FC<LiquidGlassSurfaceProps> = React.memo(({
  children,
  className = "",
  wrapperClassName = "",
  style,
  borderRadius = 24,
  bezelWidth,
  refractionScale = 34,
  frostRadius,
  theme = "liquid-glass",
  dynamicPalette,
  albumArtUrl = null,
  bassPulse = 0,
  spectrumStore,
  isPlaying = false,
  viscousRef,
  viscousFallback,
  enableEdgeBleed = false,
  paused = false,
  motionNonce = 0,
  disableRefraction = false,
  inkModeOverride,
  surfaceVariant = "capsule",
  materialTier,
  onInkModeChange,
  onLiveWebGLChange,
  onMouseEnter,
  onMouseLeave,
  onContextMenu,
  onWheel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDragStart,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const outerShadowRef = useRef<HTMLDivElement | null>(null);
  const spotlightRef = useRef<HTMLDivElement | null>(null);
  const wakeWebGLDrawRef = useRef<((extendMotionMs?: number) => void) | null>(null);
  const contactHandleRef = useRef<ContactLightHandle | null>(null);
  const { reducedTransparency, highContrast } = useA11yMediaPrefs();

  // Single-source analytical spring for borderRadius (DOM clip + outer shadow + WebGL u_radius, 0.00px desync)
  const initialRadius = Number.isFinite(borderRadius) ? Math.max(0, borderRadius) : 24;
  const liveRadiusRef = useRef<number>(initialRadius);
  const stepLiveRadiusRef = useRef<((nowMs: number) => boolean) | null>(null);
  const radiusSpringRef = useRef<SpringState>({ x: initialRadius, v: 0 });
  const radiusTargetRef = useRef<number>(initialRadius);
  const radiusRafRef = useRef<number | null>(null);
  const radiusLastTsRef = useRef<number>(0);

  const applyLiveBorderRadius = useCallback((r: number, wakeWebGL = true) => {
    const safeR = Number.isFinite(r) ? Math.max(0, r) : 0;
    liveRadiusRef.current = safeR;
    const cssR = `${safeR.toFixed(2)}px`;
    if (containerRef.current) {
      containerRef.current.style.borderRadius = cssR;
    }
    if (outerShadowRef.current) {
      outerShadowRef.current.style.borderRadius = cssR;
    }
    if (wakeWebGL) {
      wakeWebGLDrawRef.current?.(0);
    }
  }, []);

  const stepRadiusAt = useCallback(
    (now: number, wakeWebGL: boolean): boolean => {
      if (radiusRafRef.current === null) return true;
      if (now <= radiusLastTsRef.current) return false;
      const dt = Math.min(0.05, Math.max(0.001, (now - radiusLastTsRef.current) / 1000));
      radiusLastTsRef.current = now;
      const res = stepAnalyticalSpring(radiusSpringRef.current, radiusTargetRef.current, dt, {
        response: 0.28,
        damping: 1.0,
        tol: 0.02,
      });
      radiusSpringRef.current = { x: res.x, v: res.v };
      applyLiveBorderRadius(res.x, wakeWebGL);
      if (res.settled) {
        window.cancelAnimationFrame(radiusRafRef.current);
        radiusRafRef.current = null;
        return true;
      }
      return false;
    },
    [applyLiveBorderRadius],
  );

  stepLiveRadiusRef.current = (nowMs: number) => stepRadiusAt(nowMs, false);

  const tickRadiusSpring = useCallback(
    (now: number) => {
      const settled = stepRadiusAt(now, true);
      if (!settled && radiusRafRef.current !== null) {
        radiusRafRef.current = window.requestAnimationFrame(tickRadiusSpring);
      }
    },
    [stepRadiusAt],
  );

  useEffect(() => {
    const safeTarget = Number.isFinite(borderRadius) ? Math.max(0, borderRadius) : 24;
    radiusTargetRef.current = safeTarget;

    const reducedMotion = prefersReducedMotionNow();

    if (
      reducedMotion ||
      (Math.abs(radiusSpringRef.current.x - safeTarget) < 0.05 &&
        Math.abs(radiusSpringRef.current.v) < 0.5)
    ) {
      if (radiusRafRef.current !== null) {
        window.cancelAnimationFrame(radiusRafRef.current);
        radiusRafRef.current = null;
      }
      radiusSpringRef.current = { x: safeTarget, v: 0 };
      applyLiveBorderRadius(safeTarget);
      return;
    }

    if (radiusRafRef.current === null) {
      const pre = stepAnalyticalSpring(
        radiusSpringRef.current,
        safeTarget,
        FIRST_FRAME_PRE_STEP_SEC,
        { response: 0.28, damping: 1.0, tol: 0.02 },
      );
      radiusSpringRef.current = { x: pre.x, v: pre.v };
      applyLiveBorderRadius(pre.x);
      if (!pre.settled) {
        radiusLastTsRef.current = performance.now();
        radiusRafRef.current = window.requestAnimationFrame(tickRadiusSpring);
      }
    }
  }, [borderRadius, applyLiveBorderRadius, tickRadiusSpring]);

  useEffect(() => {
    return () => {
      if (radiusRafRef.current !== null) {
        window.cancelAnimationFrame(radiusRafRef.current);
      }
    };
  }, []);

  const resolvedTier: LiquidGlassMaterialTier =
    materialTier ??
    (surfaceVariant === "chip"
      ? "regular-small"
      : surfaceVariant === "popover" || surfaceVariant === "embedded-popover"
        ? "panel"
        : "regular");
  const tierSpec = resolveMaterialTierSpec(resolvedTier);
  const effectiveBezelWidth = bezelWidth ?? tierSpec.bezelWidth;
  const effectiveFrostRadius = frostRadius ?? tierSpec.frostRadius;

  const [webglStatus, setWebglStatus] = useState<"ready" | "context-lost" | "unavailable">(
    "ready",
  );
  const [opticalState, setOpticalState] = useState<OpticalBackdropState>(() =>
    getBackdropOpticalSnapshot(),
  );

  // Zero-rerender mouse tracking ref shared with WebGL + non-WebGL CSS spotlight
  const mouseNormRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0.28,
    y: 0.22,
    active: false,
  });

  const isLiquidTheme = theme === "liquid-glass";
  const isFlatTheme = !isLiquidTheme;
  // Keep WebGL canvas mounted on "context-lost" so `webglcontextrestored` can recover.
  const shouldMountWebGL =
    isLiquidTheme &&
    !reducedTransparency &&
    !disableRefraction &&
    webglStatus !== "unavailable";

  const isLiveWebGLActive =
    shouldMountWebGL && webglStatus === "ready" && opticalState.hasLiveBackdrop;
  const isLiveWebGLActiveRef = useRef(isLiveWebGLActive);
  isLiveWebGLActiveRef.current = isLiveWebGLActive;

  const contactContextValue = useMemo<LiquidGlassContactContextValue>(
    () => ({
      pressAtClientPoint: (clientX: number, clientY: number) => {
        if (!isLiveWebGLActiveRef.current) return;
        const el = containerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const normX = (clientX - rect.left) / rect.width;
        const normY = (clientY - rect.top) / rect.height;
        if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return;
        contactHandleRef.current?.press(normX, normY);
      },
      releaseContact: () => {
        contactHandleRef.current?.release();
      },
      theme,
    }),
    [theme],
  );
  const isEmbeddedPopover = surfaceVariant === "embedded-popover";
  const isPopoverSurface =
    (surfaceVariant === "popover" || isEmbeddedPopover) && !isLiveWebGLActive;
  const popoverVisuals = useMemo(
    () =>
      isPopoverSurface
        ? resolvePopoverGlassVisuals({
            theme,
            inkMode: inkModeOverride ?? "light",
            reducedTransparency,
            highContrast,
            dynamicRim: dynamicPalette?.rim,
            embedded: isEmbeddedPopover,
          })
        : null,
    [
      isPopoverSurface,
      isEmbeddedPopover,
      theme,
      inkModeOverride,
      reducedTransparency,
      highContrast,
      dynamicPalette?.rim,
    ],
  );
  const effectiveInkMode: InkMode = isLiveWebGLActive
    ? opticalState.inkMode
    : popoverVisuals
      ? popoverVisuals.effectiveInkMode
      : isLiquidTheme && inkModeOverride
        ? inkModeOverride
        : "light";

  useEffect(() => {
    onInkModeChange?.(effectiveInkMode);
  }, [effectiveInkMode, onInkModeChange]);

  useEffect(() => {
    onLiveWebGLChange?.(isLiveWebGLActive);
  }, [isLiveWebGLActive, onLiveWebGLChange]);

  // Keep DOM borderRadius in sync if outer shadow node mounts/unmounts dynamically
  useLayoutEffect(() => {
    const cssR = `${liveRadiusRef.current.toFixed(2)}px`;
    if (containerRef.current) {
      containerRef.current.style.borderRadius = cssR;
    }
    if (outerShadowRef.current) {
      outerShadowRef.current.style.borderRadius = cssR;
    }
  }, [isLiveWebGLActive, enableEdgeBleed]);

  const handleOpticalStateChange = useCallback((next: OpticalBackdropState) => {
    setOpticalState((prev) => {
      if (
        prev.inkMode === next.inkMode &&
        prev.hasLiveBackdrop === next.hasLiveBackdrop &&
        Math.abs(prev.avgLuma - next.avgLuma) < 0.01
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const handleWebGLStatusChange = useCallback(
    (status: "ready" | "context-lost" | "unavailable") => {
      setWebglStatus(status);
    },
    [],
  );

  // Cache bounding rect during pointer hover to avoid forced layout on every mousemove pixel
  const cachedRectRef = useRef<DOMRect | null>(null);
  const cachedRectAtRef = useRef<number>(0);

  useEffect(() => {
    cachedRectRef.current = null;
  }, [motionNonce, borderRadius]);

  const handleEnter = useCallback<React.MouseEventHandler<HTMLDivElement>>(
    (e) => {
      if (containerRef.current) {
        cachedRectRef.current = containerRef.current.getBoundingClientRect();
        cachedRectAtRef.current = performance.now();
      }
      onMouseEnter?.(e);
    },
    [onMouseEnter],
  );

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!el) return;
    const now = performance.now();
    let rect = cachedRectRef.current;
    if (!rect || now - cachedRectAtRef.current > 220) {
      rect = el.getBoundingClientRect();
      cachedRectRef.current = rect;
      cachedRectAtRef.current = now;
    }
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    mouseNormRef.current.x = x;
    mouseNormRef.current.y = y;
    mouseNormRef.current.active = true;
    wakeWebGLDrawRef.current?.(0);

    const spot = spotlightRef.current;
    if (spot) {
      spot.style.opacity = String(popoverVisuals ? popoverVisuals.spotlightActiveOpacity : 1);
      spot.style.setProperty("--mx", `${(x * 100).toFixed(2)}%`);
      spot.style.setProperty("--my", `${(y * 100).toFixed(2)}%`);
    }
  }, [popoverVisuals]);

  const handleLeave = useCallback<React.MouseEventHandler<HTMLDivElement>>(
    (e) => {
      cachedRectRef.current = null;
      mouseNormRef.current.active = false;
      wakeWebGLDrawRef.current?.(0);
      const spot = spotlightRef.current;
      if (spot) {
        spot.style.opacity = String(popoverVisuals ? popoverVisuals.spotlightIdleOpacity : 0.45);
      }
      onMouseLeave?.(e);
    },
    [onMouseLeave, popoverVisuals],
  );

  const tintColor =
    theme === "dynamic" && dynamicPalette ? dynamicPalette.primary : "rgb(125, 211, 252)";
  const tintStrength = theme === "dynamic" ? 0.17 : 0.045;

  // Unclipped outer elevation shadow (strictly outside border-box, negative-spread tucked under the bottom belly so transparent glass rims stay crisp and Skia 3σ tails stay inside window padding)
  const outerElevationShadow = useMemo(() => {
    if (popoverVisuals) {
      return popoverVisuals.outerElevationShadow;
    }
    if (surfaceVariant === "chip") {
      if (isLiquidTheme) {
        return effectiveInkMode === "dark"
          ? "0 4px 10px -4px rgba(15, 23, 42, 0.14), 0 1px 2px -1px rgba(15, 23, 42, 0.08)"
          : "0 5px 12px -4px rgba(0, 0, 0, 0.30), 0 1px 3px -1px rgba(0, 0, 0, 0.18)";
      }
      if (theme === "spotify") {
        return "0 5px 12px -4px rgba(0, 0, 0, 0.38), 0 1px 3px -1px rgba(0, 0, 0, 0.22)";
      }
      return "0 5px 12px -4px rgba(0, 0, 0, 0.32), 0 1px 3px -1px rgba(0, 0, 0, 0.18)";
    }
    if (isLiveWebGLActive) {
      return effectiveInkMode === "dark"
        ? "0 8px 18px -6px rgba(15, 23, 42, 0.16), 0 2px 6px -2px rgba(15, 23, 42, 0.08)"
        : "0 8px 20px -6px rgba(0, 0, 0, 0.36), 0 2px 6px -2px rgba(0, 0, 0, 0.20)";
    }
    if (theme === "spotify") {
      return "0 8px 18px -6px rgba(0, 0, 0, 0.46), 0 0 12px -5px rgba(29, 185, 84, 0.22)";
    }
    return "0 8px 20px -6px rgba(0, 0, 0, 0.36), 0 2px 6px -2px rgba(0, 0, 0, 0.20)";
  }, [popoverVisuals, surfaceVariant, isLiquidTheme, isLiveWebGLActive, effectiveInkMode, theme]);

  // Shell optical styling (SKILL.md §2 4-layer optical tokens when fallback / non-WebGL; flat inner control vars for spotify/dynamic)
  const shellStyles = useMemo<React.CSSProperties>(() => {
    const flatCssVars: React.CSSProperties | null = isFlatTheme
      ? ({
          "--lg-ink-primary": "#ffffff",
          "--lg-ink-secondary":
            theme === "spotify" ? "rgba(255, 255, 255, 0.74)" : "rgba(255, 255, 255, 0.80)",
          "--lg-ink-muted":
            theme === "spotify" ? "rgba(255, 255, 255, 0.52)" : "rgba(255, 255, 255, 0.58)",
          "--lg-text-shadow": "none",
          "--lg-chip-bg": "rgba(255, 255, 255, 0.08)",
          "--lg-chip-bg-hover": "rgba(255, 255, 255, 0.14)",
          "--lg-chip-active-bg": "rgba(255, 255, 255, 0.16)",
          "--lg-chip-border": "rgba(255, 255, 255, 0.08)",
          "--lg-groove-bg": "rgba(255, 255, 255, 0.06)",
          "--lg-groove-shadow": "inset 0 0 0 1px rgba(255, 255, 255, 0.06)",
          "--lg-pill-bg": theme === "spotify" ? "#282828" : "rgba(255, 255, 255, 0.16)",
          "--lg-pill-rim-top": "transparent",
          "--lg-pill-rim-bottom": "transparent",
          "--lg-pill-shadow": "none",
          "--lg-divider": "rgba(255, 255, 255, 0.08)",
          "--lg-track-bg": "rgba(255, 255, 255, 0.16)",
          "--lg-art-ring": "rgba(255, 255, 255, 0.08)",
        } as React.CSSProperties)
      : null;

    if (popoverVisuals) {
      return {
        ...flatCssVars,
        background: popoverVisuals.background,
        ...(popoverVisuals.backdropFilter
          ? {
              backdropFilter: popoverVisuals.backdropFilter,
              WebkitBackdropFilter: popoverVisuals.backdropFilter,
            }
          : {}),
        boxShadow: popoverVisuals.boxShadow,
      };
    }

    if (isLiveWebGLActive) {
      return {
        background: "transparent",
        boxShadow: highContrast
          ? `inset 0 0 0 1.5px ${effectiveInkMode === "dark" ? "rgba(15, 23, 42, 0.65)" : "rgba(255, 255, 255, 0.78)"}`
          : "none",
      };
    }

    if (theme === "spotify") {
      return {
        ...flatCssVars,
        background: reducedTransparency
          ? "rgba(14, 16, 15, 0.98)"
          : "linear-gradient(164deg, rgba(20, 23, 21, 0.92) 0%, rgba(10, 12, 11, 0.96) 100%)",
        boxShadow: highContrast
          ? "inset 0 0 0 1.5px #1DB954"
          : [
              "inset 0 1.25px 0.5px rgba(29, 185, 84, 0.55)",
              "inset 0 -1px 1.5px rgba(255, 255, 255, 0.12)",
              "inset 0 0 0 1px rgba(29, 185, 84, 0.34)",
            ].join(", "),
      };
    }

    if (theme === "dynamic") {
      const rim = dynamicPalette?.rim ?? "rgba(255, 255, 255, 0.24)";
      return {
        ...flatCssVars,
        background: reducedTransparency
          ? "rgba(16, 18, 26, 0.98)"
          : "linear-gradient(164deg, rgba(22, 24, 34, 0.90) 0%, rgba(12, 14, 22, 0.94) 100%)",
        boxShadow: highContrast
          ? `inset 0 0 0 1.5px ${rim}`
          : [
              `inset 0 1px 0.5px ${rim}`,
              "inset 0 -1px 1px rgba(255, 255, 255, 0.08)",
              "inset 0 0 0 0.75px rgba(255, 255, 255, 0.14)",
            ].join(", "),
      };
    }

    if (reducedTransparency) {
      return {
        background: "rgba(14, 18, 28, 0.96)",
        boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.25)",
      };
    }

    // SKILL.md §2: Liquid Glass 4-layer optical specular rims
    if (effectiveInkMode === "dark") {
      const perimeter = highContrast
        ? "rgba(15, 23, 42, 0.55)"
        : "rgba(15, 23, 42, 0.14)";
      return {
        background:
          "linear-gradient(180deg, rgba(255, 255, 255, 0.72) 0%, rgba(244, 247, 252, 0.62) 100%)",
        backdropFilter: "blur(14px) saturate(180%)",
        WebkitBackdropFilter: "blur(14px) saturate(180%)",
        boxShadow: [
          "inset 0 1px 0.5px 0 rgba(255, 255, 255, 0.92)",
          "inset 0 -1px 0.5px 0 rgba(15, 23, 42, 0.08)",
          `inset 0 0 0 ${highContrast ? "1.5px" : "0.75px"} ${perimeter}`,
          "inset 0 0 14px 0 rgba(255, 255, 255, 0.35)",
        ].join(", "),
      };
    }

    const topRim = "rgba(255, 255, 255, 0.58)";
    const perimeter = highContrast
      ? "rgba(255, 255, 255, 0.78)"
      : "rgba(255, 255, 255, 0.20)";

    return {
      background:
        surfaceVariant === "chip" && disableRefraction
          ? "linear-gradient(180deg, rgba(28, 32, 46, 0.62) 0%, rgba(16, 19, 28, 0.70) 100%)"
          : "var(--lg-bg)",
      ...(surfaceVariant === "chip" && disableRefraction
        ? {
            backdropFilter: "blur(14px) saturate(180%)",
            WebkitBackdropFilter: "blur(14px) saturate(180%)",
          }
        : {}),
      boxShadow: [
        `inset 0 1px 0.5px 0 ${topRim}`,
        "inset 0 -1px 0.5px 0 var(--lg-rim-bottom)",
        `inset 0 0 0 ${highContrast ? "1.5px" : "0.5px"} ${perimeter}`,
        "inset 0 0 18px 0 var(--lg-inner-glow)",
      ].join(", "),
    };
  }, [
    isFlatTheme,
    popoverVisuals,
    isLiveWebGLActive,
    effectiveInkMode,
    theme,
    dynamicPalette,
    reducedTransparency,
    highContrast,
    surfaceVariant,
    disableRefraction,
  ]);

  const dynamicPrimary = dynamicPalette?.primary ?? "rgb(112, 148, 255)";
  const dynamicSecondary = dynamicPalette?.secondary ?? "rgb(176, 128, 255)";
  const useDomSnellFilter =
    !isLiveWebGLActive && isLiquidTheme && !reducedTransparency && !disableRefraction;

  return (
    <div
      data-theme={theme}
      className={`relative ${wrapperClassName}`}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onContextMenu={onContextMenu}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDragStart={onDragStart}
    >
      {/* Pure 4-corner unclipped outer elevation shadow (skipped when WebGL2 erfc shadow renders inside bleed) */}
      {!(isLiveWebGLActive && enableEdgeBleed) && (
        <div
          ref={outerShadowRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0"
          style={{
            borderRadius: liveRadiusRef.current,
            background: "transparent",
            boxShadow: outerElevationShadow,
            transition: "box-shadow 220ms ease",
          }}
        />
      )}

      {/* Unclipped WebGL2 Analytical SDF + Viscous Capillary Bezel Meniscus Engine */}
      {shouldMountWebGL && (
        <LiquidGlassWebGL
          surfaceRef={containerRef}
          borderRadius={borderRadius}
          liveRadiusRef={liveRadiusRef}
          stepLiveRadiusRef={stepLiveRadiusRef}
          bezelWidth={effectiveBezelWidth}
          refractStrength={refractionScale}
          frostRadius={effectiveFrostRadius}
          tintColor={tintColor}
          tintStrength={tintStrength}
          clearAmount={tierSpec.clearAmount}
          isCompact={tierSpec.isCompact}
          veilLight={tierSpec.veilLight}
          veilDark={tierSpec.veilDark}
          bassPulse={bassPulse}
          spectrumStore={spectrumStore}
          isPlaying={isPlaying}
          mouseNormRef={mouseNormRef}
          wakeDrawRef={wakeWebGLDrawRef}
          contactHandleRef={contactHandleRef}
          viscousRef={viscousRef}
          enableEdgeBleed={enableEdgeBleed}
          paused={paused}
          motionNonce={motionNonce}
          hidden={webglStatus === "context-lost"}
          onOpticalStateChange={handleOpticalStateChange}
          onWebGLStatusChange={handleWebGLStatusChange}
        />
      )}

      {/* Non-WebGL Browser Preview Viscous Meniscus Fallback */}
      {!isLiveWebGLActive && !reducedTransparency && viscousFallback && (
        <ViscousMeniscusFallbackSvg preview={viscousFallback} />
      )}

      {/* DOM Snell's Law SVG Displacement Layer (SKILL.md §4 & §6) when live Win32 WebGL is inactive */}
      {useDomSnellFilter && (
        <LiquidGlass
          aria-hidden="true"
          borderRadius={borderRadius}
          bezelWidth={effectiveBezelWidth}
          refractScale={Math.max(46, refractionScale * 1.45)}
          chromiumBlurPx={1.5}
          chromaticDispersion
          className="pointer-events-none absolute inset-0 z-[1]"
          style={{
            background: "transparent",
            boxShadow: "none",
            transition: prefersReducedMotionNow()
              ? undefined
              : "border-radius 280ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />
      )}

      {/* Floating Capsule Content Shell */}
      <div
        ref={containerRef}
        onMouseMove={handleMouseMove}
        data-ink={effectiveInkMode}
        data-theme={theme}
        className={`liquid-glass-surface relative z-10 overflow-hidden ${isLiveWebGLActive ? "lg-webgl-live" : ""} ${className}`}
        style={{ borderRadius: liveRadiusRef.current, ...shellStyles, ...style }}
      >
        {/* Oblique Top-Left Specular Sheen & Subtle Ambient Tint when live WebGL2 is inactive */}
        {!isLiveWebGLActive && !reducedTransparency && (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 overflow-hidden"
              style={{ borderRadius: "inherit" }}
            >
              {albumArtUrl && (
                <div
                  className="absolute -inset-6 bg-cover bg-center"
                  style={{
                    backgroundImage: `url(${albumArtUrl})`,
                    filter: "blur(26px) saturate(180%)",
                    opacity: theme === "dynamic" ? 0.24 : theme === "spotify" ? 0.14 : 0.10,
                    transform: "scale(1.16)",
                  }}
                />
              )}

              {theme === "dynamic" && (
                <div
                  className="absolute -inset-6"
                  style={{
                    background: `radial-gradient(95% 110% at 16% 40%, ${dynamicPrimary.replace("rgb(", "rgba(").replace(")", ", 0.28)")}, transparent 60%), radial-gradient(85% 105% at 86% 72%, ${dynamicSecondary.replace("rgb(", "rgba(").replace(")", ", 0.20)")}, transparent 62%)`,
                  }}
                />
              )}
            </div>

            {/* SKILL.md §2 Oblique Specular Sheen (skip when <LiquidGlass> ::before already provides it) */}
            {!useDomSnellFilter && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background: popoverVisuals
                    ? popoverVisuals.sheenBackground
                    : "radial-gradient(120% 90% at 15% 0%, rgba(255, 255, 255, 0.24) 0%, rgba(255, 255, 255, 0.04) 45%, transparent 75%)",
                }}
              />
            )}

            <div
              ref={spotlightRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 transition-opacity duration-300"
              style={
                {
                  opacity: popoverVisuals ? popoverVisuals.spotlightIdleOpacity : 0.45,
                  "--mx": "28%",
                  "--my": "22%",
                  background: popoverVisuals
                    ? popoverVisuals.spotlightBackground
                    : theme === "spotify"
                      ? "radial-gradient(circle 135px at var(--mx) var(--my), rgba(29, 185, 84, 0.22), transparent 68%)"
                      : "radial-gradient(circle 145px at var(--mx) var(--my), rgba(255, 255, 255, 0.18), rgba(186, 230, 253, 0.05) 42%, transparent 72%)",
                } as React.CSSProperties
              }
            />
          </>
        )}

        {/* Foreground Content (Always razor-sharp, un-distorted) */}
        <LiquidGlassContactContext.Provider value={contactContextValue}>
          <div className="relative z-10 h-full w-full min-w-0">{children}</div>
        </LiquidGlassContactContext.Provider>
      </div>
    </div>
  );
});

LiquidGlassSurface.displayName = "LiquidGlassSurface";

export { LiquidGlass } from "./LiquidGlass";
export type { LiquidGlassMaterialTier } from "../utils/appleSpring";
export type { ContactLightHandle } from "./LiquidGlassWebGL";
export {
  GlassBeadSlider,
  LiquidGlassButton,
  LiquidGlassSegmentedControl,
  LiquidGlassSwitch,
} from "./LiquidGlassControls";
export type {
  GlassBeadSliderProps,
  LiquidGlassButtonProps,
  LiquidGlassSegmentedControlProps,
  LiquidGlassSwitchProps,
  SegmentedOption,
} from "./LiquidGlassControls";
