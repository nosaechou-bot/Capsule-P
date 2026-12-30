/**
 * Closed-form analytical spring solver, tactile micro-motion physics,
 * optical tracking scale, and Liquid Glass material tier specifications.
 *
 * Implements `liquid-glass-craft` SKILL.md §2, §3.6, §4.1–§4.3, and §5.2.
 */

export interface SpringState {
  x: number;
  v: number;
}

export interface AnalyticalSpringOptions {
  /** Period/response time in seconds, clamped to [0.04, 2.0]. */
  response: number;
  /** Damping ratio (>= 0). <1 underdamped, =1 critically damped, >1 overdamped. */
  damping: number;
  /** Position settlement tolerance (velocity threshold is 10 * tol). Default 1e-4. */
  tol?: number;
}

export interface AnalyticalSpringResult extends SpringState {
  settled: boolean;
}

export const CONTACT_PRESS_HZ = 10;
export const CONTACT_RELEASE_HZ = 2;
export const CONTACT_EPSILON = 0.001;

const MIN_RESPONSE = 0.04;
const MAX_RESPONSE = 2.0;
const MAX_DT_SEC = 1.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * §4.1 Closed-form damped harmonic oscillator step.
 * Exact across arbitrary frame rates (30Hz–240Hz) and preserves momentum on mid-flight retargeting.
 */
export function stepAnalyticalSpring(
  state: SpringState,
  target: number,
  dt: number,
  opts: AnalyticalSpringOptions,
): AnalyticalSpringResult {
  const safeTarget = Number.isFinite(target)
    ? target
    : Number.isFinite(state.x)
      ? state.x
      : 0;
  const x0 = Number.isFinite(state.x) ? state.x : safeTarget;
  const v0 = Number.isFinite(state.v) ? state.v : 0;
  const tol =
    opts.tol !== undefined && Number.isFinite(opts.tol) && opts.tol > 0
      ? opts.tol
      : 1e-4;
  const response = clamp(
    Number.isFinite(opts.response) ? opts.response : 0.3,
    MIN_RESPONSE,
    MAX_RESPONSE,
  );
  const damping = Number.isFinite(opts.damping) ? Math.max(0, opts.damping) : 1;

  if (!Number.isFinite(dt) || dt <= 0) {
    const settled = Math.abs(x0 - safeTarget) < tol && Math.abs(v0) < 10 * tol;
    return settled
      ? { x: safeTarget, v: 0, settled: true }
      : { x: x0, v: v0, settled: false };
  }

  const safeDt = Math.min(dt, MAX_DT_SEC);
  const omega = (2 * Math.PI) / response;
  const decay = damping * omega;
  const delta = x0 - safeTarget;

  let xNext: number;
  let vNext: number;

  if (damping < 1 - 1e-6) {
    // Underdamped
    const freq = Math.sqrt(Math.max(0, 1 - damping * damping)) * omega;
    const cosTerm = Math.cos(freq * safeDt);
    const scaled = Math.sin(freq * safeDt) / freq;
    const env = Math.exp(-decay * safeDt);
    xNext = safeTarget + env * (delta * cosTerm + (v0 + decay * delta) * scaled);
    vNext = env * (v0 * cosTerm - (decay * v0 + omega * omega * delta) * scaled);
  } else if (damping <= 1 + 1e-6) {
    // Critically damped (exact limit as freq -> 0)
    const env = Math.exp(-decay * safeDt);
    xNext = safeTarget + env * (delta + (v0 + decay * delta) * safeDt);
    vNext = env * (v0 - (decay * v0 + omega * omega * delta) * safeDt);
  } else {
    // Overdamped (both roots strictly negative -> no exp overflow for large dt)
    const beta = Math.sqrt(damping * damping - 1) * omega;
    const r1 = -decay + beta;
    const r2 = -decay - beta;
    const c1 = (v0 - r2 * delta) / (r1 - r2);
    const c2 = delta - c1;
    const e1 = Math.exp(r1 * safeDt);
    const e2 = Math.exp(r2 * safeDt);
    xNext = safeTarget + c1 * e1 + c2 * e2;
    vNext = c1 * r1 * e1 + c2 * r2 * e2;
  }

  if (!Number.isFinite(xNext) || !Number.isFinite(vNext)) {
    return { x: safeTarget, v: 0, settled: true };
  }

  if (Math.abs(xNext - safeTarget) < tol && Math.abs(vNext) < 10 * tol) {
    return { x: safeTarget, v: 0, settled: true };
  }
  return { x: xNext, v: vNext, settled: false };
}

