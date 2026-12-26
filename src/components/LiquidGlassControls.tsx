import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import type { InkMode } from "../types/ipc";
import { computeContinuousSliderGeometry } from "../utils/capsuleLogic";
import { LiquidGlass, useLiquidGlassFilter } from "./LiquidGlass";

/* ==========================================================================
   1. LiquidGlassButton (SKILL.md §7.1 — Pill & Circular Water-Droplet Buttons)
   ========================================================================== */

export interface LiquidGlassButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "pill" | "circle";
  emphasis?: "primary" | "subtle";
  inkMode?: InkMode;
  active?: boolean;
  /** Strictly suppresses any downward drop-shadow (e.g. Play/Pause & capsule transport) */
  noDropShadow?: boolean;
  bezelWidth?: number;
  refractScale?: number;
  chromiumBlurPx?: number;
  chromaticDispersion?: boolean;
  /** Enable/disable live SVG refraction (can be toggled per theme) */
  refractEnabled?: boolean;
}

export const LiquidGlassButton = React.memo(React.forwardRef<HTMLButtonElement, LiquidGlassButtonProps>(
  (
    {
      variant = "pill",
      emphasis = "subtle",
      inkMode = "light",
      active = false,
      noDropShadow = true,
      bezelWidth,
      refractScale,
      chromiumBlurPx = 1.2,
      chromaticDispersion = true,
      refractEnabled = true,
      className = "",
      style,
      children,
      type = "button",
      ...rest
    },
    forwardedRef,
  ) => {
    const innerRef = useRef<HTMLButtonElement | null>(null);
    const setRefs = useCallback(
      (node: HTMLButtonElement | null) => {
        innerRef.current = node;
        if (typeof forwardedRef === "function") {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    const resolvedBezel = bezelWidth ?? (variant === "circle" ? 12 : 15);
    const resolvedScale = refractScale ?? (variant === "circle" ? 42 : 46);
    const isDarkInk = inkMode === "dark";

    const { filterSvg, backdropStyle } = useLiquidGlassFilter(innerRef, {
      borderRadius: 999,
      bezelWidth: resolvedBezel,
      refractScale: resolvedScale,
      chromiumBlurPx,
      chromaticDispersion,
      enabled: refractEnabled,
    });

    const surfaceBg = (() => {
      if (emphasis === "primary") {
        return isDarkInk
          ? "rgba(255, 255, 255, 0.56)"
          : "rgba(255, 255, 255, 0.26)";
      }
      if (active) {
        return isDarkInk
          ? "rgba(15, 23, 42, 0.16)"
          : "rgba(255, 255, 255, 0.24)";
      }
      return isDarkInk
        ? "rgba(255, 255, 255, 0.34)"
        : "rgba(255, 255, 255, 0.11)";
    })();

    const opticalShadow = (() => {
      const drop = noDropShadow
        ? ""
        : isDarkInk
          ? ", 0 6px 16px -4px rgba(15, 23, 42, 0.18)"
          : ", 0 6px 18px -4px rgba(0, 0, 0, 0.36)";

      if (emphasis === "primary") {
        return isDarkInk
          ? `inset 0 1.25px 0.75px 0 rgba(255, 255, 255, 0.96), inset 0 -1px 0.75px 0 rgba(15, 23, 42, 0.14), inset 0 0 0 0.75px rgba(15, 23, 42, 0.18), inset 0 0 12px 0 rgba(255, 255, 255, 0.42)${drop}`
          : `inset 0 1.25px 0.75px 0 rgba(255, 255, 255, 0.88), inset 0 -1px 0.75px 0 rgba(255, 255, 255, 0.28), inset 0 0 0 0.75px rgba(255, 255, 255, 0.42), inset 0 0 14px 0 rgba(255, 255, 255, 0.18)${drop}`;
      }

      return isDarkInk
        ? `inset 0 1px 0.5px 0 rgba(255, 255, 255, 0.90), inset 0 -0.75px 0.5px 0 rgba(15, 23, 42, 0.10), inset 0 0 0 0.5px rgba(15, 23, 42, 0.14), inset 0 0 10px 0 rgba(255, 255, 255, 0.22)${drop}`
        : `inset 0 1px 0.5px 0 rgba(255, 255, 255, 0.62), inset 0 -0.75px 0.5px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 0.5px rgba(255, 255, 255, 0.26), inset 0 0 10px 0 rgba(255, 255, 255, 0.08)${drop}`;
    })();

    const composedStyle: React.CSSProperties = {
      borderRadius: "9999px",
      background: surfaceBg,
      boxShadow: opticalShadow,
      color: isDarkInk ? "#0b101d" : "#ffffff",
      ...backdropStyle,
      ...style,
    };

    return (
      <>
        {filterSvg}
        <button
          ref={setRefs}
          type={type}
          data-ink={inkMode}
          className={`liquid-glass-btn ${
            emphasis === "primary" ? "liquid-glass-btn-primary" : ""
          } ${className}`}
          style={composedStyle}
          {...rest}
        >
          {children}
        </button>
      </>
    );
  },
));

LiquidGlassButton.displayName = "LiquidGlassButton";

/* ==========================================================================
   2. GlassBeadSlider (SKILL.md §7.2 — Custom DOM Water-Droplet Slider)
   ========================================================================== */

export interface GlassBeadSliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  accentColor?: string;
  inkMode?: InkMode;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  ariaLabel?: string;
  className?: string;
  compact?: boolean;
  size?: "compact" | "md" | "lg";
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  /** Number of subtle refraction reference ticks inside the track (SKILL.md §7.2) */
  tickCount?: number;
}

/**
 * SKILL.md §5.3 & §7.2: Apple Liquid Glass Water-Droplet Slider.
 * - Custom DOM slider (`role="slider"` + full keyboard support), never native `input[type=range]`.
 * - At rest: crisp solid capsule bead.
 * - On pointerdown / dragging: smoothly expands into a high-transmittance `<LiquidGlass>` droplet
 *   (when `refractEnabled`) with zero velocity jitter and full drag-width travel inset so ends never clip.
 */
const DROPLET_MORPH_SPRING = {
  type: "spring" as const,
  stiffness: 380,
  damping: 25,
  mass: 0.72,
};

export const GlassBeadSlider: React.FC<GlassBeadSliderProps> = React.memo(({
  value,
  min = 0,
  max = 100,
  step = 0.01,
  accentColor = "rgba(248, 250, 252, 0.92)",
  inkMode = "light",
  onChange,
  onCommit,
  ariaLabel = "Slider",
  className = "",
  compact = false,
  size,
  orientation = "horizontal",
  disabled = false,
  tickCount = 9,
}) => {
  // Always enable on-demand LiquidGlass droplet refraction during drag (zero idle SVG filter cost,
  // and keeps sliders refractive even when CapsuleView disables always-on button SVG filters for WebGL2).
  const dropletRefractActive = true;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const pointerDownPosRef = useRef<{ x: number; y: number; lastAxis: number; lastTime: number } | null>(null);
  const unmountDropletTimerRef = useRef<number | null>(null);
  const stretchDecayTimerRef = useRef<number | null>(null);

  const [dragging, setDragging] = useState(false);
  const [activelyScrubbing, setActivelyScrubbing] = useState(false);
  const [dropletMounted, setDropletMounted] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [velocityStretch, setVelocityStretch] = useState(0);

  const isVertical = orientation === "vertical";
  const resolvedSize = size ?? (compact ? "compact" : "md");
  const safeMax = max > min ? max : min + 1;
  const finiteVal = Number.isFinite(value) ? value : min;
  const clamped = Math.max(min, Math.min(safeMax, finiteVal));
  const rawRatio = (clamped - min) / (safeMax - min);
  const isDarkInk = inkMode === "dark";

  // Keep refractive <LiquidGlass> layer mounted during release crossfade so it melts back smoothly
  useEffect(() => {
    if (unmountDropletTimerRef.current !== null) {
      window.clearTimeout(unmountDropletTimerRef.current);
      unmountDropletTimerRef.current = null;
    }
    if (dragging && dropletRefractActive) {
      setDropletMounted(true);
    } else if (dropletMounted) {
      unmountDropletTimerRef.current = window.setTimeout(() => {
        setDropletMounted(false);
        unmountDropletTimerRef.current = null;
      }, 260);
    }
    return () => {
      if (unmountDropletTimerRef.current !== null) {
        window.clearTimeout(unmountDropletTimerRef.current);
      }
    };
  }, [dragging, dropletRefractActive, dropletMounted]);

  useEffect(() => {
    return () => {
      if (stretchDecayTimerRef.current !== null) {
        window.clearTimeout(stretchDecayTimerRef.current);
      }
    };
  }, []);

  // SKILL.md §7.2 sizing: capsule bead at rest -> oversized refractive droplet straddling track edges
  const dims = (() => {
    if (isVertical) {
      return {
        trackThickness: dragging ? 7 : 5.5,
        restW: 15,
        restH: 19,
        dragW: 25,
        dragH: 36,
        bezel: 10,
        refractScale: 48,
      };
    }
    if (resolvedSize === "lg") {
      return {
        trackThickness: dragging ? 8.5 : 7,
        restW: 34,
        restH: 21,
        dragW: 56,
        dragH: 36,
        bezel: 13,
        refractScale: 54,
      };
    }
    if (resolvedSize === "compact") {
      return {
        trackThickness: dragging ? 5.5 : 4,
        restW: 16,
        restH: 10,
        dragW: 30,
        dragH: 20,
        bezel: 9,
        refractScale: 48,
      };
    }
    return {
      trackThickness: dragging ? 6.5 : 4.5,
      restW: 22,
      restH: 13,
      dragW: 38,
      dragH: 25,
      bezel: 11,
      refractScale: 50,
    };
  })();

  const snapValue = useCallback(
    (raw: number) => {
      const stepped = step > 0 ? Math.round((raw - min) / step) * step + min : raw;
      return Math.max(min, Math.min(safeMax, Number(stepped.toFixed(6))));
    },
    [min, safeMax, step],
  );

  const computeValue = useCallback(
    (clientX: number, clientY: number) => {
      const el = trackRef.current;
      if (!el) return clamped;
      const rect = el.getBoundingClientRect();
      if (isVertical) {
        if (rect.height <= 0) return clamped;
        const ratio = Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
        return snapValue(min + ratio * (safeMax - min));
      }
      if (rect.width <= 0) return clamped;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return snapValue(min + ratio * (safeMax - min));
    },
    [clamped, isVertical, min, safeMax, snapValue],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    const axis = isVertical ? e.clientY : e.clientX;
    pointerDownPosRef.current = {
      x: e.clientX,
      y: e.clientY,
      lastAxis: axis,
      lastTime: performance.now(),
    };
    setDragging(true);
    if (dropletRefractActive) setDropletMounted(true);
    setActivelyScrubbing(false);
    setVelocityStretch(0);
    const next = computeValue(e.clientX, e.clientY);
    onChange(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return;
    e.stopPropagation();

    const origin = pointerDownPosRef.current;
    if (origin) {
      const movedDist = Math.hypot(e.clientX - origin.x, e.clientY - origin.y);
      if (movedDist > 2 && !activelyScrubbing) {
        setActivelyScrubbing(true);
      }
      const now = performance.now();
      const axis = isVertical ? e.clientY : e.clientX;
      const dt = Math.max(8, now - origin.lastTime);
      const speed = Math.abs(axis - origin.lastAxis) / dt;
      origin.lastAxis = axis;
      origin.lastTime = now;
      const nextStretch = Math.min(0.11, speed * 0.065);
      setVelocityStretch(nextStretch);
      if (stretchDecayTimerRef.current !== null) {
        window.clearTimeout(stretchDecayTimerRef.current);
      }
      stretchDecayTimerRef.current = window.setTimeout(() => {
        setVelocityStretch(0);
        stretchDecayTimerRef.current = null;
      }, 70);
    }

    const next = computeValue(e.clientX, e.clientY);
    onChange(next);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    draggingRef.current = false;
    pointerDownPosRef.current = null;
    setDragging(false);
    setActivelyScrubbing(false);
    setVelocityStretch(0);
    const next = computeValue(e.clientX, e.clientY);
    onChange(next);
    onCommit?.(next);
  };

  const handlePointerCancel = () => {
    draggingRef.current = false;
    pointerDownPosRef.current = null;
    setDragging(false);
    setActivelyScrubbing(false);
    setVelocityStretch(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const delta = step > 0 ? step : (safeMax - min) / 100;
    const bigDelta = delta * 5;
    let next: number | null = null;

    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = clamped + delta;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = clamped - delta;
    else if (e.key === "PageUp") next = clamped + bigDelta;
    else if (e.key === "PageDown") next = clamped - bigDelta;
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = safeMax;

    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      const snapped = snapValue(next);
      onChange(snapped);
      onCommit?.(snapped);
    }
  };

  const showRefractDroplet = dragging && dropletRefractActive;
  const thumbW = dragging
    ? dropletRefractActive
      ? dims.dragW
      : dims.restW + 4
    : hovered && !disabled
      ? dims.restW + 2
      : dims.restW;
  const thumbH = dragging
    ? dropletRefractActive
      ? dims.dragH
      : dims.restH + 2
    : hovered && !disabled
      ? dims.restH + 1.5
      : dims.restH;

  // Continuous 0%..100% geometry: fill inside the droplet equals `ratio` everywhere (never 3-state snapped)
  const geometry = computeContinuousSliderGeometry(rawRatio, isVertical ? thumbH : thumbW);
  const fillExtent = `${geometry.fillPercent.toFixed(4)}%`;

  const trackBg = isDarkInk ? "rgba(15, 23, 42, 0.18)" : "rgba(255, 255, 255, 0.20)";
  const tickBg = isDarkInk ? "rgba(15, 23, 42, 0.26)" : "rgba(255, 255, 255, 0.32)";

  const stretchScaleX = isVertical ? 1 - velocityStretch * 0.45 : 1 + velocityStretch;
  const stretchScaleY = isVertical ? 1 + velocityStretch : 1 - velocityStretch * 0.45;
  const glideTransition = activelyScrubbing
    ? "none"
    : isVertical
      ? "bottom 180ms cubic-bezier(0.22, 1, 0.36, 1)"
      : "left 180ms cubic-bezier(0.22, 1, 0.36, 1)";
  const fillTransition = activelyScrubbing
    ? "none"
    : isVertical
      ? "height 180ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 200ms ease"
      : "width 180ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 200ms ease";

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={safeMax}
      aria-valuenow={clamped}
      aria-orientation={orientation}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`relative flex items-center justify-center touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-sky-400/70 rounded-full ${
        isVertical
          ? "h-full w-7 px-2"
          : resolvedSize === "lg"
            ? "h-[38px]"
            : resolvedSize === "compact"
              ? "h-[22px]"
              : "h-[28px]"
      } ${disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"} ${className}`}
    >
      {/* Adaptive Track with embedded refraction reference ticks (SKILL.md §7.2) */}
      <div
        className={`relative overflow-hidden rounded-full transition-[width,height,background-color] duration-200 ease-out ${
          isVertical ? "h-full" : "w-full"
        }`}
        style={{
          ...(isVertical
            ? { width: `${dims.trackThickness}px` }
            : { height: `${dims.trackThickness}px` }),
          backgroundColor: trackBg,
          boxShadow: isDarkInk
            ? "inset 0 1px 1.5px rgba(15, 23, 42, 0.16)"
            : "inset 0 1px 2px rgba(0, 0, 0, 0.40)",
        }}
      >
        {/* Continuous active glowing fill (0%..100% smoothly across track & droplet) */}
        <div
          className={
            isVertical
              ? "absolute bottom-0 left-0 right-0 rounded-full"
              : "h-full rounded-full"
          }
          style={{
            ...(isVertical ? { height: fillExtent } : { width: fillExtent }),
            background: accentColor,
            boxShadow: dragging ? `0 0 12px ${accentColor}` : "none",
            transition: fillTransition,
          }}
        />

        {/* Subtle refraction reference ticks inside track */}
        {tickCount > 0 && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 flex items-center justify-between ${
              isVertical ? "flex-col py-1.5" : "flex-row px-1.5"
            }`}
          >
            {Array.from({ length: tickCount }).map((_, idx) => (
              <span
                key={idx}
                style={{
                  backgroundColor: tickBg,
                  width: isVertical ? "3px" : "1px",
                  height: isVertical ? "1px" : "3px",
                  borderRadius: "9999px",
                  opacity: idx === 0 || idx === tickCount - 1 ? 0 : 0.72,
                }}
              />
            ))}
          </div>
        )}
      </div>

      {/* SKILL.md §7.2: Liquid spring morph + smooth optical crossfade between bead & refractive droplet */}
      <motion.div
        aria-hidden="true"
        initial={false}
        animate={{
          width: thumbW,
          height: thumbH,
          scaleX: stretchScaleX,
          scaleY: stretchScaleY,
        }}
        transition={DROPLET_MORPH_SPRING}
        className="pointer-events-none absolute z-20"
        style={
          isVertical
            ? {
                left: 0,
                right: 0,
                marginLeft: "auto",
                marginRight: "auto",
                bottom: geometry.thumbOffsetCss,
                transition: glideTransition,
              }
            : {
                top: 0,
                bottom: 0,
                marginTop: "auto",
                marginBottom: "auto",
                left: geometry.thumbOffsetCss,
                transition: glideTransition,
              }
        }
      >
        {/* Expanded Refractive <LiquidGlass> Water Droplet Layer (direct child, opacity 1 for instant Chromium backdrop-filter) */}
        {dropletMounted && dropletRefractActive && (
          <LiquidGlass
            borderRadius={999}
            bezelWidth={dims.bezel}
            refractScale={dims.refractScale}
            chromiumBlurPx={0.6}
            chromaticDispersion
            forcedSize={{ w: dims.dragW, h: dims.dragH }}
            className="h-full w-full rounded-full"
            style={{
              position: "absolute",
              inset: 0,
              background: isDarkInk
                ? "rgba(255, 255, 255, 0.14)"
                : "rgba(255, 255, 255, 0.07)",
              boxShadow: isDarkInk
                ? "inset 0 1.5px 1.5px rgba(255,255,255,0.98), inset 0 -1.5px 2px rgba(15,23,42,0.22), inset 0 0 0 0.75px rgba(15,23,42,0.22), 0 4px 12px rgba(15,23,42,0.22)"
                : "inset 0 1.5px 1.5px rgba(255,255,255,0.96), inset 0 -1.5px 2.5px rgba(255,255,255,0.44), inset 0 0 0 0.75px rgba(255,255,255,0.76), 0 5px 14px rgba(0,0,0,0.44)",
            }}
          />
        )}

        {/* Resting Solid Glass Bead Cover (melts instantly on press to reveal frame-1 refraction, crystallizes smoothly back on release) */}
        <motion.div
          initial={false}
          animate={{
            opacity: showRefractDroplet ? 0 : 1,
          }}
          transition={{
            duration: showRefractDroplet ? 0.05 : 0.16,
            ease: [0.22, 1, 0.36, 1],
          }}
          className="absolute inset-0 z-10 rounded-full"
          style={{
            backgroundColor: isDarkInk
              ? hovered && !disabled
                ? "rgba(15, 23, 42, 0.88)"
                : "#0f172a"
              : hovered && !disabled
                ? "rgba(255, 255, 255, 0.90)"
                : "#ffffff",
            boxShadow: isDarkInk
              ? hovered && !disabled
                ? "0 2px 7px rgba(15,23,42,0.34), inset 0 1px 1px rgba(255,255,255,0.45), 0 0 0 1.5px rgba(255,255,255,0.92)"
                : "0 1px 4px rgba(15,23,42,0.32), 0 0 0 1.5px rgba(255,255,255,0.85)"
              : hovered && !disabled
                ? "0 2px 8px rgba(0,0,0,0.44), inset 0 1.25px 1.25px rgba(255,255,255,1), inset 0 -1px 1.5px rgba(148,163,184,0.35), 0 0 0 0.75px rgba(255,255,255,0.75)"
                : "0 1.5px 5px rgba(0,0,0,0.42), inset 0 1px 1px rgba(255,255,255,0.96)",
          }}
        />
      </motion.div>
    </div>
  );
});
GlassBeadSlider.displayName = "GlassBeadSlider";

/* ==========================================================================
   3. LiquidGlassSwitch (SKILL.md §7.3 — iOS 26 Droplet Morph Switch)
   ========================================================================== */

export interface LiquidGlassSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

const SW_TRACK_W = 58;
const SW_TRACK_H = 28;
const SW_PAD = 3;
const SW_REST_W = 32;
const SW_REST_H = 22;
const SW_DRAG_W = 46;
const SW_DRAG_H = 34;
const SW_TRAVEL = SW_TRACK_W - SW_PAD * 2 - SW_REST_W; // 20px

export const LiquidGlassSwitch: React.FC<LiquidGlassSwitchProps> = React.memo(({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}) => {
  const trackRef = useRef<HTMLButtonElement | null>(null);
  const [pressed, setPressed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number>(checked ? 1 : 0);
  const [stretch, setStretch] = useState(0);
  const latestProgressRef = useRef<number>(checked ? 1 : 0);
  const suppressNextClickRef = useRef(false);

  const dragOriginRef = useRef<{
    startX: number;
    startProgress: number;
    moved: boolean;
    lastX: number;
    lastTime: number;
  } | null>(null);

  useEffect(() => {
    if (!dragging) {
      const resting = checked ? 1 : 0;
      latestProgressRef.current = resting;
      setProgress(resting);
    }
  }, [checked, dragging]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startProgress = checked ? 1 : 0;
    latestProgressRef.current = startProgress;
    setPressed(true);
    setDragging(true);
    setStretch(0);
    dragOriginRef.current = {
      startX: e.clientX,
      startProgress,
      moved: false,
      lastX: e.clientX,
      lastTime: performance.now(),
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragOriginRef.current || disabled) return;
    const origin = dragOriginRef.current;
    const dx = e.clientX - origin.startX;
    if (Math.abs(dx) > 3.5) {
      origin.moved = true;
    }

    const now = performance.now();
    const dt = Math.max(8, now - origin.lastTime);
    const speed = Math.abs(e.clientX - origin.lastX) / dt;
    setStretch(Math.min(0.11, speed * 0.085));
    origin.lastX = e.clientX;
    origin.lastTime = now;

    const nextProgress = Math.max(0, Math.min(1, origin.startProgress + dx / SW_TRAVEL));
    latestProgressRef.current = nextProgress;
    setProgress(nextProgress);
  };

  const finishInteraction = (commit: boolean) => {
    const origin = dragOriginRef.current;
    setPressed(false);
    setDragging(false);
    setStretch(0);
    dragOriginRef.current = null;

    if (!commit || !origin || disabled) {
      const resting = checked ? 1 : 0;
      latestProgressRef.current = resting;
      setProgress(resting);
      return;
    }

    suppressNextClickRef.current = true;
    window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 0);

    const nextChecked = origin.moved ? latestProgressRef.current >= 0.5 : !checked;
    latestProgressRef.current = nextChecked ? 1 : 0;
    setProgress(nextChecked ? 1 : 0);
    if (nextChecked !== checked) {
      onChange(nextChecked);
    }
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      e.preventDefault();
      return;
    }
    onChange(!checked);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
      onChange(!checked);
    }
  };

  const thumbW = pressed ? SW_DRAG_W : SW_REST_W;
  const thumbH = pressed ? SW_DRAG_H : SW_REST_H;
  // Center the thumb at its travel anchor so the expanded droplet protrudes symmetrically
  const restCenterX = SW_PAD + SW_REST_W / 2 + progress * SW_TRAVEL;
  const thumbLeft = restCenterX - thumbW / 2;

  return (
    <button
      ref={trackRef}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={() => finishInteraction(true)}
      onPointerCancel={() => finishInteraction(false)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={`relative inline-flex shrink-0 items-center rounded-full touch-none select-none overflow-visible focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${
        disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
      }`}
      style={{
        width: `${SW_TRACK_W}px`,
        height: `${SW_TRACK_H}px`,
        backgroundColor: "rgba(255, 255, 255, 0.14)",
        boxShadow:
          "inset 0 1px 2.5px rgba(0, 0, 0, 0.45), inset 0 0 0 0.75px rgba(255, 255, 255, 0.14)",
      }}
    >
      {/* Continuous active track fill (SKILL.md §7.3: no transition during drag) */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          background:
            "linear-gradient(135deg, rgba(56, 189, 248, 0.92), rgba(14, 165, 233, 0.95))",
          opacity: progress,
          boxShadow:
            progress > 0.05
              ? `0 0 14px rgba(56, 189, 248, ${(progress * 0.42).toFixed(2)})`
              : "none",
          transition: dragging ? "none" : "opacity 220ms ease, box-shadow 220ms ease",
        }}
      />

      {/* Refraction reference symbols inside track (│ / ○ — SKILL.md §7.3) */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-between px-2.5 text-[10px] font-bold"
      >
        <span style={{ color: "rgba(255, 255, 255, 0.78)", opacity: Math.max(0.25, progress) }}>
          │
        </span>
        <span
          style={{
            color: "rgba(255, 255, 255, 0.52)",
            opacity: Math.max(0.25, 1 - progress),
          }}
        >
          ○
        </span>
      </span>

      {/* Droplet morph thumb: top:0;bottom:0;margin:auto 0 eliminates any vertical float on mount */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 top-0 z-20 my-auto"
        style={{
          left: `${thumbLeft}px`,
          width: `${thumbW}px`,
          height: `${thumbH}px`,
          transform: stretch !== 0 ? `scale(${1 + stretch}, ${1 - stretch * 0.55})` : undefined,
          transition: dragging
            ? "width 200ms ease-out, height 200ms ease-out"
            : "left 280ms var(--lg-spring), width 220ms ease-out, height 220ms ease-out",
        }}
      >
        {pressed ? (
          <LiquidGlass
            borderRadius={17}
            bezelWidth={11}
            refractScale={48}
            chromiumBlurPx={0.8}
            chromaticDispersion
            forcedSize={{ w: SW_DRAG_W, h: SW_DRAG_H }}
            className="h-full w-full rounded-full"
            style={{
              background: "rgba(255, 255, 255, 0.10)",
              boxShadow:
                "inset 0 1.5px 1.5px rgba(255,255,255,0.96), inset 0 -1.5px 2.5px rgba(255,255,255,0.42), inset 0 0 0 0.75px rgba(255,255,255,0.74), 0 5px 14px rgba(0,0,0,0.42)",
            }}
          />
        ) : (
          <span
            className="block h-full w-full rounded-full"
            style={{
              backgroundColor: "#ffffff",
              boxShadow:
                "0 2px 6px rgba(0,0,0,0.38), inset 0 1px 1px rgba(255,255,255,0.96)",
            }}
          />
        )}
      </span>
    </button>
  );
});
LiquidGlassSwitch.displayName = "LiquidGlassSwitch";
