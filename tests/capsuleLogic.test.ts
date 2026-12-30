import {
  MAX_SHELF_ITEMS,
  addShelfItems,
  canOpenShelfItem,
  createShelfItemFromPath,
  createShelfItemFromTextOrUrl,
  extractShelfItemsFromNativePayload,
  inferShelfItemKind,
  isHttpUrl,
  isWindowsAbsolutePath,
  parseStoredShelfItems,
  removeShelfItem,
  summarizeShelfLabel,
} from "../src/utils/dropShelf.ts";
import { describe, it } from "node:test";
import {
  DEFAULT_DYNAMIC_PALETTE,
  lerpDynamicPalette,
  parseCssRgb,
} from "../src/utils/colorExtract.ts";
import { createVolumeIpcScheduler } from "../src/utils/volumeThrottle.ts";
import {
  EMPTY_SYSTEM_METRICS,
  formatExpandedSubLabel,
  formatMetricTooltip,
  isSameSystemMetrics,
  resolveMetricStrokeColor,
  sanitizeSystemMetrics,
} from "../src/utils/hardwareMetrics.ts";
import {
  GITHUB_RELEASES_API,
  checkForGitHubUpdate,
  compareSemver,
  extractSha256FromRelease,
  parseGitHubReleasePayload,
} from "../src/utils/updater.ts";
import assert from "node:assert/strict";
import {
  BACKDROP_IDLE_HOLD_MS,
  BACKDROP_IDLE_HZ,
  BACKDROP_IDLE_INTERVAL_MS,
  CAPSULE_EXPANDED_MAX_HEIGHT,
  CAPSULE_EXPANDED_MIN_HEIGHT,
  DROP_SHELF_MAX_WIDTH_PX,
  POMODORO_BREAK_SECS,
  POMODORO_WORK_SECS,
  areCapsuleHitRectsEqual,
  computeBackdropPollSchedule,
  computeCapsuleWindowSize,
  computeContinuousSliderGeometry,
  computeDropShelfOverflow,
  computeEqBarScales,
  computeEqBarScalesInto,
  computeExpandedCapsuleHeight,
  computeExtrapolatedMediaPosition,
  computeMarqueeOverflowPx,
  createInitialPomodoro,
  createSleepTimerStateForPreset,
  decodeCompactSpectrumFrame,
  decodeCompactSpectrumFrameInto,
  dockFlexAlign,
  dockStackCrossAlign,
  findMatchingAudioSession,
  formatSleepTimerStatus,
  formatTime,
  getNextEqPreset,
  isLiveOrIndeterminateStream,
  mergeEqPresets,
  normalizeCapsuleHitRects,
  reconcileSleepTimerStatus,
  resetPomodoro,
  resolveActiveBackdropHz,
  resolvePopoverGlassVisuals,
  stepOpticalLumaState,
  tickPomodoro,
  togglePomodoro,
} from "../src/utils/capsuleLogic.ts";
import { BUILTIN_EQ_PRESETS } from "../src/types/ipc.ts";
import * as listeningRecap from "../src/utils/listeningRecap.ts";
import {
  buildWeeklyRecapSummary,
  clearListeningWeekStore,
  createEmptyListeningWeek,
  ensureCurrentListeningWeek,
  formatListeningDuration,
  LEGACY_LISTENING_RECAP_STORAGE_KEY,
  LISTENING_RECAP_STORAGE_KEY,
  loadListeningWeekStore,
  markWeeklyRecapSeen,
  recordListeningTick,
} from "../src/utils/listeningRecap.ts";

describe("formatTime", () => {
  it("formats valid durations and guards negatives/NaN", () => {
    assert.equal(formatTime(0), "0:00");
    assert.equal(formatTime(65), "1:05");
    assert.equal(formatTime(1500), "25:00");
    assert.equal(formatTime(-10), "0:00");
    assert.equal(formatTime(Number.NaN), "0:00");
  });
});

describe("Sleep Timer state reconciliation", () => {
  it("preserves 30m preset selection even after remaining drops under 15 minutes", () => {
    const started = createSleepTimerStateForPreset("30m");
    assert.equal(started.presetKey, "30m");
    assert.equal(started.remainingSecs, 1800);

    const after16Mins = reconcileSleepTimerStatus(started, {
      active: true,
      remainingSecs: 840, // 14 minutes left
      afterCurrentTrack: false,
      fadingOut: false,
    });
    assert.equal(after16Mins.presetKey, "30m");
    assert.equal(after16Mins.remainingSecs, 840);
    assert.equal(
      formatSleepTimerStatus(after16Mins),
      "將於 14 分鐘後淡出暫停 (14:00)",
    );
  });

  it("formats fading-out and end-of-track statuses accurately", () => {
    const eot = createSleepTimerStateForPreset("eot");
    assert.equal(formatSleepTimerStatus(eot), "將於本曲結束後淡出暫停");

    const fading = reconcileSleepTimerStatus(eot, {
      active: true,
      remainingSecs: 5,
      afterCurrentTrack: true,
      fadingOut: true,
    });
    assert.equal(formatSleepTimerStatus(fading), "正在柔和淡出音量並暫停…");

    const ended = reconcileSleepTimerStatus(fading, {
      active: false,
      remainingSecs: 0,
      afterCurrentTrack: false,
      fadingOut: false,
    });
    assert.equal(ended.active, false);
    assert.equal(ended.presetKey, "off");
    assert.equal(formatSleepTimerStatus(ended), null);
  });
});

describe("Pomodoro state machine", () => {
  it("counts down when running and switches to break on completion", () => {
    let state = createInitialPomodoro();
    assert.equal(state.secondsLeft, POMODORO_WORK_SECS);
    assert.equal(state.running, false);

    // Paused tick is a no-op
    assert.deepEqual(tickPomodoro(state), state);

    state = togglePomodoro(state);
    assert.equal(state.running, true);
    state = tickPomodoro(state);
    assert.equal(state.secondsLeft, POMODORO_WORK_SECS - 1);

    // Completing work transitions to break and pauses
    const finishWork = tickPomodoro({ secondsLeft: 1, running: true, isBreak: false });
    assert.equal(finishWork.isBreak, true);
    assert.equal(finishWork.running, false);
    assert.equal(finishWork.secondsLeft, POMODORO_BREAK_SECS);

    // Reset restores clean initial state
    assert.deepEqual(resetPomodoro(), createInitialPomodoro());
  });
});

