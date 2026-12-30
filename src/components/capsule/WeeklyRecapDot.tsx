import React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useI18n } from "../../i18n";
import type { AppLanguage } from "../../types/ipc";

export interface WeeklyRecapDotProps {
  hasUnseen: boolean;
  open: boolean;
  language?: AppLanguage;
  onClick: (e: React.MouseEvent) => void;
}

export const WeeklyRecapDot: React.FC<WeeklyRecapDotProps> = React.memo(({
  hasUnseen,
  open,
  language = "zh-TW",
  onClick,
}) => {
  const t = useI18n(language);
  const tr = t.capsule.weeklyRecap;
  const reducedMotion = Boolean(useReducedMotion());

  return (
    <motion.button
      type="button"
      data-testid="weekly-recap-dot"
      onClick={onClick}
      aria-label={tr.ariaLabel}
      aria-expanded={open}
      initial={reducedMotion ? false : { scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={reducedMotion ? { opacity: 0 } : { scale: 0, opacity: 0 }}
      transition={reducedMotion ? { duration: 0.01 } : { type: "spring", stiffness: 460, damping: 24 }}
      className="group relative flex h-4 w-4 items-center justify-center rounded-full focus:outline-none"
    >
      {hasUnseen && !open && !reducedMotion && (
        <motion.span
          aria-hidden="true"
          animate={{ scale: [1, 1.42, 1], opacity: [0.55, 0.1, 0.55] }}
          transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
          className="absolute inset-0 rounded-full bg-amber-400/55"
        />
      )}
      <span
        className={`relative block h-2.5 w-2.5 rounded-full border border-slate-900/20 ring-1 ring-white/75 transition-transform duration-200 group-hover:scale-125 ${
          open
            ? "bg-amber-300 shadow-[0_0_10px_rgba(251,191,36,0.9)]"
            : hasUnseen
              ? "bg-amber-400 shadow-[0_0_9px_rgba(245,158,11,0.85)]"
              : "bg-amber-300/80 shadow-[0_1px_3px_rgba(15,23,42,0.3)]"
        }`}
      />
    </motion.button>
  );
});

WeeklyRecapDot.displayName = "WeeklyRecapDot";
