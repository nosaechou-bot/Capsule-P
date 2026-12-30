/**
 * Pure weekly listening history accumulator & summary selector for Capsule_P.
 * Kept strictly decoupled from React/DOM so every computation is deterministic and unit-tested.
 */

export interface TrackPlayRecord {
  key: string;
  title: string;
  artist: string;
  playCount: number;
  listenSecs: number;
}

export interface ListeningWeekStore {
  weekStartIso: string; // Monday YYYY-MM-DD
  dailySecs: [number, number, number, number, number, number, number]; // Mon..Sun
  hourlySecs: number[]; // length 24, local hours 0..23
  focusSecs: number;
  tracks: Record<string, TrackPlayRecord>;
  lastSeenWeekIso: string | null;
}

export interface WeeklyRecapSummary {
  weekRangeLabel: string;
  isEmpty: boolean;
  totalSecs: number;
  focusSecs: number;
  totalHours: number;
  focusHours: number;
  totalPlays: number;
  dailySecs: number[]; // length 7, Mon..Sun
  dailyHours: number[]; // length 7, Mon..Sun
  peakDayIdx: number; // -1 when totalSecs <= 0
  timeSlotSecs: [number, number, number, number]; // 00-05, 06-11, 12-17, 18-23
  peakTimeSlotIdx: number; // -1 when totalSecs <= 0
  topTracks: { title: string; artist: string; plays: number; listenSecs: number }[];
  topArtists: { artist: string; plays: number; listenSecs: number }[];
  hasUnseenDot: boolean;
}

export const LISTENING_RECAP_STORAGE_KEY = "capsule_p_listening_week_v2";
export const LEGACY_LISTENING_RECAP_STORAGE_KEY = "capsule_p_listening_week_v1";

function createEmptyHourlySecs(): number[] {
  return Array.from({ length: 24 }, () => 0);
}

