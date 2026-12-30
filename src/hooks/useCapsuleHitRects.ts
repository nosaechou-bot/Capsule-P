import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  areCapsuleHitRectsEqual,
  normalizeCapsuleHitRects,
  type CapsuleHitRect,
} from "../utils/capsuleLogic";

export interface UseCapsuleHitRectsOptions {
  isSlideHidden: boolean;
  wrapperRef: RefObject<HTMLDivElement | null>;
  rootContainerRef: RefObject<HTMLDivElement | null>;
  sourceMenuOpen: boolean;
  sourceMenuReady: boolean;
  /** Lightweight layout/visibility triggers that schedule a rAF re-measure without recreating observers. */
  measureTriggerKey: string;
}

function getUntransformedLayoutRect(el: HTMLElement): CapsuleHitRect {
  let x = 0;
  let y = 0;
  let cur: HTMLElement | null = el;
  while (cur) {
    x += cur.offsetLeft - cur.scrollLeft;
    y += cur.offsetTop - cur.scrollTop;
    cur = cur.offsetParent as HTMLElement | null;
  }
  return {
    x,
    y,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

/**
 * Synchronizes exact visible interactive UI rectangles (in untransformed CSS viewport px)
 * to Rust so transparent window padding & empty space pass 100% of clicks through to apps behind.
 *
 * Keeps ResizeObserver, MutationObserver, and window.resize mounted persistently while visible
 * instead of tearing them down on every tab/hover/menu state change.
 */
export function useCapsuleHitRects({
  isSlideHidden,
  wrapperRef,
  rootContainerRef,
  sourceMenuOpen,
  sourceMenuReady,
  measureTriggerKey,
}: UseCapsuleHitRectsOptions): void {
  const lastSentHitRectsRef = useRef<CapsuleHitRect[] | null>(null);
  const scheduleMeasureRef = useRef<(() => void) | null>(null);
  const sourceMenuOpenRef = useRef(sourceMenuOpen);
  const sourceMenuReadyRef = useRef(sourceMenuReady);
  sourceMenuOpenRef.current = sourceMenuOpen;
  sourceMenuReadyRef.current = sourceMenuReady;

  useLayoutEffect(() => {
    if (isSlideHidden) {
      scheduleMeasureRef.current = null;
      return;
    }

    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const sendHitRects = (rects: CapsuleHitRect[]) => {
      const prev = lastSentHitRectsRef.current;
      if (prev && areCapsuleHitRectsEqual(prev, rects, 1)) {
        return;
      }
      lastSentHitRectsRef.current = rects;
      invoke("update_capsule_hit_rects", { rects }).catch(() => {});
    };

    let rafId: number | null = null;
    const observedEls = new Set<HTMLElement>();
    let resizeObserver: ResizeObserver | null = null;

    const measureAndSync = () => {
      rafId = null;
      const nodes = wrapper.querySelectorAll<HTMLElement>('[data-capsule-hit-region="true"]');
      const rawRects: CapsuleHitRect[] = [];
      const activeNodes = new Set<HTMLElement>();
      const allowSourceMenu = sourceMenuOpenRef.current && sourceMenuReadyRef.current;

      nodes.forEach((el) => {
        if (el.dataset.capsuleHitKind === "source-menu" && !allowSourceMenu) {
          return;
        }
        activeNodes.add(el);
        rawRects.push(getUntransformedLayoutRect(el));
      });

      if (resizeObserver) {
        for (const oldEl of observedEls) {
          if (!activeNodes.has(oldEl) && oldEl !== rootContainerRef.current) {
            resizeObserver.unobserve(oldEl);
            observedEls.delete(oldEl);
          }
        }
        for (const el of activeNodes) {
          if (!observedEls.has(el)) {
            resizeObserver.observe(el);
            observedEls.add(el);
          }
        }
      }

      const viewport =
        typeof window !== "undefined"
          ? { width: window.innerWidth, height: window.innerHeight }
          : undefined;
      const normalized = normalizeCapsuleHitRects(rawRects, viewport);
      if (normalized.length > 0) {
        sendHitRects(normalized);
      }
    };

    const scheduleMeasure = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(measureAndSync);
      }
    };
    scheduleMeasureRef.current = scheduleMeasure;

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      if (rootContainerRef.current) {
        resizeObserver.observe(rootContainerRef.current);
        observedEls.add(rootContainerRef.current);
      }
    }

    measureAndSync();

    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(scheduleMeasure)
        : null;
    mutationObserver?.observe(wrapper, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-capsule-hit-region", "data-capsule-hit-kind"],
    });

    window.addEventListener("resize", scheduleMeasure);

    return () => {
      scheduleMeasureRef.current = null;
      window.removeEventListener("resize", scheduleMeasure);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      observedEls.clear();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isSlideHidden, wrapperRef, rootContainerRef]);

  useEffect(() => {
    scheduleMeasureRef.current?.();
  }, [measureTriggerKey]);
}
