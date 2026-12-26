import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { motion, type MotionStyle } from "framer-motion";
import type { InkMode, ThemeMode } from "../types/ipc";
import type { SpectrumStore } from "../hooks/useCapsuleBackend";
import type { DynamicPalette } from "../utils/colorExtract";
import { resolvePopoverGlassVisuals } from "../utils/capsuleLogic";
import { computeCapillaryWaistHalfWidth } from "../utils/liquidGlassOptics";
import { LiquidGlass } from "./LiquidGlass";
import {
  LiquidGlassWebGL,
  type OpticalBackdropState,
  type ViscousShaderParams,
} from "./LiquidGlassWebGL";

// Physically grounded Apple WWDC25 Liquid Glass spring dynamics (SKILL.md §2 & §5)
export const LIQUID_EMERGE_SPRING = {
  type: "spring" as const,
  stiffness: 380,
  damping: 30,
  mass: 0.82,
};

export const LIQUID_MORPH_SPRING = {
  type: "spring" as const,
  stiffness: 400,
  damping: 31,
  mass: 0.80,
};

/** SKILL.md §5.1: Popover / Menu Origin Liquid Emergence exact spring */
export const LIQUID_POPOVER_SPRING = {
  type: "spring" as const,
  stiffness: 420,
  damping: 28,
  mass: 0.8,
};

/** SKILL.md §5.2: Sliding Glass Pill / Tab Indicator spring */
export const LIQUID_PILL_SPRING = {
  type: "spring" as const,
  stiffness: 440,
  damping: 28,
  mass: 0.78,
};

export const LIQUID_SNAPPY_SPRING = LIQUID_POPOVER_SPRING;
export const LIQUID_SPRING = LIQUID_MORPH_SPRING;

export const LIQUID_UNFOLD_TRANSITION = {
  height: LIQUID_MORPH_SPRING,
  opacity: { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const },
};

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
  /** Optical surface role: `"popover"` uses glare-free frosted fill that resists bright backdrop washout */
  surfaceVariant?: "capsule" | "popover";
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