describe("Capsule window geometry and dock alignment", () => {
  it("computes expected dimensions for all modes and docks", () => {
    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "compact",
        expandedTab: "music",
        sourceMenuOpen: false,
        hasVolumeToast: false,
        visibilityMode: "always-visible",
      }),
      { width: 388, height: 96 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "mixer",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "edge-autohide",
      }),
      { width: 388, height: 652 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "waterdrop",
        expandedTab: "music",
        sourceMenuOpen: false,
        hasVolumeToast: true,
        visibilityMode: "always-visible",
      }),
      { width: 228, height: 148 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "compact",
        expandedTab: "music",
        sourceMenuOpen: false,
        hasVolumeToast: false,
        visibilityMode: "edge-autohide",
        dockPosition: "bottom-right",
      }),
      { width: 388, height: 480 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "compact",
        expandedTab: "music",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "always-visible",
      }),
      { width: 388, height: 304 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "music",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "always-visible",
      }),
      { width: 388, height: 464 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "music",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "edge-autohide",
        dockPosition: "top-center",
      }),
      { width: 388, height: 464 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "mixer",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "always-visible",
      }),
      { width: 388, height: 652 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "mixer",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "edge-autohide",
        dockPosition: "bottom-right",
      }),
      { width: 388, height: 652 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "music",
        sourceMenuOpen: true,
        hasVolumeToast: false,
        visibilityMode: "edge-autohide",
        dockPosition: "bottom-right",
      }),
      { width: 388, height: 480 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "hud",
        sourceMenuOpen: false,
        hasVolumeToast: false,
        visibilityMode: "always-visible",
      }),
      { width: 388, height: 260 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "mixer",
        sourceMenuOpen: false,
        hasVolumeToast: false,
        visibilityMode: "always-visible",
      }),
      { width: 388, height: 444 },
    );

    assert.deepEqual(
      computeCapsuleWindowSize({
        effectiveMode: "expanded",
        expandedTab: "mixer",
        sourceMenuOpen: false,
        hasVolumeToast: false,
        visibilityMode: "edge-autohide",
        dockPosition: "top-center",
      }),
      { width: 388, height: 444 },
    );

    assert.equal(dockFlexAlign("top-center"), "items-start justify-center");
    assert.equal(dockFlexAlign("bottom-right"), "items-end justify-end");
  });

  it("computes tight expanded capsule heights for mixer and hud without dead bottom whitespace", () => {
    // Music tab baseline
    assert.equal(
      computeExpandedCapsuleHeight({
        expandedTab: "music",
        sessionCount: 0,
        hasSleepStatus: false,
        hudWidget: "clock",
      }),
      208,
    );

    // HUD tab stays snug for each widget (well below the old 216px fixed height)
    const hudClock = computeExpandedCapsuleHeight({
      expandedTab: "hud",
      sessionCount: 0,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const hudPomodoro = computeExpandedCapsuleHeight({
      expandedTab: "hud",
      sessionCount: 0,
      hasSleepStatus: false,
      hudWidget: "pomodoro",
    });
    const hudMixer = computeExpandedCapsuleHeight({
      expandedTab: "hud",
      sessionCount: 0,
      hasSleepStatus: false,
      hudWidget: "mixer",
    });
    assert.equal(hudClock, 196);
    assert.equal(hudPomodoro, 202);
    assert.equal(hudMixer, 190);

    // Mixer tab scales smoothly with session count and caps scroll container at 144px (5 rows)
    const mixer0 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 0,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer1 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 1,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer2 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 2,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer3 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 3,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer5 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 5,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer6 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 6,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer10 = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 10,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixer6Sleep = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: 6,
      hasSleepStatus: true,
      hudWidget: "clock",
    });

    assert.equal(mixer0, 224);
    assert.equal(mixer1, 258);
    assert.equal(mixer2, 286);
    assert.equal(mixer3, 314);
    assert.equal(mixer5, 370);
    assert.equal(mixer6, 374);
    assert.equal(mixer6, mixer10); // capped at max-h-[144px]
    assert.equal(mixer6Sleep, mixer6 + 21);

    // Guards negative / NaN session counts within safe bounds
    const mixerInvalid = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: Number.NaN,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    const mixerNegative = computeExpandedCapsuleHeight({
      expandedTab: "mixer",
      sessionCount: -3,
      hasSleepStatus: false,
      hudWidget: "clock",
    });
    assert.equal(mixerInvalid, mixer0);
    assert.equal(mixerNegative, mixer0);
    assert.ok(mixerInvalid >= CAPSULE_EXPANDED_MIN_HEIGHT);
    assert.ok(mixer6Sleep <= CAPSULE_EXPANDED_MAX_HEIGHT);

    // Ensure window height budgets accommodate max expanded capsule + 48px vertical shadow padding
    const mixerWin = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "mixer",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
    });
    assert.ok(mixerWin.height >= CAPSULE_EXPANDED_MAX_HEIGHT + 48);

    const hudWin = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "hud",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
    });
    assert.ok(hudWin.height >= hudPomodoro + 48);
  });
});

describe("Optical backdrop luminance spike guard", () => {
  it("rejects single-frame white spikes and accepts sustained transitions", () => {
    const initial = { avgLuma: 0.2, inkMode: "light" as const, pendingSpikeCount: 0 };

    // A single transient white-flash frame (0.98) should be rejected so glass never flashes white
    const spike1 = stepOpticalLumaState(initial, 0.98, false);
    assert.equal(spike1.changed, false);
    assert.equal(spike1.state.avgLuma, 0.2);
    assert.equal(spike1.state.inkMode, "light");
    assert.equal(spike1.state.pendingSpikeCount, 1);

    // Returning to normal backdrop resets spike counter smoothly
    const recovered = stepOpticalLumaState(spike1.state, 0.22, false);
    assert.equal(recovered.state.pendingSpikeCount, 0);
    assert.equal(recovered.state.inkMode, "light");

    // Sustained bright white backdrop (2+ frames) legitimately transitions EMA and eventually switches inkMode
    let cur = initial;
    for (let i = 0; i < 12; i++) {
      cur = stepOpticalLumaState(cur, 0.95, false).state;
    }
    assert.ok(cur.avgLuma > 0.6);
    assert.equal(cur.inkMode, "dark");
  });
});

describe("Continuous liquid-glass slider geometry", () => {
  it("progresses fill inside the droplet continuously from 0% to 100% without 3-state snapping", () => {
    const trackLen = 280;
    const thumbLen = 36;
    for (const r of [0, 0.15, 0.25, 0.5, 0.75, 0.85, 1]) {
      const g = computeContinuousSliderGeometry(r, thumbLen);
      assert.equal(g.ratio, r);
      assert.equal(g.fillPercent, r * 100);
      assert.equal(g.fillFractionInsideThumb, r);

      const thumbStart = (trackLen - thumbLen) * g.ratio;
      const thumbEnd = thumbStart + thumbLen;
      const fillEnd = trackLen * g.ratio;
      assert.ok(thumbStart >= 0 && thumbEnd <= trackLen + 1e-6);
      assert.ok(Math.abs((fillEnd - thumbStart) / thumbLen - r) < 1e-6);
    }
  });
});

describe("Audio session matching & EQ preset helpers", () => {
  it("matches active source to audio session case-insensitively", () => {
    const sessions = [
      { id: "s1", pid: 100, name: "Spotify", volume: 0.7, muted: false, isCommunication: false },
      { id: "s2", pid: 200, name: "Discord", volume: 0.9, muted: false, isCommunication: true },
    ];
    assert.equal(findMatchingAudioSession(sessions, "Spotify", "")?.id, "s1");
    assert.equal(findMatchingAudioSession(sessions, "", "spotify.exe")?.id, "s1");
    assert.equal(findMatchingAudioSession(sessions, "VLC", ""), undefined);
  });

  it("merges canonical EQ presets with custom presets and cycles cleanly", () => {
    const merged = mergeEqPresets([
      { id: "bass-boost", name: "Bass Boost", bands: [7, 5, 3, 1, 0, 0, 0, 1, 1, 1], preampDb: -3 },
      { id: "custom-1", name: "My Custom", bands: [1, 1, 0, 0, 0, 0, 0, 0, 1, 1], preampDb: 0 },
    ]);
    assert.equal(merged.length, BUILTIN_EQ_PRESETS.length + 1);
    assert.equal(merged.find((p) => p.id === "bass-boost")?.name, "重低音");
    assert.equal(merged.find((p) => p.id === "custom-1")?.name, "My Custom");

    const next = getNextEqPreset(merged, "flat");
    assert.equal(next?.id, "bass-boost");
  });
});

