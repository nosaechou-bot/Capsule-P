import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import type { InkMode, SpectrumFrame, ThemeMode } from "../../types/ipc";
import type { SpectrumStore } from "../../hooks/useCapsuleBackend";
import type { DynamicPalette } from "../../utils/colorExtract";
import { computeEqBarScalesInto, computeMarqueeOverflowPx } from "../../utils/capsuleLogic";

/**
 * Smooth scrolling marquee text with right-edge fade mask when content overflows.
 * Measures an unpadded inner span (avoiding `pr-*` feedback oscillation) and debounces
 * container resize events so expand/collapse width transitions never restart or jitter text.
 */
export const MarqueeText: React.FC<{
  text: string;
  className?: string;
}> = React.memo(({ text, className = "" }) => {
  const prefersReduced = useReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);

  useEffect(() => {
    let debounceTimer: number | null = null;
    const measure = () => {
      const cw = containerRef.current?.clientWidth ?? 0;
      const tw = textRef.current?.scrollWidth ?? 0;
      setOverflowPx((prev) => computeMarqueeOverflowPx(cw, tw, prev));
    };

    measure();
    const ro = new ResizeObserver(() => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        measure();
      }, 160);
    });
    if (containerRef.current) ro.observe(containerRef.current);
    return () => {
      ro.disconnect();
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    };
  }, [text]);

  const travelPx = overflowPx + 14;
  const scrollSec = Math.max(3.6, travelPx / 28);
  const totalDuration = scrollSec * 2 + 2.8;

  return (
    <div
      ref={containerRef}
      className={`relative overflow-hidden whitespace-nowrap ${className}`}
      style={
        overflowPx > 0
          ? {
              maskImage: "linear-gradient(90deg, #000 0%, #000 84%, transparent 100%)",
              WebkitMaskImage: "linear-gradient(90deg, #000 0%, #000 84%, transparent 100%)",
            }
          : undefined
      }
    >
      {overflowPx > 0 && !prefersReduced ? (
        <motion.span
          key={`${text}:${overflowPx}`}
          className="inline-block"
          style={{
            willChange: "transform",
            backfaceVisibility: "hidden",
          }}
          animate={{ x: [0, 0, -travelPx, -travelPx, 0] }}
          transition={{
            duration: totalDuration,
            times: [0, 0.1, 0.5, 0.6, 1],
            repeat: Infinity,
            ease: "linear",
          }}
        >
          <span ref={textRef} className="inline-block">
            {text}
          </span>
        </motion.span>
      ) : (
        <span ref={textRef} className="inline-block">
          {text}
        </span>
      )}
    </div>
  );
});
MarqueeText.displayName = "MarqueeText";

const IDLE_EQ_SCALE = 0.125;
const REDUCED_MOTION_PLAYING_SCALES = [0.34, 0.62, 0.46, 0.28, 0.52] as const;

/**
 * Delicate real-audio spectrum EQ bars with adaptive ink contrast.
 * Subscribes directly to `spectrumStore` and drives GPU-composited `scaleY` transforms
 * via DOM refs (zero React re-renders and zero layout recalculations per frame).
 */
