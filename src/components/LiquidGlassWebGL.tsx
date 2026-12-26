import React, { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BackdropRefreshRate, InkMode } from "../types/ipc";
import type { SpectrumStore } from "../hooks/useCapsuleBackend";
import {
  computeBackdropPollSchedule,
  stepOpticalLumaState,
} from "../utils/capsuleLogic";

// Binary IPC protocol flags (must match src-tauri/src/backdrop_capture.rs)
const FLAGS_FULL_FRAME = 0;
const FLAGS_UNCHANGED = 1;
const FLAGS_HIDDEN = 2;
const FLAGS_PIXEL_BGRA = 1 << 8;

/** Extra transparent optical bleed around capsule so WebGL renders the viscous bezel bridge */
export const WEBGL_BLEED_X = 28;
export const WEBGL_BLEED_Y = 30;

export interface OpticalBackdropState {
  inkMode: InkMode;
  avgLuma: number;
  hasLiveBackdrop: boolean;
}

export interface ViscousShaderParams {
  /** -1 for top screen edge, +1 for bottom screen edge, 0 for detached/none */
  edgeSide: -1 | 0 | 1;
  /** Capillary bezel adhesion [0..1] */
  adhesion: number;
  /** Signed axial droplet stretch [-0.2..+0.2] */
  stretch: number;
  /** Siri / Apple Intelligence prismatic rim luminescence [0..1] */
  siriGlow: number;
}

interface BackdropSnapshot {
  width: number;
  height: number;
  pixels: Uint8Array | null;
  isBgra: boolean;
  frameVersion: number;
  avgLuma: number;
  inkMode: InkMode;
  hasLiveBackdrop: boolean;
}

type BackdropSubscriber = (snap: BackdropSnapshot) => void;

/**
 * Shared singleton desktop backdrop capture stream.
 * Uses adaptive self-scheduling polling (30Hz / 60Hz / Display Max VSync while active,
 * automatically stepping down to 10Hz when the background is static) and
 * polls `capture_backdrop_frame` ONLY while at least one visible WebGL surface is subscribed.
 * Guarantees 0.00% CPU/GPU usage when capsule is hidden off-screen.
 */
class BackdropStream {
  private subscribers = new Set<BackdropSubscriber>();
  private timerId: number | null = null;
  private rafId: number | null = null;
  private inFlight = false;
  private pendingImmediatePoll = false;
  private consecutiveErrors = 0;
  private pendingSpikeCount = 0;
  private motionBoostUntil = 0;
  private lastChangeAt = 0;
  private refreshMode: BackdropRefreshRate = "60hz";
  private displayMaxHz = 60;
  private lastFrameHash = 0;
  private lastFrameW = 0;
  private lastFrameH = 0;
  private visibilityBound = false;

  private snap: BackdropSnapshot = {
    width: 0,
    height: 0,
    pixels: null,
    isBgra: false,
    frameVersion: 0,
    avgLuma: 0.22,
    inkMode: "light",
    hasLiveBackdrop: false,
  };

  private nowMs(): number {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  private handleVisibilityChange = () => {
    if (typeof document === "undefined") return;
    if (document.hidden) {
      this.stopTimer();
    } else if (this.subscribers.size > 0) {
      this.consecutiveErrors = 0;
      this.lastChangeAt = this.nowMs();
      this.pollNow();
    }
  };

  public setRefreshConfig(mode: BackdropRefreshRate, displayMaxHz?: number) {
    const nextDisplayHz =
      typeof displayMaxHz === "number" && Number.isFinite(displayMaxHz)
        ? Math.max(30, Math.min(360, Math.round(displayMaxHz)))
        : this.displayMaxHz;
    const changed = this.refreshMode !== mode || this.displayMaxHz !== nextDisplayHz;
    this.refreshMode = mode;
    this.displayMaxHz = nextDisplayHz;
    if (
      changed &&
      this.subscribers.size > 0 &&
      (typeof document === "undefined" || !document.hidden)
    ) {
      this.lastChangeAt = this.nowMs();
      this.pollNow();
    }
  }

  public setMotionBoost(durationMs: number) {
    if (durationMs <= 0) return;
    const now = this.nowMs();
    this.motionBoostUntil = Math.max(this.motionBoostUntil, now + durationMs);
  }

  public pollNow() {
    if (this.subscribers.size === 0) return;
    if (typeof document !== "undefined" && document.hidden) return;
    this.consecutiveErrors = 0;
    this.lastChangeAt = this.nowMs();
    this.stopTimer();
    if (this.inFlight) {
      this.pendingImmediatePoll = true;
      return;
    }
    void this.pollOnce();
  }

  public getSnapshot(): BackdropSnapshot {
    return this.snap;
  }

  public subscribe(fn: BackdropSubscriber): () => void {
    this.subscribers.add(fn);
    if (!this.visibilityBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      this.visibilityBound = true;
    }

    if (this.snap.hasLiveBackdrop) {
      fn(this.snap);
    }

    if (this.subscribers.size === 1 && (typeof document === "undefined" || !document.hidden)) {
      this.consecutiveErrors = 0;
      this.lastChangeAt = this.nowMs();
      this.pollNow();
    }

    return () => {
      this.subscribers.delete(fn);
      if (this.subscribers.size === 0) {
        this.pendingImmediatePoll = false;
        this.stopTimer();
      }
    };
  }

  private scheduleNextPoll(elapsedMs: number) {
    if (this.subscribers.size === 0) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof window === "undefined") return;

    this.stopTimer();
    if (this.pendingImmediatePoll) {
      this.pendingImmediatePoll = false;
      this.timerId = window.setTimeout(() => {
        this.timerId = null;
        void this.pollOnce();
      }, 2);
      return;
    }

    if (this.consecutiveErrors >= 6) {
      const backoff = Math.min(5000, 250 * 2 ** Math.min(4, this.consecutiveErrors - 5));
      this.timerId = window.setTimeout(() => {
        this.timerId = null;
        void this.pollOnce();
      }, backoff);
      return;
    }

    const now = this.nowMs();
    const schedule = computeBackdropPollSchedule({
      mode: this.refreshMode,
      displayMaxHz: this.displayMaxHz,
      isMotionBoost: now < this.motionBoostUntil,
      msSinceLastChange: Math.max(0, now - this.lastChangeAt),
      hasLiveBackdrop: this.snap.hasLiveBackdrop,
    });

    if (schedule.useRaf && typeof window.requestAnimationFrame === "function") {
      this.rafId = window.requestAnimationFrame(() => {
        this.rafId = null;
        void this.pollOnce();
      });
      return;
    }

    const delay = Math.max(4, Math.round(schedule.intervalMs - elapsedMs));
    this.timerId = window.setTimeout(() => {
      this.timerId = null;
      void this.pollOnce();
    }, delay);
  }

