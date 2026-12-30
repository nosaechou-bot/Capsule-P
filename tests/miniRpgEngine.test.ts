import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clearRpgTransientState,
  computeHeroAttack,
  createInitialRpgState,
  expectedXpForLevel,
  FOCUS_SESSION_DURATION_SECS,
  hydrateRpgSave,
  judgeBeatTap,
  jumpToEncounterWave,
  resetRpgState,
  resolveEncounterForWave,
  RPG_CLASS_PROFILES,
  RPG_LOOT_POOL,
  serializeRpgSave,
  stepRpgTick,
  toggleEquipLoot,
  toggleFocusSession,
  triggerFocusDistraction,
  triggerTypingStrike,
  VICTORY_BANNER_DURATION_SECS,
} from "../src/utils/miniRpgEngine.ts";

describe("Standalone Mini RPG Engine (miniRpgEngine.ts)", () => {
  it("gives all 3 hero classes distinct profiles, projectiles, and attack scaling", () => {
    assert.equal(RPG_CLASS_PROFILES.blade.projectileKind, "slash-wave");
    assert.equal(RPG_CLASS_PROFILES.mage.projectileKind, "arcane-orb");
    assert.equal(RPG_CLASS_PROFILES.ranger.projectileKind, "twin-arrow");
    assert.equal(RPG_CLASS_PROFILES.ranger.hitsPerStrike, 2);
    assert.ok(RPG_CLASS_PROFILES.mage.baseAtk > RPG_CLASS_PROFILES.blade.baseAtk);

    const bladeState = { ...createInitialRpgState(1), heroClass: "blade" as const };
    const mageState = { ...createInitialRpgState(1), heroClass: "mage" as const };
    assert.equal(computeHeroAttack(bladeState), RPG_CLASS_PROFILES.blade.baseAtk);
    assert.equal(computeHeroAttack(mageState), RPG_CLASS_PROFILES.mage.baseAtk);

    // Ranger fires 2 twin-arrows aimed at mob on wave 1
    const rangerMob = { ...createInitialRpgState(1), heroClass: "ranger" as const };
    const afterMobStrike = triggerTypingStrike(rangerMob);
    assert.equal(afterMobStrike.projectiles.length, 2);
    assert.ok(afterMobStrike.projectiles.every((p) => p.target === "mob"));
    assert.ok(afterMobStrike.floatingNumbers.some((f) => f.text.includes("×2")));

    // Blade fires slash-wave aimed at real capsule-boss on wave 3
    const boss = jumpToEncounterWave(createInitialRpgState(1), 3);
    const afterBossStrike = triggerTypingStrike(boss);
    assert.equal(afterBossStrike.isBossWave, true);
    assert.equal(afterBossStrike.projectiles[0]?.target, "capsule-boss");
    assert.equal(afterBossStrike.bossHitSeq, 1);
    assert.ok(afterBossStrike.floatingNumbers.some((f) => f.onRealCapsule));
  });

  it("alternates non-capsule mobs with Capsule_P Boss every 3 waves and scales HP", () => {
    assert.equal(resolveEncounterForWave(1).isBoss, false);
    assert.notEqual(resolveEncounterForWave(1).kind, "capsule-boss");
    assert.equal(resolveEncounterForWave(2).isBoss, false);
    assert.equal(resolveEncounterForWave(3).isBoss, true);
    assert.equal(resolveEncounterForWave(3).kind, "capsule-boss");
    assert.equal(resolveEncounterForWave(6).isBoss, true);
    assert.ok(resolveEncounterForWave(7).maxHp > resolveEncounterForWave(1).maxHp);
    assert.match(resolveEncounterForWave(7).name, /\+1$/);
  });

  it("evaluates beat tap timing and resets combo on missed expired notes", () => {
    const state = {
      ...createInitialRpgState(1),
      mode: "beat" as const,
      notes: [{ id: 1, progress: 0.99, lane: "left" as const, hit: false }],
    };
    const perfect = judgeBeatTap(state, 100);
    assert.equal(perfect.judgement, "PERFECT");
    assert.equal(perfect.next.combo, 1);

    const goodState = {
      ...createInitialRpgState(1),
      mode: "beat" as const,
      notes: [{ id: 2, progress: 0.8, lane: "right" as const, hit: false }],
    };
    assert.equal(judgeBeatTap(goodState, 200).judgement, "GOOD");

    const missState = {
      ...perfect.next,
      notes: [{ id: 3, progress: 0.2, lane: "left" as const, hit: false }],
    };
    const missed = judgeBeatTap(missState, 300);
    assert.equal(missed.judgement, "MISS");
    assert.equal(missed.next.combo, 0);

    // Expiring an unhit note breaks combo
    const expiring = {
      ...createInitialRpgState(1),
      mode: "beat" as const,
      combo: 4,
      notes: [{ id: 4, progress: 1.23, lane: "left" as const, hit: false }],
    };
    const afterExpire = stepRpgTick(expiring, 0.05, false);
    assert.equal(afterExpire.combo, 0);
    assert.equal(afterExpire.notes.length, 0);
  });

  it("preserves remaining focus seconds across pause/resume and resets only when finished", () => {
    const base = {
      ...createInitialRpgState(1),
      mode: "focus" as const,
      focusActive: false,
      focusRemainingSecs: FOCUS_SESSION_DURATION_SECS,
    };

    const started = toggleFocusSession(base);
    assert.equal(started.focusActive, true);
    assert.equal(started.focusRemainingSecs, FOCUS_SESSION_DURATION_SECS);

    const ticked = { ...started, focusRemainingSecs: 8.4 };
    const paused = toggleFocusSession(ticked);
    assert.equal(paused.focusActive, false);
    assert.equal(paused.focusRemainingSecs, 8.4);

    const resumed = toggleFocusSession(paused);
    assert.equal(resumed.focusActive, true);
    assert.equal(resumed.focusRemainingSecs, 8.4);

    const done = { ...paused, focusRemainingSecs: 0.02 };
    const restarted = toggleFocusSession(done);
    assert.equal(restarted.focusActive, true);
    assert.equal(restarted.focusRemainingSecs, FOCUS_SESSION_DURATION_SECS);
  });

  it("prevents Focus cross-wave double-kill when per-second DPS kills the wave on the final tick", () => {
    // Wave 2 mob has 1 HP left right before transitioning to Boss Wave 3!
    const almostDead = {
      ...jumpToEncounterWave(createInitialRpgState(1), 2),
      mode: "focus" as const,
      focusActive: true,
      focusRemainingSecs: 0.03,
    };
    almostDead.enemyHp = 1;

    const afterTick = stepRpgTick(almostDead, 0.05, false);
    // DPS tick killed Wave 2 -> now on Wave 3 (Boss) at FULL HP, NOT KO'd in the same tick!
    assert.equal(afterTick.wave, 3);
    assert.equal(afterTick.isBossWave, true);
    assert.equal(afterTick.enemyHp, afterTick.enemyMaxHp);
    assert.equal(afterTick.focusActive, false);
    assert.equal(afterTick.focusRemainingSecs, FOCUS_SESSION_DURATION_SECS);
  });

  it("still executes Focus KO! when timer ends on the same wave", () => {
    const toughWave = {
      ...jumpToEncounterWave(createInitialRpgState(1), 3),
      mode: "focus" as const,
      focusActive: true,
      focusRemainingSecs: 0.02,
    };
    // Ensure DPS tick alone won't kill the boss
    toughWave.enemyHp = 500;
    toughWave.enemyMaxHp = 500;

    const afterKo = stepRpgTick(toughWave, 0.05, false);
    assert.equal(afterKo.wave, 4);
    assert.equal(afterKo.inventory.length, 1);
    assert.equal(afterKo.equipped.length, 1);
    assert.equal(afterKo.focusActive, false);
    assert.ok(afterKo.victoryBanner?.includes("獲得"));
    assert.equal(afterKo.victoryBannerTtl, VICTORY_BANNER_DURATION_SECS);
  });

  it("decays victoryBannerTtl and clears victoryBanner automatically", () => {
    let state = {
      ...createInitialRpgState(1),
      enemyHp: 1,
    };
    state = triggerTypingStrike(state);
    assert.equal(state.victoryBanner, "WAVE 1 CLEAR");
    assert.equal(state.victoryBannerTtl, VICTORY_BANNER_DURATION_SECS);

    // Advance in 0.1s sub-stepped chunks for 2.3s total
    for (let i = 0; i < 23; i++) {
      state = stepRpgTick(state, 0.1, false);
    }
    assert.equal(state.victoryBannerTtl, 0);
    assert.equal(state.victoryBanner, null);
  });

  it("handles distraction heal, hurt anim, loot equip toggle, transient clear, and reset", () => {
    const boss = jumpToEncounterWave(createInitialRpgState(1), 3);
    const damaged = triggerTypingStrike(boss);
    const distracted = triggerFocusDistraction(damaged);
    assert.equal(distracted.combo, 0);
    assert.equal(distracted.heroHurtAnim, 1);
    assert.ok(distracted.heroHp < damaged.heroHp);
    assert.ok(distracted.enemyHp > damaged.enemyHp);

    // Transient cleanup preserves permanent progress while wiping runtime FX
    const withProgress = {
      ...distracted,
      level: 5,
      gold: 420,
      victoryBanner: "TEST",
      victoryBannerTtl: 1.5,
      focusActive: true,
      notes: [{ id: 1, progress: 0.4, lane: "left" as const, hit: false }],
    };
    const cleaned = clearRpgTransientState(withProgress);
    assert.equal(cleaned.level, 5);
    assert.equal(cleaned.gold, 420);
    assert.equal(cleaned.wave, 3);
    assert.equal(cleaned.focusActive, false);
    assert.equal(cleaned.notes.length, 0);
    assert.equal(cleaned.projectiles.length, 0);
    assert.equal(cleaned.floatingNumbers.length, 0);
    assert.equal(cleaned.heroAttackAnim, 0);
    assert.equal(cleaned.enemyHitAnim, 0);
    assert.equal(cleaned.heroHurtAnim, 0);
    assert.equal(cleaned.victoryBanner, null);
    assert.equal(cleaned.victoryBannerTtl, 0);

    // Equip toggle
    const withLoot = {
      ...cleaned,
      inventory: [RPG_LOOT_POOL[0]],
      equipped: [RPG_LOOT_POOL[0]],
    };
    const unequipped = toggleEquipLoot(withLoot, RPG_LOOT_POOL[0].id);
    assert.equal(unequipped.equipped.length, 0);
    const reequipped = toggleEquipLoot(unequipped, RPG_LOOT_POOL[0].id);
    assert.equal(reequipped.equipped.length, 1);

    // Reset returns clean wave 1 / Lv.1
    const reset = resetRpgState();
    assert.equal(reset.wave, 1);
    assert.equal(reset.level, 1);
    assert.equal(reset.inventory.length, 0);
    assert.equal(reset.equipped.length, 0);
  });

  it("hardens hydrateRpgSave against invalid values and duplicate slot equips", () => {
    const hydrated = hydrateRpgSave(
      serializeRpgSave({
        ...jumpToEncounterWave(createInitialRpgState(1), 6),
        heroClass: "mage",
        level: 4,
        xp: 55,
        xpToNext: expectedXpForLevel(4),
        gold: 300,
        maxCombo: 19,
        inventory: [...RPG_LOOT_POOL],
        equipped: [RPG_LOOT_POOL[0], RPG_LOOT_POOL[2]],
      }),
    );
    assert.equal(hydrated.heroClass, "mage");
    assert.equal(hydrated.wave, 6);
    assert.equal(hydrated.level, 4);
    assert.equal(hydrated.xp, 55);
    assert.equal(hydrated.gold, 300);
    assert.equal(hydrated.maxCombo, 19);
    assert.equal(hydrated.inventory.length, 3);
    assert.equal(hydrated.equipped.length, 2);

    // Corrupted values fall back cleanly
    const fallback = hydrateRpgSave({
      heroClass: "invalid",
      mode: "bogus",
      wave: -5,
      level: Number.NaN,
      xpToNext: 99999999,
      gold: Number.POSITIVE_INFINITY,
    });
    assert.equal(fallback.heroClass, "blade");
    assert.equal(fallback.mode, "idle");
    assert.equal(fallback.wave, 1);
    assert.equal(fallback.level, 1);
    assert.equal(fallback.xpToNext, 100);
    assert.equal(fallback.gold, 25);

    // Null / primitive input returns clean initial state
    assert.equal(hydrateRpgSave(null).wave, 1);
    assert.equal(hydrateRpgSave("corrupt").level, 1);
  });

  it("substeps large 0.1s dt without double-spawning beat notes", () => {
    const beatState = {
      ...createInitialRpgState(1),
      mode: "beat" as const,
      notes: [{ id: 1, progress: 0.2, lane: "left" as const, hit: false }],
      nextNoteId: 2,
    };
    const next = stepRpgTick(beatState, 0.1, true);
    assert.equal(next.notes.length, 2);
    // Existing note advances across both 0.05s substeps (0.1 * 0.78 = 0.078)
    assert.ok(Math.abs(next.notes[0].progress - 0.278) < 0.001);
    // Newly spawned note (spawned once on substep 1) advances only on substep 2 (0.05 * 0.78 = 0.039)
    assert.ok(Math.abs(next.notes[1].progress - 0.039) < 0.001);
  });
});