/**
 * §3.6 Analytical critically damped contact illumination residual:
 * residual(age, hz) = (1 + t) * exp(-t), where t = age * hz * 2π.
 * Returns 0 cleanly once <= 0.001 so idle surfaces schedule zero animation frames.
 */
export function evalContactSpring(ageSec: number, hz: number): number {
  if (!Number.isFinite(ageSec) || !Number.isFinite(hz)) return 0;
  const safeAge = Math.max(0, ageSec);
  const safeHz = Math.max(0, hz);
  if (safeHz === 0) return 1;
  const t = safeAge * safeHz * 2 * Math.PI;
  const residual = (1 + t) * Math.exp(-t);
  return residual <= CONTACT_EPSILON ? 0 : residual;
}

/**
 * §4.2 Button press scale with fixed edge travel:
 * lift = clamp(13.5 / width, 0.032, 0.108)
 * scaleX = 1 + lift, scaleY = 1 + 0.85 * lift
 */
export function computeButtonPressScale(widthPx: number): {
  lift: number;
  scaleX: number;
  scaleY: number;
} {
  const safeWidth = Number.isFinite(widthPx)
    ? Math.max(1, widthPx)
    : widthPx === Infinity
      ? 1e6
      : 1;
  const lift = clamp(13.5 / safeWidth, 0.032, 0.108);
  return {
    lift,
    scaleX: 1 + lift,
    scaleY: 1 + 0.85 * lift,
  };
}

/**
 * §4.3 Area-preserving velocity stretch for moving lenses (slider/tab/segment):
 * stretch = 1 + 0.15 * tanh(|v| / 1100)
 * scaleX = zoom * stretch, scaleY = zoom / stretch  => scaleX * scaleY === zoom^2
 */
export function computeVelocityStretch(
  velocityPxPerSec: number,
  zoom = 1,
): {
  stretch: number;
  scaleX: number;
  scaleY: number;
} {
  const safeVel = Number.isFinite(velocityPxPerSec) ? velocityPxPerSec : 0;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const stretch = 1 + 0.15 * Math.tanh(Math.abs(safeVel) / 1100);
  return {
    stretch,
    scaleX: safeZoom * stretch,
    scaleY: safeZoom / stretch,
  };
}

/**
 * §4.3 Asymptotic rubber-banding for out-of-bounds drag:
 * slope = 1.0 at delta = 0, asymptotically approaches ±limit.
 */
export function rubberBand(delta: number, limit: number): number {
  if (!Number.isFinite(delta) || !Number.isFinite(limit) || limit <= 0) return 0;
  return delta / (1 + Math.abs(delta) / limit);
}

/**
 * §5.2 11-step semantic typography optical tracking table (in logical px/pt).
 */
export function getOpticalTrackingPx(fontSizePx: number): number {
  if (!Number.isFinite(fontSizePx)) return 0.0;
  if (fontSizePx <= 11) return 0.06;
  if (fontSizePx <= 12) return 0.0;
  if (fontSizePx <= 14) return -0.08;
  if (fontSizePx <= 15) return -0.23;
  if (fontSizePx <= 16) return -0.31;
  if (fontSizePx <= 19) return -0.43;
  if (fontSizePx <= 21) return -0.45;
  if (fontSizePx <= 25) return -0.26;
  if (fontSizePx <= 31) return 0.38;
  return 0.4;
}

export type LiquidGlassMaterialTier =
  | "regular"
  | "regular-small"
  | "control"
  | "panel"
  | "clear";

export interface MaterialTierSpec {
  bezelWidth: number;
  frostRadius: number;
  clearAmount: number;
  isCompact: boolean;
  veilLight: number;
  veilDark: number;
}

