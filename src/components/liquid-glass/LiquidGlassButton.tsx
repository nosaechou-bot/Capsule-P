import React, { useCallback, useEffect, useRef } from "react";
import type { InkMode, ThemeMode } from "../../types/ipc";
import {
  FIRST_FRAME_PRE_STEP_SEC,
  SPRING_PRESETS,
  computeButtonPressScale,
  stepAnalyticalSpring,
  type SpringState,
} from "../../utils/appleSpring";
import { IS_TAURI_RUNTIME, prefersReducedMotionNow } from "../../utils/runtimeEnv";
import { useLiquidGlassFilter } from "../LiquidGlass";
import { useLiquidGlassContact, useLiquidGlassTheme } from "./liquidGlassContext";

/* ==========================================================================
   LiquidGlassButton (Analytical Spring Press-Lift)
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
  /** Optional explicit theme override (defaults to parent LiquidGlassSurface theme) */
  theme?: ThemeMode;
}

export const LiquidGlassButton = React.memo(
  React.forwardRef<HTMLButtonElement, LiquidGlassButtonProps>(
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
        theme,
        className = "",
        style,
        children,
        type = "button",
        onPointerDown,
        onPointerUp,
        onPointerCancel,
        onPointerLeave,
        ...rest
      },
      forwardedRef,
    ) => {
      const innerRef = useRef<HTMLButtonElement | null>(null);
      const faceRef = useRef<HTMLSpanElement | null>(null);
      const contact = useLiquidGlassContact();
      const ctxTheme = useLiquidGlassTheme();
      const resolvedTheme = theme ?? ctxTheme;
      const isFlatTheme = resolvedTheme === "spotify" || resolvedTheme === "dynamic";
      const isFlatThemeRef = useRef<boolean>(isFlatTheme);
      isFlatThemeRef.current = isFlatTheme;

      const pressSpringRef = useRef<SpringState>({ x: 0, v: 0 });
      const pressTargetRef = useRef<number>(0);
      const pressStartAtRef = useRef<number>(0);
      const pressScaleMaxRef = useRef<{ lift: number }>({ lift: 0.08 });
      const releaseTimerRef = useRef<number | null>(null);
      const rafRef = useRef<number | null>(null);
      const lastTsRef = useRef<number>(0);
      const isDarkInk = inkMode === "dark";
      const isDarkInkRef = useRef<boolean>(isDarkInk);
      isDarkInkRef.current = isDarkInk;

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

      const applyButtonFrame = useCallback((p: number) => {
        const face = faceRef.current;
        if (!face) return;
        if (p <= 0.001) {
          face.style.transform = "";
          face.style.filter = "";
          return;
        }
        const lift = pressScaleMaxRef.current.lift * p;
        const sx = 1 + lift;
        const sy = 1 + 0.85 * lift;
        face.style.transform = `scale3d(${sx.toFixed(4)}, ${sy.toFixed(4)}, 1)`;
        if (isFlatThemeRef.current) {
          face.style.filter = "";
        } else {
          const bright = isDarkInkRef.current ? 1 + 0.055 * p : 1 + 0.2 * p;
          face.style.filter = `brightness(${bright.toFixed(3)})`;
        }
      }, []);

      const tickButtonSpring = useCallback(
        (now: number) => {
          const dt = Math.min(0.05, Math.max(0.001, (now - lastTsRef.current) / 1000));
          lastTsRef.current = now;
          const target = pressTargetRef.current;
          const preset = target > 0.5 ? SPRING_PRESETS.buttonPress : SPRING_PRESETS.buttonRelease;
          const res = stepAnalyticalSpring(pressSpringRef.current, target, dt, preset);
          pressSpringRef.current = { x: res.x, v: res.v };
          applyButtonFrame(Math.max(0, res.x));
          if (!res.settled) {
            rafRef.current = window.requestAnimationFrame(tickButtonSpring);
          } else {
            rafRef.current = null;
            if (pressTargetRef.current === 0) {
              innerRef.current?.removeAttribute("data-spring-active");
            }
          }
        },
        [applyButtonFrame],
      );

      const ensureButtonLoop = useCallback(
        (preStep: boolean) => {
          if (prefersReducedMotionNow()) {
            pressSpringRef.current = { x: pressTargetRef.current, v: 0 };
            applyButtonFrame(pressTargetRef.current > 0.5 ? 0.25 : 0);
            if (pressTargetRef.current === 0) {
              innerRef.current?.removeAttribute("data-spring-active");
            }
            return;
          }
          innerRef.current?.setAttribute("data-spring-active", "true");
          if (preStep) {
            const target = pressTargetRef.current;
            const preset = target > 0.5 ? SPRING_PRESETS.buttonPress : SPRING_PRESETS.buttonRelease;
            const res = stepAnalyticalSpring(
              pressSpringRef.current,
              target,
              FIRST_FRAME_PRE_STEP_SEC,
              preset,
            );
            pressSpringRef.current = { x: res.x, v: res.v };
            applyButtonFrame(Math.max(0, res.x));
          }
          if (rafRef.current === null) {
            lastTsRef.current = performance.now();
            rafRef.current = window.requestAnimationFrame(tickButtonSpring);
          }
        },
        [applyButtonFrame, tickButtonSpring],
      );

      useEffect(() => {
        return () => {
          if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
          if (releaseTimerRef.current !== null) window.clearTimeout(releaseTimerRef.current);
        };
      }, []);

      const resolvedBezel = bezelWidth ?? (variant === "circle" ? 12 : 15);
      const resolvedScale = refractScale ?? (variant === "circle" ? 42 : 46);
      const effectiveRefract = !isFlatTheme && refractEnabled && !IS_TAURI_RUNTIME;

      const { filterSvg, backdropStyle } = useLiquidGlassFilter(innerRef, {
        borderRadius: 999,
        bezelWidth: resolvedBezel,
        refractScale: resolvedScale,
        chromiumBlurPx,
        chromaticDispersion,
        enabled: effectiveRefract,
      });

      const handlePointerDown = useCallback(
        (e: React.PointerEvent<HTMLButtonElement>) => {
          if (!rest.disabled) {
            if (releaseTimerRef.current !== null) {
              window.clearTimeout(releaseTimerRef.current);
              releaseTimerRef.current = null;
            }
            const width = innerRef.current?.offsetWidth || 32;
            pressScaleMaxRef.current = { lift: computeButtonPressScale(width).lift };
            pressStartAtRef.current = performance.now();
            pressTargetRef.current = 1;
            innerRef.current?.setAttribute("data-pressed", "true");
            ensureButtonLoop(true);
            contact?.pressAtClientPoint(e.clientX, e.clientY);
          }
          onPointerDown?.(e);
        },
        [contact, ensureButtonLoop, onPointerDown, rest.disabled],
      );

      const releasePress = useCallback(() => {
        contact?.releaseContact();
        if (pressTargetRef.current === 0 && releaseTimerRef.current === null) return;
        const elapsed = performance.now() - pressStartAtRef.current;
        const minPulse = prefersReducedMotionNow() ? 0 : 120;
        const remaining = minPulse - elapsed;
        const finish = () => {
          pressTargetRef.current = 0;
          innerRef.current?.removeAttribute("data-pressed");
          ensureButtonLoop(false);
          releaseTimerRef.current = null;
        };
        if (remaining > 10) {
          if (releaseTimerRef.current !== null) window.clearTimeout(releaseTimerRef.current);
          releaseTimerRef.current = window.setTimeout(finish, remaining);
        } else {
          finish();
        }
      }, [contact, ensureButtonLoop]);

      const handlePointerUp = useCallback(
        (e: React.PointerEvent<HTMLButtonElement>) => {
          releasePress();
          onPointerUp?.(e);
        },
        [onPointerUp, releasePress],
      );

      const handlePointerCancel = useCallback(
        (e: React.PointerEvent<HTMLButtonElement>) => {
          releasePress();
          onPointerCancel?.(e);
        },
        [onPointerCancel, releasePress],
      );

      const handlePointerLeave = useCallback(
        (e: React.PointerEvent<HTMLButtonElement>) => {
          releasePress();
          onPointerLeave?.(e);
        },
        [onPointerLeave, releasePress],
      );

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
        color: isFlatTheme
          ? emphasis === "primary" && resolvedTheme === "spotify"
            ? "#000000"
            : "#ffffff"
          : isDarkInk
            ? "#0a0a0c"
            : "#fafbff",
        ...style,
      };

      const flatFaceClass = isFlatTheme
        ? emphasis === "primary" && resolvedTheme === "spotify"
          ? "bg-[#1DB954] group-hover:bg-[#1ed760]"
          : emphasis === "primary"
            ? "bg-white/20 group-hover:bg-white/[0.28]"
            : active
              ? "bg-white/[0.16] group-hover:bg-white/[0.22]"
              : "bg-white/[0.08] group-hover:bg-white/[0.14]"
        : "";

      const faceStyle: React.CSSProperties = isFlatTheme
        ? {
            borderRadius: "inherit",
            boxShadow:
              emphasis === "primary" && resolvedTheme === "spotify"
                ? "none"
                : "inset 0 0 0 1px rgba(255, 255, 255, 0.08)",
          }
        : {
            borderRadius: "inherit",
            background: surfaceBg,
            boxShadow: opticalShadow,
            ...backdropStyle,
          };

      return (
        <>
          {filterSvg}
          <button
            ref={setRefs}
            type={type}
            data-ink={inkMode}
            data-theme={resolvedTheme}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onPointerLeave={handlePointerLeave}
            className={`liquid-glass-btn ${
              isFlatTheme
                ? "group"
                : emphasis === "primary"
                  ? "liquid-glass-btn-primary"
                  : ""
            } ${className}`}
            style={composedStyle}
            {...rest}
          >
            <span
              ref={faceRef}
              aria-hidden="true"
              className={`${
                isFlatTheme
                  ? `transition-colors duration-150 ${flatFaceClass}`
                  : "liquid-glass-btn-face"
              } pointer-events-none absolute inset-0 -z-10 will-change-transform`}
              style={faceStyle}
            />
            {children}
          </button>
        </>
      );
    },
  ),
);

LiquidGlassButton.displayName = "LiquidGlassButton";
