/**
 * Apple Liquid Glass Optical & Viscous Capillary Mathematics
 *
 * Implements:
 * 1. Dynamic Snell's Law + Convex Dome SDF Displacement Map generation (SKILL.md §3, §4, §6.3)
 * 2. Progressive enhancement detection for Chromium SVG backdrop-filter (SKILL.md §3.6, §6.1)
 * 3. iPadOS Siri AI Viscous Screen-Edge Capillary Meniscus & Pinch-Off Physics
 */

export interface ViscousFrameState {
  /** Signed logical-pixel Y offset from resting floating position (+downward, -upward) */
  offsetY: number;
  /** Horizontal scale factor (volume-coupled with scaleY) */
  scaleX: number;
  /** Vertical scale factor (volume-coupled with scaleX) */
  scaleY: number;
  /** Overall opacity (1 during visible & stretching, fades to 0 once tucked into bezel) */
  opacity: number;
  /** Capillary bezel adhesion [0..1]: >0.14 forms continuous catenoid bridge; 0..0.14 recedes after pinch-off */
  adhesion: number;
  /** Signed droplet axial stretch [-0.2..+0.2] driving teardrop taper in SDF */
  stretch: number;
  /** iPadOS Siri / Apple Intelligence prismatic rim luminescence [0..1] */
  siriGlow: number;
  /** True once timeline has reached terminal steady state */
  settled: boolean;
}

export const VISCOUS_EMERGE_DURATION_MS = 580;
export const VISCOUS_RETRACT_DURATION_MS = 340;
export const VISCOUS_SNAP_TIME_MS = 215;
export const VISCOUS_HANDOFF_MS = 115;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Smoothly blends an interrupted in-flight viscous frame into a newly started phase
 * so rapid cursor/visibility reversals never teleport or snap discontinuously.
 */
