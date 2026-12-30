import React, { useCallback, useEffect, useRef, useState } from "react";
import { Crown, Flame, Music, RotateCcw, ShieldAlert, Swords, Timer } from "lucide-react";
import type { AppLanguage, InkMode, ThemeMode } from "../../types/ipc";
import type { DynamicPalette } from "../../utils/colorExtract";
import {
  clearRpgStateFromStorage,
  clearRpgTransientState,
  computeHeroAttack,
  judgeBeatTap,
  jumpToEncounterWave,
  loadRpgStateFromStorage,
  resetRpgState,
  RPG_CLASS_PROFILES,
  saveRpgStateToStorage,
  stepRpgTick,
  toggleEquipLoot,
  toggleFocusSession,
  triggerFocusDistraction,
  triggerTypingStrike,
  type RpgGameState,
  type RpgHeroClass,
  type RpgMode,
} from "../../utils/miniRpgEngine";
import { LiquidGlassSurface } from "../LiquidGlassSurface";
import {
  drawPixelHero16Bit,
  drawPixelMob16Bit,
  drawRpgProjectiles,
} from "./MiniRpgPixelSprites";

export interface RealCapsuleBossState {
  isBossWave: boolean;
  wave: number;
  hp: number;
  maxHp: number;
  accent: string;
  hitSeq: number;
  lastDamageText: string | null;
  lastDamageColor: string;
}

export interface MiniRpgOverlayProps {
  enabled: boolean;
  theme: ThemeMode;
  inkMode: InkMode;
  palette: DynamicPalette;
  mediaIsPlaying: boolean;
  onBossStateChange: (boss: RealCapsuleBossState | null) => void;
  onKeepExpanded?: () => void;
  /** Optional pause flag (e.g. when capsule is edge-hidden) to stop rAF and key capture */
  paused?: boolean;
  /** Optional direction to aim Boss attacks ("up" = capsule above RPG, "down" = capsule below RPG) */
  bossDirection?: "up" | "down";
  /** Optional UI language (defaults to zh-TW) */
  language?: AppLanguage;
  /** Optional callback when pointer leaves RPG dock area so host capsule can collapse */
  onMouseLeaveArea?: () => void;
}

const ARENA_W = 314;
const ARENA_H = 92;
const FLOOR_Y = ARENA_H - 14; // 78
const HERO_PX = 2.4;
const MOB_PX = 2.5;
const BEAT_LANE_Y = 11;

interface RpgI18nStrings {
  classes: Record<RpgHeroClass, string>;
  modes: Record<RpgMode, string>;
  boss: string;
  start: string;
  beatHit: string;
  attack: string;
  distract: string;
  resetTitle: string;
  resetConfirm: string;
  loot: Record<string, string>;
  enemies: Record<string, string>;
}

