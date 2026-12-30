/**
 * Standalone 16-bit Pixel Mini Desktop RPG Engine (decoupled from labPhysics.ts).
 * Kept pure (no React/DOM dependencies except guarded localStorage helpers)
 * so every mechanic is deterministic and directly unit-testable.
 */

export type RpgHeroClass = "blade" | "mage" | "ranger";
export type RpgMode = "idle" | "beat" | "focus";
export type BeatJudgement = "PERFECT" | "GOOD" | "MISS";
export type EnemySpriteKind = "slime" | "spark" | "wraith" | "capsule-boss";

export interface RpgClassProfile {
  id: RpgHeroClass;
  name: string;
  shortName: string;
  baseAtk: number;
  comboScale: number;
  hitsPerStrike: number;
  critChance: number;
  critMult: number;
  projectileKind: "slash-wave" | "arcane-orb" | "twin-arrow";
  accentHex: string;
  weaponTag: string;
}

export const RPG_CLASS_PROFILES: Record<RpgHeroClass, RpgClassProfile> = {
  blade: {
    id: "blade",
    name: "節拍劍士",
    shortName: "劍士",
    baseAtk: 19,
    comboScale: 0.06,
    hitsPerStrike: 1,
    critChance: 0.16,
    critMult: 1.55,
    projectileKind: "slash-wave",
    accentHex: "#38bdf8",
    weaponTag: "光刃斬波",
  },
  mage: {
    id: "mage",
    name: "頻率法師",
    shortName: "法師",
    baseAtk: 24,
    comboScale: 0.04,
    hitsPerStrike: 1,
    critChance: 0.22,
    critMult: 1.65,
    projectileKind: "arcane-orb",
    accentHex: "#c084fc",
    weaponTag: "音波星彈",
  },
  ranger: {
    id: "ranger",
    name: "靜音遊俠",
    shortName: "遊俠",
    baseAtk: 13,
    comboScale: 0.045,
    hitsPerStrike: 2,
    critChance: 0.34,
    critMult: 1.45,
    projectileKind: "twin-arrow",
    accentHex: "#34d399",
    weaponTag: "雙重音矢",
  },
};

export interface RpgProjectile {
  id: number;
  kind: "slash-wave" | "arcane-orb" | "twin-arrow";
  /** "mob" flies right toward the pixel mob; "capsule-boss" flies toward the real music capsule! */
  target: "mob" | "capsule-boss";
  progress: number; // 0 -> 1
  laneOffset: number; // visual offset for twin arrows / spread
  color: string;
}

export interface RpgLootItem {
  id: string;
  name: string;
  slot: "weapon" | "head" | "aura";
  bonusAtk: number;
  accentHex: string;
}

export interface BeatNote {
  id: number;
  /** Progress from spawn (0) to strike center (1.0), disappears past 1.24 */
  progress: number;
  lane: "left" | "right";
  hit: boolean;
}

export interface RpgFloatingNumber {
  id: number;
  text: string;
  color: string;
  x: number;
  y: number;
  ttl: number;
  /** When true, renders directly off the real music capsule body instead of inside the lower arena */
  onRealCapsule?: boolean;
}

export interface RpgEnemyDef {
  id: string;
  name: string;
  kind: EnemySpriteKind;
  isBoss: boolean;
  maxHp: number;
  accent: string;
  reward: RpgLootItem | null;
}

export const RPG_LOOT_POOL: RpgLootItem[] = [
  {
    id: "crown-bass",
    name: "重低音王冠",
    slot: "head",
    bonusAtk: 7,
    accentHex: "#f59e0b",
  },
  {
    id: "blade-pulse",
    name: "節拍光刃",
    slot: "weapon",
    bonusAtk: 11,
    accentHex: "#38bdf8",
  },
  {
    id: "aura-hi-res",
    name: "無損音波光環",
    slot: "aura",
    bonusAtk: 15,
    accentHex: "#34d399",
  },
];

/**
 * Every 3 waves culminates in the REAL live Capsule_P music player itself becoming the Boss!
 * Regular waves feature strictly non-capsule 16-bit pixel monsters.
 */
