import React, { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import type { InkMode, SystemMetricsSample } from "../../types/ipc";
import { LIQUID_MORPH_SPRING } from "../LiquidGlassSurface";
import {
  EMPTY_SYSTEM_METRICS,
  formatExpandedSubLabel,
  formatMetricTooltip,
  isSameSystemMetrics,
  resolveMetricStrokeColor,
  sanitizeSystemMetrics,
  type MetricKind,
} from "../../utils/hardwareMetrics";

import { isTauriRuntime } from "../../utils/runtimeEnv";

const POLL_INTERVAL_MS = 1200;

type MetricsListener = (sample: SystemMetricsSample) => void;

let latestSample: SystemMetricsSample = EMPTY_SYSTEM_METRICS;
let lastFetchedAt = 0;
let inFlight = false;
let pollTimer: number | null = null;
let visibilityBound = false;
const listeners = new Set<MetricsListener>();

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function notifyListeners(next: SystemMetricsSample): void {
  for (const listener of listeners) {
    listener(next);
  }
}

async function pollMetricsOnce(): Promise<void> {
  if (inFlight || listeners.size === 0 || isDocumentHidden() || !isTauriRuntime()) {
    return;
  }
  inFlight = true;
  try {
    const raw = await invoke<SystemMetricsSample>("get_system_metrics");
    if (!raw) return;
    const next = sanitizeSystemMetrics({ ...raw, hasData: true, isSimulated: false });
    lastFetchedAt = Date.now();
    if (!isSameSystemMetrics(latestSample, next)) {
      latestSample = next;
      notifyListeners(next);
    }
  } catch {
    // Keep previous real sample (or EMPTY_SYSTEM_METRICS if never sampled).
    // Never fabricate simulated telemetry on IPC failure.
  } finally {
    inFlight = false;
  }
}

function stopPollingTimer(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingTimer(): void {
  if (typeof window === "undefined" || pollTimer !== null || isDocumentHidden()) {
    return;
  }
  const ageMs = lastFetchedAt > 0 ? Date.now() - lastFetchedAt : Number.POSITIVE_INFINITY;
  if (ageMs >= POLL_INTERVAL_MS) {
    void pollMetricsOnce();
  }
  pollTimer = window.setInterval(() => {
    void pollMetricsOnce();
  }, POLL_INTERVAL_MS);
}

function handleVisibilityChange(): void {
  if (isDocumentHidden() || listeners.size === 0) {
    stopPollingTimer();
    return;
  }
  startPollingTimer();
}

function subscribeSystemMetrics(listener: MetricsListener): () => void {
  listeners.add(listener);
  if (typeof document !== "undefined" && !visibilityBound) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = true;
  }
  startPollingTimer();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopPollingTimer();
      if (typeof document !== "undefined" && visibilityBound) {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
        visibilityBound = false;
      }
    }
  };
}

/**
 * Subscribes to the shared real hardware metrics singleton store.
 * Polls Rust `get_system_metrics` ONLY when `enabled && !paused && !document.hidden`
 * and at least one visible consumer is mounted.
 */
export function useSystemMetrics(
  enabled: boolean,
  paused = false,
): SystemMetricsSample {
  const active = enabled && !paused;
  const [sample, setSample] = useState<SystemMetricsSample>(() =>
    active ? latestSample : EMPTY_SYSTEM_METRICS,
  );

  useEffect(() => {
    if (!active) return;
    setSample((prev) => (isSameSystemMetrics(prev, latestSample) ? prev : latestSample));
    return subscribeSystemMetrics(setSample);
  }, [active]);

  return active ? sample : latestSample;
}

function isMetricAvailable(kind: MetricKind, metrics: SystemMetricsSample): boolean {
  if (metrics.hasData === false) return false;
  if (kind === "gpu") return Boolean(metrics.gpuAvailable);
  return true;
}

interface MicroRingProps {
  kind: MetricKind;
  label: "CPU" | "GPU" | "RAM";
  pct: number;
  metrics: SystemMetricsSample;
  inkMode: InkMode;
  size?: number;
  reducedMotion?: boolean;
}

