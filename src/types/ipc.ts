export interface MediaSourceInfo {
  id: string;
  name: string;
  isActive: boolean;
}

export interface MediaState {
  title: string;
  artist: string;
  album: string;
  sourceAppId: string;
  sourceName: string;
  isPlaying: boolean;
  positionSecs: number;
  durationSecs: number;
  playbackRate?: number;
  canSeek?: boolean;
  timelineUpdatedAtMs?: number;
  thumbnailBase64: string | null;
  thumbnailUnchanged?: boolean;
  availableSources: MediaSourceInfo[];
}

export interface MediaTimelineUpdate {
  isPlaying: boolean;
  positionSecs: number;
  durationSecs: number;
  playbackRate?: number;
  canSeek?: boolean;
  timelineUpdatedAtMs?: number;
}

export interface AudioSessionItem {
  id: string;
  pid: number;
  name: string;
  volume: number; // 0..1
  muted: boolean;
  isCommunication: boolean;
}

export interface AudioDeviceItem {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface MixerPreset {
  id: string;
  name: string;
  masterVolume: number; // 0..1
  appVolumes: Record<string, number>;
}

export interface EqPreset {
  id: string;
  name: string;
  bands: number[]; // 10-band dB -12..12
  preampDb: number;
}

export interface SpectrumFrame {
  bars: number[];
  wave: number[];
  bassEnergy: number;
}

export interface SleepTimerStatus {
  active: boolean;
  remainingSecs: number;
  afterCurrentTrack: boolean;
  fadingOut: boolean;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  available: boolean;
  releaseName: string;
  releaseNotes: string;
  htmlUrl: string;
  publishedAt: string;
  assetName: string | null;
  downloadUrl: string | null;
  assetSize: number | null;
  sha256: string | null;
  isInstaller: boolean;
}

export type ThemeMode = "liquid-glass" | "spotify" | "dynamic";

export type InkMode = "light" | "dark";

export type DisplayMode =
  | "compact"
  | "expanded"
  | "waterdrop";

export type DockPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export type VisibilityMode = "edge-autohide" | "always-visible";

export type ClickThroughKey = "Alt" | "Ctrl" | "Shift" | "None";

export type AutoDuckAction = "duck" | "pause";

export type AppLanguage = "zh-TW" | "zh-CN" | "en" | "ja";

export type MicroHudWidget = "clock" | "pomodoro" | "mixer";

export type BackdropRefreshRate = "30hz" | "60hz" | "auto";

export interface SystemMetricsSample {
  cpuPct: number;
  gpuPct: number;
  ramPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  cpuTempC: number | null;
  gpuTempC: number | null;
  gpuAvailable?: boolean;
  hasData?: boolean;
  isSimulated?: boolean;
}

export interface AppSettings {
  language: AppLanguage;
  theme: ThemeMode;
  displayMode: DisplayMode;
  backdropRefreshRate: BackdropRefreshRate;
  allowScreenCapture: boolean;
  dockPosition: DockPosition;
  visibilityMode: VisibilityMode;
  popOnTrackChange: boolean;
  expandOnHover: boolean;
  pauseSleepSeconds: number;
  clickThroughKey: ClickThroughKey;
  gameAutoClickThrough: boolean;
  autoDuckOnCall: boolean;
  autoDuckAction: AutoDuckAction;
  autoDuckLevel: number;
  microHudEnabled: boolean;
  microHudWidget: MicroHudWidget;
  eqApoEnabled: boolean;
  eqActivePresetId: string;
  eqPerAppPresets: Record<string, string>;
  funZeroUiWaterdrop: boolean;
  funDropShelfEnabled: boolean;
  funHardwareMonitorEnabled: boolean;
  funWeeklyRecapEnabled: boolean;
  funMiniRpgEnabled: boolean;
  devModeUnlocked: boolean;
  autoStart: boolean;
  autoCheckUpdates: boolean;
  schemaVersion?: number;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: "zh-TW",
  theme: "liquid-glass",
  displayMode: "compact",
  backdropRefreshRate: "60hz",
  allowScreenCapture: false,
  dockPosition: "top-center",
  visibilityMode: "edge-autohide",
  popOnTrackChange: true,
  expandOnHover: true,
  pauseSleepSeconds: 15,
  clickThroughKey: "Alt",
  gameAutoClickThrough: true,
  autoDuckOnCall: false,
  autoDuckAction: "duck",
  autoDuckLevel: 0.25,
  microHudEnabled: false,
  microHudWidget: "clock",
  eqApoEnabled: false,
  eqActivePresetId: "flat",
  eqPerAppPresets: {},
  funZeroUiWaterdrop: false,
  funDropShelfEnabled: false,
  funHardwareMonitorEnabled: false,
  funWeeklyRecapEnabled: false,
  funMiniRpgEnabled: false,
  devModeUnlocked: false,
  autoStart: false,
  autoCheckUpdates: true,
  schemaVersion: 2,
};

export const BUILTIN_EQ_PRESETS: EqPreset[] = [
  {
    id: "flat",
    name: "原音",
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    preampDb: 0,
  },
  {
    id: "bass-boost",
    name: "重低音",
    bands: [6, 5, 3.5, 1.5, 0, 0, 0.5, 1, 1.5, 1],
    preampDb: -3,
  },
  {
    id: "vocal",
    name: "人聲清晰",
    bands: [-2, -1.5, -0.5, 1, 3, 4, 3.5, 2, 0.5, -0.5],
    preampDb: -1.5,
  },
  {
    id: "late-night",
    name: "深夜柔和",
    bands: [-4, -3, -1, 0.5, 1.5, 1.5, 0.5, -1, -2.5, -3.5],
    preampDb: -2,
  },
  {
    id: "pop",
    name: "流行",
    bands: [1.5, 2.5, 1, -0.5, 0.5, 2, 2.5, 2, 1.5, 1],
    preampDb: -1.5,
  },
  {
    id: "rock",
    name: "搖滾",
    bands: [4, 3, 1.5, -1, -1.5, 0.5, 2.5, 3.5, 3.5, 3],
    preampDb: -2.5,
  },
];

export const EQ_PRESET_LABELS: Record<string, string> = {
  flat: "原音",
  "bass-boost": "重低音",
  vocal: "人聲清晰",
  "late-night": "深夜柔和",
  pop: "流行",
  rock: "搖滾",
};

export interface ShelfNativeDropPayload {
  paths: string[];
  url: string | null;
  text: string | null;
}

export const IPC_EVENTS = {
  MEDIA_STATE_CHANGED: "media:state-changed",
  MEDIA_TIMELINE_CHANGED: "media:timeline-changed",
  SPECTRUM_FRAME: "visualizer:spectrum-frame",
  SPECTRUM_COMPACT: "visualizer:spectrum-compact",
  AUDIO_SESSIONS_CHANGED: "audio:sessions-changed",
  SETTINGS_CHANGED: "settings:changed",
  WINDOW_CLICK_THROUGH_CHANGED: "window:click-through-changed",
  SLEEP_TIMER_STATUS: "sleep-timer-status",
  CAPSULE_VISIBILITY_CHANGED: "capsule-visibility-changed",
  UPDATE_STATUS: "updater:status",
  SHELF_DRAG_ENTER: "shelf:drag-enter",
  SHELF_DRAG_LEAVE: "shelf:drag-leave",
  SHELF_DROP: "shelf:drop",
} as const;
