import test from "node:test";
import assert from "node:assert/strict";
import {
  AdaptiveQualityController,
  CONTACT_PRESS_HZ,
  CONTACT_RELEASE_HZ,
  computeButtonPressScale,
  computeLeadingVelocityOffset,
  computeVelocityStretch,
  evalContactSpring,
  evalCriticalMenuEnvelope,
  getOpticalTrackingPx,
  resolveMaterialTierSpec,
  rubberBand,
  stepAnalyticalSpring,
  type SpringState,
} from "../src/utils/appleSpring.ts";

test("stepAnalyticalSpring produces identical trajectory across 60Hz and 120Hz (< 1e-5 error)", () => {
  const configs = [
    { response: 0.3, damping: 0.75 }, // underdamped (Switch)
    { response: 0.2, damping: 1.0 },  // critically damped (Slider)
    { response: 0.35, damping: 1.3 }, // overdamped
  ];

  for (const cfg of configs) {
    let s60: SpringState = { x: 0, v: 0 };
    let s120: SpringState = { x: 0, v: 0 };

    // Simulate 0.5 seconds
    for (let i = 0; i < 30; i++) {
      s60 = stepAnalyticalSpring(s60, 100, 1 / 60, cfg);
      s120 = stepAnalyticalSpring(s120, 100, 1 / 120, cfg);
      s120 = stepAnalyticalSpring(s120, 100, 1 / 120, cfg);

      assert.ok(
        Math.abs(s60.x - s120.x) < 1e-5,
        `damping=${cfg.damping} step=${i}: |x60-x120|=${Math.abs(s60.x - s120.x)}`,
      );
      assert.ok(
        Math.abs(s60.v - s120.v) < 1e-4,
        `damping=${cfg.damping} step=${i}: |v60-v120|=${Math.abs(s60.v - s120.v)}`,
      );
    }
  }
});

test("stepAnalyticalSpring preserves velocity on mid-flight retarget and settles cleanly to (target, 0)", () => {
  const cfg = { response: 0.27, damping: 0.625, tol: 1e-4 };
  let state = stepAnalyticalSpring({ x: 0, v: 0 }, 100, 0.05, cfg);
  assert.ok(state.v > 0, "should have positive velocity moving toward 100");
  assert.equal(state.settled, false);

  // Mid-flight reversal to 0 should preserve initial positive momentum (overshoots slightly before reversing)
  const afterReverse = stepAnalyticalSpring(state, 0, 0.005, cfg);
  assert.ok(afterReverse.x > state.x, "velocity must carry forward briefly on reversal");

  // Long run settles cleanly to exact target with zero velocity
  let final = afterReverse;
  for (let i = 0; i < 300; i++) {
    final = stepAnalyticalSpring(final, 0, 1 / 60, cfg);
    if (final.settled) break;
  }
  assert.equal(final.settled, true);
  assert.equal(final.x, 0);
  assert.equal(final.v, 0);
});

test("stepAnalyticalSpring clamps response to [0.04, 2.0] and handles dt <= 0", () => {
  const fast = stepAnalyticalSpring({ x: 0, v: 0 }, 10, 0.01, { response: 0.001, damping: 1 });
  const clampedFast = stepAnalyticalSpring({ x: 0, v: 0 }, 10, 0.01, { response: 0.04, damping: 1 });
  assert.equal(fast.x, clampedFast.x);

  const zeroDt = stepAnalyticalSpring({ x: 5, v: 10 }, 10, 0, { response: 0.3, damping: 0.8 });
  assert.equal(zeroDt.x, 5);
  assert.equal(zeroDt.v, 10);
  assert.equal(zeroDt.settled, false);
});

test("evalContactSpring 10Hz press and 2Hz release converge cleanly to 0", () => {
  assert.equal(evalContactSpring(0, CONTACT_PRESS_HZ), 1);
  assert.equal(evalContactSpring(-0.5, CONTACT_PRESS_HZ), 1);

  const midPress = evalContactSpring(0.03, CONTACT_PRESS_HZ);
  assert.ok(midPress > 0 && midPress < 1);

  // 10Hz decays below 0.001 within ~0.16s
  assert.equal(evalContactSpring(0.2, CONTACT_PRESS_HZ), 0);

  // 2Hz decays slower: still active at 0.2s, settled to 0 by 1.0s
  assert.ok(evalContactSpring(0.2, CONTACT_RELEASE_HZ) > 0.05);
  assert.equal(evalContactSpring(1.0, CONTACT_RELEASE_HZ), 0);
});

