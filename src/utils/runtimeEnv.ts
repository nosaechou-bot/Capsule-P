import { useSyncExternalStore } from "react";

/**
 * True when running inside the Tauri WebView2 desktop runtime (false in standalone Vite preview).
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export const IS_TAURI_RUNTIME: boolean = isTauriRuntime();

export interface A11yMediaPrefs {
  reducedTransparency: boolean;
  highContrast: boolean;
  reducedMotion: boolean;
}

const DEFAULT_A11Y_PREFS: A11yMediaPrefs = {
  reducedTransparency: false,
  highContrast: false,
  reducedMotion: false,
};

let a11ySnapshot: A11yMediaPrefs = DEFAULT_A11Y_PREFS;
let a11yInitialized = false;
let mqlTrans: MediaQueryList | null = null;
let mqlContrast: MediaQueryList | null = null;
let mqlMotion: MediaQueryList | null = null;
const a11yListeners = new Set<() => void>();

function ensureMediaQueries(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (!mqlTrans) {
    mqlTrans = window.matchMedia("(prefers-reduced-transparency: reduce)");
  }
  if (!mqlContrast) {
    mqlContrast = window.matchMedia("(prefers-contrast: more)");
  }
  if (!mqlMotion) {
    mqlMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  }
  return true;
}

function refreshA11ySnapshot(): boolean {
  if (!ensureMediaQueries()) return false;
  const nextTrans = Boolean(mqlTrans?.matches);
  const nextContrast = Boolean(mqlContrast?.matches);
  const nextMotion = Boolean(mqlMotion?.matches);

  if (
    !a11yInitialized ||
    a11ySnapshot.reducedTransparency !== nextTrans ||
    a11ySnapshot.highContrast !== nextContrast ||
    a11ySnapshot.reducedMotion !== nextMotion
  ) {
    a11yInitialized = true;
    a11ySnapshot = {
      reducedTransparency: nextTrans,
      highContrast: nextContrast,
      reducedMotion: nextMotion,
    };
    return true;
  }
  return false;
}

function handleA11yMediaChange(): void {
  if (refreshA11ySnapshot()) {
    a11yListeners.forEach((cb) => cb());
  }
}

function subscribeA11yMediaPrefs(cb: () => void): () => void {
  if (!ensureMediaQueries()) return () => {};
  refreshA11ySnapshot();
  if (a11yListeners.size === 0) {
    mqlTrans?.addEventListener("change", handleA11yMediaChange);
    mqlContrast?.addEventListener("change", handleA11yMediaChange);
    mqlMotion?.addEventListener("change", handleA11yMediaChange);
  }
  a11yListeners.add(cb);
  return () => {
    a11yListeners.delete(cb);
    if (a11yListeners.size === 0) {
      mqlTrans?.removeEventListener("change", handleA11yMediaChange);
      mqlContrast?.removeEventListener("change", handleA11yMediaChange);
      mqlMotion?.removeEventListener("change", handleA11yMediaChange);
    }
  };
}

function getA11yMediaPrefsSnapshot(): A11yMediaPrefs {
  if (!a11yInitialized) {
    refreshA11ySnapshot();
  }
  return a11ySnapshot;
}

/**
 * Shared singleton subscription for OS accessibility media queries
 * (`prefers-reduced-transparency`, `prefers-contrast`, `prefers-reduced-motion`).
 * Avoids attaching duplicate `MediaQueryList` listeners across every glass surface/control.
 */
export function useA11yMediaPrefs(): A11yMediaPrefs {
  return useSyncExternalStore(
    subscribeA11yMediaPrefs,
    getA11yMediaPrefsSnapshot,
    () => DEFAULT_A11Y_PREFS,
  );
}

/**
 * Zero-allocation synchronous read of `prefers-reduced-motion: reduce` using the shared MQL singleton.
 */
export function prefersReducedMotionNow(): boolean {
  if (!ensureMediaQueries()) return false;
  return Boolean(mqlMotion?.matches);
}
