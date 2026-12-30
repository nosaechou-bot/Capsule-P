import type { InkMode, SystemMetricsSample } from "../types/ipc.ts";

export type MetricKind = "cpu" | "gpu" | "ram";

export const EMPTY_SYSTEM_METRICS: SystemMetricsSample = {
  cpuPct: 0,
  gpuPct: 0,
  ramPct: 0,
  ramUsedGb: 0,
  ramTotalGb: 0,
  cpuTempC: null,
  gpuTempC: null,
  gpuAvailable: false,
  hasData: false,
  isSimulated: false,
};

function clampPct(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampGb(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value * 10) / 10;
}

function clampTemp(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < 1 || rounded > 125) return null;
  return rounded;
}

export function sanitizeSystemMetrics(
  raw: Partial<SystemMetricsSample> | null | undefined,
): SystemMetricsSample {
  if (!raw || typeof raw !== "object") {
    return EMPTY_SYSTEM_METRICS;
  }
  const ramTotalGb = clampGb(raw.ramTotalGb);
  const ramUsedGb = Math.min(clampGb(raw.ramUsedGb), ramTotalGb);
  return {
    cpuPct: clampPct(raw.cpuPct),
    gpuPct: clampPct(raw.gpuPct),
    ramPct: clampPct(raw.ramPct),
    ramUsedGb,
    ramTotalGb,
    cpuTempC: clampTemp(raw.cpuTempC),
    gpuTempC: clampTemp(raw.gpuTempC),
    gpuAvailable: Boolean(raw.gpuAvailable),
    hasData: raw.hasData !== undefined ? Boolean(raw.hasData) : true,
    isSimulated: Boolean(raw.isSimulated),
  };
}

export function isSameSystemMetrics(
  a: SystemMetricsSample,
  b: SystemMetricsSample,
): boolean {
  return (
    a.cpuPct === b.cpuPct &&
    a.gpuPct === b.gpuPct &&
    a.ramPct === b.ramPct &&
    a.ramUsedGb === b.ramUsedGb &&
    a.ramTotalGb === b.ramTotalGb &&
    a.cpuTempC === b.cpuTempC &&
    a.gpuTempC === b.gpuTempC &&
    Boolean(a.gpuAvailable) === Boolean(b.gpuAvailable) &&
    Boolean(a.hasData) === Boolean(b.hasData) &&
    Boolean(a.isSimulated) === Boolean(b.isSimulated)
  );
}

export function resolveMetricStrokeColor(
  kind: MetricKind,
  pct: number,
  inkMode: InkMode,
  available = true,
): string {
  if (!available) {
    return inkMode === "dark"
      ? "rgba(15, 23, 42, 0.16)"
      : "rgba(255, 255, 255, 0.18)";
  }
  const clamped = clampPct(pct);
  if (clamped >= 86) return inkMode === "dark" ? "#e11d48" : "#fb7185";
  if (clamped >= 68) return inkMode === "dark" ? "#d97706" : "#fbbf24";
  switch (kind) {
    case "cpu":
      return inkMode === "dark" ? "#0284c7" : "#38bdf8";
    case "gpu":
      return inkMode === "dark" ? "#059669" : "#34d399";
    case "ram":
      return inkMode === "dark" ? "#7c3aed" : "#a78bfa";
  }
}

export function formatExpandedSubLabel(
  kind: MetricKind,
  metrics: SystemMetricsSample,
): string {
  if (metrics.hasData === false) {
    return kind.toUpperCase();
  }
  switch (kind) {
    case "cpu":
      return metrics.cpuTempC !== null ? `${metrics.cpuTempC}°C` : "CPU";
    case "gpu":
      if (metrics.gpuAvailable === false) return "N/A";
      return metrics.gpuTempC !== null ? `${metrics.gpuTempC}°C` : "GPU";
    case "ram":
      return metrics.ramTotalGb > 0
        ? `${Math.round(metrics.ramUsedGb)}/${Math.round(metrics.ramTotalGb)}G`
        : "RAM";
  }
}

export function formatMetricTooltip(
  kind: MetricKind,
  metrics: SystemMetricsSample,
): string {
  const label = kind.toUpperCase();
  if (metrics.hasData === false) {
    return `${label} --`;
  }
  switch (kind) {
    case "cpu": {
      const tempSuffix =
        metrics.cpuTempC !== null ? ` · ${metrics.cpuTempC}°C` : "";
      return `CPU ${clampPct(metrics.cpuPct)}%${tempSuffix}`;
    }
    case "gpu": {
      if (metrics.gpuAvailable === false) return "GPU N/A";
      const tempSuffix =
        metrics.gpuTempC !== null ? ` · ${metrics.gpuTempC}°C` : "";
      return `GPU ${clampPct(metrics.gpuPct)}%${tempSuffix}`;
    }
    case "ram": {
      const gbSuffix =
        metrics.ramTotalGb > 0
          ? ` (${metrics.ramUsedGb.toFixed(1)} / ${metrics.ramTotalGb.toFixed(1)} GB)`
          : "";
      return `RAM ${clampPct(metrics.ramPct)}%${gbSuffix}`;
    }
  }
}