export const MiniEqBars: React.FC<{
  spectrumStore: SpectrumStore;
  isPlaying: boolean;
  theme: ThemeMode;
  inkMode: InkMode;
  palette: DynamicPalette;
  count?: number;
  paused?: boolean;
}> = React.memo(({ spectrumStore, isPlaying, theme, inkMode, palette, count = 4, paused = false }) => {
  const reducedMotion = Boolean(useReducedMotion());
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);
  const scalesRef = useRef<number[]>(Array.from({ length: count }, () => IDLE_EQ_SCALE));

  const barStyle = useMemo(() => {
    if (theme === "spotify") {
      return {
        background: "#1DB954",
        glow: "none",
      };
    }
    if (theme === "dynamic") {
      return {
        background: palette.primary,
        glow: "none",
      };
    }
    if (inkMode === "dark") {
      return {
        background: "linear-gradient(180deg, #334155 0%, #0f172a 100%)",
        glow: "0 0 4px rgba(15, 23, 42, 0.25)",
      };
    }
    return {
      background: "linear-gradient(180deg, #ffffff 0%, rgba(226, 232, 240, 0.78) 100%)",
      glow: "0 0 6px rgba(255, 255, 255, 0.55)",
    };
  }, [theme, inkMode, palette]);

  useLayoutEffect(() => {
    const prev = scalesRef.current;
    if (prev.length !== count) {
      scalesRef.current = Array.from(
        { length: count },
        (_, i) => prev[i] ?? IDLE_EQ_SCALE,
      );
    }
    barRefs.current.length = count;
    for (let i = 0; i < count; i++) {
      const el = barRefs.current[i];
      if (el) {
        el.style.transform = `scaleY(${scalesRef.current[i].toFixed(3)})`;
      }
    }
  }, [count]);

  useEffect(() => {
    const applyScalesToDom = () => {
      for (let i = 0; i < count; i++) {
        const el = barRefs.current[i];
        if (el) {
          el.style.transform = `scaleY(${scalesRef.current[i].toFixed(3)})`;
        }
      }
    };

    if (!isPlaying || paused || reducedMotion) {
      if (!isPlaying) {
        for (let i = 0; i < count; i++) {
          scalesRef.current[i] = IDLE_EQ_SCALE;
        }
        applyScalesToDom();
      } else if (reducedMotion) {
        for (let i = 0; i < count; i++) {
          scalesRef.current[i] =
            REDUCED_MOTION_PLAYING_SCALES[i % REDUCED_MOTION_PLAYING_SCALES.length];
        }
        applyScalesToDom();
      }
      return;
    }

    const maxBarEnergy = (frame: SpectrumFrame | null): number => {
      if (!frame || !Array.isArray(frame.bars)) return 0;
      let m = 0;
      for (let i = 0; i < frame.bars.length; i++) {
        const v = frame.bars[i];
        if (Number.isFinite(v) && v > m) m = v;
      }
      return m;
    };

    const EQ_FRAME_INTERVAL_MS = 32;
    let rafId: number | null = null;
    let latestFrame: SpectrumFrame = spectrumStore.getSnapshot();
    let lastSignalAt = performance.now();
    let lastTickAt = performance.now() - EQ_FRAME_INTERVAL_MS;
    const idleTargets = new Float32Array(count);
    const pooledBuf = new Float32Array(count);
    const targetsBuf = new Float32Array(count);

    const tick = (now: number) => {
      rafId = null;
      if (paused || (typeof document !== "undefined" && document.hidden)) return;

      if (now - lastTickAt < EQ_FRAME_INTERVAL_MS) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const dt = Math.min(0.064, Math.max(0.001, (now - lastTickAt) / 1000));
      lastTickAt = now;

      const peak = maxBarEnergy(latestFrame);
      let targets: Float32Array;
      if (peak > 0.002) {
        lastSignalAt = now;
        targets = computeEqBarScalesInto(latestFrame.bars, count, pooledBuf, targetsBuf);
      } else if (now - lastSignalAt >= 280) {
        for (let i = 0; i < count; i++) {
          const phase = now * 0.0042 + i * 1.35;
          const wave =
            0.5 + 0.5 * (0.65 * Math.sin(phase) + 0.35 * Math.cos(phase * 1.618 + i));
          idleTargets[i] = 0.14 + wave * 0.14;
        }
        targets = idleTargets;
      } else {
        targets = computeEqBarScalesInto(latestFrame.bars, count, pooledBuf, targetsBuf);
      }

      for (let i = 0; i < count; i++) {
        const current = scalesRef.current[i] ?? IDLE_EQ_SCALE;
        const target = targets[i] ?? IDLE_EQ_SCALE;
        const speed = target > current ? 22 : 13;
        const alpha = 1 - Math.exp(-speed * dt);
        scalesRef.current[i] = current + (target - current) * alpha;
      }
      applyScalesToDom();

      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (paused || (typeof document !== "undefined" && document.hidden)) return;
      if (rafId === null) {
        lastTickAt = performance.now() - EQ_FRAME_INTERVAL_MS;
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const handleVisibilityChange = () => {
      if (paused || (typeof document !== "undefined" && document.hidden)) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        return;
      }
      latestFrame = spectrumStore.getSnapshot();
      lastSignalAt = performance.now();
      startLoop();
    };

    startLoop();

    const unsubscribe = spectrumStore.subscribe((frame) => {
      latestFrame = frame;
      if (maxBarEnergy(frame) > 0.002) {
        lastSignalAt = performance.now();
      }
      startLoop();
    });

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      unsubscribe();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [spectrumStore, isPlaying, count, paused, reducedMotion]);

  return (
    <div className="flex h-[24px] items-end gap-[2.5px]" aria-hidden="true">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          ref={(el) => {
            barRefs.current[idx] = el;
          }}
          className="h-[24px] w-[2.5px] origin-bottom rounded-full will-change-transform"
          style={{
            background: barStyle.background,
            boxShadow: isPlaying ? barStyle.glow : "none",
            opacity: isPlaying ? 0.98 : 0.42,
          }}
        />
      ))}
    </div>
  );
});
MiniEqBars.displayName = "MiniEqBars";