const MicroRing: React.FC<MicroRingProps> = ({
  kind,
  label,
  pct,
  metrics,
  inkMode,
  size = 24,
  reducedMotion: reducedMotionProp,
}) => {
  const prefersReduced = Boolean(useReducedMotion());
  const reducedMotion = reducedMotionProp ?? prefersReduced;
  const available = isMetricAvailable(kind, metrics);
  const clamped = available ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
  const strokeW = 2.2;
  const r = (size - strokeW) / 2;
  const circ = 2 * Math.PI * r;
  const dash = (clamped / 100) * circ;
  const strokeColor = resolveMetricStrokeColor(kind, clamped, inkMode, available);
  const trackColor =
    inkMode === "dark" ? "rgba(15, 23, 42, 0.16)" : "rgba(255, 255, 255, 0.18)";
  const tooltip = formatMetricTooltip(kind, metrics);

  return (
    <div
      className="relative flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      title={tooltip}
      aria-label={tooltip}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeW}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeW}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circ}`}
          className={
            reducedMotion
              ? undefined
              : "transition-[stroke-dasharray,stroke] duration-500 ease-out"
          }
        />
      </svg>
      <span
        className={`pointer-events-none absolute text-[6.5px] font-bold leading-none tracking-tighter lg-text-primary ${
          available ? "" : "opacity-55"
        }`}
      >
        {label}
      </span>
    </div>
  );
};

export interface CompactCgrRingsProps {
  metrics?: SystemMetricsSample;
  inkMode: InkMode;
  paused?: boolean;
}

const GAUGE_EXPAND_SPRING = {
  type: "spring" as const,
  stiffness: 420,
  damping: 34,
  mass: 0.78,
};

const COMPACT_RING_SPRING = {
  type: "spring" as const,
  stiffness: 460,
  damping: 36,
  mass: 0.74,
};

export const CompactCgrRings: React.FC<CompactCgrRingsProps> = React.memo(({
  metrics,
  inkMode,
  paused = false,
}) => {
  const subscribed = useSystemMetrics(metrics === undefined, paused);
  const resolved = metrics ?? subscribed;
  const reducedMotion = Boolean(useReducedMotion());

  return (
    <motion.div
      data-testid="compact-cgr-rings"
      initial={reducedMotion ? false : { opacity: 0, scale: 0.78 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.78 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              opacity: { duration: 0.16, ease: [0.22, 1, 0.36, 1] },
              scale: COMPACT_RING_SPRING,
            }
      }
      className="flex shrink-0 items-center gap-1"
    >
      <MicroRing kind="cpu" label="CPU" pct={resolved.cpuPct} metrics={resolved} inkMode={inkMode} reducedMotion={reducedMotion} />
      <MicroRing kind="gpu" label="GPU" pct={resolved.gpuPct} metrics={resolved} inkMode={inkMode} reducedMotion={reducedMotion} />
      <MicroRing kind="ram" label="RAM" pct={resolved.ramPct} metrics={resolved} inkMode={inkMode} reducedMotion={reducedMotion} />
    </motion.div>
  );
});
CompactCgrRings.displayName = "CompactCgrRings";

interface ExpandedGaugeProps {
  kind: MetricKind;
  label: "CPU" | "GPU" | "RAM";
  pct: number;
  metrics: SystemMetricsSample;
  inkMode: InkMode;
  index: number;
  reducedMotion: boolean;
}

const ExpandedGauge: React.FC<ExpandedGaugeProps> = ({
  kind,
  label,
  pct,
  metrics,
  inkMode,
  index,
  reducedMotion,
}) => {
  const available = isMetricAvailable(kind, metrics);
  const clamped = available ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
  const size = 44;
  const strokeW = 3.5;
  const r = (size - strokeW) / 2;
  const circ = 2 * Math.PI * r;
  const arcSpan = circ * 0.75;
  const dash = (clamped / 100) * arcSpan;
  const strokeColor = resolveMetricStrokeColor(kind, clamped, inkMode, available);
  const trackColor =
    inkMode === "dark" ? "rgba(15, 23, 42, 0.14)" : "rgba(255, 255, 255, 0.15)";
  const subLabel = formatExpandedSubLabel(kind, metrics);
  const tooltip = formatMetricTooltip(kind, metrics);
  const staggerDelay = reducedMotion ? 0 : index * 0.045;

  const tempC =
    kind === "cpu"
      ? metrics.cpuTempC
      : kind === "gpu"
        ? metrics.gpuTempC
        : null;
  const isThermalHot = available && typeof tempC === "number" && tempC >= 85;

  return (
    <motion.div
      initial={reducedMotion ? false : { opacity: 0, scale: 0.56, y: -10 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              opacity: { duration: 0.18, delay: staggerDelay, ease: [0.22, 1, 0.36, 1] },
              scale: { ...GAUGE_EXPAND_SPRING, delay: staggerDelay },
              y: { ...GAUGE_EXPAND_SPRING, delay: staggerDelay },
            }
      }
      className="flex flex-col items-center gap-0.5"
      title={tooltip}
      aria-label={tooltip}
    >
      <div className="relative flex h-[44px] w-[44px] items-center justify-center">
        {isThermalHot && !reducedMotion && (
          <motion.span
            aria-hidden="true"
            animate={{ scale: [0.94, 1.08, 0.94], opacity: [0.42, 0.12, 0.42] }}
            transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
            className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-rose-500/70"
          />
        )}
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="rotate-[135deg]"
          aria-hidden="true"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={trackColor}
            strokeWidth={strokeW}
            strokeLinecap="round"
            strokeDasharray={`${arcSpan} ${circ}`}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeW}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circ}`}
            className={
              reducedMotion
                ? undefined
                : "transition-[stroke-dasharray,stroke] duration-500 ease-out"
            }
          />
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={`text-[10.5px] font-bold leading-none tracking-tight tabular-nums lg-text-primary ${
              available ? "" : "opacity-60"
            }`}
          >
            {available ? `${clamped}%` : "--"}
          </span>
          <span className="mt-0.5 text-[7.5px] font-semibold leading-none tracking-tight lg-text-secondary">
            {label}
          </span>
        </div>
      </div>
      <span
        className={`text-[9px] tabular-nums leading-none ${
          isThermalHot ? "font-semibold text-rose-400" : "lg-text-muted"
        }`}
      >
        {subLabel}
      </span>
    </motion.div>
  );
};

