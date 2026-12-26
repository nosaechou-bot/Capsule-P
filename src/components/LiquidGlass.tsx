import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  detectChromiumSvgBackdropSupport,
  generateDisplacementRgbaBuffer,
} from "../utils/liquidGlassOptics";

export interface LiquidGlassForcedSize {
  w: number;
  h: number;
}

export interface LiquidGlassFilterOptions {
  bezelWidth?: number;
  refractScale?: number;
  borderRadius?: number;
  /** Chromium CSS blur layered after SVG displacement (SKILL.md §6.1: keep 1px ~ 2px so refraction stays razor-sharp) */
  chromiumBlurPx?: number;
  /** Enables R/G/B 1.12x / 1.00x / 0.88x prismatic corner dispersion (SKILL.md §6.4) */
  chromaticDispersion?: boolean;
  /**
   * SKILL.md §7.3: Optional target expanded box size `{ w, h }` so morphing droplets
   * (slider thumbs, droplet switches) compute their SVG Displacement Map synchronously
   * on frame 1 of pointerdown with zero latency.
   */
  forcedSize?: LiquidGlassForcedSize | null;
  /** Allows disabling SVG refraction cleanly when not needed (e.g. non-liquid themes) */
  enabled?: boolean;
}

export interface LiquidGlassProps
  extends React.HTMLAttributes<HTMLDivElement>,
    LiquidGlassFilterOptions {
  interactive?: boolean;
}

const DISPLACEMENT_CACHE_LIMIT = 48;
const displacementUrlCache = new Map<string, string>();
let sharedDispCanvas: HTMLCanvasElement | null = null;
let sharedDispCtx: CanvasRenderingContext2D | null = null;

function getSharedDispContext(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (!sharedDispCanvas) {
    sharedDispCanvas = document.createElement("canvas");
    sharedDispCtx = sharedDispCanvas.getContext("2d");
  }
  if (!sharedDispCtx) return null;
  if (sharedDispCanvas.width !== w) sharedDispCanvas.width = w;
  if (sharedDispCanvas.height !== h) sharedDispCanvas.height = h;
  return sharedDispCtx;
}

let cachedChromiumSupport: boolean | null = null;
function getInitialChromiumSupport(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(prefers-reduced-transparency: reduce)")?.matches) {
    return false;
  }
  if (cachedChromiumSupport === null) {
    cachedChromiumSupport = detectChromiumSvgBackdropSupport(
      navigator.userAgent ?? "",
      "chrome" in window,
    );
  }
  return cachedChromiumSupport;
}

export function generateDisplacementMap(
  w: number,
  h: number,
  r: number,
  bezel: number,
): string {
  if (typeof document === "undefined") return "";

  // Use full 1:1 resolution for compact droplets (sliders, switches, small pills)
  // so Snell's Law bezel gradients stay razor-sharp without 2x2 pixelation.
  const scale = Math.max(w, h) <= 96 ? 1 : 0.5;
  const cw = Math.max(2, Math.round(w * scale));
  const ch = Math.max(2, Math.round(h * scale));
  const cr = Math.min(r * scale, cw * 0.5, ch * 0.5);
  const cb = Math.max(2, Math.min(bezel * scale, Math.min(cw, ch) * 0.48));

  const cacheKey = `${cw}x${ch}:${cr.toFixed(1)}:${cb.toFixed(1)}`;
  const cached = displacementUrlCache.get(cacheKey);
  if (cached) {
    // LRU touch
    displacementUrlCache.delete(cacheKey);
    displacementUrlCache.set(cacheKey, cached);
    return cached;
  }

  const ctx = getSharedDispContext(cw, ch);
  if (!ctx || !sharedDispCanvas) return "";

  const rgba = generateDisplacementRgbaBuffer(cw, ch, cr, cb);
  const imgData = new ImageData(rgba as ImageDataArray, cw, ch);
  ctx.putImageData(imgData, 0, 0);
  const dataUrl = sharedDispCanvas.toDataURL("image/png");

  if (displacementUrlCache.size >= DISPLACEMENT_CACHE_LIMIT) {
    const oldestKey = displacementUrlCache.keys().next().value;
    if (oldestKey !== undefined) displacementUrlCache.delete(oldestKey);
  }
  displacementUrlCache.set(cacheKey, dataUrl);
  return dataUrl;
}

