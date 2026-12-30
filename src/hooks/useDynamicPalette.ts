import { useEffect, useRef, useState } from "react";
import type { AppSettings } from "../types/ipc";
import {
  DEFAULT_DYNAMIC_PALETTE,
  extractPaletteFromBase64,
  isSameDynamicPalette,
  lerpDynamicPalette,
  type DynamicPalette,
} from "../utils/colorExtract";
import { prefersReducedMotionNow } from "../utils/runtimeEnv";

/**
 * Extracts a dynamic color palette from the current album art and morphs
 * smoothly on track changes for the Dynamic theme while avoiding unnecessary
 * re-render bursts in Liquid Glass / Spotify / Reduced Motion modes.
 */
export function useDynamicPalette(
  thumbnailBase64: string | null | undefined,
  theme: AppSettings["theme"],
): DynamicPalette {
  const [palette, setPalette] = useState<DynamicPalette>(DEFAULT_DYNAMIC_PALETTE);
  const paletteRef = useRef<DynamicPalette>(DEFAULT_DYNAMIC_PALETTE);
  const paletteRafRef = useRef<number | null>(null);

  useEffect(() => {
    if (theme === "spotify") return;
    let active = true;
    const cancelAnim = () => {
      if (paletteRafRef.current !== null) {
        window.cancelAnimationFrame(paletteRafRef.current);
        paletteRafRef.current = null;
      }
    };

    extractPaletteFromBase64(thumbnailBase64 ?? null).then((target) => {
      if (!active) return;
      const start = paletteRef.current;
      if (isSameDynamicPalette(start, target)) return;

      cancelAnim();

      if (prefersReducedMotionNow() || theme === "liquid-glass") {
        // Liquid Glass uses live desktop refraction; apply palette immediately without 14 full-tree re-renders
        paletteRef.current = target;
        setPalette(target);
        return;
      }

      const DURATION_MS = 520;
      const MIN_FRAME_MS = 80; // ~12fps eased color morph (~6 commits instead of 14+)
      const startTime = performance.now();
      let lastCommitAt = startTime;

      const step = (now: number) => {
        if (!active) return;
        const rawT = Math.min(1, Math.max(0, (now - startTime) / DURATION_MS));
        if (rawT < 1 && now - lastCommitAt < MIN_FRAME_MS) {
          paletteRafRef.current = window.requestAnimationFrame(step);
          return;
        }
        lastCommitAt = now;
        const eased = 1 - Math.pow(1 - rawT, 3);
        const next = rawT >= 1 ? target : lerpDynamicPalette(start, target, eased);
        paletteRef.current = next;
        setPalette(next);

        if (rawT < 1) {
          paletteRafRef.current = window.requestAnimationFrame(step);
        } else {
          paletteRafRef.current = null;
        }
      };

      paletteRafRef.current = window.requestAnimationFrame(step);
    });

    return () => {
      active = false;
      cancelAnim();
    };
  }, [thumbnailBase64, theme]);

  return palette;
}