describe("Dynamic palette smooth color interpolation", () => {
  it("parses rgb/rgba strings and smoothly interpolates all palette channels", () => {
    assert.deepEqual(parseCssRgb("rgb(10, 20, 30)"), {
      r: 10,
      g: 20,
      b: 30,
      a: 1,
      hasAlpha: false,
    });
    assert.deepEqual(parseCssRgb("rgba(100, 150, 200, 0.5)"), {
      r: 100,
      g: 150,
      b: 200,
      a: 0.5,
      hasAlpha: true,
    });

    const target = {
      primary: "rgb(200, 100, 50)",
      secondary: "rgb(100, 200, 150)",
      glow: "rgba(200, 100, 50, 0.75)",
      rim: "rgba(255, 200, 150, 0.65)",
      surfaceTint: "rgba(200, 100, 50, 0.24)",
      isLight: true,
    };

    assert.deepEqual(lerpDynamicPalette(DEFAULT_DYNAMIC_PALETTE, target, 0), DEFAULT_DYNAMIC_PALETTE);
    assert.deepEqual(lerpDynamicPalette(DEFAULT_DYNAMIC_PALETTE, target, 1), target);

    const mid = lerpDynamicPalette(DEFAULT_DYNAMIC_PALETTE, target, 0.5);
    assert.equal(mid.primary, "rgb(156, 124, 153)");
    assert.equal(mid.isLight, true);
    assert.ok(mid.glow.startsWith("rgba(156, 124, 153, "));
  });
});

describe("Volume IPC coalescing scheduler", () => {
  it("coalesces in-flight master & session updates and flushes final value on dispose", async () => {
    const masterSent: number[] = [];
    const sessionSent: Array<[string, number]> = [];
    let releaseMaster!: () => void;

    const scheduler = createVolumeIpcScheduler({
      intervalMs: 35,
      now: () => 1000,
      sendMaster: (v) => {
        masterSent.push(v);
        if (masterSent.length === 1) {
          return new Promise<void>((resolve) => {
            releaseMaster = resolve;
          });
        }
        return Promise.resolve();
      },
      sendSession: (id, v) => {
        sessionSent.push([id, v]);
        return Promise.resolve();
      },
    });

    // Leading edge sends immediately; rapid updates while in-flight coalesce to latest
    scheduler.scheduleMaster(0.2);
    scheduler.scheduleMaster(0.4);
    scheduler.scheduleMaster(0.8);
    assert.deepEqual(masterSent, [0.2]);

    // Session channel sends leading edge, then coalesces pending until flushAndDispose
    scheduler.scheduleSession("app-1", 0.3);
    scheduler.scheduleSession("app-1", 0.9);
    assert.deepEqual(sessionSent, [["app-1", 0.3]]);

    // Flush and dispose emits final pending values for both channels
    scheduler.flushAndDispose();
    releaseMaster();
    await Promise.resolve();

    assert.deepEqual(masterSent, [0.2, 0.8]);
    assert.deepEqual(sessionSent, [
      ["app-1", 0.3],
      ["app-1", 0.9],
    ]);
  });
});

describe("Adaptive backdrop refresh rate scheduler", () => {
  it("runs at 30Hz, 60Hz, or display max VSync when active and drops to 10Hz when static", () => {
    assert.equal(resolveActiveBackdropHz("30hz", 144), 30);
    assert.equal(resolveActiveBackdropHz("60hz", 144), 60);
    assert.equal(resolveActiveBackdropHz("auto", 144), 144);
    assert.equal(resolveActiveBackdropHz("auto", 240), 240);
    assert.equal(resolveActiveBackdropHz("auto", NaN), 60);

    // Active background change uses selected target rate
    const active30 = computeBackdropPollSchedule({
      mode: "30hz",
      displayMaxHz: 144,
      isMotionBoost: false,
      msSinceLastChange: 50,
      hasLiveBackdrop: true,
    });
    assert.deepEqual(active30, { targetHz: 30, intervalMs: 33, useRaf: false });

    const active60 = computeBackdropPollSchedule({
      mode: "60hz",
      displayMaxHz: 144,
      isMotionBoost: false,
      msSinceLastChange: 50,
      hasLiveBackdrop: true,
    });
    assert.deepEqual(active60, { targetHz: 60, intervalMs: 17, useRaf: false });

    const activeAuto = computeBackdropPollSchedule({
      mode: "auto",
      displayMaxHz: 165,
      isMotionBoost: false,
      msSinceLastChange: 50,
      hasLiveBackdrop: true,
    });
    assert.deepEqual(activeAuto, { targetHz: 165, intervalMs: 6, useRaf: true });

    // Static background (>= BACKDROP_IDLE_HOLD_MS without change or motion boost) drops to 10Hz
    for (const mode of ["30hz", "60hz", "auto"] as const) {
      const idle = computeBackdropPollSchedule({
        mode,
        displayMaxHz: 240,
        isMotionBoost: false,
        msSinceLastChange: BACKDROP_IDLE_HOLD_MS + 10,
        hasLiveBackdrop: true,
      });
      assert.deepEqual(idle, {
        targetHz: BACKDROP_IDLE_HZ,
        intervalMs: BACKDROP_IDLE_INTERVAL_MS,
        useRaf: false,
      });
    }

    // Motion boost wakes back up to target rate even if background hasn't changed yet
    const motionAuto = computeBackdropPollSchedule({
      mode: "auto",
      displayMaxHz: 144,
      isMotionBoost: true,
      msSinceLastChange: 5000,
      hasLiveBackdrop: true,
    });
    assert.deepEqual(motionAuto, { targetHz: 144, intervalMs: 7, useRaf: true });
  });
});

describe("resolvePopoverGlassVisuals", () => {
  it("synchronizes liquid-glass popover ink mode and eliminates idle spotlight glare", () => {
    const darkGlass = resolvePopoverGlassVisuals({
      theme: "liquid-glass",
      inkMode: "light",
      reducedTransparency: false,
      highContrast: false,
    });
    assert.equal(darkGlass.effectiveInkMode, "light");
    assert.equal(darkGlass.spotlightIdleOpacity, 0);
    assert.ok(!darkGlass.background.includes("var(--lg-bg)"));
    assert.ok(darkGlass.background.includes("0.88") || darkGlass.background.includes("0.92"));

    const lightGlass = resolvePopoverGlassVisuals({
      theme: "liquid-glass",
      inkMode: "dark",
      reducedTransparency: false,
      highContrast: false,
    });
    assert.equal(lightGlass.effectiveInkMode, "dark");
    assert.equal(lightGlass.spotlightIdleOpacity, 0);
    assert.ok(lightGlass.background.includes("232, 237, 246"));
    // Standard floating popover elevation stays tucked (8px Y / 18px blur / -6px spread)
    assert.ok(darkGlass.outerElevationShadow.includes("0 8px 18px -6px"));
    assert.ok(lightGlass.outerElevationShadow.includes("0 8px 18px -6px"));

    // Embedded popover (inside overflow-hidden capsule shell) uses extra-compact shadow footprint
    const embeddedDark = resolvePopoverGlassVisuals({
      theme: "liquid-glass",
      inkMode: "light",
      reducedTransparency: false,
      highContrast: false,
      embedded: true,
    });
    const embeddedLight = resolvePopoverGlassVisuals({
      theme: "liquid-glass",
      inkMode: "dark",
      reducedTransparency: false,
      highContrast: false,
      embedded: true,
    });
    assert.ok(embeddedDark.outerElevationShadow.includes("0 5px 12px -4px"));
    assert.ok(embeddedLight.outerElevationShadow.includes("0 5px 12px -4px"));
  });

  it("keeps dark-bodied spotify and dynamic popovers on light ink even if inkMode is dark", () => {
    const spotify = resolvePopoverGlassVisuals({
      theme: "spotify",
      inkMode: "dark",
      reducedTransparency: false,
      highContrast: false,
    });
    assert.equal(spotify.effectiveInkMode, "light");
    assert.equal(spotify.spotlightIdleOpacity, 0);

    const dynamic = resolvePopoverGlassVisuals({
      theme: "dynamic",
      inkMode: "dark",
      reducedTransparency: false,
      highContrast: false,
      dynamicRim: "rgba(120, 180, 255, 0.3)",
    });
    assert.equal(dynamic.effectiveInkMode, "light");
    assert.ok(dynamic.boxShadow.includes("rgba(120, 180, 255, 0.3)"));
  });

  it("omits sheen and spotlight under reduced transparency", () => {
    const reduced = resolvePopoverGlassVisuals({
      theme: "liquid-glass",
      inkMode: "dark",
      reducedTransparency: true,
      highContrast: false,
    });
    assert.equal(reduced.effectiveInkMode, "dark");
    assert.equal(reduced.sheenBackground, "none");
    assert.equal(reduced.spotlightBackground, "none");
    assert.equal(reduced.backdropFilter, undefined);
  });
});

