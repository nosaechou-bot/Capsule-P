import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createInitialPomodoro,
  resetPomodoro,
  tickPomodoro,
  togglePomodoro,
  type PomodoroState,
} from "../utils/capsuleLogic";

export interface PomodoroController {
  state: PomodoroState;
  toggle: () => void;
  reset: () => void;
}

/**
 * Lifted Pomodoro timer hook owned by CapsuleView so collapsing the capsule
 * or switching tabs never unmounts or resets a running timer.
 */
export function usePomodoro(): PomodoroController {
  const [state, setState] = useState<PomodoroState>(createInitialPomodoro);

  useEffect(() => {
    if (!state.running) return;
    const id = window.setInterval(() => {
      setState((prev) => tickPomodoro(prev));
    }, 1000);
    return () => window.clearInterval(id);
  }, [state.running]);

  const toggle = useCallback(() => {
    setState((prev) => togglePomodoro(prev));
  }, []);

  const reset = useCallback(() => {
    setState(resetPomodoro());
  }, []);

  return useMemo(() => ({ state, toggle, reset }), [state, toggle, reset]);
}