export function blendViscousHandoff(
  from: ViscousFrameState | null,
  to: ViscousFrameState,
  elapsedMs: number,
  handoffMs = VISCOUS_HANDOFF_MS,
): ViscousFrameState {
  if (!from || handoffMs <= 0) return to;
  const t = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  if (t >= handoffMs) return to;

  const u = clamp(t / handoffMs, 0, 1);
  // Cubic-out handoff: fast initial convergence with C1-smooth arrival onto target curve
  const ease = 1 - Math.pow(1 - u, 3);

  return {
    offsetY: lerp(from.offsetY, to.offsetY, ease),
    scaleX: lerp(from.scaleX, to.scaleX, ease),
    scaleY: lerp(from.scaleY, to.scaleY, ease),
    opacity: lerp(from.opacity, to.opacity, ease),
    adhesion: lerp(from.adhesion, to.adhesion, ease),
    stretch: lerp(from.stretch, to.stretch, ease),
    siriGlow: lerp(from.siriGlow, to.siriGlow, ease),
    settled: false,
  };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function cubicHermite(p: number, y0: number, v0: number, y1: number, v1: number): number {
  const p2 = p * p;
  const p3 = p2 * p;
  const h00 = 2 * p3 - 3 * p2 + 1;
  const h10 = p3 - 2 * p2 + p;
  const h01 = -2 * p3 + 3 * p2;
  const h11 = p3 - p2;
  return h00 * y0 + h10 * v0 + h01 * y1 + h11 * v1;
}

/**
 * Evaluates the iPadOS Siri-style viscous screen-edge emergence & coalescent retraction
 * at `elapsedMs`.
 *
 * @param phase - "idle" (at rest), "emerging" (pulling out of bezel), or "retracting" (absorbing into bezel)
 * @param elapsedMs - Milliseconds elapsed since phase started
 * @param edgeSign - `+1` for top screen edge (pulls downward +Y), `-1` for bottom edge (pulls upward -Y)
 */
export function evaluateViscousTimeline(
  phase: "idle" | "emerging" | "retracting",
  elapsedMs: number,
  edgeSign: 1 | -1,
): ViscousFrameState {
  const t = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);

  if (phase === "idle") {
    return {
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: 1,
      adhesion: 0,
      stretch: 0,
      siriGlow: 0,
      settled: true,
    };
  }

  if (phase === "emerging") {
    if (t >= VISCOUS_EMERGE_DURATION_MS) {
      return {
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        adhesion: 0,
        stretch: 0,
        siriGlow: 0,
        settled: true,
      };
    }

    let axialY: number;
    let stretch: number;

    if (t <= VISCOUS_SNAP_TIME_MS) {
      // Stage 1 (0..215ms): Emerge from bezel & tug against viscous capillary tether
      const p = t / VISCOUS_SNAP_TIME_MS;
      axialY = cubicHermite(p, -52, 114, 1.5, 26);

      // Start wide/flat along bezel (-0.15), swell into peak vertical stretch (+0.145) right before pinch-off
      const rise = smoothstep(0.0, 0.78, p);
      const preSnapPeak = smoothstep(0.78, 1.0, p);
      stretch = -0.15 * (1 - rise) + 0.145 * rise - 0.01 * preSnapPeak;
    } else {
      // Stage 2 (215..580ms): Capillary neck snaps! Forward elastic overshoot + damped surface-tension jelly rebound
      const dt = (t - VISCOUS_SNAP_TIME_MS) / 1000; // 0 .. 0.365s
      const tailFade = 1 - smoothstep(0.25, 0.365, dt);
      const decay = Math.exp(-12.2 * dt) * tailFade;
      const omega = 19.5;
      const y0 = 1.5;
      const vSnap = 232.0; // Released surface-tension snap impulse (px/s)
      axialY = decay * (y0 * Math.cos(omega * dt) + ((vSnap + 12.2 * y0) / omega) * Math.sin(omega * dt));

      // Elongated drop (+0.135) snaps into oblate recoil (-0.068) then settles to 0
      const sDecay = Math.exp(-13.5 * dt) * tailFade;
      const sOmega = 23.0;
      stretch = sDecay * (0.135 * Math.cos(sOmega * dt) - 0.16 * Math.sin(sOmega * dt));
    }

    // Adhesion holds strong during stretch (0..160ms), pinches through critical 0.14 at ~215ms, fully retracts by 255ms
    let adhesion = 0;
    if (t < 155) {
      adhesion = 1.0 - 0.38 * smoothstep(0, 155, t);
    } else if (t < 258) {
      adhesion = 0.62 * (1 - smoothstep(155, 258, t));
    }

    // Siri prismatic rim luminescence blooms on pull and dissolves smoothly into pure glass after detach
    const siriIn = smoothstep(0, 75, t);
    const siriOut = 1 - smoothstep(205, 555, t);
    const siriGlow = clamp(siriIn * siriOut, 0, 1);

    // Volume-conserving 2D deformation: scaleX * scaleY ≈ 1
    const scaleY = clamp(1 + stretch, 0.78, 1.24);
    const scaleX = clamp(1 / Math.sqrt(scaleY) * (1 - stretch * 0.24), 0.84, 1.18);
    const opacity = smoothstep(0, 38, t);

    return {
      offsetY: axialY * edgeSign,
      scaleX,
      scaleY,
      opacity,
      adhesion,
      stretch,
      siriGlow,
      settled: false,
    };
  }

  // phase === "retracting" (0..340ms): Reach toward bezel -> capillary re-wet coalescence -> absorb into edge
  if (t >= VISCOUS_RETRACT_DURATION_MS) {
    return {
      offsetY: -58 * edgeSign,
      scaleX: 1.12,
      scaleY: 0.80,
      opacity: 0,
      adhesion: 0,
      stretch: -0.16,
      siriGlow: 0,
      settled: true,
    };
  }

  const u = t / VISCOUS_RETRACT_DURATION_MS;
  // Approach edge gently first (0..0.36), then accelerate suction into bezel once meniscus fuses (0.36..1.0).
  // C1 velocity continuity at u = 0.36: v1_left / 0.36 = -28 / 0.36 = -77.7778 = v0_right / 0.64 => v0_right = -49.7778
  const axialY =
    u < 0.36
      ? cubicHermite(u / 0.36, 0, -14, -9.5, -28)
      : cubicHermite((u - 0.36) / 0.64, -9.5, -49.7778, -58, -82);

  // Reach/elongate toward edge before contact, then flatten horizontally into bezel puddle
  const reach = Math.sin(clamp(u / 0.52, 0, 1) * Math.PI) * 0.085;
  const puddleFlatten = -0.18 * smoothstep(0.48, 1.0, u);
  const stretch = reach + puddleFlatten;

  // Capillary re-wetting surge as capsule approaches within ~8px of screen edge
  const adhesionIn = smoothstep(0.16, 0.44, u);
  const adhesionOut = 1 - smoothstep(0.84, 1.0, u);
  const adhesion = clamp(adhesionIn * adhesionOut, 0, 1);

  const siriGlow = clamp(Math.sin(smoothstep(0.12, 0.92, u) * Math.PI) * 0.62, 0, 1);
  const scaleY = clamp(1 + stretch, 0.78, 1.18);
  const scaleX = clamp(1 - stretch * 0.72, 0.88, 1.16);
  const opacity = 1 - smoothstep(0.74, 0.98, u);

  return {
    offsetY: axialY * edgeSign,
    scaleX,
    scaleY,
    opacity,
    adhesion,
    stretch,
    siriGlow,
    settled: false,
  };
}