export const RPG_ENCOUNTER_TABLE: RpgEnemyDef[] = [
  {
    id: "mob-slime",
    name: "靜默史萊姆",
    kind: "slime",
    isBoss: false,
    maxHp: 110,
    accent: "#38bdf8",
    reward: null,
  },
  {
    id: "mob-spark",
    name: "電流噪點怪",
    kind: "spark",
    isBoss: false,
    maxHp: 145,
    accent: "#fbbf24",
    reward: null,
  },
  {
    id: "boss-capsule-1",
    name: "Capsule_P",
    kind: "capsule-boss",
    isBoss: true,
    maxHp: 320,
    accent: "#f43f5e",
    reward: RPG_LOOT_POOL[0],
  },
  {
    id: "mob-wraith",
    name: "緩衝幽靈",
    kind: "wraith",
    isBoss: false,
    maxHp: 185,
    accent: "#a78bfa",
    reward: null,
  },
  {
    id: "mob-spark-2",
    name: "過載雜訊精",
    kind: "spark",
    isBoss: false,
    maxHp: 210,
    accent: "#fb923c",
    reward: null,
  },
  {
    id: "boss-capsule-2",
    name: "Capsule_P",
    kind: "capsule-boss",
    isBoss: true,
    maxHp: 460,
    accent: "#38bdf8",
    reward: RPG_LOOT_POOL[1],
  },
];

export const FOCUS_SESSION_DURATION_SECS = 15;
export const VICTORY_BANNER_DURATION_SECS = 2.2;

export function resolveEncounterForWave(wave: number): RpgEnemyDef {
  const safeWave = Math.max(1, Math.floor(wave));
  const idx = (safeWave - 1) % RPG_ENCOUNTER_TABLE.length;
  const base = RPG_ENCOUNTER_TABLE[idx];
  const loopTier = Math.floor((safeWave - 1) / RPG_ENCOUNTER_TABLE.length);
  const scale = 1 + loopTier * 0.45;
  const reward = base.isBoss
    ? RPG_LOOT_POOL[Math.floor((safeWave - 1) / 3) % RPG_LOOT_POOL.length]
    : null;

  return {
    ...base,
    name: loopTier > 0 && !base.isBoss ? `${base.name} +${loopTier}` : base.name,
    maxHp: Math.round(base.maxHp * scale),
    reward,
  };
}

export function expectedXpForLevel(level: number): number {
  const safeLevel = Math.max(1, Math.min(99, Math.floor(level)));
  return Math.round(100 * Math.pow(1.35, safeLevel - 1));
}

export interface RpgGameState {
  mode: RpgMode;
  heroClass: RpgHeroClass;
  level: number;
  xp: number;
  xpToNext: number;
  gold: number;
  heroHp: number;
  heroMaxHp: number;
  wave: number;
  enemyName: string;
  enemyKind: EnemySpriteKind;
  isBossWave: boolean;
  enemyHp: number;
  enemyMaxHp: number;
  enemyAccent: string;
  combo: number;
  maxCombo: number;
  typingCharges: number;
  focusRemainingSecs: number;
  focusActive: boolean;
  equipped: RpgLootItem[];
  inventory: RpgLootItem[];
  notes: BeatNote[];
  nextNoteId: number;
  projectiles: RpgProjectile[];
  nextProjectileId: number;
  lastJudgement: BeatJudgement | null;
  lastJudgementAt: number;
  heroAttackAnim: number;
  enemyHitAnim: number;
  heroHurtAnim: number;
  bossHitSeq: number;
  lastBossDamageText: string | null;
  lastBossDamageColor: string;
  victoryBanner: string | null;
  victoryBannerTtl: number;
  floatingNumbers: RpgFloatingNumber[];
  nextFloatId: number;
}

export function createInitialRpgState(startWave = 1): RpgGameState {
  const first = resolveEncounterForWave(startWave);
  return {
    mode: "idle",
    heroClass: "blade",
    level: 1,
    xp: 0,
    xpToNext: 100,
    gold: 25,
    heroHp: 100,
    heroMaxHp: 100,
    wave: startWave,
    enemyName: first.name,
    enemyKind: first.kind,
    isBossWave: first.isBoss,
    enemyHp: first.maxHp,
    enemyMaxHp: first.maxHp,
    enemyAccent: first.accent,
    combo: 0,
    maxCombo: 0,
    typingCharges: 0,
    focusRemainingSecs: FOCUS_SESSION_DURATION_SECS,
    focusActive: false,
    equipped: [],
    inventory: [],
    notes: [],
    nextNoteId: 1,
    projectiles: [],
    nextProjectileId: 1,
    lastJudgement: null,
    lastJudgementAt: 0,
    heroAttackAnim: 0,
    enemyHitAnim: 0,
    heroHurtAnim: 0,
    bossHitSeq: 0,
    lastBossDamageText: null,
    lastBossDamageColor: "#fde047",
    victoryBanner: null,
    victoryBannerTtl: 0,
    floatingNumbers: [],
    nextFloatId: 1,
  };
}