describe("Marquee & Drop Shelf stable layout helpers", () => {
  it("computes marquee overflow with 2px hysteresis and zero padding feedback", () => {
    assert.equal(computeMarqueeOverflowPx(140, 120), 0);
    assert.equal(computeMarqueeOverflowPx(140, 142), 0);
    assert.equal(computeMarqueeOverflowPx(140, 175), 35);
    // Small 1-2px subpixel layout fluctuations preserve previous overflow instead of restarting marquee
    assert.equal(computeMarqueeOverflowPx(140, 176.4, 35), 35);
    assert.equal(computeMarqueeOverflowPx(140, 174, 35), 35);
    // Larger width expansion cleanly updates or disables marquee
    assert.equal(computeMarqueeOverflowPx(180, 175, 35), 0);
    // Guards invalid / non-finite numbers
    assert.equal(computeMarqueeOverflowPx(0, 100), 0);
    assert.equal(computeMarqueeOverflowPx(Number.NaN, 100), 0);
  });

  it("evaluates drop shelf overflow against fixed budget without compact-width self-trapping", () => {
    // 310px of chips exceeds compact capsule width (272px) but fits within 356px budget (no overflow!)
    const fitsIn356 = computeDropShelfOverflow(310, 412);
    assert.equal(fitsIn356.budgetWidth, DROP_SHELF_MAX_WIDTH_PX);
    assert.equal(fitsIn356.hasOverflow, false);

    // 420px exceeds 356px budget -> enables horizontal scroll at 356px
    const overflows = computeDropShelfOverflow(420, 412);
    assert.equal(overflows.budgetWidth, DROP_SHELF_MAX_WIDTH_PX);
    assert.equal(overflows.hasOverflow, true);

    // Removing an item back down to 310px exits overflow cleanly (never self-traps)
    assert.equal(computeDropShelfOverflow(310, 412).hasOverflow, false);

    // Narrow preview viewport clamps budget gracefully without collapsing below 240px
    const narrow = computeDropShelfOverflow(300, 320);
    assert.equal(narrow.budgetWidth, 268);
    assert.equal(narrow.hasOverflow, true);
  });
});

describe("Visible UI hit-region normalization and deduplication", () => {
  it("sanitizes, clamps to viewport, rounds outward, and sorts hit rects deterministically", () => {
    const normalized = normalizeCapsuleHitRects(
      [
        // Open SourceMenuPopover below compact pill
        { x: 106.4, y: 70.2, width: 224.3, height: 140.1 },
        // Compact pill above popover
        { x: 58.2, y: 14.1, width: 272.0, height: 48.0 },
        // Invalid / tiny / off-viewport rects should be dropped
        { x: 0, y: 0, width: 1, height: 10 },
        { x: Number.NaN, y: 10, width: 100, height: 40 },
        { x: 500, y: 10, width: 100, height: 40 },
      ],
      { width: 388, height: 444 },
    );

    assert.deepEqual(normalized, [
      { x: 58, y: 14, width: 273, height: 49 },
      { x: 106, y: 70, width: 225, height: 141 },
    ]);
  });

  it("compares normalized hit-rect lists within pixel tolerance", () => {
    const a = [{ x: 58, y: 14, width: 272, height: 48 }];
    const b = [{ x: 59, y: 14, width: 272, height: 48 }];
    const c = [{ x: 58, y: 14, width: 336, height: 208 }];

    assert.equal(areCapsuleHitRectsEqual(a, b, 1), true);
    assert.equal(areCapsuleHitRectsEqual(a, b, 0), false);
    assert.equal(areCapsuleHitRectsEqual(a, c, 1), false);
    assert.equal(areCapsuleHitRectsEqual([], [], 1), true);
    assert.equal(areCapsuleHitRectsEqual(a, [], 1), false);
  });
});