test("computeButtonPressScale clamps lift to [0.032, 0.108] and scales Y by 0.85 * lift", () => {
  const tiny = computeButtonPressScale(24);
  assert.equal(tiny.lift, 0.108);
  assert.ok(Math.abs(tiny.scaleX - 1.108) < 1e-12);
  assert.ok(Math.abs(tiny.scaleY - (1 + 0.85 * 0.108)) < 1e-12);

  const wide = computeButtonPressScale(800);
  assert.equal(wide.lift, 0.032);
  assert.ok(Math.abs(wide.scaleX - 1.032) < 1e-12);
  assert.ok(Math.abs(wide.scaleY - (1 + 0.85 * 0.032)) < 1e-12);

  const mid = computeButtonPressScale(200);
  assert.ok(Math.abs(mid.lift - 13.5 / 200) < 1e-12);
  assert.ok(mid.lift > 0.032 && mid.lift < 0.108);
});

test("computeVelocityStretch conserves area (scaleX * scaleY === zoom^2)", () => {
  const rest = computeVelocityStretch(0, 1.5);
  assert.equal(rest.stretch, 1);
  assert.equal(rest.scaleX, 1.5);
  assert.equal(rest.scaleY, 1.5);

  for (const v of [250, -900, 2200, 10000]) {
    const zoom = 1.25;
    const res = computeVelocityStretch(v, zoom);
    assert.ok(res.stretch > 1 && res.stretch <= 1.15);
    assert.ok(Math.abs(res.scaleX * res.scaleY - zoom * zoom) < 1e-12);
  }
});

test("rubberBand has unit slope near 0 and asymptotically approaches ±limit", () => {
  assert.equal(rubberBand(0, 55), 0);
  const nearZero = rubberBand(0.001, 55);
  assert.ok(Math.abs(nearZero / 0.001 - 1) < 1e-4);

  const posExtreme = rubberBand(1e6, 55);
  assert.ok(posExtreme > 54.99 && posExtreme < 55);

  const negExtreme = rubberBand(-1e6, 12);
  assert.ok(negExtreme < -11.99 && negExtreme > -12);
});

test("getOpticalTrackingPx matches §5.2 11-step table", () => {
  assert.equal(getOpticalTrackingPx(10), 0.06);
  assert.equal(getOpticalTrackingPx(11), 0.06);
  assert.equal(getOpticalTrackingPx(12), 0.0);
  assert.equal(getOpticalTrackingPx(13), -0.08);
  assert.equal(getOpticalTrackingPx(14), -0.08);
  assert.equal(getOpticalTrackingPx(15), -0.23);
  assert.equal(getOpticalTrackingPx(16), -0.31);
  assert.equal(getOpticalTrackingPx(17), -0.43);
  assert.equal(getOpticalTrackingPx(19), -0.43);
  assert.equal(getOpticalTrackingPx(20), -0.45);
  assert.equal(getOpticalTrackingPx(21), -0.45);
  assert.equal(getOpticalTrackingPx(22), -0.26);
  assert.equal(getOpticalTrackingPx(25), -0.26);
  assert.equal(getOpticalTrackingPx(28), 0.38);
  assert.equal(getOpticalTrackingPx(34), 0.4);
});

test("resolveMaterialTierSpec returns §2 spec values for all tiers", () => {
  const regular = resolveMaterialTierSpec("regular");
  assert.equal(regular.bezelWidth, 20);
  assert.equal(regular.frostRadius, 12.25);
  assert.equal(regular.clearAmount, 0);
  assert.equal(regular.isCompact, false);
  assert.equal(regular.veilLight, 0.2);
  assert.equal(regular.veilDark, 0.34);

  const small = resolveMaterialTierSpec("regular-small");
  assert.equal(small.isCompact, true);

  const clear = resolveMaterialTierSpec("clear");
  assert.equal(clear.frostRadius, 0.78);
  assert.equal(clear.clearAmount, 1.0);
  assert.equal(clear.veilLight, 0.025);

  const panel = resolveMaterialTierSpec("panel");
  assert.equal(panel.veilLight, 0.72);
  assert.equal(panel.veilDark, 0.79);

  const control = resolveMaterialTierSpec("control");
  assert.equal(control.frostRadius, 3.5);
});

test("evalCriticalMenuEnvelope ramps opacity 2.25x faster than 0.71->1.0 scale", () => {
  assert.deepEqual(evalCriticalMenuEnvelope(0), { scale: 0.71, opacity: 0 });
  assert.deepEqual(evalCriticalMenuEnvelope(1), { scale: 1, opacity: 1 });
  const half = evalCriticalMenuEnvelope(0.5);
  assert.equal(half.opacity, 1);
  assert.ok(half.scale > 0.85 && half.scale < 0.86);
});

test("computeLeadingVelocityOffset bounds smoothly and preserves sign", () => {
  assert.equal(computeLeadingVelocityOffset(0), 0);
  const pos = computeLeadingVelocityOffset(800, 0.019, 9);
  const neg = computeLeadingVelocityOffset(-800, 0.019, 9);
  assert.ok(pos > 0 && pos < 9);
  assert.ok(Math.abs(pos + neg) < 1e-12);
});