export function resetRpgState(): RpgGameState {
  return createInitialRpgState(1);
}

/**
 * Clears transient combat/animation/timer states when closing or pausing the RPG overlay,
 * while preserving permanent player progress (level, xp, gold, wave, gear, class, mode).
 */
export function clearRpgTransientState(state: RpgGameState): RpgGameState {
  return {
    ...state,
    focusActive: false,
    notes: [],
    projectiles: [],
    floatingNumbers: [],
    lastJudgement: null,
    lastJudgementAt: 0,
    heroAttackAnim: 0,
    enemyHitAnim: 0,
    heroHurtAnim: 0,
    lastBossDamageText: null,
    victoryBanner: null,
    victoryBannerTtl: 0,
  };
}

/**
 * Pauses or resumes a Focus session without wiping remaining seconds on pause/resume.
 * Only resets to full duration when the previous countdown already finished.
 */
export function toggleFocusSession(state: RpgGameState): RpgGameState {
  if (state.focusActive) {
    return {
      ...state,
      focusActive: false,
    };
  }
  return {
    ...state,
    focusActive: true,
    focusRemainingSecs:
      state.focusRemainingSecs <= 0.05
        ? FOCUS_SESSION_DURATION_SECS
        : state.focusRemainingSecs,
  };
}

export function jumpToEncounterWave(state: RpgGameState, targetWave: number): RpgGameState {
  const nextEnemy = resolveEncounterForWave(targetWave);
  return {
    ...state,
    wave: Math.max(1, Math.floor(targetWave)),
    enemyName: nextEnemy.name,
    enemyKind: nextEnemy.kind,
    isBossWave: nextEnemy.isBoss,
    enemyHp: nextEnemy.maxHp,
    enemyMaxHp: nextEnemy.maxHp,
    enemyAccent: nextEnemy.accent,
    enemyHitAnim: 0,
    projectiles: [],
    victoryBanner: null,
    victoryBannerTtl: 0,
  };
}

export function computeHeroAttack(state: RpgGameState): number {
  const profile = RPG_CLASS_PROFILES[state.heroClass];
  const equipBonus = state.equipped.reduce((sum, item) => sum + item.bonusAtk, 0);
  return profile.baseAtk + (state.level - 1) * 4 + equipBonus;
}

function spawnClassProjectiles(state: RpgGameState): {
  projectiles: RpgProjectile[];
  nextProjectileId: number;
} {
  const profile = RPG_CLASS_PROFILES[state.heroClass];
  const target: RpgProjectile["target"] = state.isBossWave ? "capsule-boss" : "mob";
  let nextId = state.nextProjectileId;
  const added: RpgProjectile[] = [];

  if (profile.projectileKind === "twin-arrow") {
    added.push(
      {
        id: nextId++,
        kind: "twin-arrow",
        target,
        progress: 0,
        laneOffset: -6,
        color: profile.accentHex,
      },
      {
        id: nextId++,
        kind: "twin-arrow",
        target,
        progress: 0.08,
        laneOffset: 6,
        color: "#a7f3d0",
      },
    );
  } else {
    added.push({
      id: nextId++,
      kind: profile.projectileKind,
      target,
      progress: 0,
      laneOffset: 0,
      color: profile.accentHex,
    });
  }

  return {
    projectiles: [...state.projectiles.slice(-6), ...added],
    nextProjectileId: nextId,
  };
}