/**
 * Shared hook that attaches dynamic Snell's Law SVG Displacement Map refraction
 * directly onto any host element (`<div>`, `<button>`, etc.) without introducing
 * an intermediate stacking-context barrier.
 *
 * Implements:
 * - SKILL.md §7.1: Measures unscaled `offsetWidth`/`offsetHeight` so `:hover`/`:active`
 *   spring transforms never misalign the displacement map.
 * - SKILL.md §7.3: Supports `forcedSize` for zero-latency frame-1 droplet expansion.
 */
export function useLiquidGlassFilter<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  {
    bezelWidth = 22,
    refractScale = 54,
    borderRadius = 24,
    chromiumBlurPx = 1.5,
    chromaticDispersion = true,
    forcedSize = null,
    enabled = true,
  }: LiquidGlassFilterOptions,
) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const filterId = `lg-refract-${rawId}`;
  const [measuredMap, setMeasuredMap] = useState<{ url: string; w: number; h: number } | null>(
    null,
  );
  const [supportsSvgBackdrop, setSupportsSvgBackdrop] = useState<boolean>(() =>
    enabled ? getInitialChromiumSupport() : false,
  );

  useEffect(() => {
    if (!enabled) {
      setSupportsSvgBackdrop(false);
      return;
    }
    if (typeof window === "undefined") return;
    const mq = window.matchMedia?.("(prefers-reduced-transparency: reduce)");
    const update = () => {
      if (mq?.matches) {
        setSupportsSvgBackdrop(false);
        return;
      }
      const ok = detectChromiumSvgBackdropSupport(
        navigator.userAgent ?? "",
        "chrome" in window,
      );
      cachedChromiumSupport = ok;
      setSupportsSvgBackdrop(ok);
    };
    update();
    mq?.addEventListener("change", update);
    return () => {
      mq?.removeEventListener("change", update);
    };
  }, [enabled]);

  // Synchronous frame-1 map when forcedSize is supplied (SKILL.md §7.3)
  const forcedMap = useMemo(() => {
    if (!enabled || !supportsSvgBackdrop || !forcedSize) return null;
    const w = Math.round(forcedSize.w);
    const h = Math.round(forcedSize.h);
    if (w <= 4 || h <= 4) return null;
    const url = generateDisplacementMap(w, h, borderRadius, bezelWidth);
    return url ? { url, w, h } : null;
  }, [enabled, supportsSvgBackdrop, forcedSize?.w, forcedSize?.h, borderRadius, bezelWidth]);

  useEffect(() => {
    if (
      !enabled ||
      !supportsSvgBackdrop ||
      forcedSize ||
      !ref.current ||
      typeof ResizeObserver === "undefined"
    ) {
      return;
    }
    const el = ref.current;

    const updateForSize = (w: number, h: number) => {
      if (w > 4 && h > 4) {
        const url = generateDisplacementMap(w, h, borderRadius, bezelWidth);
        if (url) {
          setMeasuredMap((prev) =>
            prev && prev.url === url && prev.w === w && prev.h === h ? prev : { url, w, h },
          );
        }
      }
    };

    // SKILL.md §7.1: Read unscaled layout box (`offsetWidth`/`offsetHeight`) instead of
    // `getBoundingClientRect()` so hover/active spring transforms never skew the map.
    const initW = el.offsetWidth || Math.round(el.getBoundingClientRect().width);
    const initH = el.offsetHeight || Math.round(el.getBoundingClientRect().height);
    updateForSize(initW, initH);

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const borderBox = entry.borderBoxSize?.[0];
      const w = Math.round(el.offsetWidth || (borderBox ? borderBox.inlineSize : 0));
      const h = Math.round(el.offsetHeight || (borderBox ? borderBox.blockSize : 0));
      updateForSize(w, h);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, supportsSvgBackdrop, forcedSize, ref, borderRadius, bezelWidth]);

  const mapData = forcedMap ?? measuredMap;

  const scaleR = +(refractScale * 1.12).toFixed(2);
  const scaleG = +refractScale.toFixed(2);
  const scaleB = +(refractScale * 0.88).toFixed(2);

  const backdropStyle = useMemo<React.CSSProperties>(
    () =>
      enabled && supportsSvgBackdrop && mapData
        ? {
            // NOTE: Do NOT set WebkitBackdropFilter to a different blur() fallback here —
            // in Chromium/WebView2 `-webkit-backdrop-filter` is an alias for `backdrop-filter`
            // and setting it second would overwrite `url(#lg-refract-*)`.
            backdropFilter: `url(#${filterId}) blur(${chromiumBlurPx}px) saturate(185%) brightness(1.06)`,
          }
        : {},
    [enabled, supportsSvgBackdrop, mapData, filterId, chromiumBlurPx],
  );

  const filterSvg = useMemo(
    () =>
      enabled && supportsSvgBackdrop && mapData ? (
        <svg
          width="0"
          height="0"
          style={{ position: "fixed", pointerEvents: "none", width: 0, height: 0 }}
          aria-hidden="true"
        >
          <defs>
            <filter
              id={filterId}
              x="0%"
              y="0%"
              width="100%"
              height="100%"
              colorInterpolationFilters="sRGB"
            >
              <feImage
                href={mapData.url}
                x="0"
                y="0"
                width={mapData.w}
                height={mapData.h}
                preserveAspectRatio="none"
                result="dispMap"
              />
              {chromaticDispersion ? (
                <>
                  <feDisplacementMap
                    in="SourceGraphic"
                    in2="dispMap"
                    scale={scaleR}
                    xChannelSelector="R"
                    yChannelSelector="G"
                    result="dispR"
                  />
                  <feColorMatrix
                    in="dispR"
                    type="matrix"
                    values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
                    result="chanR"
                  />
                  <feDisplacementMap
                    in="SourceGraphic"
                    in2="dispMap"
                    scale={scaleG}
                    xChannelSelector="R"
                    yChannelSelector="G"
                    result="dispG"
                  />
                  <feColorMatrix
                    in="dispG"
                    type="matrix"
                    values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
                    result="chanG"
                  />
                  <feDisplacementMap
                    in="SourceGraphic"
                    in2="dispMap"
                    scale={scaleB}
                    xChannelSelector="R"
                    yChannelSelector="G"
                    result="dispB"
                  />
                  <feColorMatrix
                    in="dispB"
                    type="matrix"
                    values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
                    result="chanB"
                  />
                  <feBlend in="chanR" in2="chanG" mode="screen" result="rg" />
                  <feBlend in="rg" in2="chanB" mode="screen" result="rgb" />
                  <feGaussianBlur in="rgb" stdDeviation="0.35" />
                </>
              ) : (
                <>
                  <feDisplacementMap
                    in="SourceGraphic"
                    in2="dispMap"
                    scale={scaleG}
                    xChannelSelector="R"
                    yChannelSelector="G"
                    result="refracted"
                  />
                  <feGaussianBlur in="refracted" stdDeviation="0.35" />
                </>
              )}
            </filter>
          </defs>
        </svg>
      ) : null,
    [enabled, supportsSvgBackdrop, mapData, filterId, chromaticDispersion, scaleR, scaleG, scaleB],
  );

  return { filterSvg, backdropStyle, supportsSvgBackdrop, mapData };
}

