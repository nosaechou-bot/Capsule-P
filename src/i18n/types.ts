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
    };
    pauseSleepTitle: string;
    pauseSleepDesc: string;
    pauseSleepDisabled: string;
    pauseSleepAria: string;
    backdropRefreshTitle: string;
    backdropRefreshDesc: string;
    backdropRefreshAuto: (hz: number | null) => string;
    allowScreenCaptureTitle: string;
    allowScreenCaptureDesc: string;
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
    saveCurrentPreset: string;
    newPreset: string;
    customPresetsLabel: string;
    editedBadge: string;
    editPresetTitle: string;
    newPresetTitle: string;
    editBuiltinTitle: (name: string) => string;
    presetNameLabel: string;
    presetNamePlaceholder: string;
    presetMasterLabel: string;
    presetAppRulesLabel: string;
    presetNoAppRules: string;
    presetQuickAddActive: string;
    presetAppInputPlaceholder: string;
    presetCaptureLive: string;
    presetSave: string;
    presetDelete: string;
    presetResetDefault: string;
    presetSummary: (masterPct: number, appCount: number) => string;
    presetDefaultNewName: (index: number) => string;
    presetStatus: {
      saved: (name: string) => string;
      deleted: (name: string) => string;
      reset: (name: string) => string;
      savedPreview: (name: string) => string;
      nameRequired: string;
      failed: (err: string) => string;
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
    customPresetsLabel: string;
    presetLabels: Record<string, string>;
    customPresetName: string;
    saveAsPreset: string;
    savePresetPlaceholder: string;
    savePresetConfirm: string;
    deletePresetTitle: string;
    bandsSection: string;
    applyCurve: string;
    preampLabel: string;
    perAppSection: string;
    perAppDesc: string;
    perAppQuickAddLabel: string;
    perAppPlaceholder: string;
    perAppPresetAria: string;
    perAppAppPresetAria: (app: string) => string;
    perAppEmpty: string;
    perAppRemoveTitle: string;
    perAppEditCurve: string;
    perAppEditingCurve: string;
    perAppCustomBadge: string;
    perAppCustomPresetName: (app: string) => string;
    perAppEditorTitle: (app: string) => string;
    perAppResetFlat: string;
    perAppSaveCurve: string;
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
      presetNameRequired: string;
      presetSaved: (name: string) => string;
      presetSavedPreview: (name: string) => string;
      presetDeleted: (name: string) => string;
      presetSaveFailed: (err: string) => string;
      presetDeleteFailed: (err: string) => string;
      perAppCurveSaved: (app: string) => string;
      perAppCurveApplied: (app: string) => string;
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
    modulesSection: string;
    dropShelfTitle: string;
    hardwareMonitorTitle: string;
    weeklyRecapTitle: string;
    miniRpgTitle: string;
    devModulesSection: string;
    devModeCloseButton: string;
    devUnlockProgress: (remaining: number) => string;
    devModeUnlockedToast: string;
    devModeAlreadyUnlockedToast: string;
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
    liveBadge: string;
    seekUnavailable: string;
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
      stopwatch: string;
      volume: string;
      start: string;
      pause: string;
      reset: string;
      focusLabel: string;
      breakLabel: string;
      focusDuration: string;
      breakDuration: string;
      adjustDurations: string;
      switchPhaseTitle: string;
      stopwatchRunning: string;
      stopwatchPaused: string;
      stopwatchReady: string;
      quickVolumeAria: string;
    };
    weeklyRecap: {
      ariaLabel: string;
      copyAria: string;
      closeAria: string;
      clearAria: string;
      clearConfirmAria: string;
      totalListen: string;
      focus: string;
      plays: string;
      weekdays: [string, string, string, string, string, string, string];
      timeSlots: [string, string, string, string];
      tracksTab: string;
      artistsTab: string;
      emptyTitle: string;
      emptyDesc: string;
    };
  };
  dropShelf: {
    emptyHint: string;
    dropActiveHint: string;
    pasteTooltip: string;
    clearAllTooltip: string;
    openTooltip: string;
    copyTooltip: string;
    clipboardEmpty: string;
    removeLabel: (label: string) => string;
  };
}