/**
 * Computes the hourglass catenoid bridge waist half-width (in logical px) for a given adhesion [0..1].
 * Crosses <= 0 cleanly below adhesion = 0.14 to model Rayleigh-Plateau capillary pinch-off.
 */
export function computeCapillaryWaistHalfWidth(capsuleHalfWidth: number, adhesion: number): number {
  const a = clamp(adhesion, 0, 1);
  if (a <= 0.001) return -8;
  const normalized = (a - 0.14) / 0.86;
  if (normalized <= 0) {
    return normalized * 24; // Negative -> cleanly pinched into two separate receding meniscus tips
  }
  return capsuleHalfWidth * 0.44 * Math.pow(normalized, 1.18);
}

/**
 * Progressive enhancement detector for Chromium SVG `backdrop-filter: url(#...)` (SKILL.md §3.6 & §6.1).
 * Safari and Firefox drop the entire `backdrop-filter` declaration if `url()` is included.
 */
export function detectChromiumSvgBackdropSupport(
  userAgent: string,
  hasWindowChrome: boolean,
): boolean {
  if (!userAgent && !hasWindowChrome) return false;
  const isIOS = /iPhone|iPad|iPod/i.test(userAgent);
  if (isIOS) return false;
  const isFirefox = /Firefox|FxiOS/i.test(userAgent);
  if (isFirefox) return false;
  const hasChromiumToken = /Chrome|Chromium|Edg|Electron/i.test(userAgent);
  const stripped = userAgent.replace(/Chrome|Chromium|Edg|Electron/gi, "");
  const isPureSafari = /Safari/i.test(stripped) && !hasChromiumToken;
  if (isPureSafari) return false;
  return Boolean(hasChromiumToken || hasWindowChrome);
}

/**
 * Enhanced Snell's Law + Convex Dome edge refraction curve (SKILL.md §6.3).
 * @param sdf - Signed distance inside rounded rectangle (`-bezel <= sdf <= 0`)
 * @param bezel - Bezel thickness in pixels (`> 0`)
 * @param ior - Index of refraction (default Crown Glass `1.5`)
 * @returns Normalized displacement magnitude in `[0, 1]`
 */
export function computeEnhancedSnellStrength(sdf: number, bezel: number, ior = 1.5): number {
  if (bezel <= 0 || sdf > 0 || sdf < -bezel) return 0;
  const t = clamp(1 - -sdf / bezel, 0, 1); // 0 at flat core boundary -> 1 at outer rim
  const theta = Math.asin(Math.min(0.985, t));
  const theta2 = Math.asin(Math.sin(theta) / Math.max(1.01, ior));
  const snell = Math.tan(theta - theta2);
  const dome = Math.pow(t, 1.35);
  return clamp(snell * 1.15 + dome * 0.45, 0, 1);
}

/**
 * Pure RGBA buffer generator for Dynamic Snell's Law SVG Displacement Map (SKILL.md §3, §4, §6.3).
 * Neutral flat interior & exterior encode `(128, 128, 128, 255)`.
 * Curved bezel encodes normal-projected inward refraction in R (X) and G (Y).
 */
export function generateDisplacementRgbaBuffer(
  cw: number,
  ch: number,
  cr: number,
  cb: number,
): Uint8ClampedArray {
  const width = Math.max(2, Math.round(cw));
  const height = Math.max(2, Math.round(ch));
  const radius = clamp(cr, 0, Math.min(width, height) * 0.5);
  const bezel = Math.max(1, cb);

  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;

  for (let y = 0; y < height; y++) {
    const dy = y + 0.5 - cy;
    const qy = Math.abs(dy) - (cy - radius);
    const outY = Math.max(qy, 0);

    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const dx = x + 0.5 - cx;
      const qx = Math.abs(dx) - (cx - radius);
      const outX = Math.max(qx, 0);

      const outLen = Math.hypot(outX, outY);
      const sdf = outLen + Math.min(Math.max(qx, qy), 0) - radius;

      if (sdf > 0 || sdf < -bezel) {
        data[idx] = 128;
        data[idx + 1] = 128;
        data[idx + 2] = 128;
        data[idx + 3] = 255;
        continue;
      }

      let nx = 0;
      let ny = 0;
      if (outLen > 0.0001) {
        nx = (Math.sign(dx) * outX) / outLen;
        ny = (Math.sign(dy) * outY) / outLen;
      } else if (qx > qy) {
        nx = dx < 0 ? -1 : 1;
      } else {
        ny = dy < 0 ? -1 : 1;
      }

      const strength = computeEnhancedSnellStrength(sdf, bezel, 1.5);

      data[idx] = Math.round(clamp(128 - nx * strength * 127, 0, 255));
      data[idx + 1] = Math.round(clamp(128 - ny * strength * 127, 0, 255));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  return data;
}
