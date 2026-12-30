import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ThemeMode } from "../../types/ipc";
import {
  FIRST_FRAME_PRE_STEP_SEC,
  MIN_CONTROL_LIFT_MS,
  SPRING_PRESETS,
  computeVelocityStretch,
  rubberBand,
  stepAnalyticalSpring,
  type SpringState,
} from "../../utils/appleSpring";
import { prefersReducedMotionNow } from "../../utils/runtimeEnv";
import { useLiquidGlassContact, useLiquidGlassTheme } from "./liquidGlassContext";

/* ==========================================================================
   LiquidGlassSegmentedControl (Draggable Analytical Spring Lens)
   ========================================================================== */

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
}

export interface LiquidGlassSegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
  itemClassName?: string;
  compact?: boolean;
  isLiquidGlassTheme?: boolean;
  theme?: ThemeMode;
}

export function LiquidGlassSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className = "",
  itemClassName = "",
  compact = false,
  isLiquidGlassTheme = false,
  theme,
}: LiquidGlassSegmentedControlProps<T>) {
  const contact = useLiquidGlassContact();
  const ctxTheme = useLiquidGlassTheme();
  const resolvedTheme = theme ?? ctxTheme;
  const isFlatTheme = resolvedTheme === "spotify" || resolvedTheme === "dynamic";
  const isFlatThemeRef = useRef<boolean>(isFlatTheme);
  isFlatThemeRef.current = isFlatTheme;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lensRef = useRef<HTMLSpanElement | null>(null);

  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const activeIdxRef = useRef(activeIdx);
  activeIdxRef.current = activeIdx;

  const [pressedUnselectedIdx, setPressedUnselectedIdx] = useState<number | null>(null);
  const [hoverScrubIdx, setHoverScrubIdx] = useState<number | null>(null);
  const hoverScrubIdxRef = useRef<number | null>(null);
  hoverScrubIdxRef.current = hoverScrubIdx;

  const posSpringRef = useRef<SpringState>({ x: 0, v: 0 });
  const widthSpringRef = useRef<SpringState>({ x: 48, v: 0 });
  const liftSpringRef = useRef<SpringState>({ x: 0, v: 0 });
  const targetPosRef = useRef<number>(0);
  const targetWidthRef = useRef<number>(48);
  const targetLiftRef = useRef<number>(0);
  const baseWidthRef = useRef<number>(48);
  const overdragRef = useRef<number>(0);
  const isScrubbingRef = useRef<boolean>(false);
  const initializedRef = useRef<boolean>(false);
  const minLiftTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef<boolean>(false);
  const handledByPointerAtRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);

  const interactionRef = useRef<{
    mode: "idle" | "unselected" | "scrub";
    startActiveIdx: number;
    downIdx: number;
    pointerId: number;
    pressStartAt: number;
  }>({
    mode: "idle",
    startActiveIdx: activeIdx,
    downIdx: -1,
    pointerId: -1,
    pressStartAt: 0,
  });

  const measureSlot = useCallback((idx: number): { left: number; width: number } | null => {
    const btn = itemRefs.current[idx];
    if (!btn) return null;
    return { left: btn.offsetLeft, width: btn.offsetWidth };
  }, []);

  /**
   * GPU-only transform renderer: `el.style.width` is written ONLY when `commitBaseWidth === true`
   * (initial mount, ResizeObserver, reduced-motion snap, or the single final rest frame when
   * springs settle with `targetLift === 0`), so `border-radius: 9999px` end-caps remain circular
   * at rest while rAF frames mutate ONLY `transform` and `filter`.
   */
  const renderLens = useCallback((commitBaseWidth = false) => {
    const el = lensRef.current;
    if (!el) return;
    const x = posSpringRef.current.x + overdragRef.current;
    const w = Math.max(16, widthSpringRef.current.x);
    const lift = Math.max(0, Math.min(1.2, liftSpringRef.current.x));

    if (commitBaseWidth) {
      baseWidthRef.current = w;
      el.style.width = `${w.toFixed(2)}px`;
    }

    const baseW = Math.max(16, baseWidthRef.current);
    const zoom = 1 + lift * 0.085;
    const { scaleX: velSX, scaleY: velSY } = prefersReducedMotionNow()
      ? { scaleX: 1, scaleY: 1 }
      : computeVelocityStretch(posSpringRef.current.v, zoom);

    const widthScale = commitBaseWidth ? 1 : w / baseW;
    const sx = commitBaseWidth && lift <= 0.001 ? 1 : Math.max(0.25, widthScale * velSX);
    const sy = commitBaseWidth && lift <= 0.001 ? 1 : Math.max(0.25, velSY);
    const tx = commitBaseWidth ? x : x + (w - baseW) * 0.5;

    el.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale3d(${sx.toFixed(4)}, ${sy.toFixed(4)}, 1)`;
    el.style.filter =
      !isFlatThemeRef.current && lift > 0.02
        ? `brightness(${(1 + lift * 0.12).toFixed(3)})`
        : "";
  }, []);

  const tickLens = useCallback(
    (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTsRef.current) / 1000));
      lastTsRef.current = now;

      const movePreset = isScrubbingRef.current
        ? SPRING_PRESETS.segmentHeld
        : SPRING_PRESETS.segmentRelease;
      const pRes = stepAnalyticalSpring(posSpringRef.current, targetPosRef.current, dt, movePreset);
      posSpringRef.current = { x: pRes.x, v: pRes.v };

      const wRes = stepAnalyticalSpring(
        widthSpringRef.current,
        targetWidthRef.current,
        dt,
        movePreset,
      );
      widthSpringRef.current = { x: wRes.x, v: wRes.v };

      const liftPreset =
        targetLiftRef.current > 0.5 ? SPRING_PRESETS.liftUp : SPRING_PRESETS.liftDown;
      const lRes = stepAnalyticalSpring(
        liftSpringRef.current,
        targetLiftRef.current,
        dt,
        liftPreset,
      );
      liftSpringRef.current = { x: lRes.x, v: lRes.v };

      let overSettled = true;
      if (!isScrubbingRef.current && Math.abs(overdragRef.current) > 0.05) {
        overdragRef.current *= Math.exp(-dt * 18);
        overSettled = Math.abs(overdragRef.current) <= 0.05;
        if (overSettled) overdragRef.current = 0;
      }

      const allSettled = pRes.settled && wRes.settled && lRes.settled && overSettled;
      const settledAtRest = allSettled && !isScrubbingRef.current && targetLiftRef.current === 0;
      renderLens(settledAtRest);

      if (!allSettled) {
        rafRef.current = window.requestAnimationFrame(tickLens);
      } else {
        rafRef.current = null;
      }
    },
    [renderLens],
  );

  const kickLens = useCallback(
    (preStep = false) => {
      if (prefersReducedMotionNow()) {
        posSpringRef.current = { x: targetPosRef.current, v: 0 };
        widthSpringRef.current = { x: targetWidthRef.current, v: 0 };
        liftSpringRef.current = { x: targetLiftRef.current, v: 0 };
        overdragRef.current = 0;
        renderLens(true);
        return;
      }
      if (preStep) {
        const lRes = stepAnalyticalSpring(
          liftSpringRef.current,
          targetLiftRef.current,
          FIRST_FRAME_PRE_STEP_SEC,
          SPRING_PRESETS.liftUp,
        );
        liftSpringRef.current = { x: lRes.x, v: lRes.v };
        renderLens(false);
      }
      if (rafRef.current === null) {
        lastTsRef.current = performance.now();
        rafRef.current = window.requestAnimationFrame(tickLens);
      }
    },
    [renderLens, tickLens],
  );

  const pulseLiftAndGlide = useCallback(
    (idx: number) => {
      const slot = measureSlot(idx);
      if (slot) {
        targetPosRef.current = slot.left;
        targetWidthRef.current = slot.width;
      }
      if (minLiftTimerRef.current !== null) {
        window.clearTimeout(minLiftTimerRef.current);
        minLiftTimerRef.current = null;
      }
      if (prefersReducedMotionNow()) {
        targetLiftRef.current = 0;
        kickLens(false);
        return;
      }
      targetLiftRef.current = 1;
      kickLens(true);
      minLiftTimerRef.current = window.setTimeout(() => {
        targetLiftRef.current = 0;
        kickLens(false);
        minLiftTimerRef.current = null;
      }, MIN_CONTROL_LIFT_MS);
    },
    [kickLens, measureSlot],
  );

  useLayoutEffect(() => {
    const slot = measureSlot(activeIdx);
    if (!slot) return;
    targetPosRef.current = slot.left;
    targetWidthRef.current = slot.width;
    if (!initializedRef.current) {
      initializedRef.current = true;
      posSpringRef.current = { x: slot.left, v: 0 };
      widthSpringRef.current = { x: slot.width, v: 0 };
      renderLens(true);
    } else if (!isScrubbingRef.current) {
      kickLens(false);
    }
  }, [activeIdx, options.length, measureSlot, renderLens, kickLens]);

  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined" || !trackRef.current) return;
    const ro = new ResizeObserver(() => {
      const slot = measureSlot(activeIdxRef.current);
      if (!slot) return;
      targetPosRef.current = slot.left;
      targetWidthRef.current = slot.width;
      if (!isScrubbingRef.current) {
        posSpringRef.current = { x: slot.left, v: 0 };
        widthSpringRef.current = { x: slot.width, v: 0 };
        renderLens(true);
      }
    });
    ro.observe(trackRef.current);
    return () => ro.disconnect();
  }, [measureSlot, renderLens]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (minLiftTimerRef.current !== null) window.clearTimeout(minLiftTimerRef.current);
    };
  }, []);

  const pickIndexFromClientX = useCallback(
    (clientX: number): { idx: number; overdrag: number } => {
      const track = trackRef.current;
      if (!track || options.length === 0) return { idx: activeIdxRef.current, overdrag: 0 };
      const rect = track.getBoundingClientRect();
      const relX = clientX - rect.left;
      let overdrag = 0;
      if (relX < 0) overdrag = rubberBand(relX, 12);
      else if (relX > rect.width) overdrag = rubberBand(relX - rect.width, 12);

      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < options.length; i += 1) {
        const btn = itemRefs.current[i];
        if (!btn) continue;
        const center = btn.offsetLeft + btn.offsetWidth * 0.5;
        const dist = Math.abs(relX - center);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return { idx: bestIdx, overdrag };
    },
    [options.length],
  );

  const isPointInsideSegment = useCallback((idx: number, clientX: number, clientY: number): boolean => {
    const track = trackRef.current;
    const btn = itemRefs.current[idx];
    if (!track || !btn) return false;
    const trackRect = track.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    if (clientY < trackRect.top - 10 || clientY > trackRect.bottom + 10) return false;
    return clientX >= btnRect.left && clientX <= btnRect.right;
  }, []);

  const cancelInteraction = useCallback(() => {
    if (minLiftTimerRef.current !== null) {
      window.clearTimeout(minLiftTimerRef.current);
      minLiftTimerRef.current = null;
    }
    const { mode, startActiveIdx } = interactionRef.current;
    interactionRef.current.mode = "idle";
    isScrubbingRef.current = false;
    setPressedUnselectedIdx(null);
    setHoverScrubIdx(null);
    overdragRef.current = 0;
    targetLiftRef.current = 0;
    if (mode === "scrub") {
      const slot = measureSlot(startActiveIdx);
      if (slot) {
        targetPosRef.current = slot.left;
        targetWidthRef.current = slot.width;
      }
      kickLens(false);
    }
    contact?.releaseContact();
  }, [contact, kickLens, measureSlot]);

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (options.length === 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);

    if (minLiftTimerRef.current !== null) {
      window.clearTimeout(minLiftTimerRef.current);
      minLiftTimerRef.current = null;
    }

    const { idx: downIdx } = pickIndexFromClientX(e.clientX);
    const startActive = activeIdxRef.current;
    const now = performance.now();

    if (downIdx !== startActive) {
      interactionRef.current = {
        mode: "unselected",
        startActiveIdx: startActive,
        downIdx,
        pointerId: e.pointerId,
        pressStartAt: now,
      };
      setPressedUnselectedIdx(downIdx);
      contact?.pressAtClientPoint(e.clientX, e.clientY);
      return;
    }

    interactionRef.current = {
      mode: "scrub",
      startActiveIdx: startActive,
      downIdx,
      pointerId: e.pointerId,
      pressStartAt: now,
    };
    isScrubbingRef.current = true;
    overdragRef.current = 0;
    setHoverScrubIdx(startActive);
    targetLiftRef.current = 1;
    kickLens(true);
    contact?.pressAtClientPoint(e.clientX, e.clientY);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const inter = interactionRef.current;
    if (inter.mode === "idle") return;
    e.stopPropagation();

    if (inter.mode === "unselected") {
      const stillInside = isPointInsideSegment(inter.downIdx, e.clientX, e.clientY);
      setPressedUnselectedIdx(stillInside ? inter.downIdx : null);
      return;
    }

    const track = trackRef.current;
    if (track) {
      const rect = track.getBoundingClientRect();
      const vertOutside =
        e.clientY < rect.top ? rect.top - e.clientY : e.clientY > rect.bottom ? e.clientY - rect.bottom : 0;
      if (vertOutside > 36) {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        cancelInteraction();
        return;
      }
    }

    const { idx, overdrag } = pickIndexFromClientX(e.clientX);
    overdragRef.current = overdrag;
    setHoverScrubIdx(idx);
    const slot = measureSlot(idx);
    if (slot) {
      targetPosRef.current = slot.left;
      targetWidthRef.current = slot.width;
    }
    kickLens(false);
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const inter = interactionRef.current;
    if (inter.mode === "idle") return;
    e.stopPropagation();

    suppressClickRef.current = true;
    handledByPointerAtRef.current = performance.now();
    contact?.releaseContact();

    if (inter.mode === "unselected") {
      const { downIdx } = inter;
      interactionRef.current.mode = "idle";
      setPressedUnselectedIdx(null);

      if (isPointInsideSegment(downIdx, e.clientX, e.clientY) && options[downIdx]) {
        pulseLiftAndGlide(downIdx);
        if (options[downIdx].id !== value) {
          onChange(options[downIdx].id);
        }
      }
      return;
    }

    const finalIdx = hoverScrubIdxRef.current ?? inter.startActiveIdx;
    const pressStartAt = inter.pressStartAt;
    interactionRef.current.mode = "idle";
    isScrubbingRef.current = false;
    setHoverScrubIdx(null);

    const slot = measureSlot(finalIdx);
    if (slot) {
      targetPosRef.current = slot.left;
      targetWidthRef.current = slot.width;
    }
    if (options[finalIdx] && options[finalIdx].id !== value) {
      onChange(options[finalIdx].id);
    }

    const elapsed = performance.now() - pressStartAt;
    const remaining = prefersReducedMotionNow() ? 0 : MIN_CONTROL_LIFT_MS - elapsed;
    const dropLift = () => {
      targetLiftRef.current = 0;
      kickLens(false);
      minLiftTimerRef.current = null;
    };
    if (remaining > 8) {
      minLiftTimerRef.current = window.setTimeout(dropLift, remaining);
    } else {
      dropLift();
    }
  };

  const handleTrackPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (interactionRef.current.mode === "idle") return;
    e.stopPropagation();
    suppressClickRef.current = true;
    handledByPointerAtRef.current = performance.now();
    cancelInteraction();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (options.length === 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = (activeIdxRef.current + 1) % options.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = (activeIdxRef.current - 1 + options.length) % options.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = options.length - 1;
    }
    if (nextIdx !== null && options[nextIdx]) {
      e.preventDefault();
      e.stopPropagation();
      itemRefs.current[nextIdx]?.focus();
      if (options[nextIdx].id !== value) {
        pulseLiftAndGlide(nextIdx);
        onChange(options[nextIdx].id);
      }
    }
  };

  const visualActiveIdx = hoverScrubIdx ?? activeIdx;

  return (
    <div
      ref={trackRef}
      role="tablist"
      onPointerDown={handleTrackPointerDown}
      onPointerMove={handleTrackPointerMove}
      onPointerUp={handleTrackPointerUp}
      onPointerCancel={handleTrackPointerCancel}
      onKeyDown={handleKeyDown}
      className={`${
        isFlatTheme ? "bg-white/[0.06]" : "lg-groove"
      } relative flex touch-none select-none items-center gap-0.5 rounded-full p-[3px] ${className}`}
      style={
        isFlatTheme
          ? { boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.06)" }
          : undefined
      }
    >
      <span
        ref={lensRef}
        aria-hidden="true"
        className={`${
          isFlatTheme ? "" : "lg-sliding-pill"
        } pointer-events-none absolute bottom-[3px] left-0 top-[3px] z-0 rounded-full will-change-transform`}
        style={
          isFlatTheme
            ? {
                transformOrigin: "center center",
                backgroundColor:
                  resolvedTheme === "spotify" ? "#282828" : "rgba(255, 255, 255, 0.16)",
                boxShadow: "none",
              }
            : { transformOrigin: "center center" }
        }
      />

      {options.map(({ id, label, icon: Icon }, idx) => {
        const isActive = visualActiveIdx === idx;
        const isSelected = value === id;
        const dimmed = pressedUnselectedIdx === idx;
        return (
          <button
            key={id}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            onClick={(e) => {
              e.stopPropagation();
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                if (performance.now() - handledByPointerAtRef.current < 400) {
                  return;
                }
              }
              if (value !== id) {
                pulseLiftAndGlide(idx);
                onChange(id);
              }
            }}
            style={{
              opacity: dimmed ? 0.58 : 1,
              transition: dimmed
                ? "opacity 60ms cubic-bezier(0.4, 0, 0.2, 1), color 120ms ease"
                : "opacity 140ms ease-out, color 120ms ease",
            }}
            className={`relative z-10 flex cursor-pointer items-center gap-1 rounded-full font-medium outline-none focus-visible:ring-1 focus-visible:ring-sky-400/70 ${
              compact ? "h-[22px] px-2.5 text-[10.5px]" : "h-[26px] px-3 text-[11px]"
            } ${isLiquidGlassTheme ? "lg-track-11" : ""} ${
              isActive ? "lg-text-primary" : "lg-text-secondary hover:opacity-100"
            } ${itemClassName}`}
          >
            {Icon && <Icon className="h-2.5 w-2.5 shrink-0" />}
            <span className="whitespace-nowrap">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