function useA11yMediaPrefs() {
  const [prefs, setPrefs] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) {
      return { reducedTransparency: false, highContrast: false };
    }
    return {
      reducedTransparency: window.matchMedia("(prefers-reduced-transparency: reduce)").matches,
      highContrast: window.matchMedia("(prefers-contrast: more)").matches,
    };
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mTrans = window.matchMedia("(prefers-reduced-transparency: reduce)");
    const mContrast = window.matchMedia("(prefers-contrast: more)");
    const update = () => {
      setPrefs({
        reducedTransparency: mTrans.matches,
        highContrast: mContrast.matches,
      });
    };
    mTrans.addEventListener("change", update);
    mContrast.addEventListener("change", update);
    return () => {
      mTrans.removeEventListener("change", update);
      mContrast.removeEventListener("change", update);
    };
  }, []);

  return prefs;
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
  bezelWidth = 20,
  refractionScale = 34,
  frostRadius = 4.2,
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
  const spotlightRef = useRef<HTMLDivElement | null>(null);
  const wakeWebGLDrawRef = useRef<((extendMotionMs?: number) => void) | null>(null);
  const { reducedTransparency, highContrast } = useA11yMediaPrefs();

  const [webglStatus, setWebglStatus] = useState<"ready" | "context-lost" | "unavailable">(
    "ready",
  );
  const [opticalState, setOpticalState] = useState<OpticalBackdropState>({
    inkMode: "light",
    avgLuma: 0.22,
    hasLiveBackdrop: false,
  });

  // Zero-rerender mouse tracking ref shared with WebGL + non-WebGL CSS spotlight
  const mouseNormRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0.28,
    y: 0.22,
    active: false,
  });

  const isLiquidTheme = theme === "liquid-glass";
  // Keep WebGL canvas mounted on "context-lost" so `webglcontextrestored` can recover.
  const shouldMountWebGL =
    isLiquidTheme &&
    !reducedTransparency &&
    !disableRefraction &&
    webglStatus !== "unavailable";

  const isLiveWebGLActive =
    shouldMountWebGL && webglStatus === "ready" && opticalState.hasLiveBackdrop;
  const isPopoverSurface = surfaceVariant === "popover" && !isLiveWebGLActive;
  const popoverVisuals = useMemo(
    () =>
      isPopoverSurface
        ? resolvePopoverGlassVisuals({
            theme,
            inkMode: inkModeOverride ?? "light",
            reducedTransparency,
            highContrast,
            dynamicRim: dynamicPalette?.rim,
          })
        : null,
    [isPopoverSurface, theme, inkModeOverride, reducedTransparency, highContrast, dynamicPalette?.rim],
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

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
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

  // Unclipped outer 4-layer elevation shadow (strictly outside border-box)
  const outerElevationShadow = useMemo(() => {
    if (popoverVisuals) {
      return popoverVisuals.outerElevationShadow;
    }
    if (isLiveWebGLActive) {
      return effectiveInkMode === "dark"
        ? "0 14px 32px -6px rgba(15, 23, 42, 0.22), 0 4px 12px -2px rgba(15, 23, 42, 0.13)"
        : "0 16px 36px -6px rgba(0, 0, 0, 0.52), 0 4px 14px -2px rgba(0, 0, 0, 0.34)";
    }
    if (theme === "spotify") {
      return "0 14px 30px -6px rgba(0, 0, 0, 0.62), 0 0 18px -6px rgba(29, 185, 84, 0.28)";
    }
    return "0 16px 36px -6px rgba(0, 0, 0, 0.48), 0 4px 14px -2px rgba(0, 0, 0, 0.30)";
  }, [popoverVisuals, isLiveWebGLActive, effectiveInkMode, theme]);

  // Shell optical styling (SKILL.md §2 4-layer optical tokens when fallback / non-WebGL)
  const shellStyles = useMemo<React.CSSProperties>(() => {
    if (popoverVisuals) {
      return {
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
    const topRim = "rgba(255, 255, 255, 0.58)";
    const perimeter = highContrast
      ? "rgba(255, 255, 255, 0.78)"
      : "rgba(255, 255, 255, 0.20)";

    return {
      background: "var(--lg-bg)",
      boxShadow: [
        `inset 0 1px 0.5px 0 ${topRim}`,
        "inset 0 -1px 0.5px 0 var(--lg-rim-bottom)",
        `inset 0 0 0 ${highContrast ? "1.5px" : "0.5px"} ${perimeter}`,
        "inset 0 0 18px 0 var(--lg-inner-glow)",
      ].join(", "),
    };
  }, [
    popoverVisuals,
    isLiveWebGLActive,
    effectiveInkMode,
    theme,
    dynamicPalette,
    reducedTransparency,
    highContrast,
  ]);

  const dynamicPrimary = dynamicPalette?.primary ?? "rgb(112, 148, 255)";
  const dynamicSecondary = dynamicPalette?.secondary ?? "rgb(176, 128, 255)";
  const useDomSnellFilter =
    !isLiveWebGLActive && isLiquidTheme && !reducedTransparency && !disableRefraction;

  return (
    <div
      className={`relative ${wrapperClassName}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={handleLeave}
      onContextMenu={onContextMenu}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDragStart={onDragStart}
    >
      {/* Pure 4-corner unclipped outer elevation shadow */}
      <motion.div
        aria-hidden="true"
        animate={{ borderRadius }}
        transition={LIQUID_MORPH_SPRING}
        className="pointer-events-none absolute inset-0 z-0"
        style={{
          background: "transparent",
          boxShadow: outerElevationShadow,
          transition: "box-shadow 220ms ease",
        }}
      />

      {/* Unclipped WebGL2 Analytical SDF + Viscous Capillary Bezel Meniscus Engine */}
      {shouldMountWebGL && (
        <LiquidGlassWebGL
          surfaceRef={containerRef}
          borderRadius={borderRadius}
          bezelWidth={bezelWidth}
          refractStrength={refractionScale}
          frostRadius={frostRadius}
          tintColor={tintColor}
          tintStrength={tintStrength}
          bassPulse={bassPulse}
          spectrumStore={spectrumStore}
          isPlaying={isPlaying}
          mouseNormRef={mouseNormRef}
          wakeDrawRef={wakeWebGLDrawRef}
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
          bezelWidth={bezelWidth}
          refractScale={Math.max(46, refractionScale * 1.45)}
          chromiumBlurPx={1.5}
          chromaticDispersion
          className="pointer-events-none absolute inset-0 z-[1]"
          style={{ background: "transparent", boxShadow: "none" }}
        />
      )}

      {/* Floating Capsule Content Shell */}
      <motion.div
        ref={containerRef}
        animate={{ borderRadius }}
        transition={LIQUID_MORPH_SPRING}
        onMouseMove={handleMouseMove}
        data-ink={effectiveInkMode}
        className={`liquid-glass-surface relative z-10 overflow-hidden ${isLiveWebGLActive ? "lg-webgl-live" : ""} ${className}`}
        style={{ ...shellStyles, ...style } as MotionStyle}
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
        <div className="relative z-10 h-full w-full min-w-0">{children}</div>
      </motion.div>
    </div>
  );
});

LiquidGlassSurface.displayName = "LiquidGlassSurface";

export { LiquidGlass } from "./LiquidGlass";
export {
  GlassBeadSlider,
  LiquidGlassButton,
  LiquidGlassSwitch,
} from "./LiquidGlassControls";
export type {
  GlassBeadSliderProps,
  LiquidGlassButtonProps,
  LiquidGlassSwitchProps,
} from "./LiquidGlassControls";
