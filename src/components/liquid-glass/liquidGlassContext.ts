import React, { useContext } from "react";
import type { ThemeMode } from "../../types/ipc";

export interface LiquidGlassContactContextValue {
  pressAtClientPoint: (clientX: number, clientY: number) => void;
  releaseContact: () => void;
  theme?: ThemeMode;
}

export const LiquidGlassContactContext =
  React.createContext<LiquidGlassContactContextValue | null>(null);

export function useLiquidGlassContact(): LiquidGlassContactContextValue | null {
  return useContext(LiquidGlassContactContext);
}

export function useLiquidGlassTheme(): ThemeMode {
  return useContext(LiquidGlassContactContext)?.theme ?? "liquid-glass";
}

// Physically grounded Apple WWDC25 Liquid Glass spring dynamics (critically damped to prevent subpixel text bounce)
export const LIQUID_MORPH_SPRING = {
  type: "spring" as const,
  stiffness: 400,
  damping: 36,
  mass: 0.80,
};

/** Popover / Menu Origin Liquid Emergence (critically damped to prevent text wobble) */
export const LIQUID_POPOVER_SPRING = {
  type: "spring" as const,
  stiffness: 460,
  damping: 36,
  mass: 0.72,
};

/** Sliding Glass Pill / Tab Indicator spring */
export const LIQUID_PILL_SPRING = {
  type: "spring" as const,
  stiffness: 440,
  damping: 28,
  mass: 0.78,
};
