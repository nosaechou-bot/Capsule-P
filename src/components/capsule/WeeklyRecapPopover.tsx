import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { Check, Copy, Headphones, Trash2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type { AppLanguage, InkMode, ThemeMode } from "../../types/ipc";
import type { DynamicPalette } from "../../utils/colorExtract";
import {
  formatListeningDuration,
  type WeeklyRecapSummary,
} from "../../utils/listeningRecap";
import {
  LIQUID_PILL_SPRING,
  LIQUID_POPOVER_SPRING,
  LiquidGlassSurface,
} from "../LiquidGlassSurface";

export { useWeeklyRecap } from "../../hooks/useWeeklyRecap";
export { WeeklyRecapDot, type WeeklyRecapDotProps } from "./WeeklyRecapDot";

const CLEAR_CONFIRM_TIMEOUT_MS = 3000;

export interface WeeklyRecapPopoverProps {
  open: boolean;
  summary: WeeklyRecapSummary;
  theme: ThemeMode;
  inkMode: InkMode;
  palette: DynamicPalette;
  opensUp: boolean;
  language?: AppLanguage;
  alignLeft?: boolean;
  onKeepExpanded?: () => void;
  onReset?: () => void;
  onClose: () => void;
}

export const WeeklyRecapPopover: React.FC<WeeklyRecapPopoverProps> = React.memo(({
  open,
  summary,
  theme,
  inkMode,
  palette,
  opensUp,
  language = "zh-TW",
  alignLeft = false,
  onKeepExpanded,
  onReset,
  onClose,
}) => {
  const t = useI18n(language);
  const tr = t.capsule.weeklyRecap;
  const layoutScopeId = useId();
  const reducedMotion = Boolean(useReducedMotion());

  const [copied, setCopied] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [rankTab, setRankTab] = useState<"tracks" | "artists">("tracks");

  const copyTimerRef = useRef<number | null>(null);
  const clearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (clearTimerRef.current !== null) window.clearTimeout(clearTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (rankTab === "artists" && summary.topArtists.length === 0) {
      setRankTab("tracks");
    }
  }, [rankTab, summary.topArtists.length]);

  const maxDailySecs = useMemo(
    () => Math.max(60, ...summary.dailySecs),
    [summary.dailySecs],
  );

  const maxSlotSecs = useMemo(
    () => Math.max(60, ...summary.timeSlotSecs),
    [summary.timeSlotSecs],
  );

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    const lines = [
      `Capsule_P · ${tr.ariaLabel} (${summary.weekRangeLabel})`,
      `${tr.totalListen} ${formatListeningDuration(summary.totalSecs)} · ${tr.focus} ${formatListeningDuration(summary.focusSecs)} · ${tr.plays} ${summary.totalPlays}`,
      ...(rankTab === "artists" && summary.topArtists.length > 0
        ? summary.topArtists.map(
            (a, i) =>
              `${i + 1}. ${a.artist} (${formatListeningDuration(a.listenSecs)} · ${a.plays}×)`,
          )
        : summary.topTracks.map(
            (item, i) =>
              `${i + 1}. ${item.title}${item.artist ? ` — ${item.artist}` : ""} (${item.plays}×)`,
          )),
    ];
    navigator.clipboard?.writeText(lines.join("\n")).catch(() => {});
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1200);
  };

  const handleClearClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onReset) return;
    if (!confirmClear) {
      setConfirmClear(true);
      if (clearTimerRef.current !== null) window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false);
        clearTimerRef.current = null;
      }, CLEAR_CONFIRM_TIMEOUT_MS);
      return;
    }
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setConfirmClear(false);
    setRankTab("tracks");
    onReset();
  };

  const effectiveDarkInk = theme === "liquid-glass" && inkMode === "dark";
  const rowBg = effectiveDarkInk ? "bg-slate-900/[0.07]" : "bg-white/[0.09]";
  const hoverBtnClass = effectiveDarkInk
    ? "hover:bg-slate-900/10"
    : "hover:bg-white/15";
  const barInactiveBg = effectiveDarkInk ? "bg-slate-900/22" : "bg-white/28";
  const barZeroBg = effectiveDarkInk ? "bg-slate-900/15" : "bg-white/18";
  const accentAmber = effectiveDarkInk ? "text-amber-600" : "text-amber-300";
  const accentSky = effectiveDarkInk ? "text-sky-600" : "text-sky-400";
  const accentEmerald = effectiveDarkInk ? "text-emerald-600" : "text-emerald-400";
  const accentDanger = effectiveDarkInk
    ? "bg-rose-500/15 text-rose-700"
    : "bg-rose-500/25 text-rose-200";

  const activeTab =
    rankTab === "artists" && summary.topArtists.length > 0 ? "artists" : "tracks";

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="weekly-recap-popover"
          data-capsule-hit-region="true"
          data-capsule-hit-kind="weekly-recap"
          data-testid="weekly-recap-card"
          onMouseEnter={onKeepExpanded}
          initial={
            reducedMotion
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  scale: 0.71,
                  y: opensUp ? 6 : -6,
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
                  y: opensUp ? 5 : -5,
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
            transformOrigin: `${opensUp ? "bottom" : "top"} ${alignLeft ? "left" : "right"}`,
            ...(opensUp
              ? { bottom: "calc(100% + 10px)" }
              : { top: "calc(100% + 10px)" }),
          }}
          className={`absolute z-50 w-[308px] ${alignLeft ? "left-0" : "right-0"}`}
        >
          <LiquidGlassSurface
            theme={theme}
            inkModeOverride={inkMode}
            surfaceVariant="popover"
            dynamicPalette={palette}
            borderRadius={22}
            disableRefraction
            className={`w-full ${summary.isEmpty ? "p-3.5" : "p-3"}`}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]" />
                <span className="truncate text-[11.5px] font-semibold tracking-tight tabular-nums lg-text-primary">
                  {summary.weekRangeLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {!summary.isEmpty && (
                  <>
                    <button
                      type="button"
                      onClick={handleCopy}
                      aria-label={tr.copyAria}
                      title={tr.copyAria}
                      className={`flex h-6 w-6 items-center justify-center rounded-full lg-text-secondary transition-colors ${hoverBtnClass}`}
                    >
                      <AnimatePresence mode="wait" initial={false}>
                        {copied ? (
                          <motion.span
                            key="copied"
                            initial={reducedMotion ? false : { scale: 0.55, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={reducedMotion ? { opacity: 0 } : { scale: 0.55, opacity: 0 }}
                            transition={{ type: "spring", stiffness: 520, damping: 28 }}
                            className="inline-flex items-center justify-center"
                          >
                            <Check className={`h-3 w-3 ${accentEmerald}`} />
                          </motion.span>
                        ) : (
                          <motion.span
                            key="copy"
                            initial={reducedMotion ? false : { scale: 0.75, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={reducedMotion ? { opacity: 0 } : { scale: 0.75, opacity: 0 }}
                            transition={{ duration: 0.12 }}
                            className="inline-flex items-center justify-center"
                          >
                            <Copy className="h-3 w-3" />
                          </motion.span>
                        )}
                      </AnimatePresence>
                    </button>
                    {onReset && (
                      <button
                        type="button"
                        data-testid="weekly-recap-clear"
                        onClick={handleClearClick}
                        aria-label={confirmClear ? tr.clearConfirmAria : tr.clearAria}
                        title={confirmClear ? tr.clearConfirmAria : tr.clearAria}
                        className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                          confirmClear
                            ? accentDanger
                            : `lg-text-secondary ${hoverBtnClass}`
                        }`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose();
                  }}
                  aria-label={tr.closeAria}
                  title={tr.closeAria}
                  className={`flex h-6 w-6 items-center justify-center rounded-full lg-text-secondary transition-colors ${hoverBtnClass}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {summary.isEmpty ? (
              /* Clean Empty State */
              <div
                data-testid="weekly-recap-empty"
                className="flex flex-col items-center px-3 pb-2 pt-4 text-center"
              >
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-2xl ${rowBg}`}
                >
                  <Headphones className={`h-4 w-4 ${accentAmber}`} />
                </div>
                <div className="mt-2.5 text-[12px] font-semibold lg-text-primary">
                  {tr.emptyTitle}
                </div>
                <div className="mt-1 max-w-[230px] text-[10.5px] leading-snug lg-text-muted">
                  {tr.emptyDesc}
                </div>
              </div>
            ) : (
              <>
                {/* 3 Metric Cells */}
                <div className="mt-2 grid grid-cols-3 gap-1.5">
                  <div className={`rounded-xl px-2 py-1.5 text-center ${rowBg}`}>
                    <div className="text-[13.5px] font-bold tabular-nums leading-tight lg-text-primary">
                      {formatListeningDuration(summary.totalSecs)}
                    </div>
                    <div className="mt-0.5 text-[9.5px] lg-text-muted">
                      {tr.totalListen}
                    </div>
                  </div>
                  <div className={`rounded-xl px-2 py-1.5 text-center ${rowBg}`}>
                    <div
                      className={`text-[13.5px] font-bold tabular-nums leading-tight ${accentSky}`}
                    >
                      {formatListeningDuration(summary.focusSecs)}
                    </div>
                    <div className="mt-0.5 text-[9.5px] lg-text-muted">
                      {tr.focus}
                    </div>
                  </div>
                  <div className={`rounded-xl px-2 py-1.5 text-center ${rowBg}`}>
                    <div
                      className={`text-[13.5px] font-bold tabular-nums leading-tight ${accentAmber}`}
                    >
                      {summary.totalPlays}
                    </div>
                    <div className="mt-0.5 text-[9.5px] lg-text-muted">
                      {tr.plays}
                    </div>
                  </div>
                </div>

                {/* 7-Day Equal-Baseline Bar Chart */}
                <div className="mt-2.5 grid grid-cols-7 gap-1.5 px-1">
                  {summary.dailySecs.map((secs, idx) => {
                    const hasData = secs > 0;
                    const barHeight = hasData
                      ? Math.max(6, Math.round((secs / maxDailySecs) * 32))
                      : 3;
                    const isPeak = idx === summary.peakDayIdx && hasData;
                    return (
                      <div
                        key={`${tr.weekdays[idx]}-${idx}`}
                        title={`${tr.weekdays[idx]} · ${formatListeningDuration(secs)}`}
                        className="flex flex-col items-center gap-1"
                      >
                        <div className="flex h-[34px] w-full items-end justify-center">
                          <motion.div
                            initial={reducedMotion ? false : { scaleY: 0 }}
                            animate={{ scaleY: 1 }}
                            transition={
                              reducedMotion
                                ? { duration: 0 }
                                : {
                                    delay: 0.03 + idx * 0.018,
                                    type: "spring",
                                    stiffness: 380,
                                    damping: 28,
                                  }
                            }
                            style={{
                              height: `${barHeight}px`,
                              transformOrigin: "bottom center",
                            }}
                            className={`w-3.5 transition-[height] duration-300 ease-out ${
                              isPeak
                                ? "rounded-t-md bg-gradient-to-t from-amber-500 to-amber-300 shadow-[0_0_8px_rgba(251,191,36,0.45)]"
                                : hasData
                                  ? `rounded-t-md ${barInactiveBg}`
                                  : `rounded-full ${barZeroBg}`
                            }`}
                          />
                        </div>
                        <span
                          className={`text-[9.5px] font-medium leading-none ${
                            isPeak ? accentAmber : "lg-text-muted"
                          }`}
                        >
                          {tr.weekdays[idx]}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* 4-Slot Time-of-Day Distribution */}
                <div className={`mt-2.5 grid grid-cols-4 gap-1.5 rounded-xl px-2 py-1.5 ${rowBg}`}>
                  {summary.timeSlotSecs.map((secs, idx) => {
                    const hasData = secs > 0;
                    const isPeak = idx === summary.peakTimeSlotIdx && hasData;
                    const pct = hasData
                      ? Math.max(12, Math.round((secs / maxSlotSecs) * 100))
                      : 0;
                    return (
                      <div
                        key={tr.timeSlots[idx]}
                        title={`${tr.timeSlots[idx]} · ${formatListeningDuration(secs)}`}
                        className="flex min-w-0 flex-col gap-1"
                      >
                        <div
                          className={`h-1 w-full overflow-hidden rounded-full ${
                            effectiveDarkInk ? "bg-slate-900/10" : "bg-white/12"
                          }`}
                        >
                          <div
                            style={{ width: `${pct}%` }}
                            className={`h-full rounded-full transition-all duration-300 ${
                              isPeak
                                ? "bg-amber-400"
                                : effectiveDarkInk
                                  ? "bg-slate-900/35"
                                  : "bg-white/45"
                            }`}
                          />
                        </div>
                        <span
                          className={`truncate text-center text-[9px] tabular-nums leading-none ${
                            isPeak ? `font-semibold ${accentAmber}` : "lg-text-muted"
                          }`}
                        >
                          {tr.timeSlots[idx]}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Top Tracks / Top Artists Toggle */}
                {(summary.topTracks.length > 0 || summary.topArtists.length > 0) && (
                  <div className="mt-2.5">
                    {summary.topArtists.length > 0 && (
                      <LayoutGroup id={`weekly-recap-${layoutScopeId}`}>
                        <div className="mb-1.5 inline-flex items-center gap-0.5 rounded-full p-0.5 lg-groove">
                          <button
                            type="button"
                            aria-pressed={activeTab === "tracks"}
                            onClick={(e) => {
                              e.stopPropagation();
                              setRankTab("tracks");
                            }}
                            className={`relative z-10 rounded-full px-2 py-0.5 text-[9.5px] font-medium transition-colors ${
                              activeTab === "tracks"
                                ? "lg-text-primary"
                                : `lg-text-muted ${hoverBtnClass}`
                            }`}
                          >
                            {activeTab === "tracks" && (
                              <motion.span
                                initial={false}
                                layout="position"
                                layoutId={`lg-weekly-recap-rank-pill-${layoutScopeId}`}
                                transition={reducedMotion ? { duration: 0 } : LIQUID_PILL_SPRING}
                                className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                              />
                            )}
                            {tr.tracksTab}
                          </button>
                          <button
                            type="button"
                            aria-pressed={activeTab === "artists"}
                            onClick={(e) => {
                              e.stopPropagation();
                              setRankTab("artists");
                            }}
                            className={`relative z-10 rounded-full px-2 py-0.5 text-[9.5px] font-medium transition-colors ${
                              activeTab === "artists"
                                ? "lg-text-primary"
                                : `lg-text-muted ${hoverBtnClass}`
                            }`}
                          >
                            {activeTab === "artists" && (
                              <motion.span
                                initial={false}
                                layout="position"
                                layoutId={`lg-weekly-recap-rank-pill-${layoutScopeId}`}
                                transition={reducedMotion ? { duration: 0 } : LIQUID_PILL_SPRING}
                                className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                              />
                            )}
                            {tr.artistsTab}
                          </button>
                        </div>
                      </LayoutGroup>
                    )}

                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={activeTab}
                        initial={reducedMotion ? false : { opacity: 0, y: 3 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -3 }}
                        transition={
                          reducedMotion
                            ? { duration: 0.01 }
                            : { duration: 0.13, ease: [0.22, 1, 0.36, 1] }
                        }
                        className="space-y-1"
                      >
                        {activeTab === "artists"
                          ? summary.topArtists.map((artist, idx) => (
                              <div
                                key={`${artist.artist}-${idx}`}
                                className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1 ${rowBg}`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={`w-3 shrink-0 text-[10px] font-bold tabular-nums ${
                                      idx === 0 ? accentAmber : "lg-text-muted"
                                    }`}
                                  >
                                    {idx + 1}
                                  </span>
                                  <span className="truncate text-[10.5px] font-medium leading-tight lg-text-primary">
                                    {artist.artist}
                                  </span>
                                </div>
                                <span className="shrink-0 whitespace-nowrap text-[9.5px] font-medium tabular-nums lg-text-secondary">
                                  {formatListeningDuration(artist.listenSecs)} · {artist.plays}×
                                </span>
                              </div>
                            ))
                          : summary.topTracks.map((track, idx) => (
                              <div
                                key={`${track.title}-${track.artist}-${idx}`}
                                className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1 ${rowBg}`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={`w-3 shrink-0 text-[10px] font-bold tabular-nums ${
                                      idx === 0 ? accentAmber : "lg-text-muted"
                                    }`}
                                  >
                                    {idx + 1}
                                  </span>
                                  <div className="min-w-0">
                                    <div className="truncate text-[10.5px] font-medium leading-tight lg-text-primary">
                                      {track.title}
                                    </div>
                                    {track.artist && (
                                      <div className="truncate text-[9px] leading-tight lg-text-muted">
                                        {track.artist}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <span className="shrink-0 whitespace-nowrap text-[9.5px] font-medium tabular-nums lg-text-secondary">
                                  {track.plays}×
                                  {track.listenSecs > 0
                                    ? ` · ${formatListeningDuration(track.listenSecs)}`
                                    : ""}
                                </span>
                              </div>
                            ))}
                      </motion.div>
                    </AnimatePresence>
                  </div>
                )}
              </>
            )}
          </LiquidGlassSurface>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
WeeklyRecapPopover.displayName = "WeeklyRecapPopover";