function applyDamageAndRewards(
  state: RpgGameState,
  rawDamage: number,
  label: string,
  color: string,
): RpgGameState {
  const profile = RPG_CLASS_PROFILES[state.heroClass];
  const wasBossWave = state.isBossWave;
  const hitCount = profile.hitsPerStrike;
  // Deterministic crit pulse derived from combo + strike counter so tests & visuals are crisp
  const critRoll = ((state.nextFloatId * 37 + state.combo * 13) % 100) / 100;
  const isCrit = critRoll < profile.critChance;
  const totalDamage = Math.max(
    1,
    Math.round(rawDamage * hitCount * (isCrit ? profile.critMult : 1)),
  );
  const displayLabel = isCrit
    ? `${label.replace(/-\d+/, `-${totalDamage}`)}!`
    : label.replace(/-\d+/, `-${totalDamage}`);

  let enemyHp = Math.max(0, state.enemyHp - totalDamage);
  let wave = state.wave;
  let enemyName = state.enemyName;
  let enemyKind = state.enemyKind;
  let isBossWave = state.isBossWave;
  let enemyMaxHp = state.enemyMaxHp;
  let enemyAccent = state.enemyAccent;
  let xp = state.xp + Math.round(totalDamage * 0.72);
  let level = state.level;
  let xpToNext = state.xpToNext;
  let gold = state.gold + Math.max(1, Math.round(totalDamage * 0.25));
  let heroMaxHp = state.heroMaxHp;
  let heroHp = state.heroHp;
  let inventory = state.inventory;
  let equipped = state.equipped;
  let victoryBanner = state.victoryBanner;
  let victoryBannerTtl = state.victoryBannerTtl;
  let focusActive = state.focusActive;
  let focusRemainingSecs = state.focusRemainingSecs;

  const { projectiles, nextProjectileId } = spawnClassProjectiles(state);

  const floats: RpgFloatingNumber[] = [
    ...state.floatingNumbers.slice(-6),
    {
      id: state.nextFloatId,
      text: hitCount === 2 ? `${displayLabel} ×2` : displayLabel,
      color: isCrit ? "#fde047" : color,
      x: wasBossWave
        ? 0.5 + ((state.nextFloatId % 3) - 1) * 0.14
        : 0.72 + ((state.nextFloatId % 3) - 1) * 0.04,
      y: wasBossWave ? 0.18 : 0.34,
      ttl: 0.85,
      onRealCapsule: wasBossWave,
    },
  ];
  let nextFloatId = state.nextFloatId + 1;

  if (enemyHp <= 0) {
    const defeated = resolveEncounterForWave(wave);
    if (defeated.isBoss && defeated.reward) {
      const reward = defeated.reward;
      if (!inventory.some((item) => item.id === reward.id)) {
        inventory = [...inventory, reward];
        if (!equipped.some((item) => item.slot === reward.slot)) {
          equipped = [...equipped, reward];
        }
      }
      xp += 95;
      gold += 75;
      victoryBanner = `獲得「${reward.name}」`;
    } else {
      xp += 35;
      gold += 22;
      victoryBanner = `WAVE ${wave} CLEAR`;
    }
    victoryBannerTtl = VICTORY_BANNER_DURATION_SECS;

    wave = wave + 1;
    const nextEnemy = resolveEncounterForWave(wave);
    enemyName = nextEnemy.name;
    enemyKind = nextEnemy.kind;
    isBossWave = nextEnemy.isBoss;
    enemyMaxHp = nextEnemy.maxHp;
    enemyHp = nextEnemy.maxHp;
    enemyAccent = nextEnemy.accent;
    if (defeated.isBoss) {
      focusActive = false;
      focusRemainingSecs = FOCUS_SESSION_DURATION_SECS;
    }
  }

  while (xp >= xpToNext) {
    xp -= xpToNext;
    level += 1;
    xpToNext = Math.round(xpToNext * 1.35);
    heroMaxHp += 15;
    heroHp = heroMaxHp;
    floats.push({
      id: nextFloatId++,
      text: `LV.${level}`,
      color: "#fde047",
      x: 0.25,
      y: 0.24,
      ttl: 1.1,
    });
  }

  return {
    ...state,
    level,
    xp,
    xpToNext,
    gold,
    heroHp,
    heroMaxHp,
    wave,
    enemyName,
    enemyKind,
    isBossWave,
    enemyHp,
    enemyMaxHp,
    enemyAccent,
    inventory,
    equipped,
    projectiles,
    nextProjectileId,
    victoryBanner,
    victoryBannerTtl,
    focusActive,
    focusRemainingSecs,
    heroAttackAnim: 1,
    enemyHitAnim: 1,
    bossHitSeq: wasBossWave ? state.bossHitSeq + 1 : state.bossHitSeq,
    lastBossDamageText: wasBossWave
      ? hitCount === 2
        ? `${displayLabel} ×2`
        : displayLabel
      : state.lastBossDamageText,
    lastBossDamageColor: wasBossWave
      ? isCrit
        ? "#fde047"
        : color
      : state.lastBossDamageColor,
    floatingNumbers: floats,
    nextFloatId,
  };
}

