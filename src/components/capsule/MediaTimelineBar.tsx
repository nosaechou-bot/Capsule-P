import React, { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import type { AppLanguage, InkMode } from "../../types/ipc";
import type { TimelineStore } from "../../hooks/useCapsuleBackend";
import { useI18n } from "../../i18n";
import {
  computeExtrapolatedMediaPosition,
  formatTime,
  isLiveOrIndeterminateStream,
  type MediaTimelineAnchor,
} from "../../utils/capsuleLogic";
import { GlassBeadSlider, useLiquidGlassTheme } from "../LiquidGlassSurface";

function useLiveTimeline(
  timelineStore: TimelineStore,
  paused: boolean,
  isDragging: boolean,
): { anchor: MediaTimelineAnchor; positionSecs: number } {
  const [state, setState] = useState<{
    anchor: MediaTimelineAnchor;
    positionSecs: number;
  }>(() => {
    const anchor = timelineStore.getSnapshot();
    return {
      anchor,
      positionSecs: computeExtrapolatedMediaPosition(anchor, performance.now()),
    };
  });

  useEffect(() => {
    const syncNow = (anchor: MediaTimelineAnchor) => {
      const nextPos = computeExtrapolatedMediaPosition(anchor, performance.now());
      setState((prev) => {
        if (
          prev.anchor === anchor &&
          Math.abs(prev.positionSecs - nextPos) < 0.08
        ) {
          return prev;
        }
        return { anchor, positionSecs: nextPos };
      });
    };

    syncNow(timelineStore.getSnapshot());
    const unsubscribe = timelineStore.subscribe(syncNow);

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        syncNow(timelineStore.getSnapshot());
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      unsubscribe();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [timelineStore]);

  const isPlaying = state.anchor.isPlaying;

  useEffect(() => {
    if (paused || !isPlaying || isDragging) return;
    const intervalMs = 500;
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const anchor = timelineStore.getSnapshot();
      const nextPos = computeExtrapolatedMediaPosition(anchor, performance.now());
      setState((prev) => {
        if (
          prev.anchor === anchor &&
          Math.abs(prev.positionSecs - nextPos) < 0.08
        ) {
          return prev;
        }
        return { anchor, positionSecs: nextPos };
      });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [timelineStore, paused, isPlaying, isDragging]);

  return state;
}

export interface MediaTimelineBarProps {
  timelineStore: TimelineStore;
  accentColor: string;
  inkMode: InkMode;
  language?: AppLanguage;
  paused?: boolean;
  onSeekCommit: (secs: number) => void;
}

/**
 * Isolated zero-parent-rerender media progress bar for Expanded mode.
 * Smoothly extrapolates static browser SMTC timeline snapshots using playbackRate,
 * handles live/indeterminate streams gracefully, and disables seeking when unsupported.
 */
export const MediaTimelineBar: React.FC<MediaTimelineBarProps> = React.memo(
  ({
    timelineStore,
    accentColor,
    inkMode,
    language,
    paused = false,
    onSeekCommit,
  }) => {
    const t = useI18n(language);
    const reducedMotion = Boolean(useReducedMotion());
    const isFlatTheme = useLiquidGlassTheme() !== "liquid-glass";
    const [dragPos, setDragPos] = useState<number | null>(null);
    const [committedPos, setCommittedPos] = useState<{ value: number } | null>(
      null,
    );
    const commitHoldTimerRef = useRef<number | null>(null);
    const { anchor, positionSecs } = useLiveTimeline(
      timelineStore,
      paused,
      dragPos !== null,
    );

    useEffect(() => {
      return () => {
        if (commitHoldTimerRef.current !== null) {
          window.clearTimeout(commitHoldTimerRef.current);
          commitHoldTimerRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      if (
        committedPos !== null &&
        Math.abs(positionSecs - committedPos.value) <= 1.2
      ) {
        if (commitHoldTimerRef.current !== null) {
          window.clearTimeout(commitHoldTimerRef.current);
          commitHoldTimerRef.current = null;
        }
        setCommittedPos(null);
      }
    }, [committedPos, positionSecs]);

    const isLive = isLiveOrIndeterminateStream({
      durationSecs: anchor.durationSecs,
      isPlaying: anchor.isPlaying,
    });
    const canSeek = !isLive && anchor.canSeek && anchor.durationSecs > 0;
    const displayPos = dragPos ?? committedPos?.value ?? positionSecs;
    const showSpeedChip =
      anchor.isPlaying && Math.abs(anchor.playbackRate - 1) > 0.05;
    const formattedSpeed = `${Number(anchor.playbackRate.toFixed(2))}×`;

    if (isLive) {
      return (
        <div>
          <div
            className="flex h-6 items-center"
            title={t.capsule.liveBadge}
          >
            <div
              className="relative h-[5px] w-full overflow-hidden rounded-full"
              style={{ backgroundColor: "var(--lg-track-bg)" }}
            >
              <div
                className="h-full w-full rounded-full opacity-90"
                style={{
                  background: isFlatTheme
                    ? accentColor
                    : `linear-gradient(90deg, ${accentColor}88, ${accentColor})`,
                }}
              />
            </div>
          </div>
          <div className="-mt-1 flex items-center justify-between text-[10px] font-medium tabular-nums lg-text-muted">
            <span>{formatTime(displayPos)}</span>
            <span className="inline-flex items-center gap-1 font-semibold tracking-wider text-rose-400">
              <span
                className={`h-1.5 w-1.5 rounded-full bg-rose-500 ${
                  reducedMotion ? "" : "animate-pulse"
                }`}
              />
              {t.capsule.liveBadge}
            </span>
          </div>
        </div>
      );
    }

    return (
      <div title={!canSeek && anchor.durationSecs > 0 ? t.capsule.seekUnavailable : undefined}>
        <GlassBeadSlider
          value={displayPos}
          min={0}
          max={anchor.durationSecs > 0 ? anchor.durationSecs : 100}
          step={0.5}
          accentColor={accentColor}
          inkMode={inkMode}
          disabled={!canSeek}
          onChange={(v) => {
            if (commitHoldTimerRef.current !== null) {
              window.clearTimeout(commitHoldTimerRef.current);
              commitHoldTimerRef.current = null;
            }
            if (committedPos !== null) {
              setCommittedPos(null);
            }
            setDragPos(v);
          }}
          onCommit={(v) => {
            if (canSeek) {
              setCommittedPos({ value: v });
              if (commitHoldTimerRef.current !== null) {
                window.clearTimeout(commitHoldTimerRef.current);
              }
              commitHoldTimerRef.current = window.setTimeout(() => {
                commitHoldTimerRef.current = null;
                setCommittedPos(null);
              }, 420);
              onSeekCommit(v);
            }
            setDragPos(null);
          }}
          ariaLabel={t.capsule.seekAria}
        />
        <div className="-mt-1 flex items-center justify-between text-[10px] font-medium tabular-nums lg-text-muted">
          <span>{formatTime(displayPos)}</span>
          <span className="inline-flex items-center gap-1.5">
            {showSpeedChip && (
              <span
                className={`rounded px-1 py-[0.5px] text-[9px] font-semibold tracking-tight ${
                  isFlatTheme
                    ? "bg-white/[0.14] text-white"
                    : "lg-chip-active lg-text-primary"
                }`}
              >
                {formattedSpeed}
              </span>
            )}
            <span>{formatTime(anchor.durationSecs)}</span>
          </span>
        </div>
      </div>
    );
  },
);
MediaTimelineBar.displayName = "MediaTimelineBar";