/**
 * Reusable Apple Liquid Glass Optical Container (`<LiquidGlass />` — SKILL.md §4 & §6).
 * Combines 4-layer optical CSS tokens with a dynamic ResizeObserver-driven
 * Snell's Law SVG Displacement Map and optional RGB chromatic dispersion on Chromium.
 */
export const LiquidGlass: React.FC<LiquidGlassProps> = React.memo(({
  bezelWidth = 22,
  refractScale = 54,
  borderRadius = 24,
  chromiumBlurPx = 1.5,
  chromaticDispersion = true,
  forcedSize = null,
  enabled = true,
  interactive = false,
  className = "",
  style,
  children,
  ...rest
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const { filterSvg, backdropStyle } = useLiquidGlassFilter(ref, {
    bezelWidth,
    refractScale,
    borderRadius,
    chromiumBlurPx,
    chromaticDispersion,
    forcedSize,
    enabled,
  });

  const dynamicStyle = useMemo<React.CSSProperties>(
    () => ({
      borderRadius: `${borderRadius}px`,
      ...backdropStyle,
      ...style,
    }),
    [borderRadius, backdropStyle, style],
  );

  return (
    <>
      {filterSvg}
      <div
        ref={ref}
        className={`liquid-glass ${interactive ? "liquid-glass-interactive" : ""} ${className}`}
        style={dynamicStyle}
        {...rest}
      >
        {children}
      </div>
    </>
  );
});

LiquidGlass.displayName = "LiquidGlass";

export default LiquidGlass;