export function triggerTypingStrike(state: RpgGameState): RpgGameState {
  const profile = RPG_CLASS_PROFILES[state.heroClass];
  const combo = state.combo + 1;
  const maxCombo = Math.max(state.maxCombo, combo);
  const multiplier = 1 + Math.min(1.25, combo * profile.comboScale);
  const dmg = computeHeroAttack(state) * 0.62 * multiplier;
  return applyDamageAndRewards(
    { ...state, combo, maxCombo, typingCharges: state.typingCharges + 1 },
    dmg,
    `-${Math.round(dmg)}`,
    profile.accentHex,
  );
}

export function judgeBeatTap(
  state: RpgGameState,
  nowMs: number,
): { next: RpgGameState; judgement: BeatJudgement } {
  const profile = RPG_CLASS_PROFILES[state.heroClass];
  let bestIdx = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < state.notes.length; i++) {
    const n = state.notes[i];
    if (n.hit) continue;
    const dist = Math.abs(n.progress - 1.0);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  if (bestIdx >= 0 && bestDist <= 0.14) {
    const notes = state.notes.map((n, i) => (i === bestIdx ? { ...n, hit: true } : n));
    const combo = state.combo + 1;
    const maxCombo = Math.max(state.maxCombo, combo);
    const critDmg =
      computeHeroAttack(state) *
      (1.85 + Math.min(1.2, combo * (profile.comboScale + 0.02)));
    const updated = applyDamageAndRewards(
      {
        ...state,
        notes,
        combo,
        maxCombo,
        lastJudgement: "PERFECT",
        lastJudgementAt: nowMs,
      },
      critDmg,
      `PERFECT -${Math.round(critDmg)}`,
      "#fde047",
    );
    return { next: updated, judgement: "PERFECT" };
  }

  if (bestIdx >= 0 && bestDist <= 0.28) {
    const notes = state.notes.map((n, i) => (i === bestIdx ? { ...n, hit: true } : n));
    const combo = state.combo + 1;
    const maxCombo = Math.max(state.maxCombo, combo);
    const dmg = computeHeroAttack(state) * 1.15;
    const updated = applyDamageAndRewards(
      {
        ...state,
        notes,
        combo,
        maxCombo,
        lastJudgement: "GOOD",
        lastJudgementAt: nowMs,
      },
      dmg,
      `GOOD -${Math.round(dmg)}`,
      "#34d399",
    );
    return { next: updated, judgement: "GOOD" };
  }

  return {
    next: {
      ...state,
      combo: 0,
      lastJudgement: "MISS",
      lastJudgementAt: nowMs,
      floatingNumbers: [
        ...state.floatingNumbers.slice(-6),
        {
          id: state.nextFloatId,
          text: "MISS",
          color: "#fb7185",
          x: 0.5,
          y: 0.44,
          ttl: 0.6,
        },
      ],
      nextFloatId: state.nextFloatId + 1,
    },
    judgement: "MISS",
  };
}

export function triggerFocusDistraction(state: RpgGameState): RpgGameState {
  const heal = Math.round(state.enemyMaxHp * 0.14);
  const enemyHp = Math.min(state.enemyMaxHp, state.enemyHp + heal);
  const heroHp = Math.max(10, state.heroHp - 14);
  return {
    ...state,
    combo: 0,
    enemyHp,
    heroHp,
    heroHurtAnim: 1,
    floatingNumbers: [
      ...state.floatingNumbers.slice(-6),
      {
        id: state.nextFloatId,
        text: `+${heal}`,
        color: "#fb7185",
        x: 0.64,
        y: 0.3,
        ttl: 1.0,
      },
    ],
    nextFloatId: state.nextFloatId + 1,
  };
}

