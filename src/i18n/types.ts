import type { AppLanguage } from "../types/ipc";

export interface LanguageOption {
  id: AppLanguage;
  label: string;
}

export interface I18nStrings {
  common: {
    cancel: string;
    confirm: string;
    add: string;
    remove: string;
    refresh: string;
    reset: string;
    off: string;
    none: string;
    defaultBadge: string;
    on: string;
    openSettings: string;
    secondsUnit: (n: number) => string;
  };
  settingsShell: {
    subtitle: string;
    nav: {
      appearance: string;
      position: string;
      mixer: string;
      eq: string;
      microhud: string;
      fun: string;
      system: string;
    };
    navGroups: {
      general: string;
      audio: string;
      extras: string;
    };
    serviceLabel: string;
    connected: string;
    previewMode: string;
  };
  appearance: {
    title: string;
    themeSection: string;
    themes: {
      liquidGlass: { name: string; desc: string };
      spotify: { name: string; desc: string };
      dynamic: { name: string; desc: string };
    };
    modeSection: string;
    waterdropActiveBadge: string;
    modes: {
      compact: { name: string; desc: string };
      expanded: { name: string; desc: string };
      strip: { name: string; desc: string };
      pulse: { name: string; desc: string };
    };
    pauseSleepTitle: string;
    pauseSleepDesc: string;
    pauseSleepDisabled: string;
    pauseSleepAria: string;
    backdropRefreshTitle: string;
    backdropRefreshDesc: string;
    backdropRefreshAuto: (hz: number | null) => string;
  };
  position: {
    title: string;
    dockSection: string;
    dockPositions: {
      topLeft: string;
      topCenter: string;
      topRight: string;
      bottomLeft: string;
      bottomRight: string;
    };
    visibilitySection: string;
    visibilityModes: {
      edgeAutohide: { title: string; desc: string };
      alwaysVisible: { title: string; desc: string };
    };
    popOnTrackTitle: string;
    popOnTrackDesc: string;
    expandOnHoverTitle: string;
    expandOnHoverDesc: string;
    clickThroughTitle: string;
    clickThroughDesc: string;
    clickThroughNone: string;
    clickThroughUnset: string;
    gameAutoClickThroughTitle: string;
    gameAutoClickThroughDesc: string;
    shortcutsTitle: string;
    shortcuts: {
      clickThrough: string;
      volume: string;
      volumeHint: string;
      settings: string;
      settingsHint: string;
      source: string;
      sourceHint: string;
    };
  };
  mixer: {
    title: string;
    masterVolume: string;
    outputDevice: string;
    outputDeviceAria: string;
    noOutputDevice: string;
    presetsSection: string;
    presets: {
      focus: { label: string; desc: string };
      gaming: { label: string; desc: string };
      lateNight: { label: string; desc: string };
      default: { label: string; desc: string };
    };
    appsSection: string;
    noActiveApps: string;
    mute: string;
    unmute: string;
    muted: string;
    callBadge: string;
    appVolumeAria: (name: string) => string;
    autoDuckSection: string;
    autoDuckTitle: string;
    autoDuckDesc: string;
    autoDuckActionLabel: string;
    autoDuckActions: {
      duck: string;
      pause: string;
    };
    autoDuckLevelLabel: string;
  };
  eq: {
    title: string;
    apoDetectedTitle: string;
    apoDetectedDesc: string;
    apoEnableAria: string;
    apoMissingTitle: string;
    apoMissingDesc: string;
    apoDownload: string;
    apoRedetect: string;
    apoOpenBrowserFallback: (url: string) => string;
    apoOpenBrowserError: (err: string, url: string) => string;
    presetsSection: string;
    presetLabels: Record<string, string>;
    customPresetName: string;
    bandsSection: string;
    applyCurve: string;
    preampLabel: string;
    perAppSection: string;
    perAppDesc: string;
    perAppPlaceholder: string;
    perAppPresetAria: string;
    perAppAppPresetAria: (app: string) => string;
    perAppEmpty: string;
    perAppRemoveTitle: string;
    status: {
      previewPreset: (name: string) => string;
      appliedPreset: (name: string) => string;
      applyFailed: (err: string) => string;
      updatedPreview: string;
      updated: string;
      enabledPreview: string;
      disabledPreview: string;
      enabled: string;
      disabled: string;
      toggleFailed: (err: string) => string;
    };
  };
  microHud: {
    title: string;
    enableTitle: string;
    enableDesc: string;
    defaultWidgetSection: string;
    widgets: {
      clock: { name: string; desc: string };
      pomodoro: { name: string; desc: string };
      mixer: { name: string; desc: string };
    };
  };
  fun: {
    title: string;
    waterdropSection: string;
    waterdropTitle: string;
    waterdropDesc: string;
    gestures: {
      click: { title: string; desc: string };
      flick: { title: string; desc: string };
      wheel: { title: string; desc: string };
    };
  };
  system: {
    title: string;
    languageTitle: string;
    languageDesc: string;
    autoStartTitle: string;
    autoStartDesc: string;
    autoStartStatus: {
      enabledPreview: string;
      disabledPreview: string;
      enabled: string;
      disabled: string;
      failed: (err: string) => string;
    };
    autoUpdateTitle: string;
    autoUpdateDesc: string;
    checkUpdate: string;
    checkingUpdate: string;
    upToDate: string;
    updateAvailable: (version: string) => string;
    downloadAndInstall: string;
    downloadingUpdate: string;
    openReleasePage: string;
    updateCheckFailed: string;
    aboutSection: string;
    version: string;
    audioEngine: string;
    framework: string;
    resetTitle: string;
    resetDesc: string;
    resetButton: string;
    resetConfirm: string;
  };
  capsule: {
    tabs: {
      music: string;
      mixer: string;
      hud: string;
    };
    play: string;
    pause: string;
    previous: string;
    next: string;
    standby: string;
    switchSource: string;
    sourceTitle: (name: string) => string;
    seekAria: string;
    masterVolume: string;
    masterMuteTitle: string;
    openSettings: string;
    sourceMenu: {
      title: string;
      empty: string;
      openSettings: string;
    };
    quickMixer: {
      masterVolume: string;
      mute: string;
      unmute: string;
      cycleEqTitle: string;
      outputDevice: string;
      outputDeviceListAria: string;
      systemDefaultOutput: string;
      presets: {
        focus: string;
        gaming: string;
        lateNight: string;
        default: string;
      };
      sleepPresets: {
        eot: string;
        m15: string;
        m30: string;
        off: string;
      };
      sleepFading: string;
      sleepAfterTrack: string;
      sleepRemaining: (formatted: string) => string;
    };
    hud: {
      dateLocale: string;
      clock: string;
      pomodoro: string;
      volume: string;
      start: string;
      pause: string;
      reset: string;
      focusLabel: string;
      breakLabel: string;
      quickVolumeAria: string;
    };
  };
}