const MATERIAL_TIER_SPECS: Record<LiquidGlassMaterialTier, MaterialTierSpec> = {
  regular: {
    bezelWidth: 20,
    frostRadius: 12.25,
    clearAmount: 0,
    isCompact: false,
    veilLight: 0.2,
    veilDark: 0.34,
  },
  "regular-small": {
    bezelWidth: 20,
    frostRadius: 12.25,
    clearAmount: 0,
    isCompact: true,
    veilLight: 0.2,
    veilDark: 0.34,
  },
  control: {
    bezelWidth: 16,
    frostRadius: 3.5,
    clearAmount: 0.18,
    isCompact: true,
    veilLight: 0.22,
    veilDark: 0.28,
  },
  panel: {
    bezelWidth: 20,
    frostRadius: 12.0,
    clearAmount: 0,
    isCompact: false,
    veilLight: 0.72,
    veilDark: 0.79,
  },
  clear: {
    bezelWidth: 18,
    frostRadius: 0.78,
    clearAmount: 1.0,
    isCompact: true,
    veilLight: 0.025,
    veilDark: 0.025,
  },
};

/**
 * §2 Material Specification Table resolver.
 */
export function resolveMaterialTierSpec(tier: LiquidGlassMaterialTier): MaterialTierSpec {
  return MATERIAL_TIER_SPECS[tier] ?? MATERIAL_TIER_SPECS.regular;
}

export const MIN_CONTROL_LIFT_MS = 220;
export const FIRST_FRAME_PRE_STEP_SEC = 1 / 120;
export const LEADING_HIGHLIGHT_TAU_SEC = 0.019;

/**
 * §4.2 Spring Tuning Table (response in seconds, damping ratio).
 */
export const SPRING_PRESETS = {
  switchCenter: { response: 0.30, damping: 0.75 } as AnalyticalSpringOptions,
  sliderCenter: { response: 0.199, damping: 1.0 } as AnalyticalSpringOptions,
  liftUp: { response: 0.27, damping: 0.625 } as AnalyticalSpringOptions,
  liftDown: { response: 0.50, damping: 0.70 } as AnalyticalSpringOptions,
  segmentHeld: { response: 0.20, damping: 0.85 } as AnalyticalSpringOptions,
  segmentRelease: { response: 0.40, damping: 0.85 } as AnalyticalSpringOptions,
  buttonPress: { response: 0.18, damping: 0.78 } as AnalyticalSpringOptions,
  buttonRelease: { response: 0.34, damping: 0.82 } as AnalyticalSpringOptions,
} as const;

/**
 * §4.2 Anchored Menu / Popover critical-envelope evaluator:
 * Scale animates from 0.71 -> 1.0 while opacity ramps at 2.25x speed so menus read
 * solid before finishing their geometric expansion (zero `filter: blur()`).
 */
export function evalCriticalMenuEnvelope(progress: number): {
  scale: number;
  opacity: number;
} {
  const p = Number.isFinite(progress) ? clamp(progress, 0, 1) : 0;
  return {
    scale: 0.71 + 0.29 * p,
    opacity: clamp(p * 2.25, 0, 1),
  };
}

/**
 * §4.3 Leading optical specular offset (τ = 19ms) so droplet highlight leads motion subtly.
 */
export function computeLeadingVelocityOffset(
  velocityPxPerSec: number,
  leadSec = LEADING_HIGHLIGHT_TAU_SEC,
  maxOffsetPx = 9,
): number {
  if (
    !Number.isFinite(velocityPxPerSec) ||
    !Number.isFinite(leadSec) ||
    !Number.isFinite(maxOffsetPx) ||
    maxOffsetPx <= 0
  ) {
    return 0;
  }
  const raw = velocityPxPerSec * leadSec;
  return maxOffsetPx * Math.tanh(raw / Math.max(1e-3, maxOffsetPx));
}

export type AdaptiveQualityTier = "full" | "balanced" | "frosted";

const AQ_WARMUP_FRAMES = 6;
const AQ_WINDOW_SIZE = 24;
const AQ_MASK_24 = 0xffffff;
const AQ_DEMOTE_OVER90_MIN = 6;
const AQ_PROMOTE_OVER90_MAX = 1;
const AQ_PROMOTE_UNDER55_MIN = 21;
const AQ_COOLDOWN_MS = 2000;
const AQ_PROMOTE_SUSTAIN_MS = 3000;
const AQ_BUDGET_CHANGE_THRESHOLD_MS = 0.5;

/**
 * §7 24-frame sliding-window Adaptive Quality Controller.
 * - Ignores the first 6 warmup frames.
 * - Tracks 24-frame bitmasks for `over90` (`workMs > budgetMs * 0.90`) and
 *   `under55` (`workMs < budgetMs * 0.55`).
 * - Demotes `full -> balanced -> frosted` when `over90 >= 6/24` and enters a 2000ms cooldown.
 * - Promotes back up only after cooldown expires AND `over90 <= 1/24` AND `under55 >= 21/24`
 *   sustained for 3000ms active elapsed time.
 * - Resets promotion headroom (`calmActiveMs = 0`) when `budgetMs` changes by > 0.5ms
 *   while retaining the overload mask.
 */
