export interface DynamicPalette {
  primary: string;
  secondary: string;
  glow: string;
  rim: string;
  surfaceTint: string;
  isLight: boolean;
}

export const DEFAULT_DYNAMIC_PALETTE: DynamicPalette = {
  primary: "rgb(112, 148, 255)",
  secondary: "rgb(176, 128, 255)",
  glow: "rgba(112, 148, 255, 0.55)",
  rim: "rgba(165, 195, 255, 0.45)",
  surfaceTint: "rgba(112, 148, 255, 0.14)",
  isLight: false,
};

const MAX_CACHE = 48;
const SAMPLE_SIZE = 16;
const paletteCache = new Map<string, DynamicPalette>();
const inflightExtractions = new Map<string, Promise<DynamicPalette>>();

let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;

function getSharedContext(): CanvasRenderingContext2D | null {
  if (sharedCtx) return sharedCtx;
  if (typeof document === "undefined") return null;
  sharedCanvas = document.createElement("canvas");
  sharedCanvas.width = SAMPLE_SIZE;
  sharedCanvas.height = SAMPLE_SIZE;
  sharedCtx = sharedCanvas.getContext("2d", { willReadFrequently: true });
  return sharedCtx;
}

function cacheKey(base64: string): string {
  const len = base64.length;
  const head = base64.slice(0, 48);
  const mid = base64.slice(Math.floor(len / 2), Math.floor(len / 2) + 32);
  const tail = base64.slice(-32);
  return `${len}:${head}:${mid}:${tail}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function normalizeDataUrl(thumbnailBase64: string): string {
  if (thumbnailBase64.startsWith("data:")) {
    return thumbnailBase64;
  }
  return `data:image/png;base64,${thumbnailBase64}`;
}

export async function extractPaletteFromBase64(
  thumbnailBase64: string | null | undefined,
): Promise<DynamicPalette> {
  if (!thumbnailBase64 || thumbnailBase64.length < 32) {
    return DEFAULT_DYNAMIC_PALETTE;
  }

  const key = cacheKey(thumbnailBase64);
  const cached = paletteCache.get(key);
  if (cached) {
    // LRU touch
    paletteCache.delete(key);
    paletteCache.set(key, cached);
    return cached;
  }

  const inflight = inflightExtractions.get(key);
  if (inflight) {
    return inflight;
  }

  const src = normalizeDataUrl(thumbnailBase64);

  const promise = new Promise<DynamicPalette>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    img.onload = () => {
      try {
        const ctx = getSharedContext();
        if (!ctx) {
          resolve(DEFAULT_DYNAMIC_PALETTE);
          return;
        }

        ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

        // 12 hue buckets weighted by saturation & mid-luminance
        interface Bucket {
          weight: number;
          r: number;
          g: number;
          b: number;
        }
        const buckets: Bucket[] = Array.from({ length: 12 }, () => ({
          weight: 0,
          r: 0,
          g: 0,
          b: 0,
        }));

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let validCount = 0;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 128) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];

          sumR += r;
          sumG += g;
          sumB += b;
          validCount++;

          const [h, s, l] = rgbToHsl(r, g, b);
          if (l < 0.08 || l > 0.94) continue;

          const satWeight = s * s * 2.2 + 0.08;
          const lumWeight = 1 - Math.abs(l - 0.52) * 1.15;
          const w = Math.max(0.02, satWeight * Math.max(0.15, lumWeight));

          const idx = Math.min(11, Math.floor(h * 12));
          buckets[idx].weight += w;
          buckets[idx].r += r * w;
          buckets[idx].g += g * w;
          buckets[idx].b += b * w;
        }

        const sorted = buckets
          .map((b, idx) => ({ ...b, idx }))
          .filter((b) => b.weight > 0.1)
          .sort((a, b) => b.weight - a.weight);

        let pr: number;
        let pg: number;
        let pb: number;

        if (sorted.length > 0) {
          const top = sorted[0];
          pr = top.r / top.weight;
          pg = top.g / top.weight;
          pb = top.b / top.weight;
        } else if (validCount > 0) {
          pr = sumR / validCount;
          pg = sumG / validCount;
          pb = sumB / validCount;
        } else {
          resolve(DEFAULT_DYNAMIC_PALETTE);
          return;
        }

        // Lift primary slightly for dark-glass luminescence
        const [ph, ps, pl] = rgbToHsl(pr, pg, pb);
        const boostedS = Math.min(0.92, Math.max(0.38, ps * 1.18));
        const boostedL = Math.min(0.72, Math.max(0.46, pl));
        const [r1, g1, b1] = hslToRgb(ph, boostedS, boostedL);

        // Pick a complementary / distinct secondary bucket
        const secondBucket = sorted.find(
          (b) => Math.min(Math.abs(b.idx - sorted[0].idx), 12 - Math.abs(b.idx - sorted[0].idx)) >= 2,
        );

        let r2: number;
        let g2: number;
        let b2: number;
        if (secondBucket) {
          const [sh, ss, sl] = rgbToHsl(
            secondBucket.r / secondBucket.weight,
            secondBucket.g / secondBucket.weight,
            secondBucket.b / secondBucket.weight,
          );
          [r2, g2, b2] = hslToRgb(
            sh,
            Math.min(0.9, Math.max(0.35, ss * 1.12)),
            Math.min(0.72, Math.max(0.44, sl)),
          );
        } else {
          [r2, g2, b2] = hslToRgb((ph + 0.12) % 1, boostedS * 0.9, Math.min(0.76, boostedL + 0.08));
        }

        const [rr, rg, rb] = hslToRgb(ph, Math.min(0.95, boostedS), Math.min(0.84, boostedL + 0.18));

        const palette: DynamicPalette = {
          primary: `rgb(${r1}, ${g1}, ${b1})`,
          secondary: `rgb(${r2}, ${g2}, ${b2})`,
          glow: `rgba(${r1}, ${g1}, ${b1}, 0.56)`,
          rim: `rgba(${rr}, ${rg}, ${rb}, 0.48)`,
          surfaceTint: `rgba(${r1}, ${g1}, ${b1}, 0.16)`,
          isLight: pl > 0.68,
        };

        if (paletteCache.size >= MAX_CACHE) {
          const firstKey = paletteCache.keys().next().value;
          if (firstKey) paletteCache.delete(firstKey);
        }
        paletteCache.set(key, palette);
        resolve(palette);
      } catch {
        resolve(DEFAULT_DYNAMIC_PALETTE);
      }
    };

    img.onerror = () => resolve(DEFAULT_DYNAMIC_PALETTE);
    img.src = src;
  }).finally(() => {
    inflightExtractions.delete(key);
  });

  inflightExtractions.set(key, promise);
  return promise;
}

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
  hasAlpha: boolean;
}

const RGB_REGEX =
  /rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)/i;

export function parseCssRgb(color: string): RgbaColor {
  const m = RGB_REGEX.exec(color);
  if (!m) {
    return { r: 112, g: 148, b: 255, a: 1, hasAlpha: false };
  }
  const hasAlpha = m[4] !== undefined;
  return {
    r: Math.max(0, Math.min(255, Number(m[1]))),
    g: Math.max(0, Math.min(255, Number(m[2]))),
    b: Math.max(0, Math.min(255, Number(m[3]))),
    a: hasAlpha ? Math.max(0, Math.min(1, Number(m[4]))) : 1,
    hasAlpha,
  };
}

export function lerpCssRgb(from: string, to: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 1));
  if (clamped <= 0) return from;
  if (clamped >= 1) return to;

  const c1 = parseCssRgb(from);
  const c2 = parseCssRgb(to);
  const r = Math.round(c1.r + (c2.r - c1.r) * clamped);
  const g = Math.round(c1.g + (c2.g - c1.g) * clamped);
  const b = Math.round(c1.b + (c2.b - c1.b) * clamped);

  if (c1.hasAlpha || c2.hasAlpha) {
    const a = Number((c1.a + (c2.a - c1.a) * clamped).toFixed(3));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  return `rgb(${r}, ${g}, ${b})`;
}

export function isSameDynamicPalette(a: DynamicPalette, b: DynamicPalette): boolean {
  return (
    a.primary === b.primary &&
    a.secondary === b.secondary &&
    a.glow === b.glow &&
    a.rim === b.rim &&
    a.surfaceTint === b.surfaceTint &&
    a.isLight === b.isLight
  );
}

export function lerpDynamicPalette(
  from: DynamicPalette,
  to: DynamicPalette,
  t: number,
): DynamicPalette {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 1));
  if (clamped <= 0) return from;
  if (clamped >= 1) return to;
  return {
    primary: lerpCssRgb(from.primary, to.primary, clamped),
    secondary: lerpCssRgb(from.secondary, to.secondary, clamped),
    glow: lerpCssRgb(from.glow, to.glow, clamped),
    rim: lerpCssRgb(from.rim, to.rim, clamped),
    surfaceTint: lerpCssRgb(from.surfaceTint, to.surfaceTint, clamped),
    isLight: clamped >= 0.5 ? to.isLight : from.isLight,
  };
}
