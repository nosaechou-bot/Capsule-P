import { describe, it } from "node:test";
import {
  DEFAULT_DYNAMIC_PALETTE,
  lerpDynamicPalette,
  parseCssRgb,
} from "../src/utils/colorExtract.ts";
import { createVolumeIpcScheduler } from "../src/utils/volumeThrottle.ts";
import assert from "node:assert/strict";
import {
  CAPSULE_EXPANDED_MAX_HEIGHT,
  CAPSULE_EXPANDED_MIN_HEIGHT,
  POMODORO_BREAK_SECS,
  POMODORO_WORK_SECS,
  computeCapsuleWindowSize,
  computeContinuousSliderGeometry,
  computeExpandedCapsuleHeight,
  createInitialPomodoro,
  createSleepTimerStateForPreset,
  dockFlexAlign,
  findMatchingAudioSession,
  formatSleepTimerStatus,
  formatTime,
  getNextEqPreset,
  mergeEqPresets,
  reconcileSleepTimerStatus,
  resetPomodoro,
  stepOpticalLumaState,
  tickPomodoro,
  togglePomodoro,
} from "../src/utils/capsuleLogic.ts";
import { BUILTIN_EQ_PRESETS } from "../src/types/ipc.ts";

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
      { width: 388, height: 480 },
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
        effectiveMode: "expanded",
        expandedTab: "mixer",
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

    assert.equal(mixer0, 212);
    assert.equal(mixer1, 246);
    assert.equal(mixer2, 274);
    assert.equal(mixer3, 302);
    assert.equal(mixer5, 358);
    assert.equal(mixer6, 362);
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