test("Number.isFinite guards harden all appleSpring helpers and clamp dt <= 1.0", () => {
  // stepAnalyticalSpring: NaN / Infinity inputs never propagate non-finite values
  const nanState = stepAnalyticalSpring({ x: NaN, v: Infinity }, 50, 0.016, {
    response: NaN,
    damping: -Infinity,
  });
  assert.ok(Number.isFinite(nanState.x) && Number.isFinite(nanState.v));

  const nanDt = stepAnalyticalSpring({ x: 10, v: 2 }, 20, NaN, {
    response: 0.3,
    damping: 0.8,
  });
  assert.equal(nanDt.x, 10);
  assert.equal(nanDt.v, 2);

  const infDt = stepAnalyticalSpring({ x: 10, v: 2 }, 20, Infinity, {
    response: 0.3,
    damping: 0.8,
  });
  assert.equal(infDt.x, 10);
  assert.equal(infDt.v, 2);

  // Finite dt > 1.0 clamps to 1.0
  const hugeDt = stepAnalyticalSpring({ x: 0, v: 0 }, 100, 50, {
    response: 2.0,
    damping: 0.5,
  });
  const clampedDt = stepAnalyticalSpring({ x: 0, v: 0 }, 100, 1.0, {
    response: 2.0,
    damping: 0.5,
  });
  assert.equal(hugeDt.x, clampedDt.x);
  assert.equal(hugeDt.v, clampedDt.v);

  // evalContactSpring
  assert.equal(evalContactSpring(NaN, 10), 0);
  assert.equal(evalContactSpring(Infinity, 10), 0);
  assert.equal(evalContactSpring(0.05, NaN), 0);

  // computeButtonPressScale
  const btnNaN = computeButtonPressScale(NaN);
  assert.ok(Number.isFinite(btnNaN.lift) && btnNaN.lift >= 0.032 && btnNaN.lift <= 0.108);
  const btnInf = computeButtonPressScale(Infinity);
  assert.equal(btnInf.lift, 0.032);

  // computeVelocityStretch
  const velNaN = computeVelocityStretch(NaN, NaN);
  assert.deepEqual(velNaN, { stretch: 1, scaleX: 1, scaleY: 1 });
  const velInf = computeVelocityStretch(Infinity, 1.5);
  assert.deepEqual(velInf, { stretch: 1, scaleX: 1.5, scaleY: 1.5 });

  // rubberBand
  assert.equal(rubberBand(NaN, 12), 0);
  assert.equal(rubberBand(Infinity, 12), 0);
  assert.equal(rubberBand(10, NaN), 0);
  assert.equal(rubberBand(10, -5), 0);

  // getOpticalTrackingPx / evalCriticalMenuEnvelope / computeLeadingVelocityOffset
  assert.equal(getOpticalTrackingPx(NaN), 0);
  assert.equal(getOpticalTrackingPx(Infinity), 0);
  assert.deepEqual(evalCriticalMenuEnvelope(NaN), { scale: 0.71, opacity: 0 });
  assert.equal(computeLeadingVelocityOffset(NaN), 0);
  assert.equal(computeLeadingVelocityOffset(500, Infinity, 9), 0);
  assert.equal(computeLeadingVelocityOffset(500, 0.019, 0), 0);
});

test("AdaptiveQualityController ignores 6 warmup frames before evaluating demotion", () => {
  const ctrl = new AdaptiveQualityController();
  const budget = 16.67;

  // 6 heavy warmup frames must be ignored completely
  for (let i = 0; i < 6; i += 1) {
    ctrl.recordFrame(30, budget, budget);
  }
  assert.equal(ctrl.currentTier, "full");
  assert.equal(ctrl.tierCode, 2);

  // 5 overloaded frames after warmup -> still < 6/24, stays full
  for (let i = 0; i < 5; i += 1) {
    ctrl.recordFrame(16.0, budget, budget); // > 90% (15.003ms)
  }
  assert.equal(ctrl.currentTier, "full");

  // 6th overloaded frame -> hits 6/24 > 90%, demotes to balanced
  ctrl.recordFrame(16.0, budget, budget);
  assert.equal(ctrl.currentTier, "balanced");
  assert.equal(ctrl.tierCode, 1);
});

