import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlarmClock,
  Clock,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Timer,
} from "lucide-react";
import type { AppLanguage, InkMode, MicroHudWidget } from "../../types/ipc";
import { useI18n } from "../../i18n";
import type { PomodoroController, StopwatchController } from "../../hooks/usePomodoro";
import { formatTime } from "../../utils/capsuleLogic";
import {
  LiquidGlassButton,
  useLiquidGlassContact,
  useLiquidGlassTheme,
} from "../LiquidGlassSurface";

export interface MicroHudPanelProps {
  widget: MicroHudWidget;
  onSelectWidget: (w: MicroHudWidget) => void;
  language?: AppLanguage;
  accentColor: string;
  inkMode: InkMode;
  refractEnabled?: boolean;
  mediaTitle?: string;
  pomodoro: PomodoroController;
  stopwatch: StopwatchController;
  compactInline?: boolean;
  paused?: boolean;
}

function formatStopwatch(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const tenths = Math.floor((safe % 1000) / 100);
  const totalSecs = Math.floor(safe / 1000);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}.${tenths}`;
}

/**
 * StandBy-style Frameless Micro-HUD Panel (Clock / Adjustable Pomodoro / Stopwatch).
 * Pomodoro & Stopwatch state are lifted into CapsuleView so collapsing or switching tabs preserves progress.
 */
export const MicroHudPanel: React.FC<MicroHudPanelProps> = React.memo(({
  widget,
  onSelectWidget,
  language,
  accentColor,
  inkMode,
  refractEnabled = true,
  mediaTitle,
  pomodoro,
  stopwatch,
  compactInline = false,
  paused = false,
}) => {
  const t = useI18n(language);
  const reducedMotion = Boolean(useReducedMotion());
  const contact = useLiquidGlassContact();
  const activeTheme = useLiquidGlassTheme();
  const isFlatTheme = activeTheme !== "liquid-glass";
  const flatPillClass = activeTheme === "spotify" ? "bg-[#282828]" : "bg-white/[0.16]";
  const [editingPomo, setEditingPomo] = useState(false);
  const [now, setNow] = useState<Date>(() => new Date());
  const tabBtnRefs = useRef<Partial<Record<MicroHudWidget, HTMLButtonElement | null>>>({});
  const [pillRect, setPillRect] = useState<{ left: number; width: number } | null>(null);
  const [pillAnimate, setPillAnimate] = useState(false);
  const prevWidgetRef = useRef<MicroHudWidget>(widget);
  const widgetDirRef = useRef<1 | -1>(1);
  const widgetOrder: Record<MicroHudWidget, number> = { clock: 0, pomodoro: 1, mixer: 2 };
  if (prevWidgetRef.current !== widget) {
    widgetDirRef.current =
      widgetOrder[widget] >= widgetOrder[prevWidgetRef.current] ? 1 : -1;
  }

  useLayoutEffect(() => {
    const btn = tabBtnRefs.current[widget];
    if (!btn) return;
    const nextLeft = btn.offsetLeft;
    const nextWidth = btn.offsetWidth;
    if (prevWidgetRef.current !== widget) {
      prevWidgetRef.current = widget;
      setPillAnimate(!reducedMotion);
    }
    setPillRect((prev) =>
      prev && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth },
    );
  }, [widget, language, reducedMotion]);

  useEffect(() => {
    if (paused || widget !== "clock") return;

    let id: number | null = null;

    const start = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNow(new Date());
      if (id === null) {
        id = window.setInterval(() => {
          if (typeof document !== "undefined" && document.hidden) return;
          setNow(new Date());
        }, 1000);
      }
    };

    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stop();
      } else {
        start();
      }
    };

    start();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      stop();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [widget, paused]);

  const timeStr = now.toLocaleTimeString(t.capsule.hud.dateLocale, {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const dateStr = now.toLocaleDateString(t.capsule.hud.dateLocale, {
    month: "short",
    day: "numeric",
    weekday: "short",
  });

  const { secondsLeft, running, isBreak } = pomodoro.state;
  const pomoTotal = Math.max(
    60,
    (isBreak ? pomodoro.breakMinutes : pomodoro.workMinutes) * 60,
  );
  const pomoProgress = Math.max(0, Math.min(1, 1 - secondsLeft / pomoTotal));
  const stopwatchStr = formatStopwatch(stopwatch.elapsedMs);
  const stopwatchStatus = stopwatch.running
    ? t.capsule.hud.stopwatchRunning
    : stopwatch.elapsedMs > 0
      ? t.capsule.hud.stopwatchPaused
      : t.capsule.hud.stopwatchReady;

  const widgetTabs = [
    { id: "clock" as const, label: t.capsule.hud.clock, icon: Clock },
    { id: "pomodoro" as const, label: t.capsule.hud.pomodoro, icon: AlarmClock },
    { id: "mixer" as const, label: t.capsule.hud.stopwatch, icon: Timer },
  ];

  if (compactInline) {
    return (
      <div className="flex h-full w-full items-center justify-between gap-2 px-1.5 lg-text-primary">
        {widget === "clock" && (
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[16px] font-semibold leading-none tracking-tight tabular-nums lg-text-primary">
              {timeStr}
            </span>
            <span className="text-[10px] font-medium lg-text-secondary">{dateStr}</span>
          </div>
        )}
        {widget === "pomodoro" && (
          <div className="flex items-center gap-1.5">
            <AlarmClock className="h-3.5 w-3.5 shrink-0" style={{ color: accentColor }} />
            <span className="font-mono text-[15px] font-semibold leading-none tabular-nums lg-text-primary">
              {formatTime(secondsLeft)}
            </span>
          </div>
        )}
        {widget === "mixer" && (
          <div className="flex items-center gap-1.5">
            <Timer className="h-3.5 w-3.5 shrink-0" style={{ color: accentColor }} />
            <span className="font-mono text-[15px] font-semibold leading-none tabular-nums lg-text-primary">
              {stopwatchStr}
            </span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pt-0.5 lg-text-primary">
      <div className="flex items-center justify-between gap-2">
        {/* Local-coordinate sliding pill (zero Framer layout projection jitter on expand, smooth slide on tab click) */}
        <div
          className={`${
            isFlatTheme
              ? "bg-white/[0.06] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]"
              : "lg-groove"
          } relative flex items-center gap-0.5 rounded-full p-[2.5px]`}
        >
          {pillRect && (
            <span
              aria-hidden="true"
              className={`${
                isFlatTheme ? flatPillClass : "lg-sliding-pill"
              } pointer-events-none absolute bottom-[2.5px] top-[2.5px] left-0 rounded-full`}
              style={{
                width: pillRect.width,
                transform: `translate3d(${pillRect.left}px, 0, 0)`,
                transition: pillAnimate
                  ? "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), width 240ms cubic-bezier(0.22, 1, 0.36, 1)"
                  : "none",
              }}
            />
          )}
          {widgetTabs.map(({ id, label, icon: Icon }) => {
            const active = widget === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabBtnRefs.current[id] = el;
                }}
                type="button"
                aria-pressed={active}
                onPointerDown={(e) => contact?.pressAtClientPoint(e.clientX, e.clientY)}
                onPointerUp={() => contact?.releaseContact()}
                onPointerCancel={() => contact?.releaseContact()}
                onClick={() => onSelectWidget(id)}
                className={`relative z-10 flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-medium transition-colors duration-150 ${
                  active ? "lg-text-primary" : "lg-text-secondary hover:opacity-100"
                }`}
              >
                <Icon className="h-2.5 w-2.5 shrink-0" />
                <span className="whitespace-nowrap">{label}</span>
              </button>
            );
          })}
        </div>

        {mediaTitle && (
          <div className="flex max-w-[104px] items-center gap-1 text-[10px] lg-text-muted">
            <Music2 className="h-2.5 w-2.5 shrink-0" style={{ color: accentColor }} />
            <span className="truncate">{mediaTitle}</span>
          </div>
        )}
      </div>

      <div className="relative min-h-[48px] overflow-hidden">
      <AnimatePresence mode="wait" initial={false} custom={widgetDirRef.current}>
        {widget === "clock" && (
          <motion.div
            key="hud-clock"
            custom={widgetDirRef.current}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, x: widgetDirRef.current * 14 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -widgetDirRef.current * 14 }}
            transition={{ duration: reducedMotion ? 0.01 : 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex min-h-[48px] items-baseline justify-between px-1.5 py-2"
          >
            <span className="font-mono text-[26px] font-semibold leading-none tracking-tight tabular-nums lg-text-primary">
              {timeStr}
            </span>
            <span className="text-xs font-medium lg-text-secondary">{dateStr}</span>
          </motion.div>
        )}

        {widget === "pomodoro" && (
          <motion.div
            key="hud-pomodoro"
            custom={widgetDirRef.current}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, x: widgetDirRef.current * 14 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -widgetDirRef.current * 14 }}
            transition={{ duration: reducedMotion ? 0.01 : 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex min-h-[48px] flex-col justify-center gap-2 px-1 py-1"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
                  <svg className="h-9 w-9 -rotate-90" viewBox="0 0 36 36">
                    <circle
                      cx="18"
                      cy="18"
                      r="15"
                      fill="none"
                      stroke={
                        inkMode === "dark" ? "rgba(15,23,42,0.14)" : "rgba(255,255,255,0.15)"
                      }
                      strokeWidth="3"
                    />
                    <circle
                      cx="18"
                      cy="18"
                      r="15"
                      fill="none"
                      stroke={accentColor}
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray={94.25}
                      strokeDashoffset={94.25 * (1 - pomoProgress)}
                      className={
                        reducedMotion
                          ? undefined
                          : "transition-[stroke-dashoffset] duration-300 ease-out"
                      }
                    />
                  </svg>
                  <AlarmClock className="absolute h-3.5 w-3.5 lg-text-primary" />
                </div>
                <div>
                  <div className="font-mono text-lg font-semibold leading-none tabular-nums lg-text-primary">
                    {formatTime(secondsLeft)}
                  </div>
                  <button
                    type="button"
                    onClick={pomodoro.switchPhase}
                    title={t.capsule.hud.switchPhaseTitle}
                    className="mt-0.5 flex items-center gap-1 text-[10px] lg-text-muted transition-opacity hover:opacity-100"
                  >
                    <span>
                      {isBreak ? t.capsule.hud.breakLabel : t.capsule.hud.focusLabel}
                    </span>
                    <span className="opacity-65 tabular-nums">
                      ({pomodoro.workMinutes}/{pomodoro.breakMinutes}m)
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <LiquidGlassButton
                  variant="circle"
                  inkMode={inkMode}
                  active={editingPomo}
                  noDropShadow
                  refractEnabled={refractEnabled}
                  bezelWidth={10}
                  refractScale={36}
                  onClick={() => setEditingPomo((v) => !v)}
                  className="flex h-7 w-7 items-center justify-center rounded-full"
                  title={t.capsule.hud.adjustDurations}
                  aria-label={t.capsule.hud.adjustDurations}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </LiquidGlassButton>
                <LiquidGlassButton
                  variant="circle"
                  emphasis="primary"
                  inkMode={inkMode}
                  noDropShadow
                  refractEnabled={refractEnabled}
                  bezelWidth={10}
                  refractScale={40}
                  onClick={pomodoro.toggle}
                  className="flex h-7 w-7 items-center justify-center rounded-full"
                  title={running ? t.capsule.hud.pause : t.capsule.hud.start}
                >
                  {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </LiquidGlassButton>
                <LiquidGlassButton
                  variant="circle"
                  inkMode={inkMode}
                  noDropShadow
                  refractEnabled={refractEnabled}
                  bezelWidth={10}
                  refractScale={36}
                  onClick={pomodoro.reset}
                  className="flex h-7 w-7 items-center justify-center rounded-full"
                  title={t.capsule.hud.reset}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </LiquidGlassButton>
              </div>
            </div>

            {editingPomo && (
              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                <div
                  className={`${
                    isFlatTheme ? "bg-white/[0.06]" : "lg-groove"
                  } flex h-[26px] items-center justify-between rounded-[9px] px-1.5 text-[10px]`}
                >
                  <span className="pl-0.5 font-medium lg-text-muted">
                    {t.capsule.hud.focusDuration}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => pomodoro.setWorkMinutes(pomodoro.workMinutes - 5)}
                      disabled={pomodoro.workMinutes <= 5}
                      className="flex h-4 w-4 items-center justify-center rounded-full lg-hover-surface disabled:opacity-35"
                      aria-label="-5m"
                    >
                      <Minus className="h-2.5 w-2.5" />
                    </button>
                    <span className="w-7 text-center font-mono font-semibold tabular-nums lg-text-primary">
                      {pomodoro.workMinutes}m
                    </span>
                    <button
                      type="button"
                      onClick={() => pomodoro.setWorkMinutes(pomodoro.workMinutes + 5)}
                      disabled={pomodoro.workMinutes >= 120}
                      className="flex h-4 w-4 items-center justify-center rounded-full lg-hover-surface disabled:opacity-35"
                      aria-label="+5m"
                    >
                      <Plus className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>

                <div
                  className={`${
                    isFlatTheme ? "bg-white/[0.06]" : "lg-groove"
                  } flex h-[26px] items-center justify-between rounded-[9px] px-1.5 text-[10px]`}
                >
                  <span className="pl-0.5 font-medium lg-text-muted">
                    {t.capsule.hud.breakDuration}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => pomodoro.setBreakMinutes(pomodoro.breakMinutes - 1)}
                      disabled={pomodoro.breakMinutes <= 1}
                      className="flex h-4 w-4 items-center justify-center rounded-full lg-hover-surface disabled:opacity-35"
                      aria-label="-1m"
                    >
                      <Minus className="h-2.5 w-2.5" />
                    </button>
                    <span className="w-7 text-center font-mono font-semibold tabular-nums lg-text-primary">
                      {pomodoro.breakMinutes}m
                    </span>
                    <button
                      type="button"
                      onClick={() => pomodoro.setBreakMinutes(pomodoro.breakMinutes + 1)}
                      disabled={pomodoro.breakMinutes >= 60}
                      className="flex h-4 w-4 items-center justify-center rounded-full lg-hover-surface disabled:opacity-35"
                      aria-label="+1m"
                    >
                      <Plus className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </motion.div>
        )}

        {widget === "mixer" && (
          <motion.div
            key="hud-stopwatch"
            custom={widgetDirRef.current}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, x: widgetDirRef.current * 14 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -widgetDirRef.current * 14 }}
            transition={{ duration: reducedMotion ? 0.01 : 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex min-h-[48px] items-center justify-between px-1 py-1.5"
          >
            <div className="flex items-center gap-2.5">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                style={{
                  backgroundColor:
                    inkMode === "dark" ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.10)",
                }}
              >
                <Timer className="h-4 w-4" style={{ color: accentColor }} />
              </div>
              <div>
                <div className="font-mono text-[20px] font-semibold leading-none tracking-tight tabular-nums lg-text-primary">
                  {stopwatchStr}
                </div>
                <div className="mt-0.5 text-[10px] lg-text-muted">{stopwatchStatus}</div>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <LiquidGlassButton
                variant="circle"
                emphasis="primary"
                inkMode={inkMode}
                noDropShadow
                refractEnabled={refractEnabled}
                bezelWidth={10}
                refractScale={40}
                onClick={stopwatch.toggle}
                className="flex h-7 w-7 items-center justify-center rounded-full"
                title={stopwatch.running ? t.capsule.hud.pause : t.capsule.hud.start}
              >
                {stopwatch.running ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
              </LiquidGlassButton>
              <LiquidGlassButton
                variant="circle"
                inkMode={inkMode}
                noDropShadow
                refractEnabled={refractEnabled}
                bezelWidth={10}
                refractScale={36}
                onClick={stopwatch.reset}
                disabled={!stopwatch.running && stopwatch.elapsedMs === 0}
                className="flex h-7 w-7 items-center justify-center rounded-full"
                title={t.capsule.hud.reset}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </LiquidGlassButton>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      </div>
    </div>
  );
});
MicroHudPanel.displayName = "MicroHudPanel";
