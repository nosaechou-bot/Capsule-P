import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { InkMode } from "../../types/ipc";
import {
  FIRST_FRAME_PRE_STEP_SEC,
  MIN_CONTROL_LIFT_MS,
  SPRING_PRESETS,
  computeLeadingVelocityOffset,
  computeVelocityStretch,
  rubberBand,
  stepAnalyticalSpring,
  type SpringState,
} from "../../utils/appleSpring";
import { IS_TAURI_RUNTIME, prefersReducedMotionNow } from "../../utils/runtimeEnv";
import { LiquidGlass } from "../LiquidGlass";
import { useLiquidGlassContact, useLiquidGlassTheme } from "./liquidGlassContext";

/* ==========================================================================
   GlassBeadSlider (Analytical Spring Water Droplet)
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
  /** Number of subtle refraction reference ticks inside the track */
  tickCount?: number;
}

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
  const useSvgDropletRefract = !IS_TAURI_RUNTIME;
  const contact = useLiquidGlassContact();
  const ctxTheme = useLiquidGlassTheme();
  const isFlatTheme = ctxTheme === "spotify" || ctxTheme === "dynamic";
  const isFlatThemeRef = useRef<boolean>(isFlatTheme);
  isFlatThemeRef.current = isFlatTheme;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const trackBarRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbWrapRef = useRef<HTMLDivElement | null>(null);
  const beadLayerRef = useRef<HTMLDivElement | null>(null);
  const dropletLayerRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLSpanElement | null>(null);

  const trackRectRef = useRef<DOMRect | null>(null);
  const draggingRef = useRef(false);
  const pressStartTimeRef = useRef<number>(0);
  const minLiftTimerRef = useRef<number | null>(null);
  const dropletMountedRef = useRef(false);
  const dragStartValueRef = useRef<number>(0);
  const dragStartRatioRef = useRef<number>(0);
  const lastEmittedValueRef = useRef<number>(0);

  const [dropletMounted, setDropletMounted] = useState(false);
  const [hovered, setHovered] = useState(false);

  const isVertical = orientation === "vertical";
  const resolvedSize = size ?? (compact ? "compact" : "md");
  const safeMax = max > min ? max : min + 1;
  const finiteVal = Number.isFinite(value) ? value : min;
  const clamped = Math.max(min, Math.min(safeMax, finiteVal));
  const rawRatio = (clamped - min) / (safeMax - min);
  const isDarkInk = inkMode === "dark";

  const dims = (() => {
    if (isVertical) {
      return {
        restTrack: 5.5,
        dragTrack: 7,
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
        restTrack: 7,
        dragTrack: 8.5,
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
        restTrack: 4,
        dragTrack: 5.5,
        restW: 16,
        restH: 10,
        dragW: 30,
        dragH: 20,
        bezel: 9,
        refractScale: 48,
      };
    }
    return {
      restTrack: 4.5,
      dragTrack: 6.5,
      restW: 22,
      restH: 13,
      dragW: 38,
      dragH: 25,
      bezel: 11,
      refractScale: 50,
    };
  })();

  const dimsRef = useRef(dims);
  dimsRef.current = dims;
  const hoveredRef = useRef(hovered && !disabled);
  hoveredRef.current = hovered && !disabled;
  const isVerticalRef = useRef(isVertical);
  isVerticalRef.current = isVertical;
  const accentColorRef = useRef(accentColor);
  accentColorRef.current = accentColor;

  const ratioSpringRef = useRef<SpringState>({ x: rawRatio, v: 0 });
  const ratioTargetRef = useRef<number>(rawRatio);
  const liftSpringRef = useRef<SpringState>({ x: 0, v: 0 });
  const liftTargetRef = useRef<number>(0);
  const overdragPxRef = useRef<number>(0);
  const trackLenRef = useRef<number>(120);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);

  const measureTrackLen = useCallback(() => {
    const el = trackRef.current;
    if (!el) return trackLenRef.current;
    const len = isVerticalRef.current ? el.clientHeight : el.clientWidth;
    if (len > 4) trackLenRef.current = len;
    return trackLenRef.current;
  }, []);

  const renderSliderFrame = useCallback(() => {
    const d = dimsRef.current;
    const vert = isVerticalRef.current;
    const ratio = Math.max(0, Math.min(1, ratioSpringRef.current.x));
    const lift = Math.max(0, Math.min(1.25, liftSpringRef.current.x));
    const liftClamped = Math.max(0, Math.min(1, lift));
    const trackLen = measureTrackLen();
    const overdrag = overdragPxRef.current;
    const reduced = prefersReducedMotionNow();

    const restAxis = vert ? d.restH : d.restW;
    const dragAxis = vert ? d.dragH : d.dragW;
    const hoverBoost = hoveredRef.current && liftTargetRef.current < 0.5 ? 1.08 : 1;

    const velocityPxPerSec = ratioSpringRef.current.v * trackLen;
    const { scaleX: velS, scaleY: velInv } = reduced
      ? { scaleX: 1, scaleY: 1 }
      : computeVelocityStretch(velocityPxPerSec, 1);
    const stretchX = vert ? velInv : velS;
    const stretchY = vert ? velS : velInv;

    const beadBaseSX = hoverBoost + (d.dragW / d.restW - hoverBoost) * lift;
    const beadBaseSY = hoverBoost + (d.dragH / d.restH - hoverBoost) * lift;
    const beadSX = Math.max(0.25, beadBaseSX * stretchX);
    const beadSY = Math.max(0.25, beadBaseSY * stretchY);

    const restToDragX = (d.restW / d.dragW) * hoverBoost;
    const restToDragY = (d.restH / d.dragH) * hoverBoost;
    const dropBaseSX = restToDragX + (1 - restToDragX) * lift;
    const dropBaseSY = restToDragY + (1 - restToDragY) * lift;
    const dropSX = Math.max(0.2, dropBaseSX * stretchX);
    const dropSY = Math.max(0.2, dropBaseSY * stretchY);

    const effectiveSpan = restAxis + (dragAxis - restAxis) * liftClamped;
    const travel = Math.max(0, trackLen - effectiveSpan);
    const centerPx = effectiveSpan * 0.5 + ratio * travel + overdrag;

    const thumbEl = thumbWrapRef.current;
    if (thumbEl) {
      if (vert) {
        const yFromTop = trackLen - centerPx;
        thumbEl.style.transform = `translate3d(0, ${yFromTop.toFixed(2)}px, 0)`;
      } else {
        thumbEl.style.transform = `translate3d(${centerPx.toFixed(2)}px, 0, 0)`;
      }
    }

    const fillEl = fillRef.current;
    if (fillEl) {
      const pct = Math.max(0, Math.min(100, (centerPx / Math.max(1, trackLen)) * 100));
      if (vert) {
        fillEl.style.height = `${pct.toFixed(3)}%`;
      } else {
        fillEl.style.width = `${pct.toFixed(3)}%`;
      }
      fillEl.style.boxShadow =
        !isFlatThemeRef.current && liftClamped > 0.15
          ? `0 0 ${(12 * liftClamped).toFixed(1)}px ${accentColorRef.current}`
          : "none";
    }

    const barEl = trackBarRef.current;
    if (barEl) {
      const thickness = d.restTrack + (d.dragTrack - d.restTrack) * liftClamped;
      if (vert) {
        barEl.style.width = `${thickness.toFixed(2)}px`;
      } else {
        barEl.style.height = `${thickness.toFixed(2)}px`;
      }
    }

    const beadEl = beadLayerRef.current;
    if (beadEl) {
      if (isFlatThemeRef.current) {
        const flatScale = hoverBoost + 0.12 * liftClamped;
        beadEl.style.opacity = "1";
        beadEl.style.transform = `scale3d(${flatScale.toFixed(4)}, ${flatScale.toFixed(4)}, 1)`;
      } else {
        const beadOp = Math.max(0, Math.min(1, 1 - liftClamped * 1.35));
        beadEl.style.opacity = beadOp.toFixed(3);
        beadEl.style.transform = `scale3d(${beadSX.toFixed(4)}, ${beadSY.toFixed(4)}, 1)`;
      }
    }
    const dropletEl = dropletLayerRef.current;
    if (dropletEl) {
      const dropOp = isFlatThemeRef.current ? 0 : Math.max(0, Math.min(1, liftClamped * 1.15));
      dropletEl.style.opacity = dropOp.toFixed(3);
      dropletEl.style.transform = `scale3d(${dropSX.toFixed(4)}, ${dropSY.toFixed(4)}, 1)`;
    }

    const hlEl = highlightRef.current;
    if (hlEl) {
      const leadPx = reduced
        ? 0
        : computeLeadingVelocityOffset(velocityPxPerSec, 0.019, 6);
      hlEl.style.transform = vert
        ? `translate3d(0, ${(-leadPx).toFixed(2)}px, 0)`
        : `translate3d(${leadPx.toFixed(2)}px, 0, 0)`;
    }
  }, [measureTrackLen]);

  const tickSlider = useCallback(
    (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTsRef.current) / 1000));
      lastTsRef.current = now;

      const rRes = stepAnalyticalSpring(
        ratioSpringRef.current,
        ratioTargetRef.current,
        dt,
        SPRING_PRESETS.sliderCenter,
      );
      ratioSpringRef.current = { x: rRes.x, v: rRes.v };

      const liftPreset =
        liftTargetRef.current > 0.5 ? SPRING_PRESETS.liftUp : SPRING_PRESETS.liftDown;
      const lRes = stepAnalyticalSpring(
        liftSpringRef.current,
        liftTargetRef.current,
        dt,
        liftPreset,
      );
      liftSpringRef.current = { x: lRes.x, v: lRes.v };

      let overdragSettled = true;
      if (!draggingRef.current && Math.abs(overdragPxRef.current) > 0.05) {
        overdragPxRef.current *= Math.exp(-dt * 18);
        overdragSettled = Math.abs(overdragPxRef.current) <= 0.05;
        if (overdragSettled) overdragPxRef.current = 0;
      }

      renderSliderFrame();

      if (!draggingRef.current && liftTargetRef.current === 0 && lRes.settled && dropletMountedRef.current) {
        dropletMountedRef.current = false;
        setDropletMounted(false);
      }

      if (!rRes.settled || !lRes.settled || !overdragSettled) {
        rafRef.current = window.requestAnimationFrame(tickSlider);
      } else {
        rafRef.current = null;
      }
    },
    [renderSliderFrame],
  );

  const kickSliderLoop = useCallback(
    (preStepLift = false) => {
      if (prefersReducedMotionNow()) {
        ratioSpringRef.current = { x: ratioTargetRef.current, v: 0 };
        liftSpringRef.current = { x: liftTargetRef.current, v: 0 };
        overdragPxRef.current = 0;
        renderSliderFrame();
        if (!draggingRef.current && liftTargetRef.current === 0 && dropletMountedRef.current) {
          dropletMountedRef.current = false;
          setDropletMounted(false);
        }
        return;
      }
      if (preStepLift) {
        const liftPreset =
          liftTargetRef.current > 0.5 ? SPRING_PRESETS.liftUp : SPRING_PRESETS.liftDown;
        const lRes = stepAnalyticalSpring(
          liftSpringRef.current,
          liftTargetRef.current,
          FIRST_FRAME_PRE_STEP_SEC,
          liftPreset,
        );
        liftSpringRef.current = { x: lRes.x, v: lRes.v };
        const rRes = stepAnalyticalSpring(
          ratioSpringRef.current,
          ratioTargetRef.current,
          FIRST_FRAME_PRE_STEP_SEC,
          SPRING_PRESETS.sliderCenter,
        );
        ratioSpringRef.current = { x: rRes.x, v: rRes.v };
        renderSliderFrame();
      }
      if (rafRef.current === null) {
        lastTsRef.current = performance.now();
        rafRef.current = window.requestAnimationFrame(tickSlider);
      }
    },
    [renderSliderFrame, tickSlider],
  );

  useEffect(() => {
    ratioTargetRef.current = rawRatio;
    kickSliderLoop(false);
  }, [rawRatio, kickSliderLoop]);

  useLayoutEffect(() => {
    measureTrackLen();
    renderSliderFrame();
    if (typeof ResizeObserver === "undefined" || !trackRef.current) return;
    const ro = new ResizeObserver(() => {
      measureTrackLen();
      renderSliderFrame();
    });
    ro.observe(trackRef.current);
    return () => ro.disconnect();
  }, [hovered, disabled, resolvedSize, isVertical, measureTrackLen, renderSliderFrame]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (minLiftTimerRef.current !== null) window.clearTimeout(minLiftTimerRef.current);
    };
  }, []);

  const snapValue = useCallback(
    (raw: number) => {
      const stepped = step > 0 ? Math.round((raw - min) / step) * step + min : raw;
      return Math.max(min, Math.min(safeMax, Number(stepped.toFixed(6))));
    },
    [min, safeMax, step],
  );

  const computePointerTarget = useCallback(
    (clientX: number, clientY: number, cachedRect?: DOMRect | null) => {
      const rect = cachedRect ?? trackRef.current?.getBoundingClientRect();
      if (!rect) return { val: clamped, ratio: rawRatio, overdragPx: 0 };
      if (isVertical) {
        if (rect.height <= 0) return { val: clamped, ratio: rawRatio, overdragPx: 0 };
        const rawPx = rect.bottom - clientY;
        const clampedPx = Math.max(0, Math.min(rect.height, rawPx));
        const overPx = rawPx - clampedPx;
        const ratio = clampedPx / rect.height;
        return {
          val: snapValue(min + ratio * (safeMax - min)),
          ratio,
          overdragPx: rubberBand(overPx, 12),
        };
      }
      if (rect.width <= 0) return { val: clamped, ratio: rawRatio, overdragPx: 0 };
      const rawPx = clientX - rect.left;
      const clampedPx = Math.max(0, Math.min(rect.width, rawPx));
      const overPx = rawPx - clampedPx;
      const ratio = clampedPx / rect.width;
      return {
        val: snapValue(min + ratio * (safeMax - min)),
        ratio,
        overdragPx: rubberBand(overPx, 12),
      };
    },
    [clamped, isVertical, min, rawRatio, safeMax, snapValue],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (minLiftTimerRef.current !== null) {
      window.clearTimeout(minLiftTimerRef.current);
      minLiftTimerRef.current = null;
    }
    draggingRef.current = true;
    pressStartTimeRef.current = performance.now();
    dragStartValueRef.current = clamped;
    dragStartRatioRef.current = rawRatio;
    lastEmittedValueRef.current = clamped;
    trackRectRef.current = trackRef.current?.getBoundingClientRect() ?? null;

    const { val, ratio, overdragPx } = computePointerTarget(
      e.clientX,
      e.clientY,
      trackRectRef.current,
    );
    ratioTargetRef.current = ratio;
    liftTargetRef.current = 1;
    overdragPxRef.current = overdragPx;
    if (!isFlatThemeRef.current) {
      dropletMountedRef.current = true;
      setDropletMounted(true);
    }
    kickSliderLoop(true);

    contact?.pressAtClientPoint(e.clientX, e.clientY);
    lastEmittedValueRef.current = val;
    onChange(val);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return;
    e.stopPropagation();
    const { val, ratio, overdragPx } = computePointerTarget(
      e.clientX,
      e.clientY,
      trackRectRef.current,
    );
    ratioTargetRef.current = ratio;
    overdragPxRef.current = overdragPx;
    kickSliderLoop(false);
    lastEmittedValueRef.current = val;
    onChange(val);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    draggingRef.current = false;
    const rect = trackRectRef.current;
    trackRectRef.current = null;
    contact?.releaseContact();

    const { val, ratio } = computePointerTarget(e.clientX, e.clientY, rect);
    ratioTargetRef.current = ratio;
    lastEmittedValueRef.current = val;
    onChange(val);
    onCommit?.(val);

    const elapsed = performance.now() - pressStartTimeRef.current;
    const remaining = prefersReducedMotionNow() ? 0 : MIN_CONTROL_LIFT_MS - elapsed;
    const releaseLift = () => {
      liftTargetRef.current = 0;
      kickSliderLoop(false);
      minLiftTimerRef.current = null;
    };
    if (remaining > 8) {
      minLiftTimerRef.current = window.setTimeout(releaseLift, remaining);
    } else {
      releaseLift();
    }
  };

  const handlePointerCancel = () => {
    if (minLiftTimerRef.current !== null) {
      window.clearTimeout(minLiftTimerRef.current);
      minLiftTimerRef.current = null;
    }
    const wasDragging = draggingRef.current;
    draggingRef.current = false;
    trackRectRef.current = null;
    overdragPxRef.current = 0;
    liftTargetRef.current = 0;
    if (wasDragging) {
      ratioTargetRef.current = dragStartRatioRef.current;
      if (Math.abs(lastEmittedValueRef.current - dragStartValueRef.current) > 1e-6) {
        lastEmittedValueRef.current = dragStartValueRef.current;
        onChange(dragStartValueRef.current);
      }
    }
    kickSliderLoop(false);
    contact?.releaseContact();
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

  const trackBg = isFlatTheme
    ? "rgba(255, 255, 255, 0.16)"
    : isDarkInk
      ? "rgba(15, 23, 42, 0.18)"
      : "rgba(255, 255, 255, 0.20)";
  const tickBg = isDarkInk ? "rgba(15, 23, 42, 0.26)" : "rgba(255, 255, 255, 0.32)";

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
      <div
        ref={trackBarRef}
        className={`relative overflow-hidden rounded-full ${isVertical ? "h-full" : "w-full"}`}
        style={{
          ...(isVertical ? { width: `${dims.restTrack}px` } : { height: `${dims.restTrack}px` }),
          backgroundColor: trackBg,
          boxShadow: isFlatTheme
            ? "none"
            : isDarkInk
              ? "inset 0 1px 1.5px rgba(15, 23, 42, 0.16)"
              : "inset 0 1px 2px rgba(0, 0, 0, 0.40)",
        }}
      >
        <div
          ref={fillRef}
          className={
            isVertical
              ? "absolute bottom-0 left-0 right-0 rounded-full"
              : "h-full rounded-full"
          }
          style={{
            ...(isVertical
              ? { height: `${(rawRatio * 100).toFixed(2)}%` }
              : { width: `${(rawRatio * 100).toFixed(2)}%` }),
            background: accentColor,
          }}
        />

        {!isFlatTheme && tickCount > 0 && (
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

      <div
        ref={thumbWrapRef}
        aria-hidden="true"
        className="pointer-events-none absolute z-20 will-change-transform"
        style={{
          width: 0,
          height: 0,
          ...(isVertical ? { left: "50%", top: 0 } : { top: "50%", left: 0 }),
        }}
      >
        <div
          ref={dropletLayerRef}
          className="pointer-events-none absolute rounded-full will-change-transform"
          style={{
            width: `${dims.dragW}px`,
            height: `${dims.dragH}px`,
            left: `${-dims.dragW / 2}px`,
            top: `${-dims.dragH / 2}px`,
            transformOrigin: "center center",
            opacity: 0,
          }}
        >
          {dropletMounted &&
            (useSvgDropletRefract ? (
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
              >
                <span
                  ref={highlightRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-[18%] top-[10%] h-[26%] rounded-full"
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(255,255,255,0.62) 0%, rgba(255,255,255,0) 100%)",
                  }}
                />
              </LiquidGlass>
            ) : (
              <div
                className="pointer-events-none absolute inset-0 overflow-hidden rounded-full"
                style={{
                  background: isDarkInk
                    ? "radial-gradient(125% 95% at 32% 14%, rgba(255,255,255,0.42) 0%, rgba(255,255,255,0.08) 46%, rgba(15,23,42,0.04) 80%, rgba(255,255,255,0.24) 100%)"
                    : "radial-gradient(125% 95% at 32% 14%, rgba(255,255,255,0.34) 0%, rgba(255,255,255,0.05) 48%, rgba(255,255,255,0.02) 78%, rgba(255,255,255,0.22) 100%)",
                  boxShadow: isDarkInk
                    ? "inset 0 1.5px 1.2px rgba(255,255,255,0.98), inset 0 -2px 2.2px rgba(15,23,42,0.18), inset 0 -0.75px 0.75px rgba(255,255,255,0.72), inset 0 0 0 0.85px rgba(15,23,42,0.20), 0 4px 12px rgba(15,23,42,0.20)"
                    : "inset 0 1.5px 1.2px rgba(255,255,255,0.96), inset 0 -2px 2.4px rgba(255,255,255,0.46), inset 0 0 0 0.85px rgba(255,255,255,0.74), 0 5px 14px rgba(0,0,0,0.42)",
                }}
              >
                <span
                  ref={highlightRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-[16%] top-[10%] h-[28%] rounded-full"
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(255,255,255,0.68) 0%, rgba(255,255,255,0.0) 100%)",
                  }}
                />
              </div>
            ))}
        </div>

        <div
          ref={beadLayerRef}
          className="absolute z-10 rounded-full will-change-transform"
          style={{
            width: `${dims.restW}px`,
            height: `${dims.restH}px`,
            left: `${-dims.restW / 2}px`,
            top: `${-dims.restH / 2}px`,
            transformOrigin: "center center",
            opacity: 1,
            backgroundColor: isFlatTheme
              ? "#ffffff"
              : isDarkInk
                ? hovered && !disabled
                  ? "rgba(15, 23, 42, 0.88)"
                  : "#0f172a"
                : hovered && !disabled
                  ? "rgba(255, 255, 255, 0.90)"
                  : "#ffffff",
            boxShadow: isFlatTheme
              ? "0 1px 3px rgba(0, 0, 0, 0.35)"
              : isDarkInk
                ? hovered && !disabled
                  ? "0 2px 7px rgba(15,23,42,0.34), inset 0 1px 1px rgba(255,255,255,0.45), 0 0 0 1.5px rgba(255,255,255,0.92)"
                  : "0 1px 4px rgba(15,23,42,0.32), 0 0 0 1.5px rgba(255,255,255,0.85)"
                : hovered && !disabled
                  ? "0 2px 8px rgba(0,0,0,0.44), inset 0 1.25px 1.25px rgba(255,255,255,1), inset 0 -1px 1.5px rgba(148,163,184,0.35), 0 0 0 0.75px rgba(255,255,255,0.75)"
                  : "0 1.5px 5px rgba(0,0,0,0.42), inset 0 1px 1px rgba(255,255,255,0.96)",
          }}
        />
      </div>
    </div>
  );
});
GlassBeadSlider.displayName = "GlassBeadSlider";
