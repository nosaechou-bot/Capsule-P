import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildWeeklyRecapSummary,
  clearListeningWeekStore,
  ensureCurrentListeningWeek,
  loadListeningWeekStore,
  markWeeklyRecapSeen,
  recordListeningTick,
  saveListeningWeekStore,
  type ListeningWeekStore,
} from "../utils/listeningRecap";

const FLUSH_INTERVAL_MS = 5000;
const STORAGE_SAVE_INTERVAL_MS = 30_000;

function hasUnseenBadge(s: ListeningWeekStore): boolean {
  if (s.lastSeenWeekIso === s.weekStartIso) return false;
  for (let i = 0; i < s.dailySecs.length; i++) {
    if (s.dailySecs[i] > 0) return true;
  }
  for (const key in s.tracks) {
    if ((s.tracks[key]?.playCount ?? 0) > 0) return true;
  }
  return false;
}

export function useWeeklyRecap(
  enabled: boolean,
  media: {
    title: string;
    artist: string;
    isPlaying: boolean;
    isFocusActive?: boolean;
  },
  isOpen = false,
) {
  const [store, setStore] = useState<ListeningWeekStore>(() => loadListeningWeekStore());
  const storeRef = useRef<ListeningWeekStore>(store);
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;

  const lastTrackKeyRef = useRef<string>("");
  const lastFlushAtRef = useRef<number | null>(null);
  const lastStorageSaveAtRef = useRef<number>(Date.now());
  const dirtyStorageRef = useRef<boolean>(false);
  const isFocusActiveRef = useRef<boolean>(Boolean(media.isFocusActive));

  useEffect(() => {
    isFocusActiveRef.current = Boolean(media.isFocusActive);
  }, [media.isFocusActive]);

  // Sync live in-memory stats into React state immediately whenever popover opens
  useEffect(() => {
    if (isOpen) {
      setStore((prev) => (prev === storeRef.current ? prev : storeRef.current));
    }
  }, [isOpen]);

  useEffect(() => {
    const title = media.title.trim();
    const artist = media.artist.trim();
    if (!enabled || !media.isPlaying || !title) {
      if (dirtyStorageRef.current) {
        saveListeningWeekStore(storeRef.current);
        lastStorageSaveAtRef.current = Date.now();
        dirtyStorageRef.current = false;
      }
      lastFlushAtRef.current = null;
      return;
    }

    const persistNow = (next: ListeningWeekStore, nowMs: number) => {
      saveListeningWeekStore(next);
      lastStorageSaveAtRef.current = nowMs;
      dirtyStorageRef.current = false;
    };

    const currentKey = `${title}::${artist}`;
    const isNewTrack = currentKey !== lastTrackKeyRef.current;
    if (isNewTrack) {
      lastTrackKeyRef.current = currentKey;
      const prev = storeRef.current;
      const nowMs = Date.now();
      const next = recordListeningTick(prev, {
        title,
        artist,
        deltaSecs: 0,
        isNewTrack: true,
        isFocusActive: isFocusActiveRef.current,
        now: new Date(nowMs),
      });
      storeRef.current = next;
      persistNow(next, nowMs);
      if (isOpenRef.current || hasUnseenBadge(next) !== hasUnseenBadge(prev)) {
        setStore(next);
      }
    }

    lastFlushAtRef.current = Date.now();

    const flushElapsed = (nowMs = Date.now(), forcePersist = false) => {
      const startedAt = lastFlushAtRef.current;
      if (startedAt === null) {
        if (forcePersist && dirtyStorageRef.current) {
          persistNow(storeRef.current, nowMs);
        }
        return;
      }
      const elapsedSecs = Math.floor((nowMs - startedAt) / 1000);
      if (elapsedSecs <= 0) {
        if (forcePersist && dirtyStorageRef.current) {
          persistNow(storeRef.current, nowMs);
        }
        return;
      }

      lastFlushAtRef.current =
        elapsedSecs > 60 ? nowMs : startedAt + elapsedSecs * 1000;

      const prev = storeRef.current;
      const next = recordListeningTick(prev, {
        title,
        artist,
        deltaSecs: elapsedSecs,
        isNewTrack: false,
        isFocusActive: isFocusActiveRef.current,
        now: new Date(nowMs),
      });
      storeRef.current = next;
      dirtyStorageRef.current = true;

      if (
        forcePersist ||
        nowMs - lastStorageSaveAtRef.current >= STORAGE_SAVE_INTERVAL_MS
      ) {
        persistNow(next, nowMs);
      }
      if (isOpenRef.current || hasUnseenBadge(next) !== hasUnseenBadge(prev)) {
        setStore(next);
      }
    };

    const timer = window.setInterval(() => {
      flushElapsed(Date.now(), false);
    }, FLUSH_INTERVAL_MS);

    const handlePageHide = () => flushElapsed(Date.now(), true);
    window.addEventListener("beforeunload", handlePageHide);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", handlePageHide);
      window.removeEventListener("pagehide", handlePageHide);
      flushElapsed(Date.now(), true);
      lastFlushAtRef.current = null;
    };
  }, [enabled, media.isPlaying, media.title, media.artist]);

  const summary = useMemo(() => buildWeeklyRecapSummary(store), [store]);

  const markSeen = useCallback(() => {
    const ensured = ensureCurrentListeningWeek(storeRef.current);
    const next = markWeeklyRecapSeen(ensured);
    storeRef.current = next;
    saveListeningWeekStore(next);
    lastStorageSaveAtRef.current = Date.now();
    dirtyStorageRef.current = false;
    setStore(next);
  }, []);

  const syncCurrentWeek = useCallback(() => {
    const prev = storeRef.current;
    const ensured = ensureCurrentListeningWeek(prev);
    if (ensured !== prev) {
      lastTrackKeyRef.current = "";
      storeRef.current = ensured;
      saveListeningWeekStore(ensured);
      lastStorageSaveAtRef.current = Date.now();
      dirtyStorageRef.current = false;
      setStore(ensured);
    } else {
      setStore((cur) => (cur === prev ? cur : prev));
    }
  }, []);

  const resetRecap = useCallback(() => {
    lastTrackKeyRef.current = "";
    lastFlushAtRef.current = Date.now();
    const empty = clearListeningWeekStore();
    storeRef.current = empty;
    lastStorageSaveAtRef.current = Date.now();
    dirtyStorageRef.current = false;
    setStore(empty);
  }, []);

  return { summary, markSeen, resetRecap, syncCurrentWeek };
}