test("AdaptiveQualityController enforces 2000ms cooldown and 3000ms calm promotion window", () => {
  const ctrl = new AdaptiveQualityController();
  const budget = 16.67;

  // Warmup (6) + trigger demote to balanced (6 frames > 90%)
  for (let i = 0; i < 12; i += 1) {
    ctrl.recordFrame(16.0, budget, budget);
  }
  assert.equal(ctrl.currentTier, "balanced");

  // During 2000ms cooldown, sustained overload must NOT demote again
  for (let i = 0; i < 119; i += 1) {
    ctrl.recordFrame(16.5, budget, 16.67); // 119 * 16.67 = 1983.73ms < 2000ms
  }
  assert.equal(ctrl.currentTier, "balanced");

  // Frame 120 finishes the 2000ms cooldown; next overloaded frame demotes to frosted
  ctrl.recordFrame(16.5, budget, 16.67);
  assert.equal(ctrl.currentTier, "balanced");
  ctrl.recordFrame(16.5, budget, 16.67);
  assert.equal(ctrl.currentTier, "frosted");
  assert.equal(ctrl.tierCode, 0);

  // Wait out 2000ms cooldown with calm frames (< 55% budget = 9.168ms)
  for (let i = 0; i < 120; i += 1) {
    ctrl.recordFrame(5.0, budget, 16.67);
  }
  assert.equal(ctrl.currentTier, "frosted");

  // Frames at 70% budget (< 90% but >= 55%) must NEVER promote even after 4000ms
  for (let i = 0; i < 250; i += 1) {
    ctrl.recordFrame(11.5, budget, 16.67);
  }
  assert.equal(ctrl.currentTier, "frosted");

  // Feed 24 calm frames (< 55%) to fill under55 >= 21/24, then sustain < 3000ms
  for (let i = 0; i < 24; i += 1) {
    ctrl.recordFrame(4.5, budget, 16.67);
  }
  // 24 frames: first 20 had under55 < 21, frames 21..24 accumulated 4 * 16.67 = 66.68ms
  assert.equal(ctrl.currentTier, "frosted");

  // Feed 175 more calm frames (total 179 * 16.67 = 2983.93ms < 3000ms) -> still frosted
  for (let i = 0; i < 175; i += 1) {
    ctrl.recordFrame(4.5, budget, 16.67);
  }
  assert.equal(ctrl.currentTier, "frosted");

  // 1 more calm frame crosses 3000ms -> promotes frosted -> balanced
  ctrl.recordFrame(4.5, budget, 16.67);
  assert.equal(ctrl.currentTier, "balanced");

  // Another 3000ms of calm frames promotes balanced -> full
  for (let i = 0; i < 180; i += 1) {
    ctrl.recordFrame(4.5, budget, 16.67);
  }
  assert.equal(ctrl.currentTier, "full");
  assert.equal(ctrl.tierCode, 2);
});

test("AdaptiveQualityController resets promotion headroom on >0.5ms budget change while retaining overload mask", () => {
  const ctrl = new AdaptiveQualityController();
  const budget60 = 16.67;
  const budget120 = 8.33;

  // Warmup + demote to balanced
  for (let i = 0; i < 12; i += 1) {
    ctrl.recordFrame(16.0, budget60, budget60);
  }
  assert.equal(ctrl.currentTier, "balanced");

  // Clear 2000ms cooldown with calm 60Hz frames
  for (let i = 0; i < 120; i += 1) {
    ctrl.recordFrame(4.0, budget60, budget60);
  }

  // Accumulate 2500ms of calm headroom at 60Hz
  for (let i = 0; i < 150; i += 1) {
    ctrl.recordFrame(4.0, budget60, budget60);
  }
  assert.equal(ctrl.currentTier, "balanced");

  // Switch display to 120Hz (budget change > 0.5ms) -> resets calmActiveMs to 0
  // Even 1000ms of calm 120Hz frames must NOT promote yet (would have been 3500ms if not reset)
  for (let i = 0; i < 120; i += 1) {
    ctrl.recordFrame(2.5, budget120, budget120);
  }
  assert.equal(ctrl.currentTier, "balanced");

  // Feed 5 overloaded frames at 120Hz (> 90% of 8.33 = 7.5ms)
  for (let i = 0; i < 5; i += 1) {
    ctrl.recordFrame(8.0, budget120, budget120);
  }
  assert.equal(ctrl.currentTier, "balanced");

  // Switch back to 60Hz (> 0.5ms change) with 1 more overloaded frame (> 15.0ms):
  // retained overload mask (5) + 1 = 6/24 -> immediately demotes to frosted!
  ctrl.recordFrame(16.0, budget60, budget60);
  assert.equal(ctrl.currentTier, "frosted");

  // Non-finite inputs are ignored cleanly and reset() restores full tier + warmup
  assert.equal(ctrl.recordFrame(NaN, budget60, budget60), "frosted");
  assert.equal(ctrl.recordFrame(5, NaN, budget60), "frosted");
  ctrl.reset();
  assert.equal(ctrl.currentTier, "full");
  for (let i = 0; i < 6; i += 1) {
    ctrl.recordFrame(30, budget60, budget60);
  }
  assert.equal(ctrl.currentTier, "full");
});