function stepRpgSubTick(
  state: RpgGameState,
  dt: number,
  spawnNote: boolean,
): RpgGameState {
  let next = state;

  let notes = next.notes
    .map((n) => ({ ...n, progress: n.progress + dt * 0.78 }))
    .filter((n) => !n.hit && n.progress <= 1.24);
  let nextNoteId = next.nextNoteId;
  let combo = next.combo;

  if (next.mode === "beat") {
    const missedExpired = next.notes.some(
      (n) => !n.hit && n.progress <= 1.24 && n.progress + dt * 0.78 > 1.24,
    );
    if (missedExpired) {
      combo = 0;
    }
    if (spawnNote) {
      notes = [
        ...notes,
        {
          id: nextNoteId,
          progress: 0,
          lane: nextNoteId % 2 === 0 ? "left" : "right",
          hit: false,
        },
      ];
      nextNoteId += 1;
    }
  } else if (notes.length > 0) {
    notes = [];
  }

  const projectiles = next.projectiles
    .map((p) => ({
      ...p,
      progress:
        p.progress +
        dt * (p.kind === "twin-arrow" ? 3.8 : p.kind === "slash-wave" ? 3.1 : 2.6),
    }))
    .filter((p) => p.progress < 1.05);

  const floatingNumbers = next.floatingNumbers
    .map((f) => ({ ...f, y: f.y - dt * 0.14, ttl: f.ttl - dt }))
    .filter((f) => f.ttl > 0);

  const victoryBannerTtl = Math.max(0, next.victoryBannerTtl - dt);
  const victoryBanner = victoryBannerTtl > 0 ? next.victoryBanner : null;

  next = {
    ...next,
    notes,
    nextNoteId,
    projectiles,
    combo,
    heroAttackAnim: Math.max(0, next.heroAttackAnim - dt * 4.5),
    enemyHitAnim: Math.max(0, next.enemyHitAnim - dt * 4.0),
    heroHurtAnim: Math.max(0, next.heroHurtAnim - dt * 3.5),
    victoryBanner,
    victoryBannerTtl,
    floatingNumbers,
  };

  if (next.mode === "focus" && next.focusActive) {
    const prevWave = next.wave;
    const prevSec = Math.ceil(next.focusRemainingSecs);
    const remaining = Math.max(0, next.focusRemainingSecs - dt);
    const curSec = Math.ceil(remaining);
    next = { ...next, focusRemainingSecs: remaining };

    if (curSec < prevSec) {
      const tickDmg = computeHeroAttack(next) * 0.95;
      next = applyDamageAndRewards(next, tickDmg, `-${Math.round(tickDmg)}`, "#34d399");
    }

    if (remaining <= 0 && next.focusActive) {
      if (next.wave === prevWave) {
        // Only issue the finishing KO! if the per-second DPS tick did NOT already advance the wave
        next = applyDamageAndRewards(
          { ...next, focusActive: false, focusRemainingSecs: FOCUS_SESSION_DURATION_SECS },
          next.enemyHp,
          "KO!",
          "#fde047",
        );
      } else {
        // Per-second DPS tick already killed the previous wave as time expired: end cleanly without double-killing the next wave
        next = {
          ...next,
          focusActive: false,
          focusRemainingSecs: FOCUS_SESSION_DURATION_SECS,
        };
      }
    }
  }

  return next;
}

/**
 * Advances the RPG simulation safely. Accepts dt up to 0.1s and substeps
 * chunks larger than 0.05s to keep note travel, projectiles, and timers accurate.
 */
export function stepRpgTick(
  state: RpgGameState,
  dtSec: number,
  spawnNote: boolean,
): RpgGameState {
  let remaining = Math.min(0.1, Math.max(0.001, dtSec));
  let next = state;
  let shouldSpawn = spawnNote;

  while (remaining > 0.0001) {
    const chunk = Math.min(0.05, remaining);
    next = stepRpgSubTick(next, chunk, shouldSpawn);
    shouldSpawn = false;
    remaining -= chunk;
  }

  return next;
}

export function toggleEquipLoot(state: RpgGameState, itemId: string): RpgGameState {
  const item = state.inventory.find((i) => i.id === itemId);
  if (!item) return state;
  const alreadyEquipped = state.equipped.some((i) => i.id === itemId);
  if (alreadyEquipped) {
    return {
      ...state,
      equipped: state.equipped.filter((i) => i.id !== itemId),
    };
  }
  return {
    ...state,
    equipped: [...state.equipped.filter((i) => i.slot !== item.slot), item],
  };
}

// ============================================================================
// RPG Persistent Save Helpers (localStorage)
// ============================================================================

export const RPG_SAVE_STORAGE_KEY = "capsule_p_rpg_save_v1";

export interface RpgSavePayload {
  heroClass: RpgHeroClass;
  mode: RpgMode;
  level: number;
  xp: number;
  xpToNext: number;
  gold: number;
  wave: number;
  maxCombo: number;
  inventoryIds: string[];
  equippedIds: string[];
}

