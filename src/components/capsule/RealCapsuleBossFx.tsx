import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { RealCapsuleBossState } from "./MiniRpgOverlay";

interface BossPopBurst {
  id: number;
  text: string;
  color: string;
  offsetX: number;
}

export interface RealCapsuleBossFxProps {
  boss: RealCapsuleBossState | null;
  borderRadius: number;
  /** Optional placement hint ("down" = bottom-edge dock where RPG sits above capsule) */
  bossDirection?: "up" | "down";
}

/**
 * Mounts directly onto the REAL live music-playing Capsule_P container during RPG Boss Waves:
 * - 16-bit pixel horns & gem crown dead-centered on the real glass top rim
 * - Concentric crimson Boss aura & gold hit flash matching the real capsule's exact borderRadius
 * - Sleek Boss HP bar centered along the real capsule's bottom rim
 * - Floating pixel damage numbers erupting directly off the real music capsule body!
 */
export const RealCapsuleBossFx: React.FC<RealCapsuleBossFxProps> = React.memo(({
  boss,
  borderRadius,
  bossDirection = "up",
}) => {
  const [bursts, setBursts] = useState<BossPopBurst[]>([]);
  const [flashActive, setFlashActive] = useState(false);

  const flashTimerRef = useRef<number | null>(null);
  const burstTimersRef = useRef<Map<number, number>>(new Map());

  const clearAllTimers = useCallback(() => {
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    burstTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    burstTimersRef.current.clear();
  }, []);

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      clearAllTimers();
    };
  }, [clearAllTimers]);

  // Immediately clear flash & residual damage numbers whenever Boss mode disables or exits Boss wave
  const isActiveBoss = Boolean(boss && boss.isBossWave);
  useEffect(() => {
    if (!isActiveBoss) {
      clearAllTimers();
      setFlashActive(false);
      setBursts([]);
    }
  }, [isActiveBoss, clearAllTimers]);

  // Schedule independent timers per hit burst so rapid hits never cancel earlier burst cleanups
  useEffect(() => {
    if (!boss || !boss.isBossWave || boss.hitSeq === 0 || !boss.lastDamageText) {
      return;
    }
    const burstId = boss.hitSeq;
    const offsetX = ((burstId % 5) - 2) * 26;

    setBursts((prev) => {
      const next = [
        ...prev.filter((b) => b.id !== burstId).slice(-4),
        {
          id: burstId,
          text: boss.lastDamageText!,
          color: boss.lastDamageColor,
          offsetX,
        },
      ];
      return next;
    });

    setFlashActive(true);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashActive(false);
    }, 140);

    const existingBurstTimer = burstTimersRef.current.get(burstId);
    if (existingBurstTimer !== undefined) {
      window.clearTimeout(existingBurstTimer);
    }
    const cleanupTimer = window.setTimeout(() => {
      burstTimersRef.current.delete(burstId);
      setBursts((prev) => prev.filter((b) => b.id !== burstId));
    }, 820);
    burstTimersRef.current.set(burstId, cleanupTimer);
  }, [boss?.hitSeq, boss?.isBossWave, boss?.lastDamageText, boss?.lastDamageColor]);

  if (!boss || !boss.isBossWave) return null;

  const hpPct = Math.max(
    0,
    Math.min(100, Math.round((boss.hp / Math.max(1, boss.maxHp)) * 100)),
  );
  // Keep pixel horns tighter when bottom-docked so they never obstruct the RPG panel above
  const hornsTopClass = bossDirection === "down" ? "-top-[10px]" : "-top-[14px]";

  return (
    <div
      data-testid="real-capsule-boss-fx"
      className="pointer-events-none absolute inset-0 z-30 overflow-visible"
      aria-hidden="true"
    >
      {/* 16-bit Pixel Horns + Mini Boss Crown dead-centered on the REAL music capsule top rim */}
      <div className={`pointer-events-none absolute inset-x-0 ${hornsTopClass} flex justify-center`}>
        <motion.div
          initial={{ opacity: 0, y: 6, scale: 0.72 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 4, scale: 0.72 }}
          transition={{ type: "spring", stiffness: 420, damping: 24 }}
          className="flex items-end gap-12"
        >
          {/* Left Pixel Horn */}
          <svg width="18" height="16" viewBox="0 0 9 8" style={{ imageRendering: "pixelated" }}>
            <rect x="0" y="0" width="2" height="2" fill="#fda4af" />
            <rect x="1" y="1" width="2" height="2" fill="#f43f5e" />
            <rect x="2" y="3" width="3" height="2" fill="#e11d48" />
            <rect x="3" y="5" width="4" height="3" fill="#9f1239" />
            <rect x="4" y="4" width="2" height="2" fill="#fb7185" />
          </svg>

          {/* Center Tiny Pixel Boss Gem Crown */}
          <svg width="16" height="14" viewBox="0 0 8 7" style={{ imageRendering: "pixelated" }}>
            <rect x="3" y="0" width="2" height="2" fill="#fef08a" />
            <rect x="0" y="2" width="2" height="2" fill="#f59e0b" />
            <rect x="3" y="2" width="2" height="3" fill="#f43f5e" />
            <rect x="6" y="2" width="2" height="2" fill="#f59e0b" />
            <rect x="1" y="4" width="6" height="3" fill="#f59e0b" />
            <rect x="3" y="5" width="2" height="1" fill="#fef08a" />
          </svg>

          {/* Right Pixel Horn */}
          <svg width="18" height="16" viewBox="0 0 9 8" style={{ imageRendering: "pixelated" }}>
            <rect x="7" y="0" width="2" height="2" fill="#fda4af" />
            <rect x="6" y="1" width="2" height="2" fill="#f43f5e" />
            <rect x="4" y="3" width="3" height="2" fill="#e11d48" />
            <rect x="2" y="5" width="4" height="3" fill="#9f1239" />
            <rect x="3" y="4" width="2" height="2" fill="#fb7185" />
          </svg>
        </motion.div>
      </div>

      {/* Concentric Boss Rim Glow & Hit Flash directly on the REAL capsule shell */}
      <div
        className="pointer-events-none absolute inset-0 transition-shadow duration-150"
        style={{
          borderRadius: `${borderRadius}px`,
          boxShadow: flashActive
            ? "inset 0 0 0 2px #fde047, 0 0 22px rgba(244,63,94,0.75)"
            : "inset 0 0 0 1.5px rgba(244,63,94,0.72), 0 0 16px -2px rgba(244,63,94,0.45)",
        }}
      />

      {/* Sleek Boss HP Bar centered along the bottom rim of the REAL music capsule */}
      <div className="pointer-events-none absolute inset-x-0 -bottom-[7px] flex justify-center px-6">
        <div className="flex w-full max-w-[230px] items-center gap-1.5">
          <div className="h-[5px] flex-1 overflow-hidden rounded-full border border-rose-300/45 bg-slate-950/90 shadow-[0_2px_8px_rgba(0,0,0,0.65)]">
            <motion.div
              animate={{ scaleX: hpPct / 100 }}
              transition={{ type: "spring", stiffness: 300, damping: 28 }}
              style={{ transformOrigin: "left center" }}
              className="h-full w-full rounded-full bg-gradient-to-r from-rose-600 via-rose-400 to-amber-300"
            />
          </div>
          <span className="shrink-0 whitespace-nowrap rounded bg-slate-950/90 px-1.5 py-[1px] font-mono text-[8.5px] font-bold leading-none tabular-nums text-rose-200 ring-1 ring-rose-400/45">
            {boss.hp}/{boss.maxHp}
          </span>
        </div>
      </div>

      {/* Floating Pixel Damage Numbers erupting right off the REAL music capsule */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <AnimatePresence>
          {bursts.map((b) => (
            <motion.div
              key={b.id}
              initial={{ opacity: 1, y: 10, x: b.offsetX, scale: 0.72 }}
              animate={{ opacity: 0, y: -26, x: b.offsetX, scale: 1.08 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.78, ease: [0.22, 1, 0.36, 1] }}
              className="absolute whitespace-nowrap font-mono text-[12px] font-black tracking-tight drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]"
              style={{ color: b.color }}
            >
              {b.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
});
RealCapsuleBossFx.displayName = "RealCapsuleBossFx";