describe("GitHub Releases auto-updater (zero extra servers)", () => {
  it("compares semantic versions accurately", () => {
    assert.ok(compareSemver("1.0.1", "1.0.0") > 0);
    assert.ok(compareSemver("v1.2.0", "1.1.9") > 0);
    assert.equal(compareSemver("v1.0.1", "1.0.1"), 0);
    assert.ok(compareSemver("1.0.0", "1.0.1") < 0);
  });

  it("parses GitHub release payload, prefers NSIS installer, and enforces allowlist", () => {
    const res = parseGitHubReleasePayload("1.0.0", {
      tag_name: "v1.0.1",
      html_url: "https://github.com/nosaechou-bot/Capsule-P/releases/tag/v1.0.1",
      assets: [
        {
          name: "capsule-p.exe",
          browser_download_url:
            "https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.1/capsule-p.exe",
        },
        {
          name: "Capsule_P_1.0.1_x64-setup.exe",
          browser_download_url:
            "https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.1/Capsule_P_1.0.1_x64-setup.exe",
        },
      ],
    });
    assert.equal(res.hasUpdate, true);
    assert.equal(res.latestVersion, "1.0.1");
    assert.equal(res.assetName, "Capsule_P_1.0.1_x64-setup.exe");

    // Rejects non-GitHub / foreign download URLs
    const evil = parseGitHubReleasePayload("1.0.0", {
      tag_name: "v9.9.9",
      html_url: "https://evil.example.com/release",
      assets: [
        {
          name: "Capsule_P_9.9.9_x64-setup.exe",
          browser_download_url: "https://evil.example.com/setup.exe",
        },
      ],
    });
    assert.equal(evil.downloadUrl, null);
    assert.equal(evil.releaseUrl, "https://github.com/nosaechou-bot/Capsule-P/releases");
  });

  it("queries only the official GitHub Releases API", async () => {
    let calledUrl = "";
    const mockFetch = (async (input: string | URL | Request) => {
      calledUrl = String(input);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: "v1.0.1",
          html_url: "https://github.com/nosaechou-bot/Capsule-P/releases/tag/v1.0.1",
          assets: [],
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const out = await checkForGitHubUpdate("1.0.1", mockFetch);
    assert.equal(calledUrl, GITHUB_RELEASES_API);
    assert.equal(out.hasUpdate, false);
  });
  it("handles SemVer prerelease precedence and extracts SHA-256 digests", () => {
    assert.ok(compareSemver("1.0.1", "1.0.1-rc.1") > 0);
    assert.ok(compareSemver("1.0.1-rc.1", "1.0.1") < 0);
    assert.ok(compareSemver("1.0.1-rc.2", "1.0.1-rc.1") > 0);
    assert.equal(compareSemver("1.0.1-beta.1", "1.0.1-beta.1"), 0);

    const validHash = "a".repeat(64);
    assert.equal(
      extractSha256FromRelease("setup.exe", `sha256:${validHash.toUpperCase()}`, ""),
      validHash,
    );
    assert.equal(
      extractSha256FromRelease(
        "Capsule_P_1.0.2_x64-setup.exe",
        undefined,
        `Checksums:\n${validHash}  Capsule_P_1.0.2_x64-setup.exe\n`,
      ),
      validHash,
    );
    assert.equal(
      extractSha256FromRelease("setup.exe", "sha256:not-a-valid-hex", ""),
      null,
    );

    const parsed = parseGitHubReleasePayload("1.0.0", {
      tag_name: "v1.0.2",
      html_url: "https://github.com/nosaechou-bot/Capsule-P/releases/tag/v1.0.2",
      assets: [
        {
          name: "Capsule_P_1.0.2_x64-setup.exe",
          browser_download_url:
            "https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.2/Capsule_P_1.0.2_x64-setup.exe",
          digest: `sha256:${validHash}`,
        },
      ],
    });
    assert.equal(parsed.sha256, validHash);
  });
});

describe("Browser audio timeline extrapolation & live stream detection", () => {
  it("extrapolates static browser snapshots smoothly across 1x, 1.5x, and 2x playback rates", () => {
    const baseAnchor = {
      positionSecs: 30,
      durationSecs: 240,
      isPlaying: true,
      playbackRate: 1.0,
      canSeek: true,
      anchorNowMs: 10_000,
    };
    assert.equal(computeExtrapolatedMediaPosition(baseAnchor, 14_000), 34);

    // 1.5x YouTube/podcast speed
    assert.equal(
      computeExtrapolatedMediaPosition({ ...baseAnchor, playbackRate: 1.5 }, 14_000),
      36,
    );

    // 2.0x speed clamps cleanly at durationSecs
    assert.equal(
      computeExtrapolatedMediaPosition(
        { ...baseAnchor, positionSecs: 235, playbackRate: 2.0 },
        15_000,
      ),
      240,
    );

    // Paused freezes at anchor position
    assert.equal(
      computeExtrapolatedMediaPosition({ ...baseAnchor, isPlaying: false }, 25_000),
      30,
    );

    // Invalid playbackRate falls back safely to 1.0x
    assert.equal(
      computeExtrapolatedMediaPosition({ ...baseAnchor, playbackRate: 0 }, 13_000),
      33,
    );
  });

  it("handles live / indeterminate streams without clamping at 0:00", () => {
    const liveAnchor = {
      positionSecs: 120,
      durationSecs: 0,
      isPlaying: true,
      playbackRate: 1.0,
      canSeek: false,
      anchorNowMs: 5_000,
    };
    assert.equal(
      isLiveOrIndeterminateStream({ durationSecs: 0, isPlaying: true }),
      true,
    );
    assert.equal(
      isLiveOrIndeterminateStream({ durationSecs: 240, isPlaying: true }),
      false,
    );
    assert.equal(
      isLiveOrIndeterminateStream({ durationSecs: 0, isPlaying: false }),
      false,
    );
    assert.equal(computeExtrapolatedMediaPosition(liveAnchor, 15_000), 130);
  });
});

describe("Compact binary FFT spectrum decoding", () => {
  it("decodes 18-byte bars-only frames and 66-byte full waveform frames", () => {
    // 18-byte bars-only frame (flags=0, bass=128, 16 bars)
    const compact = new Uint8Array(18);
    compact[0] = 0;
    compact[1] = 255;
    compact[2] = 0;
    compact[3] = 255;
    const compactB64 = Buffer.from(compact).toString("base64");
    const decodedCompact = decodeCompactSpectrumFrame(compactB64);
    assert.ok(decodedCompact);
    assert.equal(decodedCompact.bassEnergy, 1);
    assert.equal(decodedCompact.bars.length, 16);
    assert.equal(decodedCompact.bars[0], 0);
    assert.equal(decodedCompact.bars[1], 1);
    assert.equal(decodedCompact.wave.length, 48);
    assert.equal(decodedCompact.wave[0], 0);

    // 66-byte full waveform frame (flags=1, bass=0, 16 bars, 48 signed waveform samples)
    const full = new Uint8Array(66);
    full[0] = 1;
    full[1] = 0;
    full[18] = 255; // +1.0
    full[19] = 0; // -1.0
    const fullB64 = Buffer.from(full).toString("base64");
    const decodedFull = decodeCompactSpectrumFrame(fullB64);
    assert.ok(decodedFull);
    assert.ok(Math.abs(decodedFull.wave[0] - 1) < 0.01);
    assert.ok(Math.abs(decodedFull.wave[1] + 1) < 0.01);

    // Malformed / truncated input returns null safely
    assert.equal(decodeCompactSpectrumFrame("abc"), null);
    assert.equal(decodeCompactSpectrumFrame(""), null);
  });
});

describe("Weekly listening recap & standalone fun modules", () => {
  it("accumulates real weekly listening recap stats without seed data", () => {
    assert.equal("createPreviewSeedWeek" in listeningRecap, false);

    // Empty store without storage returns strictly empty summary (no unseen dot ping)
    const emptyMon = new Date(2026, 3, 20, 10, 0, 0); // Monday 2026-04-20
    const initialStore = loadListeningWeekStore(emptyMon);
    const emptySummary = buildWeeklyRecapSummary(initialStore);
    assert.equal(emptySummary.isEmpty, true);
    assert.equal(emptySummary.totalSecs, 0);
    assert.equal(emptySummary.totalPlays, 0);
    assert.equal(emptySummary.topTracks.length, 0);
    assert.equal(emptySummary.topArtists.length, 0);
    assert.equal(emptySummary.peakDayIdx, -1);
    assert.equal(emptySummary.peakTimeSlotIdx, -1);
    assert.equal(emptySummary.hasUnseenDot, false);

    // Real duration formatting
    assert.equal(formatListeningDuration(0), "0m");
    assert.equal(formatListeningDuration(25), "<1m");
    assert.equal(formatListeningDuration(720), "12m");
    assert.equal(formatListeningDuration(3590), "1h");
    assert.equal(formatListeningDuration(5400), "1.5h");

    // Accumulate across hours, artists, and focus mode; clamp oversized deltas to 60s
    const monMorning = new Date(2026, 3, 20, 9, 0, 0); // slot 1 (06-11)
    const tueNight = new Date(2026, 3, 21, 21, 0, 0); // slot 3 (18-23)
    let week = createEmptyListeningWeek(monMorning);
    week = recordListeningTick(week, {
      title: "Track A",
      artist: "Artist 1",
      deltaSecs: 180, // clamped to 60
      isNewTrack: true,
      isFocusActive: true,
      now: monMorning,
    });
    assert.equal(week.dailySecs[0], 60);
    assert.equal(week.focusSecs, 60);
    assert.equal(week.hourlySecs[9], 60);

    week = recordListeningTick(week, {
      title: "Track B",
      artist: "Artist 2",
      deltaSecs: 50,
      isNewTrack: true,
      now: tueNight,
    });
    week = recordListeningTick(week, {
      title: "Track B",
      artist: "Artist 2",
      deltaSecs: 40,
      isNewTrack: true,
      now: tueNight,
    });
    week = recordListeningTick(week, {
      title: "Track C",
      artist: "Artist 1",
      deltaSecs: 60,
      isNewTrack: true,
      now: tueNight,
    });

    const summary = buildWeeklyRecapSummary(week);
    assert.equal(summary.isEmpty, false);
    assert.equal(summary.hasUnseenDot, true);
    assert.equal(summary.totalSecs, 210);
    assert.equal(summary.focusSecs, 60);
    assert.equal(summary.peakDayIdx, 1); // Tuesday (150s > Monday 60s)
    assert.deepEqual(summary.timeSlotSecs, [0, 60, 0, 150]);
    assert.equal(summary.peakTimeSlotIdx, 3); // 18-23
    assert.equal(summary.topTracks[0].title, "Track B");
    assert.equal(summary.topTracks[0].plays, 2);
    assert.equal(summary.totalPlays, 4);
    // Artist 1: Track A (60s, 1) + Track C (60s, 1) = 120s, 2 plays -> leads Artist 2 (90s, 2)
    assert.equal(summary.topArtists[0].artist, "Artist 1");
    assert.equal(summary.topArtists[0].listenSecs, 120);
    assert.equal(summary.topArtists[0].plays, 2);

    const seen = markWeeklyRecapSeen(week);
    assert.equal(buildWeeklyRecapSummary(seen).hasUnseenDot, false);

    // Week rollover resets store and counts first tick as playCount = 1 even if isNewTrack is false
    const nextMon = new Date(2026, 3, 27, 8, 0, 0);
    const rolled = ensureCurrentListeningWeek(seen, nextMon);
    assert.equal(buildWeeklyRecapSummary(rolled).isEmpty, true);
    const afterRollTick = recordListeningTick(seen, {
      title: "Track B",
      artist: "Artist 2",
      deltaSecs: 10,
      isNewTrack: false,
      now: nextMon,
    });
    assert.equal(afterRollTick.weekStartIso, "2026-04-27");
    assert.equal(buildWeeklyRecapSummary(afterRollTick).totalPlays, 1);
    assert.equal(buildWeeklyRecapSummary(afterRollTick).totalSecs, 10);
  });

  it("clears legacy seeded v1 storage and sanitizes malformed v2 listening payloads", () => {
    const storeMap = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
      },
    };
    try {
      const now = new Date(2026, 3, 22, 12, 0, 0); // Wed 2026-04-22 (week 2026-04-20)
      storeMap.set(LEGACY_LISTENING_RECAP_STORAGE_KEY, JSON.stringify({ fake: true }));
      const loaded = loadListeningWeekStore(now);
      assert.equal(storeMap.has(LEGACY_LISTENING_RECAP_STORAGE_KEY), false);
      assert.equal(buildWeeklyRecapSummary(loaded).isEmpty, true);

      // Malformed v2 track entries & negative numbers are sanitized
      storeMap.set(
        LISTENING_RECAP_STORAGE_KEY,
        JSON.stringify({
          weekStartIso: "2026-04-20",
          dailySecs: [30, -5, Number.NaN, 0, 0, 0, 0],
          hourlySecs: null,
          focusSecs: -12,
          tracks: {
            bad: "oops",
            empty: { title: "  ", playCount: 5, listenSecs: 10 },
            ok: { key: "Real::Artist", title: "Real", artist: "Artist", playCount: 2, listenSecs: 30 },
          },
          lastSeenWeekIso: null,
        }),
      );
      const sanitized = loadListeningWeekStore(now);
      assert.equal(sanitized.dailySecs[0], 30);
      assert.equal(sanitized.dailySecs[1], 0);
      assert.equal(sanitized.hourlySecs.length, 24);
      assert.equal(sanitized.focusSecs, 0);
      assert.equal(Object.keys(sanitized.tracks).length, 1);
      assert.equal(sanitized.tracks["Real::Artist"].playCount, 2);

      // Stale previous-week v2 store resets cleanly
      storeMap.set(
        LISTENING_RECAP_STORAGE_KEY,
        JSON.stringify({ ...sanitized, weekStartIso: "2026-04-13" }),
      );
      assert.equal(buildWeeklyRecapSummary(loadListeningWeekStore(now)).isEmpty, true);

      // Clear helper wipes storage completely
      storeMap.set(LISTENING_RECAP_STORAGE_KEY, JSON.stringify(sanitized));
      const cleared = clearListeningWeekStore(now);
      assert.equal(storeMap.has(LISTENING_RECAP_STORAGE_KEY), false);
      assert.equal(buildWeeklyRecapSummary(cleared).isEmpty, true);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it("expands capsule window size cleanly only when optional fun attachments are active", () => {
    const base = computeCapsuleWindowSize({
      effectiveMode: "compact",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
    });
    const withRecapCompact = computeCapsuleWindowSize({
      effectiveMode: "compact",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      weeklyRecapOpen: true,
    });
    const withRecapExpandedMusic = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      weeklyRecapOpen: true,
    });
    const withRecapExpandedMixer = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "mixer",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      weeklyRecapOpen: true,
    });
    const withAll = computeCapsuleWindowSize({
      effectiveMode: "compact",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      hasDropShelf: true,
      hasMiniRpg: true,
      hasCompactHardwareRings: true,
      weeklyRecapOpen: true,
    });
    assert.deepEqual(base, { width: 388, height: 96 });
    assert.ok(withRecapCompact.width >= 412);
    assert.ok(withRecapCompact.height >= 448);
    assert.ok(withRecapExpandedMusic.height >= 608);
    assert.ok(withRecapExpandedMixer.height >= 796);
    assert.ok(withAll.width >= 412);
    assert.ok(withAll.height >= 448);
  });
});

