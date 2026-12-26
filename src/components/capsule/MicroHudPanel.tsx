import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Clock, Music2, Pause, Play, RotateCcw, Timer, Volume2 } from "lucide-react";
import type { AppLanguage, InkMode, MicroHudWidget } from "../../types/ipc";
import { useI18n } from "../../i18n";
import type { PomodoroController } from "../../hooks/usePomodoro";
import {
  POMODORO_BREAK_SECS,
  POMODORO_WORK_SECS,
  formatTime,
} from "../../utils/capsuleLogic";
import {
  GlassBeadSlider,
  LIQUID_PILL_SPRING,
  LiquidGlassButton,
} from "../LiquidGlassSurface";

export interface MicroHudPanelProps {
  widget: MicroHudWidget;
  onSelectWidget: (w: MicroHudWidget) => void;
  language?: AppLanguage;
  accentColor: string;
  inkMode: InkMode;
  refractEnabled?: boolean;
  mediaTitle?: string;
  masterVolume: number;
  onMasterVolumeChange: (v: number) => void;
  pomodoro: PomodoroController;
  compactInline?: boolean;
}

/**
 * StandBy-style Frameless Micro-HUD Panel (Clock / Pomodoro / Quick Master Volume).
 * Pomodoro state is lifted into CapsuleView so collapsing or switching tabs preserves progress.
 */
export const MicroHudPanel: React.FC<MicroHudPanelProps> = React.memo(({
  widget,
  onSelectWidget,
  language,
  accentColor,
  inkMode,
  refractEnabled = true,
  mediaTitle,
  masterVolume,
  onMasterVolumeChange,
  pomodoro,
  compactInline = false,
}) => {
  const t = useI18n(language);
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (widget !== "clock") return;
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [widget]);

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
  const pomoTotal = isBreak ? POMODORO_BREAK_SECS : POMODORO_WORK_SECS;
  const pomoProgress = 1 - secondsLeft / pomoTotal;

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
            <Timer className="h-3.5 w-3.5 shrink-0" style={{ color: accentColor }} />
            <span className="font-mono text-[15px] font-semibold leading-none tabular-nums lg-text-primary">
              {formatTime(secondsLeft)}
            </span>
            <LiquidGlassButton
              variant="circle"
              inkMode={inkMode}
              noDropShadow
              refractEnabled={refractEnabled}
              bezelWidth={8}
              refractScale={34}
              onClick={pomodoro.toggle}
              className="flex h-5 w-5 items-center justify-center rounded-full"
              title={running ? t.capsule.hud.pause : t.capsule.hud.start}
            >
              {running ? <Pause className="h-2.5 w-2.5" /> : <Play className="h-2.5 w-2.5" />}
            </LiquidGlassButton>
          </div>
        )}

        {widget === "mixer" && (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <Volume2 className="h-3.5 w-3.5 shrink-0" style={{ color: accentColor }} />
            <GlassBeadSlider
              value={masterVolume}
              min={0}
              max={1}
              step={0.01}
              compact
              accentColor={accentColor}
              inkMode={inkMode}
              onChange={onMasterVolumeChange}
              ariaLabel={t.capsule.hud.quickVolumeAria}
              className="min-w-0 flex-1"
            />
            <span className="w-8 shrink-0 whitespace-nowrap text-right text-[10px] tabular-nums lg-text-secondary">
              {Math.round(masterVolume * 100)}%
            </span>
          </div>
        )}

        <div className="lg-groove flex shrink-0 items-center gap-0.5 rounded-full p-[2.5px]">
          {(
            [
              { id: "clock", icon: Clock, title: t.capsule.hud.clock },
              { id: "pomodoro", icon: Timer, title: t.capsule.hud.pomodoro },
              { id: "mixer", icon: Volume2, title: t.capsule.hud.volume },
            ] as const
          ).map(({ id, icon: Icon, title }) => {
            const active = widget === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectWidget(id)}
                title={title}
                className={`relative z-10 flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                  active ? "lg-text-primary" : "lg-text-muted hover:opacity-100"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="lg-hud-compact-pill"
                    transition={LIQUID_PILL_SPRING}
                    className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                  />
                )}
                <Icon className="h-2.5 w-2.5" />
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pt-0.5 lg-text-primary">
      <div className="flex items-center justify-between">
        <div className="lg-groove flex items-center gap-0.5 rounded-full p-[2.5px]">
          {(
            [
              { id: "clock", label: t.capsule.hud.clock, icon: Clock },
              { id: "pomodoro", label: t.capsule.hud.pomodoro, icon: Timer },
              { id: "mixer", label: t.capsule.hud.volume, icon: Volume2 },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = widget === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectWidget(id)}
                className={`relative z-10 flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-medium transition-colors ${
                  active ? "lg-text-primary" : "lg-text-secondary hover:opacity-100"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="lg-hud-widget-pill"
                    transition={LIQUID_PILL_SPRING}
                    className="lg-sliding-pill absolute inset-0 -z-10 rounded-full"
                  />
                )}
                <Icon className="h-2.5 w-2.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {mediaTitle && (
          <div className="flex max-w-[112px] items-center gap-1 text-[10px] lg-text-muted">
            <Music2 className="h-2.5 w-2.5 shrink-0" style={{ color: accentColor }} />
            <span className="truncate">{mediaTitle}</span>
          </div>
        )}
      </div>

      {widget === "clock" && (
        <div className="flex items-baseline justify-between px-1.5 py-2">
          <span className="font-mono text-[26px] font-semibold leading-none tracking-tight tabular-nums lg-text-primary">
            {timeStr}
          </span>
          <span className="text-xs font-medium lg-text-secondary">{dateStr}</span>
        </div>
      )}

      {widget === "pomodoro" && (
        <div className="flex items-center justify-between px-1 py-1.5">
          <div className="flex items-center gap-2.5">
            <div className="relative flex h-9 w-9 items-center justify-center">
              <svg className="h-9 w-9 -rotate-90" viewBox="0 0 36 36">
                <circle
                  cx="18"
                  cy="18"
                  r="15"
                  fill="none"
                  stroke={inkMode === "dark" ? "rgba(15,23,42,0.14)" : "rgba(255,255,255,0.15)"}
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
                />
              </svg>
              <Timer className="absolute h-3.5 w-3.5 lg-text-primary" />
            </div>
            <div>
              <div className="font-mono text-lg font-semibold leading-none tabular-nums lg-text-primary">
                {formatTime(secondsLeft)}
              </div>
              <div className="mt-0.5 text-[10px] lg-text-muted">
                {isBreak ? t.capsule.hud.breakLabel : t.capsule.hud.focusLabel}
              </div>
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
      )}

      {widget === "mixer" && (
        <div className="flex min-w-0 items-center gap-2.5 px-1 py-2">
          <Volume2 className="h-4 w-4 shrink-0" style={{ color: accentColor }} />
          <GlassBeadSlider
            value={masterVolume}
            min={0}
            max={1}
            step={0.01}
            compact
            accentColor={accentColor}
            inkMode={inkMode}
            onChange={onMasterVolumeChange}
            ariaLabel={t.capsule.hud.quickVolumeAria}
            className="min-w-0 flex-1"
          />
          <span className="w-9 shrink-0 whitespace-nowrap text-right text-xs font-medium tabular-nums lg-text-secondary">
            {Math.round(masterVolume * 100)}%
          </span>
        </div>
      )}
    </div>
  );
});
MicroHudPanel.displayName = "MicroHudPanel";