export function getMondayIso(date: Date): string {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = copy.getDay(); // 0=Sun, 1=Mon..6=Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diffToMon);
  const y = copy.getFullYear();
  const m = String(copy.getMonth() + 1).padStart(2, "0");
  const d = String(copy.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getWeekdayIndexMon0(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 6 : day - 1;
}

export function formatListeningDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "0m";
  if (secs < 60) return "<1m";
  if (secs < 3600) {
    const mins = Math.round(secs / 60);
    return mins >= 60 ? "1h" : `${mins}m`;
  }
  return `${(secs / 3600).toFixed(1).replace(/\.0$/, "")}h`;
}

export function createEmptyListeningWeek(now = new Date()): ListeningWeekStore {
  return {
    weekStartIso: getMondayIso(now),
    dailySecs: [0, 0, 0, 0, 0, 0, 0],
    hourlySecs: createEmptyHourlySecs(),
    focusSecs: 0,
    tracks: {},
    lastSeenWeekIso: null,
  };
}

export function ensureCurrentListeningWeek(
  store: ListeningWeekStore,
  now = new Date(),
): ListeningWeekStore {
  const currentWeekIso = getMondayIso(now);
  if (store.weekStartIso === currentWeekIso) {
    return store;
  }
  return createEmptyListeningWeek(now);
}

export function recordListeningTick(
  store: ListeningWeekStore,
  input: {
    title: string;
    artist: string;
    deltaSecs: number;
    isNewTrack: boolean;
    isFocusActive?: boolean;
    now?: Date;
  },
): ListeningWeekStore {
  const now = input.now ?? new Date();
  const base = ensureCurrentListeningWeek(store, now);
  const safeDelta = Number.isFinite(input.deltaSecs)
    ? Math.max(0, Math.min(60, input.deltaSecs))
    : 0;
  if (safeDelta <= 0 && !input.isNewTrack) return base;

  const dayIdx = getWeekdayIndexMon0(now);
  const hourIdx = now.getHours();

  const nextDaily = [...base.dailySecs] as ListeningWeekStore["dailySecs"];
  nextDaily[dayIdx] += safeDelta;

  const nextHourly =
    Array.isArray(base.hourlySecs) && base.hourlySecs.length === 24
      ? [...base.hourlySecs]
      : createEmptyHourlySecs();
  if (hourIdx >= 0 && hourIdx < 24) {
    nextHourly[hourIdx] += safeDelta;
  }

  const title = input.title.trim();
  const artist = input.artist.trim();
  const tracks = { ...base.tracks };
  if (title) {
    const key = `${title}::${artist}`;
    const existing = tracks[key];
    const isFirstInWeek = !existing;
    tracks[key] = {
      key,
      title,
      artist,
      playCount: (existing?.playCount ?? 0) + (input.isNewTrack || isFirstInWeek ? 1 : 0),
      listenSecs: (existing?.listenSecs ?? 0) + safeDelta,
    };
  }

  return {
    ...base,
    dailySecs: nextDaily,
    hourlySecs: nextHourly,
    focusSecs: base.focusSecs + (input.isFocusActive ? safeDelta : 0),
    tracks,
  };
}

export function markWeeklyRecapSeen(store: ListeningWeekStore): ListeningWeekStore {
  return {
    ...store,
    lastSeenWeekIso: store.weekStartIso,
  };
}

function formatWeekRangeLabel(weekStartIso: string): string {
  const parts = weekStartIso.split("-").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return weekStartIso;
  }
  const start = new Date(parts[0], parts[1] - 1, parts[2]);
  const end = new Date(parts[0], parts[1] - 1, parts[2] + 6);
  const fmt = (d: Date) =>
    `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  return `${fmt(start)} – ${fmt(end)}`;
}

export function buildWeeklyRecapSummary(
  store: ListeningWeekStore,
): WeeklyRecapSummary {
  const dailySecs = store.dailySecs.map((s) => (Number.isFinite(s) && s > 0 ? s : 0));
  const dailyHours = dailySecs.map((s) => Math.round((s / 3600) * 10) / 10);
  const totalSecs = dailySecs.reduce((acc, s) => acc + s, 0);
  const focusSecs = Number.isFinite(store.focusSecs) && store.focusSecs > 0 ? store.focusSecs : 0;
  const totalHours = Math.round((totalSecs / 3600) * 10) / 10;
  const focusHours = Math.round((focusSecs / 3600) * 10) / 10;

  let peakDayIdx = -1;
  if (totalSecs > 0) {
    peakDayIdx = 0;
    for (let i = 1; i < dailySecs.length; i++) {
      if (dailySecs[i] >= dailySecs[peakDayIdx]) {
        peakDayIdx = i;
      }
    }
  }

  const timeSlotSecs: [number, number, number, number] = [0, 0, 0, 0];
  const hourly =
    Array.isArray(store.hourlySecs) && store.hourlySecs.length === 24
      ? store.hourlySecs
      : [];
  for (let h = 0; h < hourly.length; h++) {
    const val = hourly[h];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      timeSlotSecs[Math.floor(h / 6)] += val;
    }
  }
  const totalSlotSecs =
    timeSlotSecs[0] + timeSlotSecs[1] + timeSlotSecs[2] + timeSlotSecs[3];
  let peakTimeSlotIdx = -1;
  if (totalSlotSecs > 0) {
    peakTimeSlotIdx = 0;
    for (let i = 1; i < timeSlotSecs.length; i++) {
      if (timeSlotSecs[i] > timeSlotSecs[peakTimeSlotIdx]) {
        peakTimeSlotIdx = i;
      }
    }
  }

  const trackList = Object.values(store.tracks).filter(
    (t) => t && typeof t.title === "string" && t.title.trim().length > 0,
  );
  const totalPlays = trackList.reduce(
    (acc, t) => acc + (Number.isFinite(t.playCount) && t.playCount > 0 ? t.playCount : 0),
    0,
  );

  const topTracks = [...trackList]
    .filter((t) => t.playCount > 0 || t.listenSecs > 0)
    .sort((a, b) => b.playCount - a.playCount || b.listenSecs - a.listenSecs)
    .slice(0, 3)
    .map((t) => ({
      title: t.title,
      artist: typeof t.artist === "string" ? t.artist : "",
      plays: Math.max(0, t.playCount),
      listenSecs: Number.isFinite(t.listenSecs) && t.listenSecs > 0 ? t.listenSecs : 0,
    }));

  const artistMap = new Map<string, { artist: string; plays: number; listenSecs: number }>();
  for (const t of trackList) {
    const artistName = typeof t.artist === "string" ? t.artist.trim() : "";
    if (!artistName) continue;
    const plays = Number.isFinite(t.playCount) && t.playCount > 0 ? t.playCount : 0;
    const listenSecs = Number.isFinite(t.listenSecs) && t.listenSecs > 0 ? t.listenSecs : 0;
    if (plays <= 0 && listenSecs <= 0) continue;
    const prev = artistMap.get(artistName);
    if (prev) {
      prev.plays += plays;
      prev.listenSecs += listenSecs;
    } else {
      artistMap.set(artistName, { artist: artistName, plays, listenSecs });
    }
  }
  const topArtists = [...artistMap.values()]
    .sort((a, b) => b.listenSecs - a.listenSecs || b.plays - a.plays)
    .slice(0, 3);

  const isEmpty = totalSecs <= 0 && totalPlays === 0;

  return {
    weekRangeLabel: formatWeekRangeLabel(store.weekStartIso),
    isEmpty,
    totalSecs,
    focusSecs,
    totalHours,
    focusHours,
    totalPlays,
    dailySecs,
    dailyHours,
    peakDayIdx,
    timeSlotSecs,
    peakTimeSlotIdx,
    topTracks,
    topArtists,
    hasUnseenDot: !isEmpty && store.lastSeenWeekIso !== store.weekStartIso,
  };
}

function sanitizeTracks(raw: unknown): Record<string, TrackPlayRecord> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, TrackPlayRecord> = {};
  for (const [entryKey, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const rec = value as Partial<TrackPlayRecord>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!title) continue;
    const artist = typeof rec.artist === "string" ? rec.artist.trim() : "";
    const playCount =
      typeof rec.playCount === "number" && Number.isFinite(rec.playCount)
        ? Math.max(0, Math.floor(rec.playCount))
        : 0;
    const listenSecs =
      typeof rec.listenSecs === "number" && Number.isFinite(rec.listenSecs)
        ? Math.max(0, rec.listenSecs)
        : 0;
    if (playCount <= 0 && listenSecs <= 0) continue;
    const key = typeof rec.key === "string" && rec.key.trim() ? rec.key : entryKey || `${title}::${artist}`;
    result[key] = { key, title, artist, playCount, listenSecs };
  }
  return result;
}

export function loadListeningWeekStore(now = new Date()): ListeningWeekStore {
  if (typeof window === "undefined") return createEmptyListeningWeek(now);
  try {
    if (window.localStorage.getItem(LEGACY_LISTENING_RECAP_STORAGE_KEY) !== null) {
      window.localStorage.removeItem(LEGACY_LISTENING_RECAP_STORAGE_KEY);
    }
    const raw = window.localStorage.getItem(LISTENING_RECAP_STORAGE_KEY);
    if (!raw) return createEmptyListeningWeek(now);
    const parsed = JSON.parse(raw) as Partial<ListeningWeekStore>;
    const currentWeekIso = getMondayIso(now);
    if (
      !parsed ||
      typeof parsed.weekStartIso !== "string" ||
      parsed.weekStartIso !== currentWeekIso ||
      !Array.isArray(parsed.dailySecs) ||
      parsed.dailySecs.length !== 7
    ) {
      return createEmptyListeningWeek(now);
    }
    const hourlySecs =
      Array.isArray(parsed.hourlySecs) && parsed.hourlySecs.length === 24
        ? parsed.hourlySecs.map((n) =>
            typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0,
          )
        : createEmptyHourlySecs();
    return {
      weekStartIso: parsed.weekStartIso,
      dailySecs: parsed.dailySecs.map((n) =>
        typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0,
      ) as ListeningWeekStore["dailySecs"],
      hourlySecs,
      focusSecs:
        typeof parsed.focusSecs === "number" && Number.isFinite(parsed.focusSecs)
          ? Math.max(0, parsed.focusSecs)
          : 0,
      tracks: sanitizeTracks(parsed.tracks),
      lastSeenWeekIso:
        typeof parsed.lastSeenWeekIso === "string" ? parsed.lastSeenWeekIso : null,
    };
  } catch {
    return createEmptyListeningWeek(now);
  }
}

export function saveListeningWeekStore(store: ListeningWeekStore): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LISTENING_RECAP_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearListeningWeekStore(now = new Date()): ListeningWeekStore {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(LISTENING_RECAP_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_LISTENING_RECAP_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return createEmptyListeningWeek(now);
}
