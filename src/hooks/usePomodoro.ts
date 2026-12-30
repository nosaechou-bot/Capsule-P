import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createInitialPomodoro,
  resetPomodoro,
  tickPomodoro,
  togglePomodoro,
  type PomodoroState,
} from "../utils/capsuleLogic";

const POMO_STORAGE_KEY = "capsule_p_pomodoro_durations_v1";

function loadSavedDurations(): { workMinutes: number; breakMinutes: number } {
  try {
    const raw = window.localStorage.getItem(POMO_STORAGE_KEY);
    if (!raw) return { workMinutes: 25, breakMinutes: 5 };
    const parsed = JSON.parse(raw) as { workMinutes?: unknown; breakMinutes?: unknown };
    const w =
      typeof parsed.workMinutes === "number" && Number.isFinite(parsed.workMinutes)
        ? Math.max(1, Math.min(120, Math.round(parsed.workMinutes)))
        : 25;
    const b =
      typeof parsed.breakMinutes === "number" && Number.isFinite(parsed.breakMinutes)
        ? Math.max(1, Math.min(60, Math.round(parsed.breakMinutes)))
        : 5;
    return { workMinutes: w, breakMinutes: b };
  } catch {
    return { workMinutes: 25, breakMinutes: 5 };
  }
}

export interface PomodoroController {
  state: PomodoroState;
  workMinutes: number;
  breakMinutes: number;
  toggle: () => void;
  reset: () => void;
  switchPhase: () => void;
  setWorkMinutes: (minutes: number) => void;
  setBreakMinutes: (minutes: number) => void;
}

/**
 * Lifted Pomodoro timer hook owned by CapsuleView so collapsing the capsule
 * or switching tabs never unmounts or resets a running timer.
 */
export function usePomodoro(): PomodoroController {
  const initialDurations = useMemo(loadSavedDurations, []);
  const [workMinutes, setWorkMinutesState] = useState<number>(initialDurations.workMinutes);
  const [breakMinutes, setBreakMinutesState] = useState<number>(initialDurations.breakMinutes);
  const [state, setState] = useState<PomodoroState>(() =>
    createInitialPomodoro(initialDurations.workMinutes * 60),
  );

  const workSecsRef = useRef(workMinutes * 60);
  const breakSecsRef = useRef(breakMinutes * 60);
  workSecsRef.current = workMinutes * 60;
  breakSecsRef.current = breakMinutes * 60;

  useEffect(() => {
    try {
      window.localStorage.setItem(
        POMO_STORAGE_KEY,
        JSON.stringify({ workMinutes, breakMinutes }),
      );
    } catch {
      // Ignore storage write errors
    }
  }, [workMinutes, breakMinutes]);

  useEffect(() => {
    if (!state.running) return;
    const id = window.setInterval(() => {
      setState((prev) => tickPomodoro(prev, workSecsRef.current, breakSecsRef.current));
    }, 1000);
    return () => window.clearInterval(id);
  }, [state.running]);

  const toggle = useCallback(() => {
    setState((prev) => togglePomodoro(prev));
  }, []);

  const reset = useCallback(() => {
    setState(resetPomodoro(workSecsRef.current));
  }, []);

  const switchPhase = useCallback(() => {
    setState((prev) => {
      const nextBreak = !prev.isBreak;
      return {
        secondsLeft: nextBreak ? breakSecsRef.current : workSecsRef.current,
        running: false,
        isBreak: nextBreak,
      };
    });
  }, []);

  const setWorkMinutes = useCallback((nextMins: number) => {
    const clamped = Math.max(1, Math.min(120, Math.round(nextMins)));
    setWorkMinutesState(clamped);
    workSecsRef.current = clamped * 60;
    setState((prev) =>
      !prev.running && !prev.isBreak ? { ...prev, secondsLeft: clamped * 60 } : prev,
    );
  }, []);

  const setBreakMinutes = useCallback((nextMins: number) => {
    const clamped = Math.max(1, Math.min(60, Math.round(nextMins)));
    setBreakMinutesState(clamped);
    breakSecsRef.current = clamped * 60;
    setState((prev) =>
      !prev.running && prev.isBreak ? { ...prev, secondsLeft: clamped * 60 } : prev,
    );
  }, []);

  return useMemo(
    () => ({
      state,
      workMinutes,
      breakMinutes,
      toggle,
      reset,
      switchPhase,
      setWorkMinutes,
      setBreakMinutes,
    }),
    [state, workMinutes, breakMinutes, toggle, reset, switchPhase, setWorkMinutes, setBreakMinutes],
  );
}

export interface StopwatchController {
  elapsedMs: number;
  running: boolean;
  toggle: () => void;
  reset: () => void;
}

/**
 * Lifted Stopwatch hook owned by CapsuleView so collapsing or switching tabs
 * keeps accurate elapsed timing without drift.
 */
export function useStopwatch(): StopwatchController {
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const baseElapsedRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!running) return;
    const sync = () => {
      if (startedAtRef.current === null) return;
      setElapsedMs(baseElapsedRef.current + Math.max(0, performance.now() - startedAtRef.current));
    };
    sync();
    const id = window.setInterval(sync, 100);
    return () => window.clearInterval(id);
  }, [running]);

  const toggle = useCallback(() => {
    setRunning((wasRunning) => {
      if (wasRunning) {
        if (startedAtRef.current !== null) {
          baseElapsedRef.current += Math.max(0, performance.now() - startedAtRef.current);
          startedAtRef.current = null;
          setElapsedMs(baseElapsedRef.current);
        }
        return false;
      }
      startedAtRef.current = performance.now();
      return true;
    });
  }, []);

  const reset = useCallback(() => {
    setRunning(false);
    startedAtRef.current = null;
    baseElapsedRef.current = 0;
    setElapsedMs(0);
  }, []);

  return useMemo(
    () => ({ elapsedMs, running, toggle, reset }),
    [elapsedMs, running, toggle, reset],
  );
}
