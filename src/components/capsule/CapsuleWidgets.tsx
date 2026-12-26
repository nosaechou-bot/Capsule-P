import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import type { InkMode, SpectrumFrame, ThemeMode } from "../../types/ipc";
import type { SpectrumStore } from "../../hooks/useCapsuleBackend";
import type { DynamicPalette } from "../../utils/colorExtract";
import { computeEqBarScales } from "../../utils/capsuleLogic";

/**
 * Smooth scrolling marquee text with right-edge fade mask when content overflows.
 */
export const MarqueeText: React.FC<{
  text: string;
  className?: string;
}> = React.memo(({ text, className = "" }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);

  useEffect(() => {
    const check = () => {
      const cw = containerRef.current?.clientWidth ?? 0;
      const tw = textRef.current?.scrollWidth ?? 0;
      setOverflowPx(tw > cw + 2 ? tw - cw : 0);
    };
    check();
    const ro = new ResizeObserver(check);
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [text]);

  const duration = Math.max(4.5, overflowPx / 26);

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
      {overflowPx > 0 ? (
        <motion.span
          ref={textRef}
          className="inline-block pr-6"
          animate={{ x: [0, -(overflowPx + 18), -(overflowPx + 18), 0] }}
          transition={{
            duration: duration + 2.6,
            times: [0, 0.45, 0.65, 1],
            repeat: Infinity,
            repeatDelay: 1.4,
            ease: "easeInOut",
          }}
        >
          {text}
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
}> = React.memo(({ spectrumStore, isPlaying, theme, inkMode, palette, count = 4 }) => {
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);
  const scalesRef = useRef<number[]>(Array.from({ length: count }, () => IDLE_EQ_SCALE));

  const barStyle = useMemo(() => {
    if (theme === "spotify") {
      return {
        background: "linear-gradient(180deg, #86efac 0%, #1DB954 100%)",
        glow: "0 0 6px rgba(29, 185, 84, 0.72)",
      };
    }
    if (theme === "dynamic") {
      return {
        background:
          inkMode === "dark"
            ? `linear-gradient(180deg, ${palette.primary} 0%, #0f172a 100%)`
            : `linear-gradient(180deg, #ffffff 0%, ${palette.primary} 100%)`,
        glow: inkMode === "dark" ? "none" : `0 0 6px ${palette.glow}`,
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

    if (!isPlaying) {
      for (let i = 0; i < count; i++) {
        scalesRef.current[i] = IDLE_EQ_SCALE;
      }
      applyScalesToDom();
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

    let rafId: number | null = null;
    let latestFrame: SpectrumFrame = spectrumStore.getSnapshot();
    let lastSignalAt = performance.now();
    let lastTickAt = performance.now();

    const tick = (now: number) => {
      rafId = null;
      if (typeof document !== "undefined" && document.hidden) return;

      const dt = Math.min(0.064, Math.max(0.001, (now - lastTickAt) / 1000));
      lastTickAt = now;

      const peak = maxBarEnergy(latestFrame);
      let targets: number[];
      if (peak > 0.002) {
        lastSignalAt = now;
        targets = computeEqBarScales(latestFrame.bars, count);
      } else if (now - lastSignalAt >= 280) {
        targets = new Array<number>(count);
        for (let i = 0; i < count; i++) {
          const phase = now * 0.0042 + i * 1.35;
          const wave =
            0.5 + 0.5 * (0.65 * Math.sin(phase) + 0.35 * Math.cos(phase * 1.618 + i));
          targets[i] = 0.14 + wave * 0.14;
        }
      } else {
        targets = computeEqBarScales(latestFrame.bars, count);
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
      if (typeof document !== "undefined" && document.hidden) return;
      if (rafId === null) {
        lastTickAt = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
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
  }, [spectrumStore, isPlaying, count]);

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

const IDLE_WAVE_FALLBACK = Array<number>(48).fill(0);

function buildWaveformPath(
  wave: number[],
  isPlaying: boolean,
  width: number,
  height: number,
): string {
  const pts = wave.length >= 8 ? wave : IDLE_WAVE_FALLBACK;
  const n = pts.length;
  const midY = height * 0.5;
  const amp = isPlaying ? height * 0.42 : 0.6;
  const invN = 1 / (n - 1);

  if (n < 2) return `M 0 ${midY} L ${width} ${midY}`;

  let prevX = 0;
  let prevY = midY;
  let d = `M 0.0 ${midY.toFixed(1)}`;

  for (let i = 1; i < n; i++) {
    const t = i * invN;
    const x = t * width;
    const win = Math.sin(t * Math.PI);
    const sample = pts[i];
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    const y = midY - clamped * amp * win;
    const mx = (prevX + x) * 0.5;
    const my = (prevY + y) * 0.5;
    d += ` Q ${prevX.toFixed(1)} ${prevY.toFixed(1)}, ${mx.toFixed(1)} ${my.toFixed(1)}`;
    prevX = x;
    prevY = y;
  }
  d += ` L ${prevX.toFixed(1)} ${prevY.toFixed(1)}`;
  return d;
}

/**
 * Fluid SVG oscilloscope waveform for `pulse` mode.
 * Subscribes directly to `spectrumStore` and updates SVG `<path>` attributes inside rAF
 * with zero React re-renders.
 */
export const PulseWaveformSvg: React.FC<{
  spectrumStore: SpectrumStore;
  isPlaying: boolean;
  strokeColor: string;
  glowColor: string;
  width?: number;
  height?: number;
}> = React.memo(({ spectrumStore, isPlaying, strokeColor, glowColor, width = 280, height = 34 }) => {
  const glowPathRef = useRef<SVGPathElement | null>(null);
  const strokePathRef = useRef<SVGPathElement | null>(null);

  const idlePath = useMemo(
    () => buildWaveformPath(IDLE_WAVE_FALLBACK, false, width, height),
    [width, height],
  );

  useEffect(() => {
    const applyPath = (d: string) => {
      glowPathRef.current?.setAttribute("d", d);
      strokePathRef.current?.setAttribute("d", d);
    };

    if (!isPlaying) {
      applyPath(idlePath);
      return;
    }

    let rafId: number | null = null;
    let latestFrame: SpectrumFrame | null = spectrumStore.getSnapshot();

    const flush = () => {
      rafId = null;
      if (!latestFrame) return;
      applyPath(buildWaveformPath(latestFrame.wave, true, width, height));
    };

    flush();

    const unsubscribe = spectrumStore.subscribe((frame) => {
      latestFrame = frame;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flush);
      }
    });

    return () => {
      unsubscribe();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [spectrumStore, isPlaying, width, height, idlePath]);

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="w-full overflow-visible"
      aria-hidden="true"
    >
      <path
        ref={glowPathRef}
        d={idlePath}
        fill="none"
        stroke={glowColor}
        strokeWidth={isPlaying ? 5 : 2}
        strokeLinecap="round"
        style={{ filter: "blur(3.5px)", opacity: isPlaying ? 0.68 : 0.28 }}
      />
      <path
        ref={strokePathRef}
        d={idlePath}
        fill="none"
        stroke={strokeColor}
        strokeWidth={isPlaying ? 2.1 : 1.4}
        strokeLinecap="round"
      />
    </svg>
  );
});
PulseWaveformSvg.displayName = "PulseWaveformSvg";