describe("hardwareMetrics & expanded hardware monitor layout", () => {
  it("keeps EMPTY_SYSTEM_METRICS honest with no fake data", () => {
    assert.equal(EMPTY_SYSTEM_METRICS.hasData, false);
    assert.equal(EMPTY_SYSTEM_METRICS.gpuAvailable, false);
    assert.equal(EMPTY_SYSTEM_METRICS.isSimulated, false);
    assert.equal(EMPTY_SYSTEM_METRICS.cpuTempC, null);
    assert.equal(EMPTY_SYSTEM_METRICS.gpuTempC, null);
  });

  it("sanitizes invalid numbers, clamps bounds, and caps RAM used <= total", () => {
    const cleaned = sanitizeSystemMetrics({
      cpuPct: 145.4,
      gpuPct: Number.NaN,
      ramPct: -12,
      ramUsedGb: 40.34,
      ramTotalGb: 32.04,
      cpuTempC: 180,
      gpuTempC: 58.6,
      gpuAvailable: true,
    });
    assert.equal(cleaned.cpuPct, 100);
    assert.equal(cleaned.gpuPct, 0);
    assert.equal(cleaned.ramPct, 0);
    assert.equal(cleaned.ramTotalGb, 32);
    assert.equal(cleaned.ramUsedGb, 32);
    assert.equal(cleaned.cpuTempC, null);
    assert.equal(cleaned.gpuTempC, 59);
    assert.equal(cleaned.gpuAvailable, true);
    assert.equal(cleaned.hasData, true);
    assert.equal(isSameSystemMetrics(cleaned, { ...cleaned }), true);
    assert.equal(isSameSystemMetrics(cleaned, { ...cleaned, cpuPct: 99 }), false);
  });

  it("resolves contrast-safe stroke colors for dark and light ink modes", () => {
    assert.equal(resolveMetricStrokeColor("cpu", 24, "dark", true), "#0284c7");
    assert.equal(resolveMetricStrokeColor("cpu", 24, "light", true), "#38bdf8");
    assert.equal(resolveMetricStrokeColor("gpu", 70, "dark", true), "#d97706");
    assert.equal(resolveMetricStrokeColor("gpu", 70, "light", true), "#fbbf24");
    assert.equal(resolveMetricStrokeColor("ram", 90, "dark", true), "#e11d48");
    assert.equal(resolveMetricStrokeColor("ram", 90, "light", true), "#fb7185");
    assert.notEqual(
      resolveMetricStrokeColor("gpu", 50, "light", false),
      resolveMetricStrokeColor("gpu", 50, "light", true),
    );
  });

  it("formats subLabels without duplicate percentages and shows N/A for unavailable GPU", () => {
    assert.equal(formatExpandedSubLabel("cpu", EMPTY_SYSTEM_METRICS), "CPU");
    assert.equal(formatExpandedSubLabel("gpu", EMPTY_SYSTEM_METRICS), "GPU");
    assert.equal(formatExpandedSubLabel("ram", EMPTY_SYSTEM_METRICS), "RAM");
    assert.equal(formatMetricTooltip("cpu", EMPTY_SYSTEM_METRICS), "CPU --");

    const realNoTemp = sanitizeSystemMetrics({
      cpuPct: 31,
      gpuPct: 0,
      ramPct: 50,
      ramUsedGb: 16.0,
      ramTotalGb: 32.0,
      cpuTempC: null,
      gpuTempC: null,
      gpuAvailable: false,
    });
    assert.equal(formatExpandedSubLabel("cpu", realNoTemp), "CPU");
    assert.equal(formatExpandedSubLabel("gpu", realNoTemp), "N/A");
    assert.equal(formatExpandedSubLabel("ram", realNoTemp), "16/32G");
    assert.equal(formatMetricTooltip("cpu", realNoTemp), "CPU 31%");
    assert.equal(formatMetricTooltip("gpu", realNoTemp), "GPU N/A");
    assert.equal(
      formatMetricTooltip("ram", realNoTemp),
      "RAM 50% (16.0 / 32.0 GB)",
    );

    const realWithTemp = sanitizeSystemMetrics({
      cpuPct: 44,
      gpuPct: 62,
      ramPct: 50,
      ramUsedGb: 16.0,
      ramTotalGb: 32.0,
      cpuTempC: 61,
      gpuTempC: 57,
      gpuAvailable: true,
    });
    assert.equal(formatExpandedSubLabel("cpu", realWithTemp), "61°C");
    assert.equal(formatExpandedSubLabel("gpu", realWithTemp), "57°C");
    assert.equal(formatMetricTooltip("cpu", realWithTemp), "CPU 44% · 61°C");
    assert.equal(formatMetricTooltip("gpu", realWithTemp), "GPU 62% · 57°C");
  });

  it("accounts for ExpandedCgrStrip height in expanded music window and height estimates", () => {
    const musicNoHw = computeExpandedCapsuleHeight({
      expandedTab: "music",
      sessionCount: 0,
      hasSleepStatus: false,
      hudWidget: "clock",
      hasHardwareMonitor: false,
    });
    const musicWithHw = computeExpandedCapsuleHeight({
      expandedTab: "music",
      sessionCount: 0,
      hasSleepStatus: false,
      hudWidget: "clock",
      hasHardwareMonitor: true,
    });
    assert.equal(musicNoHw, 208);
    assert.equal(musicWithHw, 284);

    const expandedAlways = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      hasCompactHardwareRings: true,
    });
    const expandedToast = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: true,
      visibilityMode: "always-visible",
      hasCompactHardwareRings: true,
    });
    const expandedPopover = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "music",
      sourceMenuOpen: true,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      hasCompactHardwareRings: true,
    });
    const bottomEdgePopover = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "music",
      sourceMenuOpen: true,
      hasVolumeToast: false,
      visibilityMode: "edge-autohide",
      dockPosition: "bottom-right",
      hasCompactHardwareRings: true,
    });
    const expandedCombined = computeCapsuleWindowSize({
      effectiveMode: "expanded",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: false,
      visibilityMode: "always-visible",
      hasCompactHardwareRings: true,
      hasDropShelf: true,
      hasMiniRpg: true,
    });

    assert.ok(expandedAlways.height >= 336);
    assert.ok(expandedToast.height >= 366);
    assert.ok(expandedPopover.height >= 540);
    assert.ok(bottomEdgePopover.height >= 540);
    assert.ok(expandedCombined.height >= 336 + 54 + 204);
    assert.ok(expandedCombined.width >= 412);
  });

  it("supports decoupled dropShelf classification, dedupe, bounds, and dock cross-alignment", () => {
    // Empty/corrupt storage always yields empty array (no fake samples or clipboard hijack)
    assert.deepEqual(parseStoredShelfItems(null), []);
    assert.deepEqual(parseStoredShelfItems("{bad json"), []);
    assert.deepEqual(parseStoredShelfItems(JSON.stringify([{ id: "x" }])), []);

    // Path & URL validation
    assert.equal(isWindowsAbsolutePath("C:\\Users\\Demo\\report.pdf"), true);
    assert.equal(isWindowsAbsolutePath("D:/Media/cover.png"), true);
    assert.equal(isWindowsAbsolutePath("\\\\nas\\share\\doc.txt"), true);
    assert.equal(isWindowsAbsolutePath("relative/path.txt"), false);
    assert.equal(isHttpUrl("https://github.com/nosaechou-bot/Capsule-P"), true);
    assert.equal(isHttpUrl("javascript:alert(1)"), false);

    // Kind inference & label summarization
    assert.equal(inferShelfItemKind("C:\\pics\\wall.webp", { isFile: true }), "image");
    assert.equal(inferShelfItemKind("C:\\src\\main.rs", { isFile: true }), "code");
    assert.equal(inferShelfItemKind("C:\\docs\\notes.pdf", { isFile: true }), "file");
    assert.equal(inferShelfItemKind("https://example.com/a/b"), "link");
    assert.equal(inferShelfItemKind("hello world"), "text");
    assert.equal(summarizeShelfLabel("C:\\Users\\User\\Desktop\\report.pdf", "file"), "report.pdf");
    assert.equal(summarizeShelfLabel("https://www.github.com/abc", "link"), "github.com/abc");

    // Dedupe-to-front, max bound, remove, and openability
    const f1 = createShelfItemFromPath("C:\\a\\one.txt", 1);
    const f2 = createShelfItemFromPath("C:\\a\\two.png", 2);
    const u1 = createShelfItemFromTextOrUrl("https://example.com", 3);
    const t1 = createShelfItemFromTextOrUrl("just a note", 4);
    assert.ok(f1 && f2 && u1 && t1);
    assert.equal(canOpenShelfItem(f1), true);
    assert.equal(canOpenShelfItem(u1), true);
    assert.equal(canOpenShelfItem(t1), false);

    let shelf = addShelfItems([], [f1, f2, u1, t1]);
    assert.equal(shelf.length, 4);
    shelf = addShelfItems(shelf, [f1]);
    assert.equal(shelf[0].value, f1.value);
    assert.equal(shelf.length, 4);

    const extra = [
      createShelfItemFromTextOrUrl("note 2", 5),
      createShelfItemFromTextOrUrl("note 3", 6),
    ].filter((x): x is NonNullable<typeof x> => Boolean(x));
    shelf = addShelfItems(shelf, extra, MAX_SHELF_ITEMS);
    assert.equal(shelf.length, MAX_SHELF_ITEMS);
    assert.equal(removeShelfItem(shelf, f1.id).some((x) => x.id === f1.id), false);

    // Dock stack cross alignment matches screen edge
    assert.equal(dockStackCrossAlign("top-left"), "items-start");
    assert.equal(dockStackCrossAlign("bottom-left"), "items-start");
    assert.equal(dockStackCrossAlign("top-center"), "items-center");
    assert.equal(dockStackCrossAlign("top-right"), "items-end");
    assert.equal(dockStackCrossAlign("bottom-right"), "items-end");

    // Window size provides full 412px width and enough height for compact + dropShelf + toast
    const compactShelfToast = computeCapsuleWindowSize({
      effectiveMode: "compact",
      expandedTab: "music",
      sourceMenuOpen: false,
      hasVolumeToast: true,
      visibilityMode: "always-visible",
      hasDropShelf: true,
    });
    assert.equal(compactShelfToast.width, 412);
    assert.ok(compactShelfToast.height >= 176);

    // Dragging a link with both OLE URL and anchor/title text creates ONLY 1 item
    const singleLinkDrop = extractShelfItemsFromNativePayload(
      {
        paths: [],
        url: "https://example.com/watch?v=123",
        text: "Example Video Title",
      },
      100,
    );
    assert.equal(singleLinkDrop.length, 1);
    assert.equal(singleLinkDrop[0].kind, "link");
    assert.equal(singleLinkDrop[0].value, "https://example.com/watch?v=123");

    // Trailing slash URL dedupes cleanly
    const dupUrlDrop = extractShelfItemsFromNativePayload(
      { paths: [], url: "https://example.com/", text: "https://example.com" },
      200,
    );
    const deduped = addShelfItems(
      [createShelfItemFromTextOrUrl("https://example.com", 10)!],
      dupUrlDrop,
    );
    assert.equal(deduped.length, 1);

    // Plain text drop without url falls back to text
    const plainTextDrop = extractShelfItemsFromNativePayload(
      { paths: [], url: null, text: "hello snippet" },
      300,
    );
    assert.equal(plainTextDrop.length, 1);
    assert.equal(plainTextDrop[0].kind, "text");
  });
});

