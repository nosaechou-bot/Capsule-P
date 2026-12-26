import React from "react";
import { motion } from "framer-motion";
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
}

/**
 * Origin-emerging media source selector popover.
 * Disables extra WebGL2 context allocation so popovers stay lightweight and instant.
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
}) => {
  const t = useI18n(language);
  return (
    <motion.div
      data-capsule-hit-region="true"
      data-capsule-hit-kind="source-menu"
      onMouseEnter={onKeepExpanded}
      onPointerMove={onKeepExpanded}
      initial={{
        opacity: 0,
        scale: 0.45,
      }}
      animate={{
        opacity: 1,
        scale: 1,
      }}
      exit={{
        opacity: 0,
        scale: 0.45,
      }}
      transition={LIQUID_POPOVER_SPRING}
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
            className={`custom-scrollbar flex max-h-[112px] flex-col gap-1 overflow-y-auto ${
              sources.length > 3 ? "lg-scroll-edge-mask" : ""
            }`}
          >
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => onSelectSource(src.id)}
                className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                  src.isActive
                    ? "lg-chip-active font-semibold lg-text-primary"
                    : "lg-hover-surface lg-text-secondary"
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
                      boxShadow: `0 0 8px ${glowColor}`,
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
            onClick={onOpenSettings}
            className="lg-hover-surface flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[11.5px] font-medium lg-text-secondary"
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
