import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { useLiquidGlassContact } from "./liquidGlassContext";

/* ==========================================================================
   LiquidGlassSwitch (Analytical Spring Water Droplet Switch)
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
  const contact = useLiquidGlassContact();
  const trackRef = useRef<HTMLButtonElement | null>(null);
  const fillRef = useRef<HTMLSpanElement | null>(null);
  const onGlyphRef = useRef<HTMLSpanElement | null>(null);
  const offGlyphRef = useRef<HTMLSpanElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const dropletRef = useRef<HTMLSpanElement | null>(null);
  const highlightRef = useRef<HTMLSpanElement | null>(null);
  const beadRef = useRef<HTMLSpanElement | null>(null);

  const [dropletMounted, setDropletMounted] = useState(false);
  const dropletMountedRef = useRef<boolean>(false);

  const centerSpringRef = useRef<SpringState>({ x: checked ? 1 : 0, v: 0 });
  const centerTargetRef = useRef<number>(checked ? 1 : 0);
  const liftSpringRef = useRef<SpringState>({ x: 0, v: 0 });
  const liftTargetRef = useRef<number>(0);
  const overdragPxRef = useRef<number>(0);
  const draggingRef = useRef<boolean>(false);
  const pressStartAtRef = useRef<number>(0);
  const suppressClickRef = useRef<boolean>(false);
  const handledByPointerAtRef = useRef<number>(0);
  const minLiftTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);

  const dragOriginRef = useRef<{
    startX: number;
    startProgress: number;
    moved: boolean;
  } | null>(null);

  const renderSwitchFrame = useCallback(() => {
    const p = Math.max(0, Math.min(1, centerSpringRef.current.x));
    const lift = Math.max(0, Math.min(1.25, liftSpringRef.current.x));
    const liftClamped = Math.max(0, Math.min(1, lift));
    const overdrag = overdragPxRef.current;
    const reduced = prefersReducedMotionNow();

    const velPx = centerSpringRef.current.v * SW_TRAVEL;
    const { scaleX: velSX, scaleY: velSY } = reduced
      ? { scaleX: 1, scaleY: 1 }
      : computeVelocityStretch(velPx, 1);

    const beadSX = Math.max(0.25, (1 + (SW_DRAG_W / SW_REST_W - 1) * lift) * velSX);
    const beadSY = Math.max(0.25, (1 + (SW_DRAG_H / SW_REST_H - 1) * lift) * velSY);
    const dropSX = Math.max(
      0.25,
      (SW_REST_W / SW_DRAG_W + (1 - SW_REST_W / SW_DRAG_W) * lift) * velSX,
    );
    const dropSY = Math.max(
      0.25,
      (SW_REST_H / SW_DRAG_H + (1 - SW_REST_H / SW_DRAG_H) * lift) * velSY,
    );

    const centerX = SW_PAD + SW_REST_W * 0.5 + p * SW_TRAVEL + overdrag;

    if (thumbRef.current) {
      thumbRef.current.style.transform = `translate3d(${centerX.toFixed(2)}px, 0, 0)`;
    }
    if (fillRef.current) {
      fillRef.current.style.opacity = p.toFixed(3);
      fillRef.current.style.boxShadow =
        p > 0.05 ? `0 0 12px rgba(48, 209, 88, ${(p * 0.34).toFixed(2)})` : "none";
    }
    if (onGlyphRef.current) {
      onGlyphRef.current.style.opacity = Math.max(0.25, p).toFixed(3);
    }
    if (offGlyphRef.current) {
      offGlyphRef.current.style.opacity = Math.max(0.25, 1 - p).toFixed(3);
    }
    if (beadRef.current) {
      beadRef.current.style.opacity = Math.max(0, Math.min(1, 1 - liftClamped * 1.35)).toFixed(3);
      beadRef.current.style.transform = `scale3d(${beadSX.toFixed(4)}, ${beadSY.toFixed(4)}, 1)`;
    }
    if (dropletRef.current) {
      dropletRef.current.style.opacity = Math.max(0, Math.min(1, liftClamped * 1.15)).toFixed(3);
      dropletRef.current.style.transform = `scale3d(${dropSX.toFixed(4)}, ${dropSY.toFixed(4)}, 1)`;
    }
    if (highlightRef.current) {
      const leadPx = reduced
        ? 0
        : computeLeadingVelocityOffset(velPx, 0.019, 6);
      highlightRef.current.style.transform = `translate3d(${leadPx.toFixed(2)}px, 0, 0)`;
    }
  }, []);

  const tickSwitch = useCallback(
    (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTsRef.current) / 1000));
      lastTsRef.current = now;

      const cRes = stepAnalyticalSpring(
        centerSpringRef.current,
        centerTargetRef.current,
        dt,
        SPRING_PRESETS.switchCenter,
      );
      centerSpringRef.current = { x: cRes.x, v: cRes.v };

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

      renderSwitchFrame();

      if (!draggingRef.current && liftTargetRef.current === 0 && lRes.settled && dropletMountedRef.current) {
        dropletMountedRef.current = false;
        setDropletMounted(false);
      }

      if (!cRes.settled || !lRes.settled || !overdragSettled) {
        rafRef.current = window.requestAnimationFrame(tickSwitch);
      } else {
        rafRef.current = null;
      }
    },
    [renderSwitchFrame],
  );

  const kickSwitchLoop = useCallback(
    (preStep = false) => {
      if (prefersReducedMotionNow()) {
        centerSpringRef.current = { x: centerTargetRef.current, v: 0 };
        liftSpringRef.current = { x: liftTargetRef.current, v: 0 };
        overdragPxRef.current = 0;
        renderSwitchFrame();
        if (!draggingRef.current && liftTargetRef.current === 0 && dropletMountedRef.current) {
          dropletMountedRef.current = false;
          setDropletMounted(false);
        }
        return;
      }
      if (preStep) {
        const liftPreset =
          liftTargetRef.current > 0.5 ? SPRING_PRESETS.liftUp : SPRING_PRESETS.liftDown;
        const lRes = stepAnalyticalSpring(
          liftSpringRef.current,
          liftTargetRef.current,
          FIRST_FRAME_PRE_STEP_SEC,
          liftPreset,
        );
        liftSpringRef.current = { x: lRes.x, v: lRes.v };
        const cRes = stepAnalyticalSpring(
          centerSpringRef.current,
          centerTargetRef.current,
          FIRST_FRAME_PRE_STEP_SEC,
          SPRING_PRESETS.switchCenter,
        );
        centerSpringRef.current = { x: cRes.x, v: cRes.v };
        renderSwitchFrame();
      }
      if (rafRef.current === null) {
        lastTsRef.current = performance.now();
        rafRef.current = window.requestAnimationFrame(tickSwitch);
      }
    },
    [renderSwitchFrame, tickSwitch],
  );

  useLayoutEffect(() => {
    renderSwitchFrame();
  }, [renderSwitchFrame]);

  useEffect(() => {
    if (!draggingRef.current) {
      centerTargetRef.current = checked ? 1 : 0;
      kickSwitchLoop(false);
    }
  }, [checked, kickSwitchLoop]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (minLiftTimerRef.current !== null) window.clearTimeout(minLiftTimerRef.current);
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);

    if (minLiftTimerRef.current !== null) {
      window.clearTimeout(minLiftTimerRef.current);
      minLiftTimerRef.current = null;
    }

    const startProgress = checked ? 1 : 0;
    draggingRef.current = true;
    pressStartAtRef.current = performance.now();
    dragOriginRef.current = {
      startX: e.clientX,
      startProgress,
      moved: false,
    };

    liftTargetRef.current = 1;
    dropletMountedRef.current = true;
    setDropletMounted(true);
    kickSwitchLoop(true);
    contact?.pressAtClientPoint(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragOriginRef.current || disabled) return;
    const origin = dragOriginRef.current;
    const dx = e.clientX - origin.startX;
    if (Math.abs(dx) > 3.5) {
      origin.moved = true;
    }
    const rawProgress = origin.startProgress + dx / SW_TRAVEL;
    const clampedP = Math.max(0, Math.min(1, rawProgress));
    const overPx = (rawProgress - clampedP) * SW_TRAVEL;
    centerTargetRef.current = clampedP;
    overdragPxRef.current = rubberBand(overPx, 10);
    kickSwitchLoop(false);
  };

  const finishInteraction = (commit: boolean) => {
    const origin = dragOriginRef.current;
    draggingRef.current = false;
    dragOriginRef.current = null;
    contact?.releaseContact();

    if (!commit || !origin || disabled) {
      if (minLiftTimerRef.current !== null) {
        window.clearTimeout(minLiftTimerRef.current);
        minLiftTimerRef.current = null;
      }
      overdragPxRef.current = 0;
      centerTargetRef.current = checked ? 1 : 0;
      liftTargetRef.current = 0;
      kickSwitchLoop(false);
      return;
    }

    suppressClickRef.current = true;
    handledByPointerAtRef.current = performance.now();

    const nextChecked = origin.moved ? centerTargetRef.current >= 0.5 : !checked;
    centerTargetRef.current = nextChecked ? 1 : 0;
    kickSwitchLoop(false);

    const elapsed = performance.now() - pressStartAtRef.current;
    const remaining = prefersReducedMotionNow() ? 0 : MIN_CONTROL_LIFT_MS - elapsed;
    const doDrop = () => {
      liftTargetRef.current = 0;
      kickSwitchLoop(false);
      minLiftTimerRef.current = null;
    };
    if (remaining > 8) {
      minLiftTimerRef.current = window.setTimeout(doDrop, remaining);
    } else {
      doDrop();
    }

    if (nextChecked !== checked) {
      onChange(nextChecked);
    }
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      if (performance.now() - handledByPointerAtRef.current < 400) {
        e.preventDefault();
        return;
      }
    }
    const nextChecked = !checked;
    centerTargetRef.current = nextChecked ? 1 : 0;
    if (!prefersReducedMotionNow()) {
      if (minLiftTimerRef.current !== null) {
        window.clearTimeout(minLiftTimerRef.current);
        minLiftTimerRef.current = null;
      }
      pressStartAtRef.current = performance.now();
      liftTargetRef.current = 1;
      dropletMountedRef.current = true;
      setDropletMounted(true);
      kickSwitchLoop(true);
      minLiftTimerRef.current = window.setTimeout(() => {
        liftTargetRef.current = 0;
        kickSwitchLoop(false);
        minLiftTimerRef.current = null;
      }, MIN_CONTROL_LIFT_MS);
    } else {
      kickSwitchLoop(false);
    }
    onChange(nextChecked);
  };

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
      className={`relative inline-flex shrink-0 items-center rounded-full touch-none select-none overflow-visible focus:outline-none focus-visible:ring-2 focus-visible:ring-[#30d158]/70 ${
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
      <span
        ref={fillRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          backgroundColor: "var(--lg-switch-active, #30d158)",
          opacity: checked ? 1 : 0,
        }}
      />

      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-between px-2.5 text-[10px] font-bold"
      >
        <span ref={onGlyphRef} style={{ color: "rgba(255, 255, 255, 0.78)", opacity: checked ? 1 : 0.25 }}>
          │
        </span>
        <span ref={offGlyphRef} style={{ color: "rgba(255, 255, 255, 0.52)", opacity: checked ? 0.25 : 1 }}>
          ○
        </span>
      </span>

      <span
        ref={thumbRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-1/2 z-20 will-change-transform"
        style={{
          width: 0,
          height: 0,
        }}
      >
        <span
          ref={dropletRef}
          className="pointer-events-none absolute rounded-full will-change-transform"
          style={{
            width: `${SW_DRAG_W}px`,
            height: `${SW_DRAG_H}px`,
            left: `${-SW_DRAG_W / 2}px`,
            top: `${-SW_DRAG_H / 2}px`,
            transformOrigin: "center center",
            opacity: 0,
          }}
        >
          {dropletMounted &&
            (!IS_TAURI_RUNTIME ? (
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
              >
                <span
                  ref={highlightRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-[18%] top-[10%] h-[28%] rounded-full"
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(255,255,255,0.68) 0%, rgba(255,255,255,0) 100%)",
                  }}
                />
              </LiquidGlass>
            ) : (
              <span
                className="pointer-events-none relative block h-full w-full overflow-hidden rounded-full"
                style={{
                  background:
                    "radial-gradient(125% 95% at 32% 14%, rgba(255,255,255,0.34) 0%, rgba(255,255,255,0.06) 48%, rgba(255,255,255,0.02) 78%, rgba(255,255,255,0.22) 100%)",
                  boxShadow:
                    "inset 0 1.5px 1.2px rgba(255,255,255,0.96), inset 0 -2px 2.4px rgba(255,255,255,0.44), inset 0 0 0 0.85px rgba(255,255,255,0.74), 0 5px 14px rgba(0,0,0,0.42)",
                }}
              >
                <span
                  ref={highlightRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-[18%] top-[10%] h-[28%] rounded-full"
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(255,255,255,0.68) 0%, rgba(255,255,255,0) 100%)",
                  }}
                />
              </span>
            ))}
        </span>

        <span
          ref={beadRef}
          className="pointer-events-none absolute block rounded-full will-change-transform"
          style={{
            width: `${SW_REST_W}px`,
            height: `${SW_REST_H}px`,
            left: `${-SW_REST_W / 2}px`,
            top: `${-SW_REST_H / 2}px`,
            transformOrigin: "center center",
            opacity: 1,
            backgroundColor: "#ffffff",
            boxShadow:
              "0 2px 6px rgba(0,0,0,0.38), inset 0 1px 1px rgba(255,255,255,0.96)",
          }}
        />
      </span>
    </button>
  );
});
LiquidGlassSwitch.displayName = "LiquidGlassSwitch";