describe("Zero-allocation EQ scales & compact spectrum wave sharing", () => {
  it("computeEqBarScalesInto matches computeEqBarScales exactly and handles silent/empty bars", () => {
    const sampleBars = [
      0.9, 0.72, 0.55, 0.4, 0.85, 0.3, 0.2, 0.15,
      0.6, 0.45, 0.35, 0.25, 0.18, 0.12, 0.08, 0.04,
    ];
    const pooled = new Float32Array(4);
    const out = new Float32Array(4);
    const ret = computeEqBarScalesInto(sampleBars, 4, pooled, out);
    assert.equal(ret, out);

    const expected = computeEqBarScales(sampleBars, 4);
    assert.equal(expected.length, 4);
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(out[i] - expected[i]) < 1e-6);
    }

    // Silent input falls back to 0.08 baseline
    computeEqBarScalesInto(new Array<number>(16).fill(0), 4, pooled, out);
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(out[i] - 0.08) < 1e-6);
    }

    // Empty input falls back to 0.08 baseline
    computeEqBarScalesInto([], 4, pooled, out);
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(out[i] - 0.08) < 1e-6);
    }
  });

  it("decodeCompactSpectrumFrame shares a zero wave array on bars-only frames and decodes wave when flag bit 0 is set", () => {
    const barsOnlyBytes = new Uint8Array(18);
    barsOnlyBytes[0] = 0; // flags: no wave
    barsOnlyBytes[1] = 128; // bass
    for (let i = 0; i < 16; i++) barsOnlyBytes[2 + i] = i * 16;
    const b64BarsOnly = Buffer.from(barsOnlyBytes).toString("base64");

    const f1 = decodeCompactSpectrumFrame(b64BarsOnly);
    const f2 = decodeCompactSpectrumFrame(b64BarsOnly);
    assert.ok(f1 && f2);
    assert.equal(f1.wave.length, 48);
    assert.equal(f1.wave, f2.wave);
    assert.ok(f1.wave.every((v) => v === 0));

    // With waveform flag bit 0 set
    const fullBytes = new Uint8Array(66);
    fullBytes[0] = 1;
    fullBytes[1] = 255;
    fullBytes[18] = 255; // +1.0
    fullBytes[19] = 0; // -1.0
    const fWave = decodeCompactSpectrumFrame(Buffer.from(fullBytes).toString("base64"));
    assert.ok(fWave);
    assert.notEqual(fWave.wave, f1.wave);
    assert.ok(Math.abs(fWave.wave[0] - 1) < 0.02);
    assert.ok(Math.abs(fWave.wave[1] + 1) < 0.02);
  });

  it("decodeCompactSpectrumFrameInto reuses target buffers in-place and matches decodeCompactSpectrumFrame", () => {
    const out = {
      bars: new Array<number>(16).fill(0),
      bassEnergy: 0,
      wave: new Array<number>(48).fill(0),
    };
    const origBarsRef = out.bars;
    const waveScratch = new Array<number>(48).fill(0);

    // Invalid / too-short payloads return false cleanly without mutating out
    assert.equal(decodeCompactSpectrumFrameInto("", out, waveScratch), false);
    assert.equal(decodeCompactSpectrumFrameInto("AAAA", out, waveScratch), false);

    // Bars-only payload matches decodeCompactSpectrumFrame and reuses bars array
    const barsOnlyBytes = new Uint8Array(18);
    barsOnlyBytes[0] = 0;
    barsOnlyBytes[1] = 204; // 0.8
    for (let i = 0; i < 16; i++) barsOnlyBytes[2 + i] = i * 17;
    const b64Bars = Buffer.from(barsOnlyBytes).toString("base64");

    assert.equal(decodeCompactSpectrumFrameInto(b64Bars, out, waveScratch), true);
    assert.equal(out.bars, origBarsRef);
    const expectedBars = decodeCompactSpectrumFrame(b64Bars)!;
    assert.deepEqual(out.bars, expectedBars.bars);
    assert.equal(out.bassEnergy, expectedBars.bassEnergy);
    assert.equal(out.wave, expectedBars.wave);

    // Full 66-byte payload populates waveScratch in place
    const fullBytes = new Uint8Array(66);
    fullBytes[0] = 1;
    fullBytes[1] = 102;
    for (let i = 0; i < 16; i++) fullBytes[2 + i] = 255 - i * 10;
    for (let i = 0; i < 48; i++) fullBytes[18 + i] = (i * 5) % 256;
    const b64Full = Buffer.from(fullBytes).toString("base64");

    assert.equal(decodeCompactSpectrumFrameInto(b64Full, out, waveScratch), true);
    assert.equal(out.bars, origBarsRef);
    assert.equal(out.wave, waveScratch);
    const expectedFull = decodeCompactSpectrumFrame(b64Full)!;
    assert.deepEqual(out.bars, expectedFull.bars);
    assert.equal(out.bassEnergy, expectedFull.bassEnergy);
    assert.deepEqual(out.wave, expectedFull.wave);
  });
});
