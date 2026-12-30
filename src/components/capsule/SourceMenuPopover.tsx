import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Music2, Settings } from "lucide-react";
import type { AppLanguage, InkMode, MediaSourceInfo, ThemeMode } from "../../types/ipc";
import { useI18n } from "../../i18n";
import type { DynamicPalette } from "../../utils/colorExtract";
import { LIQUID_POPOVER_SPRING, LiquidGlassSurface } from "../LiquidGlassSurface";

export interface SourceMenuPopoverProps {
  theme: ThemeMode;
  inkMode?: InkMode;
  language?: AppLanguage;
  palette: DynamicPalette;
  accentColor: string;
  glowColor: string;
  popoverOpensUp: boolean;
  sources: MediaSourceInfo[];
  onKeepExpanded: () => void;
  onSelectSource: (sourceId: string) => void;
  onOpenSettings: () => void;
  onClose?: () => void;
}

/**
 * Origin-emerging media source selector popover.
 * Disables extra WebGL2 context allocation so popovers stay lightweight and instant.
 * Supports Escape to close and ArrowUp/ArrowDown keyboard focus navigation.
 */
export const SourceMenuPopover: React.FC<SourceMenuPopoverProps> = React.memo(({
  theme,
  inkMode = "light",
  language,
  palette,
  accentColor,
  glowColor,
  popoverOpensUp,
  sources,
  onKeepExpanded,
  onSelectSource,
  onOpenSettings,
  onClose,
}) => {
  const t = useI18n(language);
  const reducedMotion = Boolean(useReducedMotion());
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [dissolveClass, setDissolveClass] = useState("");
  const isLiquidGlass = theme === "liquid-glass";

  const syncScrollDissolve = useCallback(() => {
    const el = listScrollRef.current;
    if (!el) {
      setDissolveClass("");
      return;
    }
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 2) {
      setDissolveClass("");
      return;
    }
    const canTop = el.scrollTop > 2;
    const canBottom = el.scrollTop < maxScroll - 2;
    const next =
      canTop && canBottom
        ? "lg-scroll-dissolve-both"
        : canTop
          ? "lg-scroll-dissolve-top"
          : canBottom
            ? "lg-scroll-dissolve-bottom"
            : "";
    setDissolveClass((prev) => (prev === next ? prev : next));
  }, []);

  useEffect(() => {
    const raf = window.requestAnimationFrame(syncScrollDissolve);
    return () => window.cancelAnimationFrame(raf);
  }, [sources.length, syncScrollDissolve]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const root = menuRef.current;
      if (!root) return;
      const items = Array.from(
        root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (items.length === 0) return;
      e.preventDefault();
      const currentIdx = items.findIndex((el) => el === document.activeElement);
      const nextIdx =
        e.key === "ArrowDown"
          ? currentIdx < 0
            ? 0
            : (currentIdx + 1) % items.length
          : currentIdx <= 0
            ? items.length - 1
            : currentIdx - 1;
      items[nextIdx]?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <motion.div
      ref={menuRef}
      role="menu"
      aria-label={t.capsule.sourceMenu.title}
      data-capsule-hit-region="true"
      data-capsule-hit-kind="source-menu"
      onMouseEnter={onKeepExpanded}
      onPointerMove={onKeepExpanded}
      initial={
        reducedMotion
          ? { opacity: 0 }
          : {
              opacity: 0,
              scale: 0.71,
              y: popoverOpensUp ? 6 : -6,
            }
      }
      animate={{
        opacity: 1,
        scale: 1,
        y: 0,
      }}
      exit={
        reducedMotion
          ? { opacity: 0 }
          : {
              opacity: 0,
              scale: 0.71,
              y: popoverOpensUp ? 5 : -5,
            }
      }
      transition={
        reducedMotion
          ? { duration: 0.08 }
          : {
              scale: LIQUID_POPOVER_SPRING,
              y: LIQUID_POPOVER_SPRING,
              opacity: { duration: 0.13, ease: [0.22, 1, 0.36, 1] },
            }
      }
      style={{
        transformOrigin: popoverOpensUp ? "bottom right" : "top right",
        ...(popoverOpensUp
          ? { bottom: "calc(100% + 8px)" }
          : { top: "calc(100% + 8px)" }),
      }}
      className="absolute right-0 z-30 w-56"
    >
      <LiquidGlassSurface
        theme={theme}
        materialTier="panel"
        inkModeOverride={inkMode}
        surfaceVariant="popover"
        dynamicPalette={palette}
        borderRadius={20}
        disableRefraction
        className="w-full p-2"
      >
        <div className="mb-1 flex items-center justify-between px-2 pt-0.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.08em] lg-text-muted">
            {t.capsule.sourceMenu.title}
          </span>
          {sources.length > 0 && (
            <span className="text-[10px] tabular-nums lg-text-muted">
              {sources.length}
            </span>
          )}
        </div>

        {sources.length > 0 ? (
          <div
            ref={listScrollRef}
            onScroll={syncScrollDissolve}
            className={`custom-scrollbar flex max-h-[112px] flex-col gap-1 overflow-y-auto ${dissolveClass}`}
          >
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                role="menuitem"
                onClick={() => onSelectSource(src.id)}
                className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                  isLiquidGlass ? "lg-track-12" : ""
                } ${
                  src.isActive
                    ? isLiquidGlass
                      ? "lg-chip-active font-semibold lg-text-primary"
                      : "bg-white/[0.12] font-semibold text-white"
                    : isLiquidGlass
                      ? "lg-hover-surface lg-text-secondary"
                      : "hover:bg-white/[0.08] lg-text-secondary"
                }`}
              >
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-lg"
                  style={{
                    backgroundColor: src.isActive
                      ? "var(--lg-chip-active-bg)"
                      : "var(--lg-chip-bg)",
                  }}
                >
                  <Music2
                    className="h-3 w-3"
                    style={{ color: src.isActive ? accentColor : undefined }}
                  />
                </span>
                <span className="min-w-0 flex-1 truncate">{src.name}</span>
                {src.isActive && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: accentColor,
                      boxShadow: isLiquidGlass ? `0 0 8px ${glowColor}` : "none",
                    }}
                  />
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="px-2.5 py-2 text-[11px] lg-text-muted">{t.capsule.sourceMenu.empty}</div>
        )}

        <div className="lg-divider mt-1.5 border-t pt-1.5">
          <button
            type="button"
            role="menuitem"
            onClick={onOpenSettings}
            className="lg-hover-surface flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[11.5px] font-medium lg-text-secondary focus:outline-none focus-visible:ring-1 focus-visible:ring-white/60"
          >
            <Settings className="h-3.5 w-3.5 shrink-0" />
            <span>{t.capsule.sourceMenu.openSettings}</span>
          </button>
        </div>
      </LiquidGlassSurface>
    </motion.div>
  );
});
SourceMenuPopover.displayName = "SourceMenuPopover";