export function serializeRpgSave(state: RpgGameState): RpgSavePayload {
  return {
    heroClass: state.heroClass,
    mode: state.mode,
    level: state.level,
    xp: state.xp,
    xpToNext: state.xpToNext,
    gold: state.gold,
    wave: state.wave,
    maxCombo: state.maxCombo,
    inventoryIds: state.inventory.map((i) => i.id),
    equippedIds: state.equipped.map((i) => i.id),
  };
}

export function hydrateRpgSave(raw: unknown): RpgGameState {
  const base = createInitialRpgState(1);
  if (!raw || typeof raw !== "object") return base;
  const data = raw as Partial<RpgSavePayload>;

  const heroClass: RpgHeroClass =
    data.heroClass === "mage" || data.heroClass === "ranger" || data.heroClass === "blade"
      ? data.heroClass
      : "blade";
  const mode: RpgMode =
    data.mode === "beat" || data.mode === "focus" || data.mode === "idle"
      ? data.mode
      : "idle";
  const wave =
    typeof data.wave === "number" && Number.isFinite(data.wave) && data.wave >= 1
      ? Math.min(999, Math.floor(data.wave))
      : 1;
  const level =
    typeof data.level === "number" && Number.isFinite(data.level) && data.level >= 1
      ? Math.min(99, Math.floor(data.level))
      : 1;

  const expectedXp = expectedXpForLevel(level);
  const maxAllowedXpToNext = Math.max(expectedXp * 2, 1000);
  const xpToNext =
    typeof data.xpToNext === "number" &&
    Number.isFinite(data.xpToNext) &&
    data.xpToNext >= 50 &&
    data.xpToNext <= maxAllowedXpToNext
      ? Math.floor(data.xpToNext)
      : expectedXp;
  const xp =
    typeof data.xp === "number" && Number.isFinite(data.xp) && data.xp >= 0
      ? Math.min(xpToNext - 1, Math.floor(data.xp))
      : 0;
  const gold =
    typeof data.gold === "number" && Number.isFinite(data.gold) && data.gold >= 0
      ? Math.min(99_999_999, Math.floor(data.gold))
      : 25;
  const maxCombo =
    typeof data.maxCombo === "number" && Number.isFinite(data.maxCombo) && data.maxCombo >= 0
      ? Math.min(99_999, Math.floor(data.maxCombo))
      : 0;

  const invSet = new Set(Array.isArray(data.inventoryIds) ? data.inventoryIds : []);
  const eqSet = new Set(Array.isArray(data.equippedIds) ? data.equippedIds : []);
  const inventory = RPG_LOOT_POOL.filter((item) => invSet.has(item.id));

  // Enforce at most one equipped item per slot (weapon / head / aura)
  const seenSlots = new Set<RpgLootItem["slot"]>();
  const equipped: RpgLootItem[] = [];
  for (const item of inventory) {
    if (!eqSet.has(item.id)) continue;
    if (seenSlots.has(item.slot)) continue;
    seenSlots.add(item.slot);
    equipped.push(item);
  }

  const enc = resolveEncounterForWave(wave);
  const heroMaxHp = 100 + (level - 1) * 15;

  return {
    ...base,
    heroClass,
    mode,
    level,
    xp,
    xpToNext,
    gold,
    heroHp: heroMaxHp,
    heroMaxHp,
    wave,
    enemyName: enc.name,
    enemyKind: enc.kind,
    isBossWave: enc.isBoss,
    enemyHp: enc.maxHp,
    enemyMaxHp: enc.maxHp,
    enemyAccent: enc.accent,
    maxCombo,
    inventory,
    equipped,
  };
}

export function loadRpgStateFromStorage(): RpgGameState {
  if (typeof window === "undefined") return createInitialRpgState(1);
  try {
    const raw = window.localStorage.getItem(RPG_SAVE_STORAGE_KEY);
    if (!raw) return createInitialRpgState(1);
    return hydrateRpgSave(JSON.parse(raw));
  } catch {
    return createInitialRpgState(1);
  }
}

export function saveRpgStateToStorage(state: RpgGameState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      RPG_SAVE_STORAGE_KEY,
      JSON.stringify(serializeRpgSave(state)),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearRpgStateFromStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(RPG_SAVE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
