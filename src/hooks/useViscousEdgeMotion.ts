import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { AppSettings } from "../types/ipc";
import type { ViscousShaderParams } from "../components/LiquidGlassWebGL";
import type { ViscousFallbackPreview } from "../components/LiquidGlassSurface";
import {
  blendViscousHandoff,
  evaluateViscousTimeline,
  VISCOUS_EMERGE_DURATION_MS,
  VISCOUS_RETRACT_DURATION_MS,
  type ViscousFrameState,
} from "../utils/liquidGlassOptics";
import { IS_TAURI_RUNTIME, prefersReducedMotionNow } from "../utils/runtimeEnv";

export interface UseViscousEdgeMotionOptions {
  isSlideHidden: boolean;
  isTopDock: boolean;
  theme: AppSettings["theme"];
  isLiveWebGLRef: MutableRefObject<boolean>;
  onMotionChange: () => void;
}

/**
 * Drives the zero-rerender 60/120fps viscous screen-edge emergence and
 * coalescent retraction pipeline for the capsule wrapper & WebGL shader.
 */
export function useViscousEdgeMotion({
  isSlideHidden,
  isTopDock,
  theme,
  isLiveWebGLRef,
  onMotionChange,
}: UseViscousEdgeMotionOptions) {
  const shaderEdgeSide: -1 | 1 = isTopDock ? -1 : 1;
  const pullEdgeSign: 1 | -1 = isTopDock ? 1 : -1;
  const restBezelGapPx = isTopDock ? 14 : 16;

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
  const onMotionChangeRef = useRef(onMotionChange);
  onMotionChangeRef.current = onMotionChange;

  useEffect(() => {
    return () => {
      if (viscousAnimRafRef.current !== null) {
        window.cancelAnimationFrame(viscousAnimRafRef.current);
        viscousAnimRafRef.current = null;
      }
    };
  }, []);

  const runViscousTransition = useCallback(
    (phase: "emerging" | "retracting") => {
      const wasInFlight = viscousAnimRafRef.current !== null;
      const handoffFrom = wasInFlight ? liveViscousFrameRef.current : null;
      if (viscousAnimRafRef.current !== null) {
        window.cancelAnimationFrame(viscousAnimRafRef.current);
        viscousAnimRafRef.current = null;
      }

      const wrapper = viscousWrapperRef.current;

      if (prefersReducedMotionNow()) {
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
              : "";
          wrapper.style.willChange = "auto";
          wrapper.style.opacity = phase === "retracting" ? "0" : "1";
        }
        onMotionChangeRef.current();
        return;
      }

      const startAt = performance.now();
      const isLiquidGlass = theme === "liquid-glass";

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
            if (settled && phase === "emerging") {
              el.style.transform = "";
              el.style.willChange = "auto";
              el.style.opacity = "1";
            } else {
              el.style.willChange = settled ? "auto" : "transform, opacity";
              el.style.transform = `translate3d(0, ${offsetY.toFixed(2)}px, 0) scale(1, 1)`;
              el.style.opacity = opacity.toFixed(3);
            }
          }

          if (!settled) {
            viscousAnimRafRef.current = window.requestAnimationFrame(applySimpleFrame);
          } else {
            viscousAnimRafRef.current = null;
          }
        };

        onMotionChangeRef.current();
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
          el.style.willChange = "transform, opacity";
          el.style.transform = `translate3d(0, ${frame.offsetY.toFixed(2)}px, 0) scale(${frame.scaleX.toFixed(4)}, ${frame.scaleY.toFixed(4)})`;
          el.style.opacity = frame.opacity.toFixed(3);
        }

        viscousRef.current = {
          edgeSide: shaderEdgeSide,
          adhesion: frame.adhesion,
          stretch: frame.stretch,
          siriGlow: frame.siriGlow,
        };

        // Skip React viscousFallback updates in Tauri runtime or when live WebGL2 shader handles bezel adhesion directly
        if (
          !IS_TAURI_RUNTIME &&
          !isLiveWebGLRef.current &&
          (now - lastFallbackSync >= 28 || frame.settled)
        ) {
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
          if (el) {
            el.style.willChange = "auto";
            if (phase === "emerging") {
              el.style.transform = "";
              el.style.opacity = "1";
            } else {
              el.style.opacity = "0";
            }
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

      onMotionChangeRef.current();
      applyFrame(startAt);
    },
    [isLiveWebGLRef, pullEdgeSign, restBezelGapPx, shaderEdgeSide, theme],
  );

  const replayViscous = useCallback(() => {
    if (!isSlideHidden) {
      runViscousTransition("emerging");
    }
  }, [isSlideHidden, runViscousTransition]);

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
    } else if (
      !isSlideHidden &&
      viscousWrapperRef.current &&
      viscousAnimRafRef.current === null
    ) {
      // Clear transform/will-change at rest so WebView2 renders native crisp DirectWrite text
      viscousWrapperRef.current.style.transform = "";
      viscousWrapperRef.current.style.willChange = "auto";
      viscousWrapperRef.current.style.opacity = "1";
      viscousRef.current = {
        edgeSide: shaderEdgeSide,
        adhesion: 0,
        stretch: 0,
        siriGlow: 0,
      };
      setViscousFallback(undefined);
    }
  }, [isSlideHidden, pullEdgeSign, runViscousTransition, shaderEdgeSide]);

  return {
    viscousWrapperRef,
    viscousRef,
    viscousFallback,
    replayViscous,
  };
}