export interface ExpandedCgrStripProps {
  metrics?: SystemMetricsSample;
  inkMode: InkMode;
  paused?: boolean;
}

export const ExpandedCgrStrip: React.FC<ExpandedCgrStripProps> = React.memo(({
  metrics,
  inkMode,
  paused = false,
}) => {
  const subscribed = useSystemMetrics(metrics === undefined, paused);
  const resolved = metrics ?? subscribed;
  const reducedMotion = Boolean(useReducedMotion());

  return (
    <motion.div
      data-testid="expanded-cgr-strip"
      initial={reducedMotion ? false : { opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              opacity: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
              y: LIQUID_MORPH_SPRING,
            }
      }
      className="lg-divider mt-1.5 flex items-center justify-around border-t pt-2"
    >
      <ExpandedGauge
        kind="cpu"
        label="CPU"
        pct={resolved.cpuPct}
        metrics={resolved}
        inkMode={inkMode}
        index={0}
        reducedMotion={reducedMotion}
      />
      <ExpandedGauge
        kind="gpu"
        label="GPU"
        pct={resolved.gpuPct}
        metrics={resolved}
        inkMode={inkMode}
        index={1}
        reducedMotion={reducedMotion}
      />
      <ExpandedGauge
        kind="ram"
        label="RAM"
        pct={resolved.ramPct}
        metrics={resolved}
        inkMode={inkMode}
        index={2}
        reducedMotion={reducedMotion}
      />
    </motion.div>
  );
});
ExpandedCgrStrip.displayName = "ExpandedCgrStrip";