  private stopTimer() {
    if (typeof window === "undefined") return;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private notifyAll() {
    for (const sub of this.subscribers) {
      sub(this.snap);
    }
  }

  private updateLumaAndInk(rawLuma: number, isFirstFrame: boolean): boolean {
    const result = stepOpticalLumaState(
      {
        avgLuma: this.snap.avgLuma,
        inkMode: this.snap.inkMode,
        pendingSpikeCount: this.pendingSpikeCount,
      },
      rawLuma,
      isFirstFrame,
    );
    this.snap.avgLuma = result.state.avgLuma;
    this.snap.inkMode = result.state.inkMode;
    this.pendingSpikeCount = result.state.pendingSpikeCount;
    return result.changed;
  }

  private async pollOnce(): Promise<void> {
    if (this.inFlight || this.subscribers.size === 0) return;
    if (typeof document !== "undefined" && document.hidden) return;

    this.inFlight = true;
    const startedAt = this.nowMs();
    try {
      const raw = await invoke<ArrayBuffer | Uint8Array | number[]>("capture_backdrop_frame");
      this.consecutiveErrors = 0;

      let buf: ArrayBufferLike | null = null;
      let byteOffset = 0;
      let byteLength = 0;
      if (raw instanceof ArrayBuffer) {
        buf = raw;
        byteLength = raw.byteLength;
      } else if (raw instanceof Uint8Array) {
        buf = raw.buffer;
        byteOffset = raw.byteOffset;
        byteLength = raw.byteLength;
      } else if (Array.isArray(raw) && raw.length >= 16) {
        const u8 = new Uint8Array(raw);
        buf = u8.buffer;
        byteLength = u8.byteLength;
      }

      if (!buf || byteLength < 16) return;

      const dv = new DataView(buf, byteOffset, byteLength);
      const width = dv.getUint32(0, true);
      const height = dv.getUint32(4, true);
      const avgLuma = dv.getFloat32(8, true);
      const flags = dv.getUint32(12, true);
      const frameType = flags & 0xff;
      const isBgra = (flags & FLAGS_PIXEL_BGRA) !== 0;

      if (frameType === FLAGS_HIDDEN) {
        this.lastChangeAt = 0;
        return;
      }

      if (frameType === FLAGS_UNCHANGED) {
        if (this.snap.hasLiveBackdrop && this.updateLumaAndInk(avgLuma, false)) {
          this.notifyAll();
        }
        return;
      }

      if (frameType === FLAGS_FULL_FRAME && width > 0 && height > 0) {
        const expectedBytes = width * height * 4;
        if (byteLength < 16 + expectedBytes) return;

        const pixels = new Uint8Array(buf, byteOffset + 16, expectedBytes);
        // Fast sampled FNV-1a fingerprint so identical full frames skip texImage2D & redraw
        let hash = 2166136261;
        const stride = Math.max(4, ((expectedBytes / 128) | 0) & ~3);
        for (let i = 0; i < expectedBytes; i += stride) {
          hash ^= pixels[i];
          hash = Math.imul(hash, 16777619);
        }
        const isFirst = !this.snap.hasLiveBackdrop;
        if (
          !isFirst &&
          width === this.lastFrameW &&
          height === this.lastFrameH &&
          hash === this.lastFrameHash
        ) {
          if (this.updateLumaAndInk(avgLuma, false)) {
            this.notifyAll();
          }
          return;
        }

        this.lastFrameW = width;
        this.lastFrameH = height;
        this.lastFrameHash = hash;
        this.lastChangeAt = this.nowMs();
        this.snap.width = width;
        this.snap.height = height;
        this.snap.pixels = pixels;
        this.snap.isBgra = isBgra;
        this.snap.frameVersion += 1;
        this.snap.hasLiveBackdrop = true;
        this.updateLumaAndInk(avgLuma, isFirst);
        this.notifyAll();
      }
    } catch {
      this.consecutiveErrors += 1;
    } finally {
      this.inFlight = false;
      const elapsed = this.nowMs() - startedAt;
      this.scheduleNextPoll(elapsed);
    }
  }
}

const backdropStream = new BackdropStream();

export function configureBackdropRefreshRate(
  mode: BackdropRefreshRate,
  displayMaxHz?: number,
): void {
  backdropStream.setRefreshConfig(mode, displayMaxHz);
}

const VERTEX_SHADER_SRC = `#version 300 es
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

uniform sampler2D u_backdrop;
uniform vec2 u_canvasPx;
uniform vec2 u_canvasSize;
uniform vec2 u_capsuleCenter;
uniform vec2 u_size;
uniform float u_dpr;
uniform float u_radius;
uniform float u_bezelWidth;
uniform float u_refractStrength;
uniform float u_frostRadius;
uniform vec4 u_winUvRect;
uniform vec2 u_winSize;
uniform float u_lightEnv;
uniform float u_isBgra;
uniform vec2 u_mouse;
uniform float u_mouseActive;
uniform vec3 u_tintColor;
uniform float u_tintStrength;
uniform float u_bassPulse;

// iPadOS Siri AI Viscous Screen-Edge Capillary Detachment Uniforms
uniform float u_edgeSide;
uniform float u_bezelLineY;
uniform float u_adhesion;
uniform float u_stretch;
uniform float u_siriGlow;
uniform float u_time;

out vec4 outColor;

float sdRoundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - (halfSize - vec2(r));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec2 gradRoundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - (halfSize - vec2(r));
  vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
  if (q.x > 0.0 && q.y > 0.0) {
    return s * normalize(q);
  }
  return (q.x > q.y) ? vec2(s.x, 0.0) : vec2(0.0, s.y);
}

float sminQuad(float a, float b, float k) {
  if (k <= 0.001) return min(a, b);
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

// Composite Signed Distance Field: Floating Capsule + Viscous Capillary Catenoid Bezel Tether
float sdScene(vec2 p, vec2 halfSize, float r) {
  // Subtle hanging-droplet taper while pulled against viscous adhesion
  float pullAxis = clamp((p.y / max(halfSize.y, 1.0)) * (-u_edgeSide), -1.4, 1.4);
  float dropTaper = clamp(1.0 + u_stretch * (0.095 * pullAxis), 0.78, 1.24);
  vec2 pCap = vec2(p.x / dropTaper, p.y);
  float dCap = sdRoundedBox(pCap, halfSize, r) * min(dropTaper, 1.0);

  if (abs(u_edgeSide) < 0.5 || u_adhesion <= 0.002) {
    return dCap;
  }

  // Signed distance inward from the physical screen edge (+ into screen, 0 on bezel)
  float distFromBezel = (u_edgeSide < 0.0) ? (p.y - u_bezelLineY) : (u_bezelLineY - p.y);

  // 1. Wetting meniscus reservoir lip anchored along screen bezel
  float footHalfW = halfSize.x * mix(0.22, 0.82, u_adhesion);
  float lipProtrude = mix(-3.5, 2.8, smoothstep(0.02, 0.42, u_adhesion));
  float dAnchor = sdRoundedBox(
    vec2(p.x, distFromBezel - (lipProtrude - 14.0)),
    vec2(max(footHalfW, 4.0), 14.0),
    5.0
  );

  float kBezel = u_adhesion * 18.5;
  float dMerged = sminQuad(dCap, dAnchor, kBezel);

  // 2. Hourglass Catenoid Liquid Bridge (pinches cleanly at waist when adhesion crosses 0.14)
  float capTrailDist = (u_edgeSide < 0.0)
    ? ((-halfSize.y) - u_bezelLineY)
    : (u_bezelLineY - halfSize.y);

  float pinchNorm = (u_adhesion - 0.14) / 0.86;
  if (pinchNorm > 0.0 && capTrailDist > -r * 0.68) {
    float spanStart = -2.0;
    float spanEnd = max(capTrailDist + r * 0.58, spanStart + 4.0);
    float u = clamp((distFromBezel - spanStart) / (spanEnd - spanStart), 0.0, 1.0);

    // Hyperbolic catenoid profile: wide at bezel & capsule, narrow hourglass waist at u = 0.48
    float du = (u - 0.48) * 2.38;
    float catenoid = (0.5 * (exp(du) + exp(-du))) / 1.72;

    float waistHalfW = halfSize.x * 0.43 * pow(pinchNorm, 1.12);
    float localHalfW = max(1.4, waistHalfW * (0.56 + 0.84 * catenoid));

    float midSpan = 0.5 * (spanStart + spanEnd);
    float halfSpan = 0.5 * (spanEnd - spanStart);
    float dyNeck = abs(distFromBezel - midSpan) - halfSpan;
    float dxNeck = abs(p.x) - localHalfW;
    float dNeck = length(max(vec2(dxNeck, dyNeck), 0.0)) + min(max(dxNeck, dyNeck), 0.0);

    float kNeck = mix(4.0, 15.5, pinchNorm);
    dMerged = sminQuad(dMerged, dNeck, kNeck);
  }

  return max(dMerged, -distFromBezel - 1.0);
}

vec2 gradScene(vec2 p, vec2 halfSize, float r) {
  if (abs(u_edgeSide) < 0.5 || u_adhesion <= 0.002) {
    return gradRoundedBox(p, halfSize, r);
  }
  const float eps = 0.85;
  float dx = sdScene(p + vec2(eps, 0.0), halfSize, r) - sdScene(p - vec2(eps, 0.0), halfSize, r);
  float dy = sdScene(p + vec2(0.0, eps), halfSize, r) - sdScene(p - vec2(0.0, eps), halfSize, r);
  float len = length(vec2(dx, dy));
  return (len > 0.0001) ? (vec2(dx, dy) / len) : vec2(0.0, -1.0);
}

vec3 sampleBackdrop(vec2 uv, float lod) {
  vec3 c = textureLod(u_backdrop, uv, lod).rgb;
  return (u_isBgra > 0.5) ? c.bgr : c;
}

// 5-tap hardware-mipmapped optical diffusion with prismatic center dispersion (7 textureLod vs 21)
vec3 sampleFrostedChromatic(vec2 uvR, vec2 uvG, vec2 uvB, vec2 texelSize, float lod) {
  vec2 minUv = vec2(0.002);
  vec2 maxUv = vec2(0.998);
  vec2 s = texelSize * exp2(lod) * 0.62;

  float r = sampleBackdrop(clamp(uvR, minUv, maxUv), lod).r * 0.36;
  float g = sampleBackdrop(clamp(uvG, minUv, maxUv), lod).g * 0.36;
  float b = sampleBackdrop(clamp(uvB, minUv, maxUv), lod).b * 0.36;

  vec3 c0 = sampleBackdrop(clamp(uvG + vec2( s.x,  s.y), minUv, maxUv), lod);
  vec3 c1 = sampleBackdrop(clamp(uvG + vec2(-s.x,  s.y), minUv, maxUv), lod);
  vec3 c2 = sampleBackdrop(clamp(uvG + vec2( s.x, -s.y), minUv, maxUv), lod);
  vec3 c3 = sampleBackdrop(clamp(uvG + vec2(-s.x, -s.y), minUv, maxUv), lod);
  return vec3(r, g, b) + (c0 + c1 + c2 + c3) * 0.16;
}

// Apple Intelligence / Siri flowing multi-chromatic spectrum
vec3 siriPrismPalette(float phase) {
  vec3 c1 = vec3(0.22, 0.74, 0.98); // Cyan-Sky
  vec3 c2 = vec3(0.62, 0.42, 0.99); // Electric Violet
  vec3 c3 = vec3(0.96, 0.32, 0.68); // Rose Magenta
  vec3 c4 = vec3(0.99, 0.64, 0.24); // Warm Coral-Gold
  float f = fract(phase) * 4.0;
  if (f < 1.0) return mix(c1, c2, smoothstep(0.0, 1.0, f));
  if (f < 2.0) return mix(c2, c3, smoothstep(0.0, 1.0, f - 1.0));
  if (f < 3.0) return mix(c3, c4, smoothstep(0.0, 1.0, f - 2.0));
  return mix(c4, c1, smoothstep(0.0, 1.0, f - 3.0));
}

void main() {
  // Top-left canvas UV: (0,0) = top-left of expanded canvas, (1,1) = bottom-right
  vec2 canvasUv = vec2(
    gl_FragCoord.x / u_canvasPx.x,
    1.0 - (gl_FragCoord.y / u_canvasPx.y)
  );
  vec2 canvasPos = canvasUv * u_canvasSize;

  vec2 halfSize = max(u_size * 0.5, vec2(2.0));
  float r = min(u_radius, min(halfSize.x, halfSize.y));
  vec2 p = canvasPos - u_capsuleCenter;

  float sd = sdScene(p, halfSize, r);
  float aa = max(0.75 / u_dpr, 0.45);
  float alpha = 1.0 - smoothstep(-aa, aa, sd);
  if (alpha <= 0.001) discard;

  // Capsule-normalized local UV (0..1 inside the capsule body; extends outside in meniscus neck)
  vec2 capUv = (p + halfSize) / max(u_size, vec2(1.0));

  float depth = max(-sd, 0.0);
  float bw = min(u_bezelWidth, min(halfSize.x, halfSize.y) * 0.92);

  // SKILL.md §6.3: Enhanced Snell's Law + Smooth Convex Lens Bezel Profile
  float t = clamp(1.0 - depth / max(bw, 1.0), 0.0, 1.0);
  float domeCurve = pow(t, 1.28);
  float theta = asin(min(0.982, domeCurve));

  vec2 n2 = gradScene(p, halfSize, r);
  float sinT = sin(theta);
  float cosT = cos(theta);
  vec3 N = normalize(vec3(n2 * sinT, cosT));

  // SKILL.md §6.4: Thick-Glass 3D Snell's Law Refraction + 1.12x / 1.00x / 0.88x Prismatic RGB Dispersion
  vec3 I = vec3(0.0, 0.0, -1.0);
  vec3 TR = refract(I, N, 1.0 / 1.468);
  vec3 TG = refract(I, N, 1.0 / 1.520);
  vec3 TB = refract(I, N, 1.0 / 1.582);

  float domeBoost = 1.0 + 0.36 * pow(t, 1.35);
  float slabZ = (u_refractStrength + u_bassPulse * 3.5) * (0.44 + 0.56 * cosT) * domeBoost;
  vec2 invWin = 1.0 / max(u_winSize, vec2(1.0));
  vec2 baseWinUv = u_winUvRect.xy + canvasUv * u_winUvRect.zw;

  vec2 dispG = (TG.xy / max(abs(TG.z), 0.16)) * slabZ * invWin;
  vec2 dispR = (TR.xy / max(abs(TR.z), 0.16)) * (slabZ * 0.88) * invWin;
  vec2 dispB = (TB.xy / max(abs(TB.z), 0.16)) * (slabZ * 1.12) * invWin;

  vec2 uvR = baseWinUv + dispR;
  vec2 uvG = baseWinUv + dispG;
  vec2 uvB = baseWinUv + dispB;

  // Higher central optical diffusion for crisp text legibility, clarifying to razor-sharp 0.14 LOD in curved bezel
  float centerLod = clamp(log2(max(u_frostRadius, 1.0)) * 0.92 + 0.55, 0.45, 2.55);
  float lod = mix(centerLod, 0.14, smoothstep(0.28, 0.90, t));
  vec2 texelSize = 1.0 / max(vec2(textureSize(u_backdrop, 0)), vec2(1.0));
  vec3 glass = sampleFrostedChromatic(uvR, uvG, uvB, texelSize, lod);

  // SKILL.md §2: High Chroma Saturation Gain (+32% optical vibrancy) + slight brightness lift
  float pixLuma = dot(glass, vec3(0.2126, 0.7152, 0.0722));
  glass = clamp(mix(vec3(pixLuma), glass, 1.32) * 1.02, 0.0, 1.0);

  // Adaptive frosted-glass body opacity synchronized directly with inkMode (zero white-on-white dead zone)
  float lightEnv = clamp(u_lightEnv, 0.0, 1.0);
  vec3 darkBody = mix(glass, vec3(0.06, 0.07, 0.11), mix(0.46, 0.16, t));
  vec3 lightBody = mix(glass, vec3(0.95, 0.97, 1.0), mix(0.36, 0.12, t));
  glass = mix(darkBody, lightBody, lightEnv);

  // Dynamic/ambient tint absorption
  glass = mix(glass, u_tintColor, u_tintStrength * (1.0 - 0.50 * t) * (1.0 - 0.30 * lightEnv));

  // SKILL.md §2 Layer 2: Oblique Top-Left Mirror Specular Sheen (120% 90% at 15% 0%)
  vec2 sheenDelta = (capUv - vec2(0.15, 0.0)) / vec2(1.20, 0.90);
  float obliqueSheen = exp(-dot(sheenDelta, sheenDelta) * 2.4) * mix(0.085, 0.045, lightEnv);
  glass += vec3(obliqueSheen);

  // Total Internal Reflection (TIR) inner optical contour just inside bezel shoulder
  float tirInner = exp(-pow((depth - 2.4) / 1.45, 2.0));
  glass *= (1.0 - tirInner * mix(0.075, 0.085, lightEnv));

  // SKILL.md §2 Four-Layer Specular Rim Architecture:
  // 1. Top Specular Rim + 2. Bottom Fresnel Rim + 3. Full-perimeter Fresnel & Key/Rim + 4. Mouse 3D Specular
  vec3 V = vec3(0.0, 0.0, 1.0);
  float bezelMask = smoothstep(0.28, 0.94, t);
  float fresnel = pow(1.0 - clamp(N.z, 0.0, 1.0), 3.8) * bezelMask;

  vec3 L_key = normalize(vec3(-0.44, -0.70, 0.56));
  vec3 L_rim = normalize(vec3(0.42, 0.66, 0.62));
  float specKey = pow(max(dot(N, normalize(L_key + V)), 0.0), 56.0) * bezelMask;
  float specRim = pow(max(dot(N, normalize(L_rim + V)), 0.0), 34.0) * bezelMask * 0.45;

  float topRimMask = clamp(-n2.y, 0.0, 1.0);
  float bottomRimMask = clamp(n2.y, 0.0, 1.0);
  float topSpecularRim = exp(-pow(depth / 1.05, 2.0)) * (0.28 + 0.72 * pow(topRimMask, 1.3));
  float bottomFresnelRim = exp(-pow(depth / 1.10, 2.0)) * 0.30 * pow(bottomRimMask, 1.4);

  // Mouse-reactive 3D point-light highlight
  vec2 aspect = vec2(u_size.x / max(u_size.y, 1.0), 1.0);
  vec2 mDelta = (u_mouse - clamp(capUv, vec2(-0.3), vec2(1.3))) * aspect;
  vec3 L_mouse = normalize(vec3(mDelta * 1.9, 0.52));
  float mouseBezelSpec = pow(max(dot(N, normalize(L_mouse + V)), 0.0), 42.0) * bezelMask;
  float mouseFaceGlow = exp(-dot(mDelta, mDelta) * 4.6) * (0.05 * (1.0 - 0.55 * lightEnv));
  float mouseSpec = u_mouseActive * (mouseBezelSpec * 0.40 + mouseFaceGlow);

  float specEnergy = fresnel * mix(0.28, 0.17, lightEnv)
                   + specKey * mix(0.60, 0.40, lightEnv)
                   + specRim * mix(0.34, 0.22, lightEnv)
                   + topSpecularRim * mix(0.54, 0.36, lightEnv)
                   + bottomFresnelRim * mix(0.32, 0.18, lightEnv)
                   + mouseSpec;
  float compressedSpec = 1.0 - exp(-specEnergy * 1.18);
  glass = mix(glass, vec3(1.0), clamp(compressedSpec, 0.0, 0.86));

  // iPadOS Siri / Apple Intelligence Viscous Emergence Prismatic Luminescence
  if (u_siriGlow > 0.002) {
    float capBoxOnly = sdRoundedBox(p, halfSize, r);
    // Intensify inside the stretching capillary meniscus neck & along the curved outer bezel rim
    float inNeckMask = smoothstep(-3.0, 7.0, capBoxOnly);
    float siriRimMask = max(pow(t, 1.55) * 0.78, inNeckMask * 0.95);
    float wavePhase = capUv.x * 0.85 - u_time * 0.55 + inNeckMask * 0.22;
    vec3 siriCol = siriPrismPalette(wavePhase);
    float siriAmt = u_siriGlow * siriRimMask * mix(0.58, 0.44, lightEnv);
    glass = clamp(mix(glass, siriCol, siriAmt * 0.55) + siriCol * (siriAmt * 0.34), 0.0, 1.0);
  }

  // Crisp 0.85px outer meniscus contrast line on bright white backgrounds
  float dirKey = clamp(dot(n2, normalize(vec2(-0.48, -0.78))), 0.0, 1.0);
  float crispEdge = exp(-pow(depth / 0.85, 2.0)) * lightEnv * 0.13;
  glass = mix(glass, vec3(0.10, 0.12, 0.16), crispEdge * (1.0 - dirKey * 0.72));

  glass = clamp(glass, 0.0, 1.0);
  outColor = vec4(glass * alpha, alpha);
}
`;

function parseCssColorToRgb01(color: string): [number, number, number] {
  const rgbMatch = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbMatch) {
    return [
      Math.max(0, Math.min(1, Number(rgbMatch[1]) / 255)),
      Math.max(0, Math.min(1, Number(rgbMatch[2]) / 255)),
      Math.max(0, Math.min(1, Number(rgbMatch[3]) / 255)),
    ];
  }
  const hexMatch = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (hexMatch) {
    const hex = hexMatch[1];
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  return [0.49, 0.83, 0.99];
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

interface UniformLocations {
  backdrop: WebGLUniformLocation | null;
  canvasPx: WebGLUniformLocation | null;
  canvasSize: WebGLUniformLocation | null;
  capsuleCenter: WebGLUniformLocation | null;
  size: WebGLUniformLocation | null;
  dpr: WebGLUniformLocation | null;
  radius: WebGLUniformLocation | null;
  bezelWidth: WebGLUniformLocation | null;
  refractStrength: WebGLUniformLocation | null;
  frostRadius: WebGLUniformLocation | null;
  winUvRect: WebGLUniformLocation | null;
  winSize: WebGLUniformLocation | null;
  lightEnv: WebGLUniformLocation | null;
  isBgra: WebGLUniformLocation | null;
  mouse: WebGLUniformLocation | null;
  mouseActive: WebGLUniformLocation | null;
  tintColor: WebGLUniformLocation | null;
  tintStrength: WebGLUniformLocation | null;
  bassPulse: WebGLUniformLocation | null;
  edgeSide: WebGLUniformLocation | null;
  bezelLineY: WebGLUniformLocation | null;
  adhesion: WebGLUniformLocation | null;
  stretch: WebGLUniformLocation | null;
  siriGlow: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
}

export interface LiquidGlassWebGLProps {
  surfaceRef?: React.RefObject<HTMLElement | null>;
  borderRadius: number;
  bezelWidth: number;
  refractStrength: number;
  frostRadius: number;
  tintColor: string;
  tintStrength: number;
  bassPulse?: number;
  /** Optional zero-rerender spectrum store for live bassPulse modulation */
  spectrumStore?: SpectrumStore;
  isPlaying?: boolean;
  /** Live mutable mouse ref (zero React re-renders on mousemove) */
  mouseNormRef: React.MutableRefObject<{ x: number; y: number; active: boolean }>;
  /** Imperative wake handle populated by LiquidGlassWebGL so parent can wake rAF without setState */
  wakeDrawRef?: React.MutableRefObject<((extendMotionMs?: number) => void) | null>;
  /** Live mutable ref read directly at 60/120fps during viscous bezel pull & snap */
  viscousRef?: React.MutableRefObject<ViscousShaderParams>;
  enableEdgeBleed?: boolean;
  paused?: boolean;
  motionNonce?: number;
  hidden?: boolean;
  onOpticalStateChange?: (state: OpticalBackdropState) => void;
  onWebGLStatusChange?: (status: "ready" | "context-lost" | "unavailable") => void;
}

const DEFAULT_VISCOUS: ViscousShaderParams = {
  edgeSide: 0,
  adhesion: 0,
  stretch: 0,
  siriGlow: 0,
};

const MAX_WEBGL_DPR = 1.25;

export const LiquidGlassWebGL: React.FC<LiquidGlassWebGLProps> = React.memo(({
  surfaceRef,
  borderRadius,
  bezelWidth,
  refractStrength,
  frostRadius,
  tintColor,
  tintStrength,
  bassPulse = 0,
  spectrumStore,
  isPlaying = false,
  mouseNormRef,
  wakeDrawRef,
  viscousRef,
  enableEdgeBleed = false,
  paused = false,
  motionNonce = 0,
  hidden = false,
  onOpticalStateChange,
  onWebGLStatusChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tintRgb = useMemo(() => parseCssColorToRgb01(tintColor), [tintColor]);
  const liveBassPulseRef = useRef<number>(bassPulse);
  if (!spectrumStore) {
    liveBassPulseRef.current = bassPulse;
  } else if (!isPlaying) {
    liveBassPulseRef.current = 0;
  }

  const pausedRef = useRef<boolean>(paused);
  pausedRef.current = paused;

  const propsRef = useRef({
    surfaceRef,
    viscousRef,
    mouseNormRef,
    borderRadius,
    bezelWidth,
    refractStrength,
    frostRadius,
    tintRgb,
    tintStrength,
  });

  propsRef.current = {
    surfaceRef,
    viscousRef,
    mouseNormRef,
    borderRadius,
    bezelWidth,
    refractStrength,
    frostRadius,
    tintRgb,
    tintStrength,
  };

  const callbacksRef = useRef({ onOpticalStateChange, onWebGLStatusChange });
  callbacksRef.current = { onOpticalStateChange, onWebGLStatusChange };

  const glStateRef = useRef<{
    gl: WebGL2RenderingContext | null;
    program: WebGLProgram | null;
    vao: WebGLVertexArrayObject | null;
    texture: WebGLTexture | null;
    uniforms: UniformLocations | null;
    texW: number;
    texH: number;
    uploadedFrameVersion: number;
    rafId: number | null;
    motionUntil: number;
    startTimeMs: number;
    lastRenderMs: number;
    smoothMouseX: number;
    smoothMouseY: number;
    smoothMouseActive: number;
    smoothLightEnv: number;
    lastReportedInk: InkMode | null;
    lastReportedLive: boolean;
    needsDraw: boolean;
  }>({
    gl: null,
    program: null,
    vao: null,
    texture: null,
    uniforms: null,
    texW: 0,
    texH: 0,
    uploadedFrameVersion: -1,
    rafId: null,
    motionUntil: 0,
    startTimeMs: typeof performance !== "undefined" ? performance.now() : 0,
    lastRenderMs: 0,
    smoothMouseX: 0.28,
    smoothMouseY: 0.22,
    smoothMouseActive: 0,
    smoothLightEnv: 0,
    lastReportedInk: null,
    lastReportedLive: false,
    needsDraw: false,
  });

  const scheduleDrawRef = useRef<(extendMotionMs?: number) => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const state = glStateRef.current;

    const initGL = (): boolean => {
      const gl = canvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "low-power",
      });
      if (!gl) {
        callbacksRef.current.onWebGLStatusChange?.("unavailable");
        return false;
      }

      const program = createProgram(gl);
      if (!program) {
        callbacksRef.current.onWebGLStatusChange?.("unavailable");
        return false;
      }

      const vao = gl.createVertexArray();
      const texture = gl.createTexture();
      if (!vao || !texture) {
        if (vao) gl.deleteVertexArray(vao);
        if (texture) gl.deleteTexture(texture);
        gl.deleteProgram(program);
        callbacksRef.current.onWebGLStatusChange?.("unavailable");
        return false;
      }

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array([24, 30, 44, 255]),
      );
      gl.generateMipmap(gl.TEXTURE_2D);

      state.gl = gl;
      state.program = program;
      state.vao = vao;
      state.texture = texture;
      state.texW = 1;
      state.texH = 1;
      state.uploadedFrameVersion = -1;
      state.uniforms = {
        backdrop: gl.getUniformLocation(program, "u_backdrop"),
        canvasPx: gl.getUniformLocation(program, "u_canvasPx"),
        canvasSize: gl.getUniformLocation(program, "u_canvasSize"),
        capsuleCenter: gl.getUniformLocation(program, "u_capsuleCenter"),
        size: gl.getUniformLocation(program, "u_size"),
        dpr: gl.getUniformLocation(program, "u_dpr"),
        radius: gl.getUniformLocation(program, "u_radius"),
        bezelWidth: gl.getUniformLocation(program, "u_bezelWidth"),
        refractStrength: gl.getUniformLocation(program, "u_refractStrength"),
        frostRadius: gl.getUniformLocation(program, "u_frostRadius"),
        winUvRect: gl.getUniformLocation(program, "u_winUvRect"),
        winSize: gl.getUniformLocation(program, "u_winSize"),
        lightEnv: gl.getUniformLocation(program, "u_lightEnv"),
        isBgra: gl.getUniformLocation(program, "u_isBgra"),
        mouse: gl.getUniformLocation(program, "u_mouse"),
        mouseActive: gl.getUniformLocation(program, "u_mouseActive"),
        tintColor: gl.getUniformLocation(program, "u_tintColor"),
        tintStrength: gl.getUniformLocation(program, "u_tintStrength"),
        bassPulse: gl.getUniformLocation(program, "u_bassPulse"),
        edgeSide: gl.getUniformLocation(program, "u_edgeSide"),
        bezelLineY: gl.getUniformLocation(program, "u_bezelLineY"),
        adhesion: gl.getUniformLocation(program, "u_adhesion"),
        stretch: gl.getUniformLocation(program, "u_stretch"),
        siriGlow: gl.getUniformLocation(program, "u_siriGlow"),
        time: gl.getUniformLocation(program, "u_time"),
      };

      callbacksRef.current.onWebGLStatusChange?.("ready");
      return true;
    };

    const renderSync = (nowMs: number): boolean => {
      const gl = state.gl;
      const program = state.program;
      const vao = state.vao;
      const texture = state.texture;
      const u = state.uniforms;
      if (!gl || !program || !vao || !texture || !u || gl.isContextLost()) return false;

      const snap = backdropStream.getSnapshot();
      if (!snap.hasLiveBackdrop) return false;

      const canvasRect = canvas.getBoundingClientRect();
      if (canvasRect.width < 2 || canvasRect.height < 2) return false;

      const p = propsRef.current;
      const hostEl = p.surfaceRef?.current ?? canvas.parentElement;
      const surfaceRect = hostEl ? hostEl.getBoundingClientRect() : canvasRect;
      if (surfaceRect.width < 2 || surfaceRect.height < 2) return false;

      const dpr = Math.min(MAX_WEBGL_DPR, Math.max(1, window.devicePixelRatio || 1));
      const targetPxW = Math.max(1, Math.round(canvasRect.width * dpr));
      const targetPxH = Math.max(1, Math.round(canvasRect.height * dpr));

      if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
        canvas.width = targetPxW;
        canvas.height = targetPxH;
      }

      if (snap.pixels && snap.frameVersion !== state.uploadedFrameVersion) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        if (snap.width === state.texW && snap.height === state.texH) {
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            0,
            0,
            snap.width,
            snap.height,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            snap.pixels,
          );
        } else {
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            snap.width,
            snap.height,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            snap.pixels,
          );
          state.texW = snap.width;
          state.texH = snap.height;
        }
        gl.generateMipmap(gl.TEXTURE_2D);
        state.uploadedFrameVersion = snap.frameVersion;
      }

      const prevMs = state.lastRenderMs;
      state.lastRenderMs = nowMs;
      const dtSec =
        prevMs > 0
          ? Math.min(0.05, Math.max(0.001, (nowMs - prevMs) / 1000))
          : 1 / 60;
      const expLerp = (k60: number) => 1 - Math.pow(1 - k60, dtSec * 60);

      const mouse = p.mouseNormRef.current;
      const mouseTargetActive = mouse.active ? 1 : 0;
      const kMouse = expLerp(0.24);
      state.smoothMouseX += (mouse.x - state.smoothMouseX) * kMouse;
      state.smoothMouseY += (mouse.y - state.smoothMouseY) * kMouse;
      state.smoothMouseActive += (mouseTargetActive - state.smoothMouseActive) * expLerp(0.16);
      const targetLightEnv = snap.inkMode === "dark" ? 1.0 : 0.0;
      state.smoothLightEnv += (targetLightEnv - state.smoothLightEnv) * expLerp(0.18);

      const winW = Math.max(1, window.innerWidth);
      const winH = Math.max(1, window.innerHeight);
      const winAspect = winW / winH;
      const snapAspect = snap.width / Math.max(1, snap.height);

      let uvLeft = canvasRect.left / winW;
      let uvTop = canvasRect.top / winH;
      const uvW = canvasRect.width / winW;
      let uvH = canvasRect.height / winH;
      const texLogicalW = winW;
      let texLogicalH = winH;

      if (Math.abs(snapAspect - winAspect) > 0.04 && snap.width > 1 && snap.height > 1) {
        const capturedWinH = Math.max(1, winW / snapAspect);
        const isBottomAnchored = surfaceRect.top + surfaceRect.height * 0.5 > winH * 0.5;
        uvTop = isBottomAnchored
          ? (canvasRect.top - (winH - capturedWinH)) / capturedWinH
          : canvasRect.top / capturedWinH;
        uvH = canvasRect.height / capturedWinH;
        texLogicalH = capturedWinH;
      }

      const capCenterX = surfaceRect.left - canvasRect.left + surfaceRect.width * 0.5;
      const capCenterY = surfaceRect.top - canvasRect.top + surfaceRect.height * 0.5;
      const centerWinY = surfaceRect.top + surfaceRect.height * 0.5;

      const v = p.viscousRef?.current ?? DEFAULT_VISCOUS;
      const bezelLineY =
        v.edgeSide < 0 ? -centerWinY : v.edgeSide > 0 ? winH - centerWinY : -9999;

      gl.viewport(0, 0, targetPxW, targetPxH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);

      gl.uniform1i(u.backdrop, 0);
      gl.uniform2f(u.canvasPx, targetPxW, targetPxH);
      gl.uniform2f(u.canvasSize, canvasRect.width, canvasRect.height);
      gl.uniform2f(u.capsuleCenter, capCenterX, capCenterY);
      gl.uniform2f(u.size, surfaceRect.width, surfaceRect.height);
      gl.uniform1f(u.dpr, dpr);
      gl.uniform1f(u.radius, p.borderRadius);
      gl.uniform1f(u.bezelWidth, p.bezelWidth);
      gl.uniform1f(u.refractStrength, p.refractStrength);
      gl.uniform1f(u.frostRadius, p.frostRadius);
      gl.uniform4f(u.winUvRect, uvLeft, uvTop, uvW, uvH);
      gl.uniform2f(u.winSize, texLogicalW, texLogicalH);
      gl.uniform1f(u.lightEnv, state.smoothLightEnv);
      gl.uniform1f(u.isBgra, snap.isBgra ? 1.0 : 0.0);
      gl.uniform2f(u.mouse, state.smoothMouseX, state.smoothMouseY);
      gl.uniform1f(u.mouseActive, state.smoothMouseActive);
      gl.uniform3f(u.tintColor, p.tintRgb[0], p.tintRgb[1], p.tintRgb[2]);
      gl.uniform1f(u.tintStrength, p.tintStrength);
      gl.uniform1f(u.bassPulse, liveBassPulseRef.current);

      gl.uniform1f(u.edgeSide, v.edgeSide);
      gl.uniform1f(u.bezelLineY, bezelLineY);
      gl.uniform1f(u.adhesion, v.adhesion);
      gl.uniform1f(u.stretch, v.stretch);
      gl.uniform1f(u.siriGlow, v.siriGlow);
      gl.uniform1f(u.time, (nowMs - state.startTimeMs) * 0.001);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      state.needsDraw = false;
      return true;
    };

    const drawFrame = (now: number) => {
      state.rafId = null;
      if (pausedRef.current || (typeof document !== "undefined" && document.hidden)) return;
      if (!renderSync(now)) return;

      const p = propsRef.current;
      const mouse = p.mouseNormRef.current;
      const mouseTargetActive = mouse.active ? 1 : 0;
      const v = p.viscousRef?.current ?? DEFAULT_VISCOUS;
      const snap = backdropStream.getSnapshot();
      const targetLightEnv = snap.inkMode === "dark" ? 1.0 : 0.0;
      const lightEnvSettling = Math.abs(targetLightEnv - state.smoothLightEnv) > 0.005;
      const viscousActive = v.adhesion > 0.002 || v.siriGlow > 0.002 || Math.abs(v.stretch) > 0.002;
      const mouseSettling =
        Math.abs(mouseTargetActive - state.smoothMouseActive) > 0.008 ||
        (state.smoothMouseActive > 0.01 &&
          (Math.abs(mouse.x - state.smoothMouseX) > 0.003 ||
            Math.abs(mouse.y - state.smoothMouseY) > 0.003));

      if (now < state.motionUntil || mouseSettling || viscousActive || lightEnvSettling) {
        state.rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const scheduleDraw = (extendMotionMs = 0) => {
      if (pausedRef.current || (typeof document !== "undefined" && document.hidden)) return;
      if (extendMotionMs > 0) {
        state.motionUntil = Math.max(state.motionUntil, performance.now() + extendMotionMs);
        backdropStream.setMotionBoost(extendMotionMs);
      }
      state.needsDraw = true;
      if (state.rafId === null) {
        state.lastRenderMs = 0;
        state.rafId = window.requestAnimationFrame(drawFrame);
      }
    };
    scheduleDrawRef.current = scheduleDraw;
    if (wakeDrawRef) wakeDrawRef.current = scheduleDraw;

    if (!initGL()) return;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      callbacksRef.current.onWebGLStatusChange?.("context-lost");
    };

    const onContextRestored = () => {
      if (initGL()) {
        renderSync(performance.now());
        scheduleDraw(240);
      }
    };

    const onWindowResize = () => {
      backdropStream.setMotionBoost(320);
      backdropStream.pollNow();
      scheduleDraw(280);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (state.rafId !== null) {
          window.cancelAnimationFrame(state.rafId);
          state.rafId = null;
        }
      } else if (!pausedRef.current) {
        scheduleDraw(200);
      }
    };

    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
    window.addEventListener("resize", onWindowResize);
    document.addEventListener("visibilitychange", onVisibilityChange);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (pausedRef.current || document.hidden) return;
            scheduleDraw(260);
          })
        : null;
    ro?.observe(canvas);
    const hostEl = propsRef.current.surfaceRef?.current;
    if (hostEl && hostEl !== canvas) ro?.observe(hostEl);

    return () => {
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", onWindowResize);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      const gl = state.gl;
      if (gl && !gl.isContextLost()) {
        if (state.texture) gl.deleteTexture(state.texture);
        if (state.vao) gl.deleteVertexArray(state.vao);
        if (state.program) gl.deleteProgram(state.program);
      }
      state.gl = null;
      state.program = null;
      state.vao = null;
      state.texture = null;
      state.uniforms = null;
      scheduleDrawRef.current = () => {};
      if (wakeDrawRef) wakeDrawRef.current = null;
    };
  }, [wakeDrawRef]);

  // Direct zero-rerender subscription to audio bassPulse
  useEffect(() => {
    if (!spectrumStore || paused || !isPlaying) {
      if (liveBassPulseRef.current !== 0) {
        liveBassPulseRef.current = 0;
        if (!paused) scheduleDrawRef.current(0);
      }
      return;
    }
    return spectrumStore.subscribe((frame) => {
      const next = Math.max(0, Math.min(1, frame.bassEnergy));
      if (Math.abs(next - liveBassPulseRef.current) > 0.02) {
        liveBassPulseRef.current = next;
        scheduleDrawRef.current(0);
      }
    });
  }, [spectrumStore, paused, isPlaying]);

  useEffect(() => {
    const state = glStateRef.current;
    if (paused) {
      if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      return;
    }

    const unsubscribe = backdropStream.subscribe((snap) => {
      if (
        snap.inkMode !== state.lastReportedInk ||
        snap.hasLiveBackdrop !== state.lastReportedLive
      ) {
        state.lastReportedInk = snap.inkMode;
        state.lastReportedLive = snap.hasLiveBackdrop;
        callbacksRef.current.onOpticalStateChange?.({
          inkMode: snap.inkMode,
          avgLuma: snap.avgLuma,
          hasLiveBackdrop: snap.hasLiveBackdrop,
        });
      }
      scheduleDrawRef.current(0);
    });

    scheduleDrawRef.current(620);

    return () => {
      unsubscribe();
    };
  }, [paused]);

  useEffect(() => {
    if (paused) return;
    scheduleDrawRef.current(0);
  }, [
    paused,
    borderRadius,
    bezelWidth,
    refractStrength,
    frostRadius,
    tintColor,
    tintStrength,
    bassPulse,
  ]);

  useEffect(() => {
    if (paused) return;
    scheduleDrawRef.current(620);
  }, [paused, motionNonce]);

  const bleedStyle = useMemo<React.CSSProperties>(
    () =>
      enableEdgeBleed
        ? {
            left: -WEBGL_BLEED_X,
            right: -WEBGL_BLEED_X,
            top: -WEBGL_BLEED_Y,
            bottom: -WEBGL_BLEED_Y,
            width: `calc(100% + ${WEBGL_BLEED_X * 2}px)`,
            height: `calc(100% + ${WEBGL_BLEED_Y * 2}px)`,
            opacity: hidden ? 0 : 1,
          }
        : {
            inset: 0,
            width: "100%",
            height: "100%",
            opacity: hidden ? 0 : 1,
          },
    [enableEdgeBleed, hidden],
  );

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute z-0"
      style={bleedStyle}
    />
  );
});

LiquidGlassWebGL.displayName = "LiquidGlassWebGL";

export default LiquidGlassWebGL;