const RPG_STRINGS: Record<AppLanguage, RpgI18nStrings> = {
  "zh-TW": {
    classes: { blade: "劍士", mage: "法師", ranger: "遊俠" },
    modes: { idle: "打字", beat: "節拍", focus: "專注" },
    boss: "魔王",
    start: "開始",
    beatHit: "節拍",
    attack: "攻擊",
    distract: "分心",
    resetTitle: "重置進度",
    resetConfirm: "再按一次確認重置",
    loot: {
      "crown-bass": "重低音王冠",
      "blade-pulse": "節拍光刃",
      "aura-hi-res": "無損光環",
    },
    enemies: {
      靜默史萊姆: "靜默史萊姆",
      電流噪點怪: "電流噪點怪",
      緩衝幽靈: "緩衝幽靈",
      過載雜訊精: "過載雜訊精",
    },
  },
  "zh-CN": {
    classes: { blade: "剑士", mage: "法师", ranger: "游侠" },
    modes: { idle: "打字", beat: "节拍", focus: "专注" },
    boss: "魔王",
    start: "开始",
    beatHit: "节拍",
    attack: "攻击",
    distract: "分心",
    resetTitle: "重置进度",
    resetConfirm: "再按一次确认重置",
    loot: {
      "crown-bass": "重低音王冠",
      "blade-pulse": "节拍光刃",
      "aura-hi-res": "无损光环",
    },
    enemies: {
      靜默史萊姆: "静默史莱姆",
      電流噪點怪: "电流噪点怪",
      緩衝幽靈: "缓冲幽灵",
      過載雜訊精: "过载杂讯精",
    },
  },
  en: {
    classes: { blade: "Blade", mage: "Mage", ranger: "Ranger" },
    modes: { idle: "Type", beat: "Beat", focus: "Focus" },
    boss: "Boss",
    start: "Start",
    beatHit: "Tap",
    attack: "Hit",
    distract: "Break",
    resetTitle: "Reset progress",
    resetConfirm: "Click again to confirm reset",
    loot: {
      "crown-bass": "Bass Crown",
      "blade-pulse": "Pulse Blade",
      "aura-hi-res": "Hi-Res Aura",
    },
    enemies: {
      靜默史萊姆: "Mute Slime",
      電流噪點怪: "Static Spark",
      緩衝幽靈: "Buffer Wraith",
      過載雜訊精: "Noise Imp",
    },
  },
  ja: {
    classes: { blade: "剣士", mage: "魔導", ranger: "弓手" },
    modes: { idle: "打鍵", beat: "拍子", focus: "集中" },
    boss: "魔王",
    start: "開始",
    beatHit: "拍子",
    attack: "攻撃",
    distract: "中断",
    resetTitle: "進捗をリセット",
    resetConfirm: "もう一度押して確定",
    loot: {
      "crown-bass": "重低音の冠",
      "blade-pulse": "ビート光刃",
      "aura-hi-res": "ハイレゾ環",
    },
    enemies: {
      靜默史萊姆: "無音スライム",
      電流噪點怪: "ノイズ精",
      緩衝幽靈: "バッファ霊",
      過載雜訊精: "過負荷精",
    },
  },
};

function localizeEnemyName(rawName: string, strings: RpgI18nStrings): string {
  const tierMatch = rawName.match(/\s\+\d+$/);
  const suffix = tierMatch ? tierMatch[0] : "";
  const baseName = suffix ? rawName.slice(0, -suffix.length) : rawName;
  const translated = strings.enemies[baseName] ?? baseName;
  return `${translated}${suffix}`;
}

function isInteractiveKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (
    target.closest(
      'input, textarea, select, button, a, [role="slider"], [role="switch"], [contenteditable="true"]',
    )
  ) {
    return true;
  }
  return false;
}

function isRpgAnimating(g: RpgGameState): boolean {
  return (
    g.mode === "beat" ||
    (g.mode === "focus" && g.focusActive) ||
    g.heroAttackAnim > 0 ||
    g.enemyHitAnim > 0 ||
    g.heroHurtAnim > 0 ||
    g.projectiles.length > 0 ||
    g.floatingNumbers.length > 0 ||
    g.victoryBannerTtl > 0
  );
}

function hasRpgHudChanged(a: RpgGameState, b: RpgGameState): boolean {
  return (
    a.level !== b.level ||
    a.xp !== b.xp ||
    a.xpToNext !== b.xpToNext ||
    a.gold !== b.gold ||
    a.wave !== b.wave ||
    a.combo !== b.combo ||
    a.maxCombo !== b.maxCombo ||
    a.isBossWave !== b.isBossWave ||
    a.enemyHp !== b.enemyHp ||
    a.enemyMaxHp !== b.enemyMaxHp ||
    a.enemyName !== b.enemyName ||
    a.enemyAccent !== b.enemyAccent ||
    a.bossHitSeq !== b.bossHitSeq ||
    a.lastBossDamageText !== b.lastBossDamageText ||
    a.lastBossDamageColor !== b.lastBossDamageColor ||
    a.mode !== b.mode ||
    a.heroClass !== b.heroClass ||
    a.focusActive !== b.focusActive ||
    Math.ceil(a.focusRemainingSecs) !== Math.ceil(b.focusRemainingSecs) ||
    a.victoryBanner !== b.victoryBanner ||
    a.inventory.length !== b.inventory.length ||
    a.equipped.length !== b.equipped.length
  );
}