export class AdaptiveQualityController {
  private tier: AdaptiveQualityTier = "full";
  private warmupCount = 0;
  private over90Mask = 0;
  private under55Mask = 0;
  private sampleCount = 0;
  private cooldownRemainingMs = 0;
  private calmActiveMs = 0;
  private lastBudgetMs: number | null = null;

  get currentTier(): AdaptiveQualityTier {
    return this.tier;
  }

  get tierCode(): 0 | 1 | 2 {
    if (this.tier === "full") return 2;
    if (this.tier === "balanced") return 1;
    return 0;
  }

  reset(): void {
    this.tier = "full";
    this.warmupCount = 0;
    this.over90Mask = 0;
    this.under55Mask = 0;
    this.sampleCount = 0;
    this.cooldownRemainingMs = 0;
    this.calmActiveMs = 0;
    this.lastBudgetMs = null;
  }

  recordFrame(
    workMs: number,
    budgetMs: number,
    elapsedMs?: number,
  ): AdaptiveQualityTier {
    if (!Number.isFinite(workMs) || !Number.isFinite(budgetMs) || budgetMs <= 0) {
      return this.tier;
    }

    const safeWork = Math.max(0, workMs);
    const safeBudget = Math.max(2, budgetMs);
    const safeElapsed =
      elapsedMs !== undefined && Number.isFinite(elapsedMs)
        ? Math.max(0, elapsedMs)
        : Math.max(safeBudget, safeWork);

    // Ignore first 6 warmup frames while capturing initial budget baseline
    if (this.warmupCount < AQ_WARMUP_FRAMES) {
      this.warmupCount += 1;
      this.lastBudgetMs = safeBudget;
      return this.tier;
    }

    // Reset promotion headroom on display refresh-rate / budget change while keeping overload mask
    if (
      this.lastBudgetMs !== null &&
      Math.abs(safeBudget - this.lastBudgetMs) > AQ_BUDGET_CHANGE_THRESHOLD_MS
    ) {
      this.calmActiveMs = 0;
    }
    this.lastBudgetMs = safeBudget;

    const isOver90 = safeWork > safeBudget * 0.9 ? 1 : 0;
    const isUnder55 = safeWork < safeBudget * 0.55 ? 1 : 0;

    this.over90Mask = ((this.over90Mask << 1) | isOver90) & AQ_MASK_24;
    this.under55Mask = ((this.under55Mask << 1) | isUnder55) & AQ_MASK_24;
    this.sampleCount = Math.min(AQ_WINDOW_SIZE, this.sampleCount + 1);

    if (this.cooldownRemainingMs > 0) {
      this.cooldownRemainingMs = Math.max(0, this.cooldownRemainingMs - safeElapsed);
      this.calmActiveMs = 0;
      return this.tier;
    }

    const over90Count = popcount24(this.over90Mask);
    const under55Count = popcount24(this.under55Mask);

    if (over90Count >= AQ_DEMOTE_OVER90_MIN && this.tier !== "frosted") {
      this.tier = this.tier === "full" ? "balanced" : "frosted";
      this.cooldownRemainingMs = AQ_COOLDOWN_MS;
      this.calmActiveMs = 0;
      return this.tier;
    }

    if (
      this.tier !== "full" &&
      this.sampleCount >= AQ_PROMOTE_UNDER55_MIN &&
      over90Count <= AQ_PROMOTE_OVER90_MAX &&
      under55Count >= AQ_PROMOTE_UNDER55_MIN
    ) {
      this.calmActiveMs += safeElapsed;
      if (this.calmActiveMs >= AQ_PROMOTE_SUSTAIN_MS) {
        this.tier = this.tier === "frosted" ? "balanced" : "full";
        this.calmActiveMs = 0;
      }
    } else {
      this.calmActiveMs = 0;
    }

    return this.tier;
  }
}

function popcount24(n: number): number {
  let x = n & AQ_MASK_24;
  let count = 0;
  while (x !== 0) {
    x &= x - 1;
    count += 1;
  }
  return count;
}

