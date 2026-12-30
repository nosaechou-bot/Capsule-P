import React, { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BackdropRefreshRate, InkMode } from "../types/ipc";
import type { SpectrumStore } from "../hooks/useCapsuleBackend";
import {
  computeBackdropPollSchedule,
  stepOpticalLumaState,
} from "../utils/capsuleLogic";
import {
  AdaptiveQualityController,
  CONTACT_PRESS_HZ,
  CONTACT_RELEASE_HZ,
  evalContactSpring,
  FIRST_FRAME_PRE_STEP_SEC,
  stepAnalyticalSpring,
  type SpringState,
} from "../utils/appleSpring";
import { prefersReducedMotionNow } from "../utils/runtimeEnv";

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

export interface ContactLightHandle {
  press: (normX: number, normY: number) => void;
  release: () => void;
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
  private visibilityBound = false;
  private resizeBound = false;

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

  private handleWindowResize = () => {
    if (this.subscribers.size === 0) return;
    this.setMotionBoost(320);
    this.pollNow();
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

  public getDisplayMaxHz(): number {
    return this.displayMaxHz;
  }

  public subscribe(fn: BackdropSubscriber): () => void {
    this.subscribers.add(fn);
    if (!this.visibilityBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      this.visibilityBound = true;
    }
    if (!this.resizeBound && typeof window !== "undefined") {
      window.addEventListener("resize", this.handleWindowResize);
      this.resizeBound = true;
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
        if (this.resizeBound && typeof window !== "undefined") {
          window.removeEventListener("resize", this.handleWindowResize);
          this.resizeBound = false;
        }
        if (this.visibilityBound && typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", this.handleVisibilityChange);
          this.visibilityBound = false;
        }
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

        // Rust already computes a full strided hash and returns FLAGS_UNCHANGED for identical frames,
        // so any FLAGS_FULL_FRAME payload arriving here is guaranteed fresh (skip redundant JS FNV-1a loop).
        const pixels = new Uint8Array(buf, byteOffset + 16, expectedBytes);
        const isFirst = !this.snap.hasLiveBackdrop;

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

/**
 * Trigger an immediate desktop backdrop re-capture (e.g. right after `resize_capsule`
 * completes so the WebGL texture matches the new window height without waiting for a poll tick).
 */
export function pollBackdropNow(): void {
  backdropStream.setMotionBoost(320);
  backdropStream.pollNow();
}

/**
 * Synchronous read of the current desktop backdrop optical state so newly mounted
 * LiquidGlassSurface instances (e.g., floating Drop Shelf chips) start immediately
 * in live WebGL mode without a 1-frame DOM fallback flash.
 */
export function getBackdropOpticalSnapshot(): OpticalBackdropState {
  const snap = backdropStream.getSnapshot();
  return {
    inkMode: snap.inkMode,
    avgLuma: snap.avgLuma,
    hasLiveBackdrop: snap.hasLiveBackdrop,
  };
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

// SKILL.md §2 & §3.3 Material Tier & Display-Space Grading Uniforms
uniform float u_clearAmount;
uniform float u_isCompact;
uniform float u_veilLight;
uniform float u_veilDark;

// SKILL.md §3.6 Contact Illumination Uniforms
uniform vec2 u_contactPos;
uniform float u_contactPressure;
uniform float u_contactDissipation;

// iPadOS Siri AI Viscous Screen-Edge Capillary Detachment Uniforms
uniform float u_edgeSide;
uniform float u_bezelLineY;
uniform float u_adhesion;
uniform float u_stretch;
uniform float u_siriGlow;
uniform float u_time;

// SKILL.md §3.5 & §7 Exterior Soft Shadow & Adaptive Quality Tier (2=Full, 1=Balanced, 0=Frosted)
uniform float u_enableShadow;
uniform float u_qualityTier;

out vec4 outColor;

float sdRoundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - (halfSize - vec2(r));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// SKILL.md §3.1 Continuous-Curvature Squircle SDF:
// Smoothly transitions from circular pill end-caps (compact) to C2-continuous
// superellipse corners (expanded rectangular-rounded surfaces) with zero highlight kink.
float sdSquircleBox(vec2 p, vec2 halfSize, float r) {
  float halfShort = min(halfSize.x, halfSize.y);
  vec2 q = abs(p) - (halfSize - vec2(r));
  float dCirc = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  float rectMix = 1.0 - smoothstep(halfShort * 0.78, halfShort * 0.96, r);
  if (rectMix <= 0.001 || q.x <= 0.0 || q.y <= 0.0 || r <= 1.0) {
    return dCirc;
  }
  vec2 u = q / max(r, 0.0001);
  vec2 uSafe = max(u, vec2(1e-4));
  const float P = 2.65;
  float lp = pow(pow(uSafe.x, P) + pow(uSafe.y, P), 1.0 / P);
  float dSq = (lp - 1.0) * r;
  return mix(dCirc, dSq, rectMix * 0.72);
}

// Capsule body SDF with hanging-droplet viscous taper + continuous-curvature squircle
float sdCapsuleBody(vec2 p, vec2 halfSize, float r) {
  float pullAxis = clamp((p.y / max(halfSize.y, 1.0)) * (-u_edgeSide), -1.4, 1.4);
  float dropTaper = clamp(1.0 + u_stretch * (0.095 * pullAxis), 0.78, 1.24);
  vec2 pCap = vec2(p.x / dropTaper, p.y);
  return sdSquircleBox(pCap, halfSize, r) * min(dropTaper, 1.0);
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
  float dCap = sdCapsuleBody(p, halfSize, r);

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

    float waistHalfW = halfSize.x * 0.43 * pow(max(pinchNorm, 1e-4), 1.12);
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
  float halfShort = min(halfSize.x, halfSize.y);
  bool isCircularPill = r >= halfShort * 0.96;
  if (isCircularPill && abs(u_stretch) <= 0.002 && (abs(u_edgeSide) < 0.5 || u_adhesion <= 0.002)) {
    return gradRoundedBox(p, halfSize, r);
  }
  const float eps = 0.75;
  float dx = sdScene(p + vec2(eps, 0.0), halfSize, r) - sdScene(p - vec2(eps, 0.0), halfSize, r);
  float dy = sdScene(p + vec2(0.0, eps), halfSize, r) - sdScene(p - vec2(0.0, eps), halfSize, r);
  float len = length(vec2(dx, dy));
  return (len > 0.0001) ? (vec2(dx, dy) / len) : vec2(0.0, -1.0);
}

vec3 sampleBackdrop(vec2 uv, float lod) {
  vec3 raw = textureLod(u_backdrop, uv, lod).rgb;
  vec3 c = (u_isBgra > 0.5) ? raw.bgr : raw;
  // GPU-side continuous Reinhard highlight roll-off (knee = 205/255 = 0.80392157)
  // Matches legacy CPU LUT while eliminating per-frame 600KB+ CPU pixel loops.
  const float KNEE = 0.80392157;
  vec3 d = max(c - KNEE, 0.0);
  return min(c, KNEE) + d / (1.0 + d * 3.0);
}

// SKILL.md §3.2 Circular-Sag Edge Refraction Profile (zero catastrophic cancellation)
float rolloff(float dist, float bevel) {
  float v = 1.0 - clamp(dist / max(0.0001, bevel), 0.0, 1.0);
  return (v * v) / (1.0 + sqrt(max(0.0, 1.0 - v * v)));
}

// SKILL.md §3.4 Directional Specular Edge Gloss (direct < 1pt + diffuse < 8pt)
float edgeGloss(float depthPt, float vertical, float pixelPt) {
  if (depthPt >= 8.0) return 0.0;
  float fall = clamp(0.5 + (1.0 - depthPt) / max(pixelPt, 0.001), 0.0, 1.0);
  float direct = (depthPt < 1.0) ? (fall * (1.0 - 0.75 * max(0.0, depthPt))) : 0.0;
  float key = direct * clamp((vertical - 0.173648) / 0.826352, 0.0, 1.0);
  float diffuse = clamp((vertical - 0.615661) / 0.384339, 0.0, 1.0)
                * clamp(1.0 - depthPt * 0.125, 0.0, 1.0);
  return min(1.0, key + diffuse / (1.0 + 11.333333 * (1.0 - diffuse)));
}

// 5-tap hardware-mipmapped optical diffusion with prismatic center dispersion.
// Fast-paths flat capsule interior (hasDispersion == false) from 7 -> 5 textureLod fetches
// and skips frost taps when lod <= 0.05.
vec3 sampleFrostedChromatic(
  vec2 uvR,
  vec2 uvG,
  vec2 uvB,
  vec2 texelSize,
  float lod,
  vec2 clipMin,
  vec2 clipMax,
  bool hasDispersion
) {
  vec2 clampedG = clamp(uvG, clipMin, clipMax);
  // SKILL.md §7 Frosted fallback tier: single hardware-mipmapped fetch
  if (u_qualityTier < 0.5) {
    return sampleBackdrop(clampedG, max(lod, 0.45));
  }

  vec3 center;
  if (hasDispersion && u_qualityTier >= 1.5) {
    float r = sampleBackdrop(clamp(uvR, clipMin, clipMax), lod).r;
    float g = sampleBackdrop(clampedG, lod).g;
    float b = sampleBackdrop(clamp(uvB, clipMin, clipMax), lod).b;
    center = vec3(r, g, b);
  } else {
    center = sampleBackdrop(clampedG, lod);
  }

  if (lod <= 0.05) {
    return center;
  }

  vec2 s = texelSize * exp2(lod) * 0.62;
  vec3 c0 = sampleBackdrop(clamp(uvG + vec2( s.x,  s.y), clipMin, clipMax), lod);
  vec3 c1 = sampleBackdrop(clamp(uvG + vec2(-s.x,  s.y), clipMin, clipMax), lod);
  vec3 c2 = sampleBackdrop(clamp(uvG + vec2( s.x, -s.y), clipMin, clipMax), lod);
  vec3 c3 = sampleBackdrop(clamp(uvG + vec2(-s.x, -s.y), clipMin, clipMax), lod);
  return center * 0.36 + (c0 + c1 + c2 + c3) * 0.16;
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

  // SKILL.md §3.5 Exterior erfc-tail soft shadow strictly outside the glass silhouette
  float lightEnvShadow = clamp(u_lightEnv, 0.0, 1.0);
  float shadowAlpha = 0.0;
  if (u_enableShadow > 0.5 && alpha < 0.999) {
    float sdShad = sdScene(p - vec2(0.0, 5.0), halfSize, r);
    if (sdShad < 22.0) {
      float x = max(sdShad + 2.5, 0.0) / 8.2;
      float erfcTail = exp(-x * x * 1.15) / (1.0 + 0.48 * x);
      float maxOp = mix(0.28, 0.13, lightEnvShadow);
      shadowAlpha = erfcTail * maxOp * (1.0 - alpha);
    }
  }
  if (alpha <= 0.001 && shadowAlpha <= 0.001) discard;
  if (alpha <= 0.001) {
    vec3 shadowCol = mix(vec3(0.0, 0.0, 0.0), vec3(0.06, 0.09, 0.16), lightEnvShadow);
    outColor = vec4(shadowCol * shadowAlpha, shadowAlpha);
    return;
  }

  // Capsule-normalized local UV (0..1 inside the capsule body; extends outside in meniscus neck)
  vec2 capUv = (p + halfSize) / max(u_size, vec2(1.0));

  float depth = max(-sd, 0.0);
  float halfShort = min(halfSize.x, halfSize.y);
  // u_bezelWidth is already smoothly spring-morphed against the physical halfShort target in JS;
  // keep only a generous physical safety ceiling here so rapid collapses never clip or kink.
  float bw = min(u_bezelWidth, max(halfShort * 0.96, 1.0));
  float t = clamp(1.0 - depth / max(bw, 1.0), 0.0, 1.0);

  // SKILL.md §3.6 Contact Illumination compact Gaussian disk (strictly confined to this pane)
  float contactWeight = 0.0;
  if (u_contactPressure > 0.001) {
    vec2 contactLocal = (u_contactPos - 0.5) * u_size;
    vec2 cDelta = p - contactLocal;
    float reach = min(1.5 * halfShort, 80.0) * (1.0 + 3.0 * u_contactDissipation);
    float d2 = dot(cDelta, cDelta) / max(reach * reach, 1.0);
    contactWeight = exp2(-0.564 * d2) * (1.0 - smoothstep(3.5, 5.0, d2)) * u_contactPressure;
  }

  // SKILL.md §3.2 Circular-Sag Edge Refraction (inward along outward normal) + RGB Dispersion
  vec2 n2 = gradScene(p, halfSize, r);
  float sag = rolloff(depth, bw);
  float peak = (u_refractStrength + u_bassPulse * 3.5) * (1.0 + contactWeight * 0.17);
  vec2 invWin = 1.0 / max(u_winSize, vec2(1.0));
  vec2 baseWinUv = u_winUvRect.xy + canvasUv * u_winUvRect.zw;

  vec2 inwardG = n2 * (peak * sag) * invWin;
  vec2 uvR = baseWinUv - inwardG * 0.88;
  vec2 uvG = baseWinUv - inwardG;
  vec2 uvB = baseWinUv - inwardG * 1.12;

  // Clip-safe UV bounds inset by 0.5 texel
  vec2 texelSize = 1.0 / max(vec2(textureSize(u_backdrop, 0)), vec2(1.0));
  vec2 clipMin = max(u_winUvRect.xy + 0.5 * texelSize, vec2(0.002));
  vec2 clipMax = min(u_winUvRect.xy + u_winUvRect.zw - 0.5 * texelSize, vec2(0.998));
  clipMax = max(clipMin, clipMax);

  // Material-tier pre-blur LOD clarifying toward the curved optical rim
  float rawLod = (u_frostRadius <= 1.0)
    ? 0.0
    : clamp(log2(u_frostRadius) * 0.68 + 0.25, 0.0, 2.55);
  float lod = mix(rawLod, 0.12, smoothstep(0.28, 0.90, t) * (1.0 - 0.4 * u_clearAmount));
  vec3 sampled = sampleFrostedChromatic(uvR, uvG, uvB, texelSize, lod, clipMin, clipMax, sag > 0.001);

  // SKILL.md §3.3 Display-Space Luminance & Chroma Grading
  float Y = dot(sampled, vec3(0.2126, 0.7152, 0.0722));
  vec3 chroma = sampled - vec3(Y);
  float lightEnv = clamp(u_lightEnv, 0.0, 1.0);
  float dark = 1.0 - lightEnv;

  float reduction = Y * mix(0.65, 0.40, u_isCompact);
  float gain = 1.0 - reduction;
  float slope = mix(mix(0.504, gain, dark), 0.955, u_clearAmount);
  float blackLift = 0.125 + 0.395 * (1.0 - dark) * (1.0 - u_clearAmount);
  float saturation = mix(mix(0.96, gain * (1.3 + 0.39 * reduction), dark), 1.06, u_clearAmount);
  vec3 glass = vec3(blackLift + Y * slope) + saturation * chroma;

  // Subtle material veil & ambient tint (stronger veil on Panel tier, minimal on Clear)
  float veilOpacity = mix(u_veilDark, u_veilLight, lightEnv);
  vec3 veilColor = mix(vec3(0.06, 0.07, 0.11), vec3(0.97, 0.98, 1.0), lightEnv);
  float effectiveVeil = veilOpacity
                      * mix(0.24, 0.62, smoothstep(0.35, 0.72, veilOpacity))
                      * (1.0 - 0.55 * t);
  glass = mix(glass, veilColor, effectiveVeil);
  glass = mix(glass, u_tintColor, u_tintStrength * (1.0 - 0.50 * t) * (1.0 - 0.30 * lightEnv));

  // Wide pane shoulder scatter for non-compact Regular panes
  float widePane = (1.0 - u_isCompact) * (1.0 - u_clearAmount);
  glass -= vec3(mix(0.015, 0.050 * dark, abs(n2.y)) * t * t * widePane);

  // SKILL.md §3.4 Directional Specular Edge Gloss (brighten transmitted color, no flat white border)
  float pixelPt = 1.0 / max(u_dpr, 1.0);
  float refl = edgeGloss(depth, abs(n2.y), pixelPt);
  vec2 aspect = vec2(u_size.x / max(u_size.y, 1.0), 1.0);
  vec2 mDelta = (u_mouse - clamp(capUv, vec2(-0.3), vec2(1.3))) * aspect;
  float mouseFaceGlow = u_mouseActive * exp(-dot(mDelta, mDelta) * 4.6) * mix(0.045, 0.02, lightEnv);
  vec3 exposed = glass * mix(0.912, 1.267, u_clearAmount) + vec3(mix(0.147, 0.20, u_clearAmount));
  glass = mix(glass, exposed, clamp(refl + mouseFaceGlow, 0.0, 1.0));

  // SKILL.md §3.6 Contact Illumination saturated color-dodge lift
  if (contactWeight > 0.001) {
    vec3 liftCol = mix(vec3(0.88, 0.94, 1.0), vec3(1.0), lightEnv);
    vec3 dodged = glass / max(vec3(0.25), 1.0 - liftCol * (contactWeight * mix(0.32, 0.18, lightEnv)));
    glass = mix(glass, min(dodged, vec3(1.0)), contactWeight * mix(0.45, 0.28, lightEnv));
  }

  // iPadOS Siri / Apple Intelligence Viscous Emergence Prismatic Luminescence
  if (u_siriGlow > 0.002) {
    float capBoxOnly = sdCapsuleBody(p, halfSize, r);
    // Intensify inside the stretching capillary meniscus neck & along the curved outer bezel rim
    float inNeckMask = smoothstep(-3.0, 7.0, capBoxOnly);
    float siriRimMask = max((t > 1e-4 ? pow(t, 1.55) : 0.0) * 0.78, inNeckMask * 0.95);
    float wavePhase = capUv.x * 0.85 - u_time * 0.55 + inNeckMask * 0.22;
    vec3 siriCol = siriPrismPalette(wavePhase);
    vec3 liftedSiri = mix(siriCol, vec3(1.0), 0.38 * lightEnv);
    float siriAmt = u_siriGlow * siriRimMask * mix(0.58, 0.36, lightEnv);
    float siriMixWeight = mix(0.55, 0.22, lightEnv);
    glass = clamp(mix(glass, liftedSiri, siriAmt * siriMixWeight) + liftedSiri * (siriAmt * 0.34), 0.0, 1.0);
  }

  // Crisp 0.85pt outer meniscus contrast line ONLY on bright white backgrounds
  if (lightEnv > 0.5) {
    float dirKey = clamp(dot(n2, normalize(vec2(-0.48, -0.78))), 0.0, 1.0);
    float dEdge = depth / 0.85;
    float crispEdge = exp(-(dEdge * dEdge)) * smoothstep(0.5, 1.0, lightEnv) * 0.11;
    glass = mix(glass, vec3(0.10, 0.12, 0.16), crispEdge * (1.0 - dirKey * 0.72));
  }

  glass = clamp(glass, 0.0, 1.0);
  if (shadowAlpha > 0.001) {
    vec3 shadowCol = mix(vec3(0.0, 0.0, 0.0), vec3(0.06, 0.09, 0.16), lightEnv);
    vec3 outRgb = glass * alpha + shadowCol * shadowAlpha;
    float outA = clamp(alpha + shadowAlpha, 0.0, 1.0);
    outColor = vec4(outRgb, outA);
  } else {
    outColor = vec4(glass * alpha, alpha);
  }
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
  clearAmount: WebGLUniformLocation | null;
  isCompact: WebGLUniformLocation | null;
  veilLight: WebGLUniformLocation | null;
  veilDark: WebGLUniformLocation | null;
  contactPos: WebGLUniformLocation | null;
  contactPressure: WebGLUniformLocation | null;
  contactDissipation: WebGLUniformLocation | null;
  edgeSide: WebGLUniformLocation | null;
  bezelLineY: WebGLUniformLocation | null;
  adhesion: WebGLUniformLocation | null;
  stretch: WebGLUniformLocation | null;
  siriGlow: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  enableShadow: WebGLUniformLocation | null;
  qualityTier: WebGLUniformLocation | null;
}

export interface LiquidGlassWebGLProps {
  surfaceRef?: React.RefObject<HTMLElement | null>;
  borderRadius: number;
  /** Single-source analytical spring borderRadius ref from LiquidGlassSurface (0.00px desync with DOM clip) */
  liveRadiusRef?: React.MutableRefObject<number>;
  /** Optional same-frame borderRadius spring stepper returning whether radius is settled (0-frame DOM/WebGL sync) */
  stepLiveRadiusRef?: React.MutableRefObject<((nowMs: number) => boolean) | null>;
  bezelWidth: number;
  refractStrength: number;
  frostRadius: number;
  tintColor: string;
  tintStrength: number;
  clearAmount?: number;
  isCompact?: boolean;
  veilLight?: number;
  veilDark?: number;
  bassPulse?: number;
  /** Optional zero-rerender spectrum store for live bassPulse modulation */
  spectrumStore?: SpectrumStore;
  isPlaying?: boolean;
  /** Live mutable mouse ref (zero React re-renders on mousemove) */
  mouseNormRef: React.MutableRefObject<{ x: number; y: number; active: boolean }>;
  /** Imperative wake handle populated by LiquidGlassWebGL so parent can wake rAF without setState */
  wakeDrawRef?: React.MutableRefObject<((extendMotionMs?: number) => void) | null>;
  /** Imperative contact illumination handle (10Hz press / 2Hz release, strictly bounded to [0,1]) */
  contactHandleRef?: React.MutableRefObject<ContactLightHandle | null>;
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
// Critically damped analytical spring synchronized with LIQUID_MORPH_SPRING (stiffness 400, damping 36, mass 0.80 -> response 0.281s, damping 1.0)
const OPTICAL_MORPH_SPRING = { response: 0.28, damping: 1.0 } as const;

export const LiquidGlassWebGL: React.FC<LiquidGlassWebGLProps> = React.memo(({
  surfaceRef,
  borderRadius,
  liveRadiusRef,
  stepLiveRadiusRef,
  bezelWidth,
  refractStrength,
  frostRadius,
  tintColor,
  tintStrength,
  clearAmount = 0,
  isCompact = false,
  veilLight = 0.2,
  veilDark = 0.34,
  bassPulse = 0,
  spectrumStore,
  isPlaying = false,
  mouseNormRef,
  wakeDrawRef,
  contactHandleRef,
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
    liveRadiusRef,
    stepLiveRadiusRef,
    viscousRef,
    mouseNormRef,
    borderRadius,
    bezelWidth,
    refractStrength,
    frostRadius,
    tintRgb,
    tintStrength,
    clearAmount,
    isCompact,
    veilLight,
    veilDark,
    enableEdgeBleed,
  });

  propsRef.current = {
    surfaceRef,
    liveRadiusRef,
    stepLiveRadiusRef,
    viscousRef,
    mouseNormRef,
    borderRadius,
    bezelWidth,
    refractStrength,
    frostRadius,
    tintRgb,
    tintStrength,
    clearAmount,
    isCompact,
    veilLight,
    veilDark,
    enableEdgeBleed,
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
    hasInitializedOptical: boolean;
    opticalSettled: boolean;
    radiusSpring: SpringState;
    bezelSpring: SpringState;
    refractSpring: SpringState;
    frostSpring: SpringState;
    clearSpring: SpringState;
    isCompactSpring: SpringState;
    veilLightSpring: SpringState;
    veilDarkSpring: SpringState;
    tintStrengthSpring: SpringState;
    qualityController: AdaptiveQualityController;
    wasContinuousRaf: boolean;
    prevContinuousRafMs: number;
    lastReportedInk: InkMode | null;
    lastReportedLive: boolean;
    needsDraw: boolean;
    cachedCanvasRect: DOMRect | null;
    cachedSurfaceRect: DOMRect | null;
    rectDirtyUntil: number;
    contactPhase: "idle" | "press" | "release";
    contactPosX: number;
    contactPosY: number;
    contactStartMs: number;
    contactReleaseIntensity: number;
    contactPressure: number;
    contactDissipation: number;
    uniformCache: Float64Array;
    lastViewportW: number;
    lastViewportH: number;
    lastDrawnGeom: {
      cLeft: number;
      cTop: number;
      cW: number;
      cH: number;
      sW: number;
      sH: number;
      winW: number;
      winH: number;
    } | null;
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
    smoothLightEnv: backdropStream.getSnapshot().inkMode === "dark" ? 1 : 0,
    hasInitializedOptical: false,
    opticalSettled: true,
    radiusSpring: { x: borderRadius, v: 0 },
    bezelSpring: { x: bezelWidth, v: 0 },
    refractSpring: { x: refractStrength, v: 0 },
    frostSpring: { x: frostRadius, v: 0 },
    clearSpring: { x: clearAmount, v: 0 },
    isCompactSpring: { x: isCompact ? 1.0 : 0.0, v: 0 },
    veilLightSpring: { x: veilLight, v: 0 },
    veilDarkSpring: { x: veilDark, v: 0 },
    tintStrengthSpring: { x: tintStrength, v: 0 },
    qualityController: new AdaptiveQualityController(),
    wasContinuousRaf: false,
    prevContinuousRafMs: 0,
    lastReportedInk: null,
    lastReportedLive: false,
    needsDraw: false,
    cachedCanvasRect: null,
    cachedSurfaceRect: null,
    rectDirtyUntil: 0,
    contactPhase: "idle",
    contactPosX: 0.5,
    contactPosY: 0.5,
    contactStartMs: 0,
    contactReleaseIntensity: 0,
    contactPressure: 0,
    contactDissipation: 0,
    uniformCache: new Float64Array(48).fill(Number.NaN),
    lastViewportW: -1,
    lastViewportH: -1,
    lastDrawnGeom: null,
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
      state.uniformCache.fill(Number.NaN);
      state.lastViewportW = -1;
      state.lastViewportH = -1;
      const uniforms: UniformLocations = {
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
        clearAmount: gl.getUniformLocation(program, "u_clearAmount"),
        isCompact: gl.getUniformLocation(program, "u_isCompact"),
        veilLight: gl.getUniformLocation(program, "u_veilLight"),
        veilDark: gl.getUniformLocation(program, "u_veilDark"),
        contactPos: gl.getUniformLocation(program, "u_contactPos"),
        contactPressure: gl.getUniformLocation(program, "u_contactPressure"),
        contactDissipation: gl.getUniformLocation(program, "u_contactDissipation"),
        edgeSide: gl.getUniformLocation(program, "u_edgeSide"),
        bezelLineY: gl.getUniformLocation(program, "u_bezelLineY"),
        adhesion: gl.getUniformLocation(program, "u_adhesion"),
        stretch: gl.getUniformLocation(program, "u_stretch"),
        siriGlow: gl.getUniformLocation(program, "u_siriGlow"),
        time: gl.getUniformLocation(program, "u_time"),
        enableShadow: gl.getUniformLocation(program, "u_enableShadow"),
        qualityTier: gl.getUniformLocation(program, "u_qualityTier"),
      };
      state.uniforms = uniforms;

      // Single-program / single-VAO / single-texture context: bind static pipeline state once
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniforms.backdrop, 0);
      gl.clearColor(0, 0, 0, 0);

      callbacksRef.current.onWebGLStatusChange?.("ready");
      return true;
    };

    const renderSync = (
      nowMs: number,
      wasContinuousRaf = false,
      rafDeltaMs = 0,
      skipQualityRecord = false,
    ): boolean => {
      const gl = state.gl;
      const program = state.program;
      const vao = state.vao;
      const texture = state.texture;
      const u = state.uniforms;
      if (!gl || !program || !vao || !texture || !u || gl.isContextLost()) return false;

      const snap = backdropStream.getSnapshot();
      if (!snap.hasLiveBackdrop) return false;

      const p = propsRef.current;
      const vNow = p.viscousRef?.current ?? DEFAULT_VISCOUS;
      const layoutMoving =
        nowMs < state.rectDirtyUntil ||
        nowMs < state.motionUntil ||
        !state.opticalSettled ||
        vNow.adhesion > 0.002 ||
        Math.abs(vNow.stretch) > 0.002 ||
        !state.cachedCanvasRect ||
        !state.cachedSurfaceRect;

      if (layoutMoving) {
        state.cachedCanvasRect = canvas.getBoundingClientRect();
        const hostEl = p.surfaceRef?.current ?? canvas.parentElement;
        state.cachedSurfaceRect = hostEl ? hostEl.getBoundingClientRect() : state.cachedCanvasRect;
      }

      const canvasRect = state.cachedCanvasRect!;
      if (canvasRect.width < 2 || canvasRect.height < 2) return false;
      const surfaceRect = state.cachedSurfaceRect!;
      if (surfaceRect.width < 2 || surfaceRect.height < 2) return false;

      // Advance shared borderRadius spring to this exact rAF timestamp so DOM clip and WebGL u_radius have 0-frame desync
      const liveRadiusSettled = p.stepLiveRadiusRef?.current
        ? p.stepLiveRadiusRef.current(nowMs)
        : true;

      const dpr = Math.min(MAX_WEBGL_DPR, Math.max(1, window.devicePixelRatio || 1));
      const targetPxW = Math.max(1, Math.round(canvasRect.width * dpr));
      const targetPxH = Math.max(1, Math.round(canvasRect.height * dpr));

      if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
        canvas.width = targetPxW;
        canvas.height = targetPxH;
      }

      if (snap.pixels && snap.frameVersion !== state.uploadedFrameVersion) {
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

      const cpuStartMs = performance.now();
      const prevMs = state.lastRenderMs;
      state.lastRenderMs = nowMs;
      const rawGapMs = prevMs > 0 ? nowMs - prevMs : -1;
      const dtSec =
        prevMs > 0 && rawGapMs <= 0
          ? 0
          : rawGapMs > 0 && rawGapMs <= 100
            ? Math.min(0.05, rawGapMs / 1000)
            : FIRST_FRAME_PRE_STEP_SEC;
      const expLerp = (k60: number) => 1 - Math.pow(1 - k60, dtSec * 60);

      const mouse = p.mouseNormRef.current;
      const mouseTargetActive = mouse.active ? 1 : 0;
      const kMouse = expLerp(0.24);
      state.smoothMouseX += (mouse.x - state.smoothMouseX) * kMouse;
      state.smoothMouseY += (mouse.y - state.smoothMouseY) * kMouse;
      state.smoothMouseActive += (mouseTargetActive - state.smoothMouseActive) * expLerp(0.16);
      const targetLightEnv = snap.inkMode === "dark" ? 1.0 : 0.0;
      state.smoothLightEnv += (targetLightEnv - state.smoothLightEnv) * expLerp(0.18);

      // Spring bezel directly toward the target mode's bezelWidth so it moves in exact lockstep
      // with LIQUID_MORPH_SPRING from frame 0 (shader keeps a generous halfShort * 0.96 safety ceiling).
      const targetEffectiveBezel = Math.max(1.0, p.bezelWidth);
      const targetIsCompact = p.isCompact ? 1.0 : 0.0;

      // Smooth optical uniform morphing via critically damped analytical springs synchronized with LIQUID_MORPH_SPRING
      const reducedMotion = prefersReducedMotionNow();
      if (!state.hasInitializedOptical || reducedMotion) {
        state.hasInitializedOptical = true;
        const initR = p.liveRadiusRef && Number.isFinite(p.liveRadiusRef.current)
          ? Math.max(0, p.liveRadiusRef.current)
          : p.borderRadius;
        state.radiusSpring = { x: initR, v: 0 };
        state.bezelSpring = { x: targetEffectiveBezel, v: 0 };
        state.refractSpring = { x: p.refractStrength, v: 0 };
        state.frostSpring = { x: p.frostRadius, v: 0 };
        state.clearSpring = { x: p.clearAmount, v: 0 };
        state.isCompactSpring = { x: targetIsCompact, v: 0 };
        state.veilLightSpring = { x: p.veilLight, v: 0 };
        state.veilDarkSpring = { x: p.veilDark, v: 0 };
        state.tintStrengthSpring = { x: p.tintStrength, v: 0 };
        state.opticalSettled = liveRadiusSettled;
      } else {
        let allSettled = liveRadiusSettled;
        const stepOpt = (spring: SpringState, target: number, tol: number): SpringState => {
          const res = stepAnalyticalSpring(spring, target, dtSec, {
            response: OPTICAL_MORPH_SPRING.response,
            damping: OPTICAL_MORPH_SPRING.damping,
            tol,
          });
          if (!res.settled) allSettled = false;
          return { x: res.x, v: res.v };
        };

        if (p.liveRadiusRef) {
          const liveR = p.liveRadiusRef.current;
          state.radiusSpring = {
            x: Number.isFinite(liveR) ? Math.max(0, liveR) : p.borderRadius,
            v: 0,
          };
        } else {
          state.radiusSpring = stepOpt(state.radiusSpring, p.borderRadius, 0.02);
        }
        state.bezelSpring = stepOpt(state.bezelSpring, targetEffectiveBezel, 0.02);
        state.refractSpring = stepOpt(state.refractSpring, p.refractStrength, 0.02);
        state.frostSpring = stepOpt(state.frostSpring, p.frostRadius, 0.01);
        state.clearSpring = stepOpt(state.clearSpring, p.clearAmount, 0.002);
        state.isCompactSpring = stepOpt(state.isCompactSpring, targetIsCompact, 0.002);
        state.veilLightSpring = stepOpt(state.veilLightSpring, p.veilLight, 0.002);
        state.veilDarkSpring = stepOpt(state.veilDarkSpring, p.veilDark, 0.002);
        state.tintStrengthSpring = stepOpt(state.tintStrengthSpring, p.tintStrength, 0.002);
        state.opticalSettled = allSettled;
      }

      const winW = Math.max(1, window.innerWidth);
      const winH = Math.max(1, window.innerHeight);
      const winAspect = winW / winH;
      const snapAspect = snap.width / Math.max(1, snap.height);

      const uvLeft = canvasRect.left / winW;
      let uvTop = canvasRect.top / winH;
      const uvW = canvasRect.width / winW;
      let uvH = canvasRect.height / winH;
      const texLogicalW = winW;
      let texLogicalH = winH;

      // Only compensate for stale-height capture when aspect differs beyond integer rounding
      // quantization of dst_h (up to ~1.5 texels), avoiding false scaling in compact mode.
      const aspectQuantTol = Math.max(0.02, (1.5 * winAspect) / Math.max(1, snap.height));
      if (Math.abs(snapAspect - winAspect) > aspectQuantTol && snap.width > 1 && snap.height > 1) {
        const capturedWinH = Math.max(1, winW / snapAspect);
        const isBottomAnchored = surfaceRect.top + surfaceRect.height * 0.5 > winH * 0.5;
        uvTop = isBottomAnchored
          ? (canvasRect.top - (winH - capturedWinH)) / capturedWinH
          : canvasRect.top / capturedWinH;
        uvH = canvasRect.height / capturedWinH;
        texLogicalH = capturedWinH;
      }

      // Do NOT clamp uvLeft/uvTop to [0, 1 - uv]: canvasRect includes WEBGL_BLEED_X/Y which
      // extends outside [0, winW/winH] (e.g. canvasRect.top ≈ -18px when top-docked). Clamping
      // would shift the entire refracted background by |canvasRect.top| whenever uvH <= 1 and
      // snap back when uvH > 1. Fragment shader clipMin/clipMax already guards out-of-bounds UVs.

      const capCenterX = surfaceRect.left - canvasRect.left + surfaceRect.width * 0.5;
      const capCenterY = surfaceRect.top - canvasRect.top + surfaceRect.height * 0.5;
      const centerWinY = surfaceRect.top + surfaceRect.height * 0.5;

      const v = p.viscousRef?.current ?? DEFAULT_VISCOUS;
      const bezelLineY =
        v.edgeSide < 0 ? -centerWinY : v.edgeSide > 0 ? winH - centerWinY : -9999;

      // Evaluate SKILL.md §3.6 Contact Illumination analytical critically damped spring
      if (state.contactPhase === "press") {
        const ageSec = Math.max(0, (nowMs - state.contactStartMs) * 0.001);
        const residual = evalContactSpring(ageSec, CONTACT_PRESS_HZ);
        state.contactPressure = 1 - residual;
        state.contactDissipation = 0;
      } else if (state.contactPhase === "release") {
        const ageSec = Math.max(0, (nowMs - state.contactStartMs) * 0.001);
        const residual = evalContactSpring(ageSec, CONTACT_RELEASE_HZ);
        const pressure = state.contactReleaseIntensity * residual;
        if (residual === 0 || pressure <= 0.001) {
          state.contactPhase = "idle";
          state.contactPressure = 0;
          state.contactDissipation = 0;
        } else {
          state.contactPressure = pressure;
          state.contactDissipation = 1 - residual;
        }
      } else {
        state.contactPressure = 0;
        state.contactDissipation = 0;
      }

      if (state.lastViewportW !== targetPxW || state.lastViewportH !== targetPxH) {
        gl.viewport(0, 0, targetPxW, targetPxH);
        state.lastViewportW = targetPxW;
        state.lastViewportH = targetPxH;
      }
      gl.clear(gl.COLOR_BUFFER_BIT);

      const uc = state.uniformCache;
      const set1f = (idx: number, loc: WebGLUniformLocation | null, v0: number) => {
        if (uc[idx] !== v0) {
          uc[idx] = v0;
          gl.uniform1f(loc, v0);
        }
      };
      const set2f = (idx: number, loc: WebGLUniformLocation | null, v0: number, v1: number) => {
        if (uc[idx] !== v0 || uc[idx + 1] !== v1) {
          uc[idx] = v0;
          uc[idx + 1] = v1;
          gl.uniform2f(loc, v0, v1);
        }
      };
      const set3f = (
        idx: number,
        loc: WebGLUniformLocation | null,
        v0: number,
        v1: number,
        v2: number,
      ) => {
        if (uc[idx] !== v0 || uc[idx + 1] !== v1 || uc[idx + 2] !== v2) {
          uc[idx] = v0;
          uc[idx + 1] = v1;
          uc[idx + 2] = v2;
          gl.uniform3f(loc, v0, v1, v2);
        }
      };
      const set4f = (
        idx: number,
        loc: WebGLUniformLocation | null,
        v0: number,
        v1: number,
        v2: number,
        v3: number,
      ) => {
        if (uc[idx] !== v0 || uc[idx + 1] !== v1 || uc[idx + 2] !== v2 || uc[idx + 3] !== v3) {
          uc[idx] = v0;
          uc[idx + 1] = v1;
          uc[idx + 2] = v2;
          uc[idx + 3] = v3;
          gl.uniform4f(loc, v0, v1, v2, v3);
        }
      };

      set2f(0, u.canvasPx, targetPxW, targetPxH);
      set2f(2, u.canvasSize, canvasRect.width, canvasRect.height);
      set2f(4, u.capsuleCenter, capCenterX, capCenterY);
      set2f(6, u.size, surfaceRect.width, surfaceRect.height);
      set1f(8, u.dpr, dpr);
      set1f(9, u.radius, state.radiusSpring.x);
      set1f(10, u.bezelWidth, state.bezelSpring.x);
      set1f(11, u.refractStrength, state.refractSpring.x);
      set1f(12, u.frostRadius, state.frostSpring.x);
      set4f(13, u.winUvRect, uvLeft, uvTop, uvW, uvH);
      set2f(17, u.winSize, texLogicalW, texLogicalH);
      set1f(19, u.lightEnv, state.smoothLightEnv);
      set1f(20, u.isBgra, snap.isBgra ? 1.0 : 0.0);
      set2f(21, u.mouse, state.smoothMouseX, state.smoothMouseY);
      set1f(23, u.mouseActive, state.smoothMouseActive);
      set3f(24, u.tintColor, p.tintRgb[0], p.tintRgb[1], p.tintRgb[2]);
      set1f(27, u.tintStrength, state.tintStrengthSpring.x);
      set1f(28, u.bassPulse, liveBassPulseRef.current);

      set1f(29, u.clearAmount, state.clearSpring.x);
      set1f(30, u.isCompact, state.isCompactSpring.x);
      set1f(31, u.veilLight, state.veilLightSpring.x);
      set1f(32, u.veilDark, state.veilDarkSpring.x);
      set2f(33, u.contactPos, state.contactPosX, state.contactPosY);
      set1f(35, u.contactPressure, state.contactPressure);
      set1f(36, u.contactDissipation, state.contactDissipation);

      set1f(37, u.edgeSide, v.edgeSide);
      set1f(38, u.bezelLineY, bezelLineY);
      set1f(39, u.adhesion, v.adhesion);
      set1f(40, u.stretch, v.stretch);
      set1f(41, u.siriGlow, v.siriGlow);
      if (v.siriGlow > 0.002) {
        set1f(42, u.time, (nowMs - state.startTimeMs) * 0.001);
      }

      const tierNum = state.qualityController.tierCode;
      set1f(43, u.enableShadow, p.enableEdgeBleed ? 1.0 : 0.0);
      set1f(44, u.qualityTier, tierNum);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      state.lastDrawnGeom = {
        cLeft: canvasRect.left,
        cTop: canvasRect.top,
        cW: canvasRect.width,
        cH: canvasRect.height,
        sW: surfaceRect.width,
        sH: surfaceRect.height,
        winW,
        winH,
      };
      if (!skipQualityRecord) {
        const cpuEncodeMs = Math.max(0, performance.now() - cpuStartMs);
        const budgetMs = 1000 / Math.max(30, Math.min(360, backdropStream.getDisplayMaxHz()));
        const effectiveWorkMs = Math.max(
          cpuEncodeMs,
          wasContinuousRaf ? Math.max(0, rafDeltaMs - budgetMs * 0.75) : cpuEncodeMs,
        );
        const elapsedMs = wasContinuousRaf ? rafDeltaMs : cpuEncodeMs;
        state.qualityController.recordFrame(effectiveWorkMs, budgetMs, elapsedMs);
      }
      state.needsDraw = false;
      return true;
    };

    const drawFrame = (now: number) => {
      state.rafId = null;
      const isContinuous = state.wasContinuousRaf && state.prevContinuousRafMs > 0;
      const rafDeltaMs = isContinuous ? Math.max(0, now - state.prevContinuousRafMs) : 0;
      state.wasContinuousRaf = false;
      state.prevContinuousRafMs = 0;

      if (pausedRef.current || (typeof document !== "undefined" && document.hidden)) return;
      if (!renderSync(now, isContinuous, rafDeltaMs)) return;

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

      const contactSettling =
        state.contactPhase === "release" ||
        (state.contactPhase === "press" &&
          evalContactSpring(Math.max(0, (now - state.contactStartMs) * 0.001), CONTACT_PRESS_HZ) > 0);
      const uniformsSettling = !state.opticalSettled;

      if (
        now < state.motionUntil ||
        mouseSettling ||
        viscousActive ||
        lightEnvSettling ||
        contactSettling ||
        uniformsSettling
      ) {
        state.wasContinuousRaf = true;
        state.prevContinuousRafMs = now;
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
        state.rafId = window.requestAnimationFrame(drawFrame);
      }
    };
    scheduleDrawRef.current = scheduleDraw;
    if (wakeDrawRef) wakeDrawRef.current = scheduleDraw;

    if (contactHandleRef) {
      contactHandleRef.current = {
        press: (normX: number, normY: number) => {
          // Confine strictly to pane bounds [0, 1] — never leak across gaps to adjacent controls
          if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return;
          // Rapid re-touch starts a fresh press clock; never inherit fading release envelope
          state.contactPhase = "press";
          state.contactPosX = normX;
          state.contactPosY = normY;
          state.contactStartMs = performance.now();
          state.contactDissipation = 0;
          scheduleDraw(0);
        },
        release: () => {
          if (state.contactPhase !== "press") return;
          const ageSec = Math.max(0, (performance.now() - state.contactStartMs) * 0.001);
          const currentIntensity = 1 - evalContactSpring(ageSec, CONTACT_PRESS_HZ);
          state.contactReleaseIntensity = currentIntensity;
          state.contactPhase = "release";
          state.contactStartMs = performance.now();
          scheduleDraw(0);
        },
      };
    }

    if (!initGL()) return;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      state.wasContinuousRaf = false;
      state.prevContinuousRafMs = 0;
      state.lastDrawnGeom = null;
      callbacksRef.current.onWebGLStatusChange?.("context-lost");
    };

    const onContextRestored = () => {
      if (initGL()) {
        renderSync(performance.now());
        scheduleDraw(240);
      }
    };

    const hasGeometryDelta = (): boolean => {
      const prev = state.lastDrawnGeom;
      if (!prev) return true;
      const winW = Math.max(1, window.innerWidth);
      const winH = Math.max(1, window.innerHeight);
      if (Math.abs(winW - prev.winW) > 0.25 || Math.abs(winH - prev.winH) > 0.25) {
        return true;
      }
      const nextCanvasRect = canvas.getBoundingClientRect();
      const hostElNow = propsRef.current.surfaceRef?.current ?? canvas.parentElement;
      const nextSurfaceRect = hostElNow ? hostElNow.getBoundingClientRect() : nextCanvasRect;
      state.cachedCanvasRect = nextCanvasRect;
      state.cachedSurfaceRect = nextSurfaceRect;
      return (
        Math.abs(nextCanvasRect.left - prev.cLeft) > 0.25 ||
        Math.abs(nextCanvasRect.top - prev.cTop) > 0.25 ||
        Math.abs(nextCanvasRect.width - prev.cW) > 0.25 ||
        Math.abs(nextCanvasRect.height - prev.cH) > 0.25 ||
        Math.abs(nextSurfaceRect.width - prev.sW) > 0.25 ||
        Math.abs(nextSurfaceRect.height - prev.sH) > 0.25
      );
    };

    const onWindowResize = () => {
      if (pausedRef.current || document.hidden) return;
      const now = performance.now();
      state.rectDirtyUntil = now + 450;
      if (hasGeometryDelta()) {
        renderSync(now, false, 0, true);
      }
      scheduleDraw(280);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (state.rafId !== null) {
          window.cancelAnimationFrame(state.rafId);
          state.rafId = null;
        }
        state.wasContinuousRaf = false;
        state.prevContinuousRafMs = 0;
      } else if (!pausedRef.current) {
        state.rectDirtyUntil = performance.now() + 300;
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
            const now = performance.now();
            state.rectDirtyUntil = now + 420;
            // Re-render synchronously inside ResizeObserver (post-layout, pre-paint) ONLY when
            // geometry actually differs from the last drawn frame, preventing 2x per-frame draws
            // and keeping qualityController metrics unpolluted while guaranteeing 0-frame stretch.
            if (hasGeometryDelta()) {
              renderSync(now, false, 0, true);
            }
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
      if (contactHandleRef) contactHandleRef.current = null;
    };
  }, [wakeDrawRef, contactHandleRef]);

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
      state.wasContinuousRaf = false;
      state.prevContinuousRafMs = 0;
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
    clearAmount,
    isCompact,
    veilLight,
    veilDark,
    bassPulse,
  ]);

  useEffect(() => {
    if (paused) return;
    glStateRef.current.rectDirtyUntil = performance.now() + 650;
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