export const MiniRpgOverlay: React.FC<MiniRpgOverlayProps> = React.memo(({
  enabled,
  theme,
  inkMode,
  palette,
  mediaIsPlaying,
  onBossStateChange,
  onKeepExpanded,
  paused = false,
  bossDirection = "up",
  language = "zh-TW",
  onMouseLeaveArea,
}) => {
  const [game, setGame] = useState<RpgGameState>(() => loadRpgStateFromStorage());
  const [resetArmed, setResetArmed] = useState(false);
  const [docHidden, setDocHidden] = useState(
    () => typeof document !== "undefined" && document.hidden,
  );

  // Single source of truth for live animation fields (projectiles, hit anims, beat notes)
  const gameRef = useRef<RpgGameState>(game);
  const wakeLoopRef = useRef<(() => void) | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spawnAccumRef = useRef(0);
  const lastBossReportKeyRef = useRef<string>("");
  const resetTimerRef = useRef<number | null>(null);
  const prevEnabledRef = useRef<boolean>(enabled);

  const commitGame = useCallback(
    (updater: (prev: RpgGameState) => RpgGameState) => {
      const next = updater(gameRef.current);
      gameRef.current = next;
      setGame(next);
      wakeLoopRef.current?.();
    },
    [],
  );

  const strings = RPG_STRINGS[language] ?? RPG_STRINGS["zh-TW"];

  const inventoryIds = game.inventory.map((i) => i.id).join(",");
  const equippedIds = game.equipped.map((e) => e.id).join(",");

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  // Track page visibility to stop rAF completely when hidden
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleVisibility = () => setDocHidden(document.hidden);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  // Persist lightweight RPG state whenever core progress OR exact equipped/inventory IDs change
  useEffect(() => {
    if (!enabled) return;
    saveRpgStateToStorage(game);
  }, [
    enabled,
    game.heroClass,
    game.mode,
    game.level,
    game.xp,
    game.gold,
    game.wave,
    game.maxCombo,
    inventoryIds,
    equippedIds,
  ]);

  // Clean teardown whenever enabled flips false
  useEffect(() => {
    const wasEnabled = prevEnabledRef.current;
    prevEnabledRef.current = enabled;

    if (!enabled) {
      clearResetTimer();
      setResetArmed(false);
      spawnAccumRef.current = 0;
      if (wasEnabled) {
        commitGame((prev) => clearRpgTransientState(prev));
      }
      if (lastBossReportKeyRef.current !== "off") {
        lastBossReportKeyRef.current = "off";
        onBossStateChange(null);
      }
    }
  }, [enabled, clearResetTimer, commitGame, onBossStateChange]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearResetTimer();
      onBossStateChange(null);
    };
  }, [clearResetTimer, onBossStateChange]);

  // Publish live Boss State UP/DOWN to the REAL CapsuleView music capsule!
  useEffect(() => {
    if (!enabled) return;
    const key = `${game.isBossWave}|${game.wave}|${game.enemyHp}|${game.enemyMaxHp}|${game.bossHitSeq}|${game.enemyAccent}`;
    if (key === lastBossReportKeyRef.current) return;
    lastBossReportKeyRef.current = key;
    onBossStateChange({
      isBossWave: game.isBossWave,
      wave: game.wave,
      hp: game.enemyHp,
      maxHp: game.enemyMaxHp,
      accent: game.enemyAccent,
      hitSeq: game.bossHitSeq,
      lastDamageText: game.lastBossDamageText,
      lastDamageColor: game.lastBossDamageColor,
    });
  }, [
    enabled,
    game.isBossWave,
    game.wave,
    game.enemyHp,
    game.enemyMaxHp,
    game.bossHitSeq,
    game.enemyAccent,
    game.lastBossDamageText,
    game.lastBossDamageColor,
    onBossStateChange,
  ]);

  const handleStrike = useCallback(() => {
    onKeepExpanded?.();
    commitGame((prev) => {
      if (prev.mode === "beat") {
        return judgeBeatTap(prev, performance.now()).next;
      }
      if (prev.mode === "focus") {
        return toggleFocusSession(prev);
      }
      return triggerTypingStrike(prev);
    });
  }, [commitGame, onKeepExpanded]);

  const handleResetClick = useCallback(() => {
    onKeepExpanded?.();
    if (!resetArmed) {
      setResetArmed(true);
      clearResetTimer();
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        setResetArmed(false);
      }, 3000);
      return;
    }

    clearResetTimer();
    setResetArmed(false);
    spawnAccumRef.current = 0;
    clearRpgStateFromStorage();
    commitGame(() => resetRpgState());
  }, [onKeepExpanded, resetArmed, clearResetTimer, commitGame]);

  // Global keyboard rhythm/typing support while RPG overlay is enabled & active
  useEffect(() => {
    if (!enabled || paused || docHidden) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.hidden) return;
      if (isInteractiveKeyboardTarget(e.target)) return;

      const cur = gameRef.current;
      if (cur.mode === "beat" && e.code === "Space") {
        e.preventDefault();
        commitGame((prev) => judgeBeatTap(prev, performance.now()).next);
      } else if (cur.mode === "idle" && e.key.length === 1) {
        commitGame((prev) => triggerTypingStrike(prev));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, paused, docHidden, commitGame]);

  // Adaptive pixel-art loop: 20fps rAF in combat/animation, 8Hz setInterval when idle, 0fps when hidden/paused/disabled
  useEffect(() => {
    if (!enabled || paused || docHidden) {
      wakeLoopRef.current = null;
      return;
    }

    const paintNow = (nowMs: number) => {
      drawArena(
        canvasRef.current,
        gameRef.current,
        nowMs / 1000,
        mediaIsPlaying,
        bossDirection,
      );
    };

    // Immediate paint on mount/resume so canvas never flashes blank
    paintNow(performance.now());

    let rafId: number | null = null;
    let idleTimerId: number | null = null;
    let lastTs = performance.now();
    let renderAccum = 0;

    const stopIdleTimer = () => {
      if (idleTimerId !== null) {
        window.clearInterval(idleTimerId);
        idleTimerId = null;
      }
    };

    const startIdleTimer = () => {
      if (idleTimerId !== null) return;
      idleTimerId = window.setInterval(() => {
        if (isRpgAnimating(gameRef.current)) {
          startActiveRaf();
          return;
        }
        paintNow(performance.now());
      }, 120);
    };

    const rafTick = (now: number) => {
      rafId = null;
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      renderAccum += dt;
      spawnAccumRef.current += dt;

      const cur = gameRef.current;
      const animating = isRpgAnimating(cur);

      if (!animating) {
        renderAccum = 0;
        paintNow(now);
        startIdleTimer();
        return;
      }

      if (renderAccum >= 0.048) {
        const stepDt = renderAccum;
        renderAccum = 0;
        const spawnNote = cur.mode === "beat" && spawnAccumRef.current >= 0.68;
        if (spawnNote) spawnAccumRef.current = 0;

        const next = stepRpgTick(cur, stepDt, spawnNote);
        gameRef.current = next;
        if (hasRpgHudChanged(cur, next)) {
          setGame(next);
        }
        paintNow(now);

        if (!isRpgAnimating(next)) {
          startIdleTimer();
          return;
        }
      }

      rafId = window.requestAnimationFrame(rafTick);
    };

    const startActiveRaf = () => {
      stopIdleTimer();
      if (rafId !== null) return;
      lastTs = performance.now();
      renderAccum = 0;
      rafId = window.requestAnimationFrame(rafTick);
    };

    wakeLoopRef.current = () => {
      if (isRpgAnimating(gameRef.current)) {
        startActiveRaf();
      } else {
        paintNow(performance.now());
      }
    };

    if (isRpgAnimating(gameRef.current)) {
      startActiveRaf();
    } else {
      startIdleTimer();
    }

    return () => {
      wakeLoopRef.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      stopIdleTimer();
    };
  }, [enabled, paused, docHidden, mediaIsPlaying, bossDirection]);

  if (!enabled) return null;

  const profile = RPG_CLASS_PROFILES[game.heroClass];
  const atk = computeHeroAttack(game);
  const hpPct = Math.max(
    0,
    Math.min(100, Math.round((game.enemyHp / Math.max(1, game.enemyMaxHp)) * 100)),
  );
  const xpPct = Math.max(
    0,
    Math.min(100, Math.round((game.xp / Math.max(1, game.xpToNext)) * 100)),
  );

  const effectiveDarkInk = theme === "liquid-glass" && inkMode === "dark";
  const groupBg = effectiveDarkInk ? "bg-slate-900/10" : "bg-white/10";
  const activeTabClass = effectiveDarkInk
    ? "bg-slate-900 text-white shadow-sm"
    : "bg-white/25 text-white shadow-sm";
  const lvTextClass = effectiveDarkInk ? "text-amber-700" : "text-amber-400";
  const comboBadgeClass = effectiveDarkInk
    ? "bg-amber-500/20 text-amber-800"
    : "bg-amber-400/20 text-amber-300";
  const bossActiveBtnClass = effectiveDarkInk
    ? "bg-rose-600/20 text-rose-800 ring-1 ring-rose-600/45"
    : "bg-rose-500/25 text-rose-300 ring-1 ring-rose-400/50";
  const idleBtnClass = effectiveDarkInk
    ? `${groupBg} lg-text-primary hover:bg-slate-900/15`
    : `${groupBg} lg-text-primary hover:bg-white/20`;
  const resetBtnClass = resetArmed
    ? effectiveDarkInk
      ? "bg-rose-600/25 text-rose-800 ring-1 ring-rose-600/50"
      : "bg-rose-500/30 text-rose-200 ring-1 ring-rose-400/60"
    : effectiveDarkInk
      ? `${groupBg} text-slate-700 hover:bg-slate-900/15`
      : `${groupBg} text-white/70 hover:bg-white/20 hover:text-white`;
  const lootActiveClass = effectiveDarkInk
    ? "bg-amber-500/20 text-amber-900 ring-1 ring-amber-600/50"
    : "bg-amber-400/25 text-amber-300 ring-1 ring-amber-400/60";
  const distractBtnClass = effectiveDarkInk
    ? "bg-rose-600/20 text-rose-700 ring-1 ring-rose-600/45 hover:bg-rose-600/30"
    : "bg-rose-500/25 text-rose-300 ring-1 ring-rose-400/40 hover:bg-rose-500/35";
  const enemyDisplayName = localizeEnemyName(game.enemyName, strings);

  return (
    <div
      data-capsule-hit-region="true"
      data-capsule-hit-kind="mini-rpg"
      data-testid="mini-rpg-dock"
      data-rpg-class={game.heroClass}
      data-rpg-boss={game.isBossWave ? "true" : "false"}
      data-rpg-wave={String(game.wave)}
      onMouseEnter={onKeepExpanded}
      onPointerMove={onKeepExpanded}
      onMouseLeave={onMouseLeaveArea}
      onContextMenu={(e) => e.preventDefault()}
      className="relative z-10 w-[336px] select-none"
    >
      <LiquidGlassSurface
        theme={theme}
        inkModeOverride={inkMode}
        surfaceVariant="popover"
        dynamicPalette={palette}
        borderRadius={22}
        disableRefraction
        className="w-full p-2.5"
      >
        {/* Top Row: Stats + 3 Distinct Hero Classes + Boss Wave Toggle + Two-stage Reset */}
        <div className="mb-1.5 flex items-center justify-between gap-1 px-0.5 text-[10px]">
          <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            <span className={`font-bold tabular-nums ${lvTextClass}`}>
              LV.{game.level}
            </span>
            <span className="font-semibold tabular-nums lg-text-primary">
              ATK {atk}
            </span>
            {game.combo > 1 && (
              <span
                className={`rounded px-1 py-0.5 text-[9px] font-bold tabular-nums ${comboBadgeClass}`}
              >
                {game.combo}×
              </span>
            )}
          </div>

          <div className={`flex shrink-0 items-center gap-0.5 rounded-full p-0.5 ${groupBg}`}>
            {(["blade", "mage", "ranger"] as RpgHeroClass[]).map((cls) => {
              const active = game.heroClass === cls;
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => {
                    onKeepExpanded?.();
                    commitGame((prev) => ({ ...prev, heroClass: cls }));
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold transition-colors ${
                    active ? activeTabClass : "lg-text-secondary hover:lg-text-primary"
                  }`}
                >
                  {strings.classes[cls]}
                </button>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                onKeepExpanded?.();
                commitGame((prev) => jumpToEncounterWave(prev, prev.isBossWave ? 1 : 3));
              }}
              className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold transition-colors ${
                game.isBossWave ? bossActiveBtnClass : idleBtnClass
              }`}
            >
              <Crown className="h-2.5 w-2.5 shrink-0" />
              {game.isBossWave ? `W${game.wave}` : strings.boss}
            </button>
            <button
              type="button"
              onClick={handleResetClick}
              data-testid="rpg-reset-btn"
              title={resetArmed ? strings.resetConfirm : strings.resetTitle}
              aria-label={resetArmed ? strings.resetConfirm : strings.resetTitle}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-colors ${resetBtnClass}`}
            >
              <RotateCcw className={`h-2.5 w-2.5 ${resetArmed ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* 16-bit Pixel Arena Canvas (314x92 exact inner width matching 336 - 20 - 2) */}
        <div className="relative overflow-hidden rounded-xl border border-white/15 bg-[#080d1a]">
          <canvas
            ref={canvasRef}
            width={ARENA_W}
            height={ARENA_H}
            onClick={handleStrike}
            className="block h-[92px] w-full cursor-pointer"
            style={{ imageRendering: "pixelated" }}
          />
          {/* Non-Boss Mob HP Strip (On Boss Waves, HP mounts directly on the REAL music capsule!) */}
          {!game.isBossWave && (
            <div className="pointer-events-none absolute right-2 top-1.5 flex items-center gap-1.5">
              <span className="whitespace-nowrap text-[9px] font-semibold text-white/85">
                {enemyDisplayName}
              </span>
              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/15">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${hpPct}%`,
                    backgroundColor: game.enemyAccent,
                  }}
                />
              </div>
            </div>
          )}
          {/* Subtle Focus Timer Badge when in Focus mode */}
          {game.mode === "focus" && (
            <div className="pointer-events-none absolute left-2 top-1.5 flex items-center gap-1 rounded bg-slate-950/75 px-1.5 py-0.5 font-mono text-[8.5px] font-semibold text-emerald-300 ring-1 ring-emerald-400/35">
              <Timer className="h-2.5 w-2.5" />
              <span className="tabular-nums">{Math.ceil(game.focusRemainingSecs)}s</span>
            </div>
          )}
          {/* Floating Victory Banner Badge (auto-clears via victoryBannerTtl) */}
          {game.victoryBanner && (
            <div
              data-testid="rpg-victory-banner"
              className="pointer-events-none absolute inset-x-0 top-1.5 flex justify-center"
            >
              <span className="whitespace-nowrap rounded-full border border-amber-300/60 bg-slate-950/85 px-2.5 py-0.5 font-mono text-[9.5px] font-bold tracking-wide text-amber-300 shadow-md">
                {game.victoryBanner}
              </span>
            </div>
          )}
          {/* XP hairline */}
          <div className="h-[2px] w-full bg-white/10">
            <div className="h-full bg-amber-300" style={{ width: `${xpPct}%` }} />
          </div>
        </div>

        {/* Bottom Row: 3 Modes + Primary Action Button */}
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className={`flex shrink-0 items-center gap-0.5 rounded-full p-0.5 ${groupBg}`}>
            {(
              [
                { id: "idle", label: strings.modes.idle, icon: Swords },
                { id: "beat", label: strings.modes.beat, icon: Music },
                { id: "focus", label: strings.modes.focus, icon: Timer },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = game.mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    onKeepExpanded?.();
                    commitGame((prev) => ({
                      ...prev,
                      mode: id as RpgMode,
                      notes: [],
                      focusActive: false,
                    }));
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-medium transition-colors ${
                    active ? activeTabClass : "lg-text-secondary hover:lg-text-primary"
                  }`}
                >
                  <Icon className="h-2.5 w-2.5 shrink-0" />
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {game.mode === "focus" && game.focusActive && (
              <button
                type="button"
                onClick={() => {
                  onKeepExpanded?.();
                  commitGame((prev) => triggerFocusDistraction(prev));
                }}
                aria-label={strings.distract}
                title={strings.distract}
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors ${distractBtnClass}`}
              >
                <ShieldAlert className="h-3 w-3" />
              </button>
            )}
            <button
              type="button"
              onClick={handleStrike}
              data-testid="rpg-action-btn"
              className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[10.5px] font-bold text-slate-950 shadow-sm transition-transform active:scale-95"
              style={{ backgroundColor: profile.accentHex }}
            >
              <Flame className="h-3 w-3 shrink-0" />
              {game.mode === "focus"
                ? game.focusActive
                  ? `${Math.ceil(game.focusRemainingSecs)}s`
                  : strings.start
                : game.mode === "beat"
                  ? strings.beatHit
                  : strings.attack}
            </button>
          </div>
        </div>

        {/* Boss Loot Chips: strictly single-row scrollable so window height never explodes */}
        {game.inventory.length > 0 && (
          <div className="mt-1.5 flex flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {game.inventory.map((item) => {
              const eq = game.equipped.some((e) => e.id === item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onKeepExpanded?.();
                    commitGame((prev) => toggleEquipLoot(prev, item.id));
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[9.5px] font-semibold transition-colors ${
                    eq
                      ? lootActiveClass
                      : `${groupBg} lg-text-secondary hover:lg-text-primary`
                  }`}
                >
                  <Crown
                    className="h-2.5 w-2.5 shrink-0"
                    style={{ color: effectiveDarkInk ? "#b45309" : item.accentHex }}
                  />
                  {strings.loot[item.id] ?? item.name}
                </button>
              );
            })}
          </div>
        )}
      </LiquidGlassSurface>
    </div>
  );
});
MiniRpgOverlay.displayName = "MiniRpgOverlay";

interface ArenaGradientCache {
  w: number;
  h: number;
  normalSky: CanvasGradient;
  bossSkyUp: CanvasGradient;
  bossSkyDown: CanvasGradient;
  beamUp: CanvasGradient;
  beamDown: CanvasGradient;
}

const arenaGradCache = new WeakMap<CanvasRenderingContext2D, ArenaGradientCache>();

function getArenaGradients(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
): ArenaGradientCache {
  const existing = arenaGradCache.get(ctx);
  if (existing && existing.w === w && existing.h === h) {
    return existing;
  }
  const normalSky = ctx.createLinearGradient(0, 0, 0, h);
  normalSky.addColorStop(0, "#0b1329");
  normalSky.addColorStop(1, "#090e1c");

  const bossSkyUp = ctx.createLinearGradient(0, 0, 0, h);
  bossSkyUp.addColorStop(0, "#240a1a");
  bossSkyUp.addColorStop(1, "#0b1020");

  const bossSkyDown = ctx.createLinearGradient(0, 0, 0, h);
  bossSkyDown.addColorStop(0, "#0b1020");
  bossSkyDown.addColorStop(1, "#240a1a");

  const beamX = w * 0.5;
  const beamUp = ctx.createLinearGradient(beamX, 0, beamX, FLOOR_Y);
  beamUp.addColorStop(0, "rgba(244, 63, 94, 0.36)");
  beamUp.addColorStop(1, "rgba(244, 63, 94, 0.0)");

  const beamDown = ctx.createLinearGradient(beamX, FLOOR_Y - 36, beamX, h);
  beamDown.addColorStop(0, "rgba(244, 63, 94, 0.0)");
  beamDown.addColorStop(1, "rgba(244, 63, 94, 0.42)");

  const next: ArenaGradientCache = {
    w,
    h,
    normalSky,
    bossSkyUp,
    bossSkyDown,
    beamUp,
    beamDown,
  };
  arenaGradCache.set(ctx, next);
  return next;
}

function drawArena(
  canvas: HTMLCanvasElement | null,
  g: RpgGameState,
  t: number,
  mediaIsPlaying: boolean,
  bossDirection: "up" | "down",
) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const grads = getArenaGradients(ctx, w, h);

  // Night sky backdrop (crimson boss nebula when fighting the real Capsule_P!)
  ctx.fillStyle = g.isBossWave
    ? bossDirection === "down"
      ? grads.bossSkyDown
      : grads.bossSkyUp
    : grads.normalSky;
  ctx.fillRect(0, 0, w, h);

  // Twinkling pixel stars
  for (let i = 0; i < 16; i++) {
    const sx = (i * 47 + 13) % w;
    const sy = (i * 19 + 5) % (h - 24);
    const alpha = 0.25 + 0.45 * Math.abs(Math.sin(t * 2 + i));
    ctx.fillStyle = g.isBossWave
      ? `rgba(251,113,133,${alpha.toFixed(2)})`
      : `rgba(186,230,253,${alpha.toFixed(2)})`;
    ctx.fillRect(sx, sy, 2, 2);
  }

  // Pixel dungeon floor tiles
  ctx.fillStyle = g.isBossWave ? "#2a1222" : "#151f38";
  ctx.fillRect(0, FLOOR_Y, w, h - FLOOR_Y);
  ctx.fillStyle = g.isBossWave ? "#4c1d34" : "#253457";
  for (let x = 0; x < w; x += 14) {
    ctx.fillRect(x, FLOOR_Y, 12, 2);
  }

  // On BOSS WAVES: directional targeting beam pointing straight at the REAL Capsule_P!
  if (g.isBossWave) {
    const beamX = w * 0.5;
    if (bossDirection === "down") {
      ctx.fillStyle = grads.beamDown;
      ctx.fillRect(Math.round(beamX - 24), FLOOR_Y - 36, 48, h - (FLOOR_Y - 36));
      const pulse = Math.sin(t * 6) * 2;
      ctx.fillStyle = "rgba(251, 113, 133, 0.85)";
      ctx.fillRect(Math.round(beamX - 2), Math.round(h - 5 + pulse), 4, 2);
      ctx.fillRect(Math.round(beamX - 6), Math.round(h - 7 + pulse), 4, 2);
      ctx.fillRect(Math.round(beamX + 2), Math.round(h - 7 + pulse), 4, 2);
    } else {
      ctx.fillStyle = grads.beamUp;
      ctx.fillRect(Math.round(beamX - 24), 0, 48, FLOOR_Y);
      const pulse = Math.sin(t * 6) * 2;
      ctx.fillStyle = "rgba(251, 113, 133, 0.8)";
      ctx.fillRect(Math.round(beamX - 2), Math.round(4 + pulse), 4, 2);
      ctx.fillRect(Math.round(beamX - 6), Math.round(6 + pulse), 4, 2);
      ctx.fillRect(Math.round(beamX + 2), Math.round(6 + pulse), 4, 2);
    }
  }

  // Beat rhythm lane (Beat Mode) — at BEAT_LANE_Y = 11 so hero & crown never collide
  if (g.mode === "beat") {
    const centerX = w * 0.5;
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(24, BEAT_LANE_Y, w - 48, 2);
    ctx.fillStyle = "#fde047";
    ctx.fillRect(Math.round(centerX - 1), BEAT_LANE_Y - 5, 2, 12);

    for (const note of g.notes) {
      const nx =
        note.lane === "left"
          ? 24 + (centerX - 24) * note.progress
          : w - 24 - (w - 24 - centerX) * note.progress;
      ctx.fillStyle = note.lane === "left" ? "#38bdf8" : "#f472b6";
      ctx.fillRect(Math.round(nx - 3), BEAT_LANE_Y - 3, 6, 8);
    }
  }

  // Hero position: center-stage aiming at Capsule_P during Boss Wave, left-stage on Mob Wave
  const heroX = g.isBossWave ? w * 0.5 : 74 + g.heroAttackAnim * 16;
  const heroY = FLOOR_Y;
  const aimDir = g.isBossWave ? bossDirection : "forward";

  drawPixelHero16Bit(
    ctx,
    g.heroClass,
    heroX,
    heroY,
    HERO_PX,
    t + (mediaIsPlaying ? 0.8 : 0),
    g.heroAttackAnim,
    g.equipped,
    aimDir === "up",
    g.heroHurtAnim,
    aimDir,
  );

  // Regular Waves: draw non-capsule pixel mob on right; Boss Waves: REAL Capsule_P is the Boss!
  const mobX = w - 74;
  const mobY = FLOOR_Y;
  if (!g.isBossWave && g.enemyKind !== "capsule-boss") {
    drawPixelMob16Bit(ctx, g.enemyKind, mobX, mobY, MOB_PX, t, g.enemyHitAnim);
  }

  // Class-specific projectiles (horizontal vs mob, UP or DOWN into real Capsule_P vs boss!)
  drawRpgProjectiles(
    ctx,
    g.projectiles,
    { x: heroX, y: heroY - 22 },
    { x: mobX, y: mobY - 18 },
    bossDirection === "down" ? { x: w * 0.5, y: h - 2 } : { x: w * 0.5, y: 2 },
  );

  // Floating combat numbers (non-boss floats inside arena; boss floats render directly on the real music capsule!)
  ctx.font = "bold 10px monospace";
  ctx.textAlign = "center";
  for (const f of g.floatingNumbers) {
    if (f.onRealCapsule) continue;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, f.ttl / 0.4));
    ctx.fillStyle = "#020617";
    ctx.fillText(f.text, Math.round(f.x * w) + 1, Math.round(f.y * h) + 1);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, Math.round(f.x * w), Math.round(f.y * h));
    ctx.restore();
  }
}
