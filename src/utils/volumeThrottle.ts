/**
 * Shared leading + trailing-edge IPC coalescing scheduler for master & per-app
 * volume sliders. Guarantees:
 * - At most one in-flight IPC call per channel (master or sessionId), preventing
 *   out-of-order WASAPI updates from bouncing the slider backward.
 * - Immediate leading-edge response when idle, followed by <= 1 call per
 *   `intervalMs` during rapid drags, always flushing the latest value.
 * - Clean `flushAndDispose()` on unmount so the final dragged value is never lost.
 */

export const VOLUME_IPC_THROTTLE_MS = 35;

interface ChannelState {
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  pending: number | null;
  lastSentAt: number;
}

export interface VolumeIpcSchedulerOptions {
  intervalMs?: number;
  sendMaster: (volume: number) => Promise<unknown>;
  sendSession: (sessionId: string, volume: number) => Promise<unknown>;
  now?: () => number;
}

export interface VolumeIpcScheduler {
  scheduleMaster: (volume: number) => void;
  scheduleSession: (sessionId: string, volume: number) => void;
  flushAndDispose: () => void;
}

function createEmptyChannel(): ChannelState {
  return {
    timer: null,
    inFlight: false,
    pending: null,
    lastSentAt: 0,
  };
}

export function createVolumeIpcScheduler(
  options: VolumeIpcSchedulerOptions,
): VolumeIpcScheduler {
  const intervalMs = options.intervalMs ?? VOLUME_IPC_THROTTLE_MS;
  const now = options.now ?? (() => Date.now());
  const master = createEmptyChannel();
  const sessions = new Map<string, ChannelState>();
  let disposed = false;

  const flushChannel = (
    st: ChannelState,
    send: (value: number) => Promise<unknown>,
  ) => {
    if (st.inFlight || st.pending === null) return;
    const value = st.pending;
    st.pending = null;
    st.inFlight = true;
    st.lastSentAt = now();

    Promise.resolve(send(value))
      .catch(() => {})
      .finally(() => {
        st.inFlight = false;
        if (disposed || st.pending === null) return;
        const wait = Math.max(0, intervalMs - (now() - st.lastSentAt));
        if (st.timer !== null) {
          clearTimeout(st.timer);
          st.timer = null;
        }
        if (wait === 0) {
          flushChannel(st, send);
        } else {
          st.timer = setTimeout(() => {
            st.timer = null;
            if (!disposed) flushChannel(st, send);
          }, wait);
        }
      });
  };

  const scheduleChannel = (
    st: ChannelState,
    value: number,
    send: (v: number) => Promise<unknown>,
  ) => {
    if (disposed) return;
    st.pending = value;
    if (st.inFlight) return;

    const elapsed = now() - st.lastSentAt;
    if (elapsed >= intervalMs) {
      if (st.timer !== null) {
        clearTimeout(st.timer);
        st.timer = null;
      }
      flushChannel(st, send);
    } else if (st.timer === null) {
      st.timer = setTimeout(() => {
        st.timer = null;
        if (!disposed) flushChannel(st, send);
      }, intervalMs - elapsed);
    }
  };

  return {
    scheduleMaster(volume: number) {
      scheduleChannel(master, volume, options.sendMaster);
    },
    scheduleSession(sessionId: string, volume: number) {
      let st = sessions.get(sessionId);
      if (!st) {
        st = createEmptyChannel();
        sessions.set(sessionId, st);
      }
      scheduleChannel(st, volume, (v) => options.sendSession(sessionId, v));
    },
    flushAndDispose() {
      disposed = true;
      if (master.timer !== null) {
        clearTimeout(master.timer);
        master.timer = null;
      }
      if (master.pending !== null) {
        const finalMaster = master.pending;
        master.pending = null;
        Promise.resolve(options.sendMaster(finalMaster)).catch(() => {});
      }
      for (const [sessionId, st] of sessions.entries()) {
        if (st.timer !== null) {
          clearTimeout(st.timer);
          st.timer = null;
        }
        if (st.pending !== null) {
          const finalSession = st.pending;
          st.pending = null;
          Promise.resolve(options.sendSession(sessionId, finalSession)).catch(
            () => {},
          );
        }
      }
      sessions.clear();
    },
  };
}
