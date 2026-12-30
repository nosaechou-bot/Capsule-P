import type {
  EnemySpriteKind,
  RpgHeroClass,
  RpgLootItem,
  RpgProjectile,
} from "../../utils/miniRpgEngine";

export type RpgAimDirection = "up" | "down" | "forward";

/**
 * Shared 16-bit Pixel Art sprite renderer with 3 genuinely distinct Hero classes
 * (Knight Blade, Pointed-Hat Wizard Mage, Hooded-Bow Ranger), bi-directional
 * Boss aiming (up or down into the REAL Capsule_P music capsule), hurt flash feedback,
 * zero shadowBlur (pure pixel layered halos for WebView2 performance),
 * and strictly non-capsule pixel monsters on regular waves.
 */

export function drawPixelGrid(
  ctx: CanvasRenderingContext2D,
  grid: string[],
  palette: Record<string, string>,
  ox: number,
  oy: number,
  px: number,
) {
  for (let row = 0; row < grid.length; row++) {
    const line = grid[row];
    for (let col = 0; col < line.length; col++) {
      const ch = line[col];
      if (ch === ".") continue;
      const color = palette[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(ox + col * px), Math.round(oy + row * px), px, px);
    }
  }
}

// ── Hero Class 1: 節拍劍士 (Knight Visor Helm + Plume + Shield Armor + Greatsword) ──
const HERO_BLADE_GRID = [
  "......RRRR......",
  ".....RRRRRR.....",
  "....MMMMMMMM....",
  "...MMHHHHHHMM...",
  "...MHHHHHHHHM...",
  "...MMEEWWEEHM...",
  "...MMHHHHHHMM...",
  "..CCBBBBBBBBCC..",
  "..CCBBGGGGGBCC..",
  ".CCCBBBBBBBBCC..",
  ".CCCBBBBBBBB....",
  "..CCBBBBBBBB....",
  "...MMBBBBBBMM...",
  "...MM......MM...",
  "..DDD......DDD..",
  "................",
];

// ── Hero Class 2: 頻率法師 (Tall Crooked Pointed Wizard Hat + Mystic Robe + Floating Orb) ──
const HERO_MAGE_GRID = [
  "........PP......",
  ".......PPP......",
  "......PPPP......",
  ".....PPPPP......",
  "....PPGGGGP.....",
  "..PPPPPPPPPP....",
  "...KKSSWWSSK....",
  "...KKSSSSSSK....",
  "....RRRRRRRR....",
  "...RRGGGGGRRR...",
  "...RRRRRRRRRR...",
  "..RRRRGGGGGRRR..",
  "..RRRRRRRRRRRR..",
  "..RRRRRRRRRRRR..",
  "...KKK....KKK...",
  "................",
];

// ── Hero Class 3: 靜音遊俠 (Hooded Cloak + Angled Feather Plume + Scarf + Quiver) ──
const HERO_RANGER_GRID = [
  "...FF...........",
  "....FF.HHHHH....",
  ".....FHHHHHHH...",
  "....HHHHHHHHHH..",
  "...HHKSSSSSSKH..",
  "...HHKSEWWESKH..",
  "...HHKKKKKKKKH..",
  "..QHHCCCCCCCC...",
  "..QQHCCCGGCCC...",
  "..QQHCCCCCCCC...",
  "...HHCCCCCCCC...",
  "....CCCCCCCC....",
  "....CCC..CCC....",
  "...BBB....BBB...",
  "..DDD......DDD..",
  "................",
];

// ── Non-Capsule 16-bit Pixel Mobs ──
const MOB_SLIME_GRID = [
  "................",
  "......KKKK......",
  "....KKLLLLKK....",
  "...KLLWWWWLLK...",
  "..KLLWWLLLLLLK..",
  ".KLLLLLLLLLLLLK.",
  ".KLLKKLLLLKKLLK.",
  ".KLLKWLLLLKWLLK.",
  ".KLLLLLLLLLLLLK.",
  ".KLLLLMMMMLLLLK.",
  ".KDDDDDDDDDDDDK.",
  "..KKKKKKKKKKKK..",
];

const MOB_SPARK_GRID = [
  "......KK........",
  ".....KYYK..KK...",
  "....KYYYYKKYYK..",
  "..KKYYYYYYYYYK..",
  ".KYYWWYYYYWWYYK.",
  ".KYYWKYYYYKWYYK.",
  "..KYYYYYYYYYYK..",
  ".KYYKYYYYYYKYYK.",
  ".KK..KYYYYK..KK.",
  "....KYY..YYK....",
  "...KKK....KKK...",
  "................",
];

const MOB_WRAITH_GRID = [
  ".....KKKKKK.....",
  "...KKPPPPPPKK...",
  "..KPPVVVVVVPPK..",
  ".KPPVVVVVVVVPPK.",
  ".KPPVKWWWWKVPPK.",
  ".KPPVKWKKWKVPPK.",
  ".KPPVVVVVVVVPPK.",
  ".KPPVVDDDDVVPPK.",
  ".KPPVVVVVVVVPPK.",
  ".KPPV.KPPV.KPPK.",
  "..KK...KK...KK..",
  "................",
];

export function drawPixelHero16Bit(
  ctx: CanvasRenderingContext2D,
  heroClass: RpgHeroClass,
  x: number,
  y: number,
  px: number,
  t: number,
  attackAnim: number,
  equipped: RpgLootItem[],
  aimUpward: boolean,
  hurtAnim = 0,
  aimDirection?: RpgAimDirection,
) {
  const dir: RpgAimDirection = aimDirection ?? (aimUpward ? "up" : "forward");
  const isUp = dir === "up";
  const isDown = dir === "down";
  const hurtShakeX = hurtAnim > 0 ? Math.sin(hurtAnim * 48) * 3.5 * hurtAnim : 0;
  const flashWhite = hurtAnim > 0.32 && Math.floor(hurtAnim * 12) % 2 === 0;
  const bob = Math.sin(t * 5.2) * (px * 0.42);
  const cx = x + hurtShakeX;
  const ox = cx - 8 * px;
  const oy =
    y -
    15 * px +
    bob -
    (isUp ? attackAnim * px * 1.5 : isDown ? -attackAnim * px * 0.6 : 0);

  // Equipped Aura (無損音波光環)
  const hasAura = equipped.some((e) => e.slot === "aura");
  if (hasAura) {
    ctx.save();
    ctx.strokeStyle = "#34d399";
    ctx.globalAlpha = 0.46 + Math.sin(t * 7) * 0.16;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(cx, y - 6 * px, 9.6 * px, 10 * px, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Soft pixel ground shadow
  ctx.fillStyle = "rgba(0,0,0,0.42)";
  ctx.fillRect(
    Math.round(cx - 6 * px),
    Math.round(y),
    Math.round(12 * px),
    Math.round(px * 1.25),
  );

  const hasWeaponLoot = equipped.some((e) => e.slot === "weapon");

  if (heroClass === "blade") {
    drawPixelGrid(
      ctx,
      HERO_BLADE_GRID,
      flashWhite
        ? {
            R: "#fff1f2",
            M: "#fda4af",
            H: "#ffffff",
            E: "#881337",
            W: "#ffe4e6",
            C: "#fb7185",
            B: "#fecdd3",
            G: "#ffffff",
            D: "#881337",
          }
        : {
            R: "#f43f5e",
            M: "#38bdf8",
            H: "#cbd5e1",
            E: "#0f172a",
            W: "#7dd3fc",
            C: "#1d4ed8",
            B: "#1e293b",
            G: "#fbbf24",
            D: "#020617",
          },
      ox,
      oy,
      px,
    );

    // Heavy Greatsword (UP on top-dock boss, DOWN on bottom-dock boss, FORWARD on mob wave)
    const bladeMain = hasWeaponLoot ? "#fde047" : "#7dd3fc";
    const bladeEdge = hasWeaponLoot ? "#fffbeb" : "#e0f2fe";
    ctx.save();
    if (isUp) {
      // Constrained lift & blade length so top tip stays >= y:20 even at max attack frame
      const lift = attackAnim * 3.2 * px;
      const sx = cx + 6 * px;
      const sy = oy + 6 * px - lift;
      // Crossguard
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(
        Math.round(sx - 2.4 * px),
        Math.round(sy),
        Math.round(5.8 * px),
        Math.round(px * 1.3),
      );
      // Vertical greatsword blade pointing UP at Capsule_P
      ctx.fillStyle = bladeMain;
      ctx.fillRect(
        Math.round(sx - 0.5 * px),
        Math.round(sy - 8.5 * px),
        Math.round(2.4 * px),
        Math.round(8.5 * px),
      );
      ctx.fillStyle = bladeEdge;
      ctx.fillRect(
        Math.round(sx),
        Math.round(sy - 8.5 * px),
        Math.round(px),
        Math.round(7.6 * px),
      );
      // Hilt
      ctx.fillStyle = "#92400e";
      ctx.fillRect(
        Math.round(sx),
        Math.round(sy + 1.3 * px),
        Math.round(1.5 * px),
        Math.round(2.6 * px),
      );
      if (attackAnim > 0.25) {
        ctx.strokeStyle = hasWeaponLoot
          ? "rgba(253,224,71,0.75)"
          : "rgba(56,189,248,0.75)";
        ctx.lineWidth = Math.max(2, px);
        ctx.beginPath();
        ctx.arc(sx + 0.5 * px, sy - 6 * px, 5.5 * px, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      }
    } else if (isDown) {
      const dip = attackAnim * 2.4 * px;
      const sx = cx + 6 * px;
      const sy = oy + 7.5 * px + dip;
      // Crossguard
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(
        Math.round(sx - 2.4 * px),
        Math.round(sy),
        Math.round(5.8 * px),
        Math.round(px * 1.3),
      );
      // Vertical greatsword blade pointing DOWN at Capsule_P
      ctx.fillStyle = bladeMain;
      ctx.fillRect(
        Math.round(sx - 0.5 * px),
        Math.round(sy + 1.3 * px),
        Math.round(2.4 * px),
        Math.round(6.8 * px),
      );
      ctx.fillStyle = bladeEdge;
      ctx.fillRect(
        Math.round(sx),
        Math.round(sy + 1.3 * px),
        Math.round(px),
        Math.round(6 * px),
      );
      // Hilt
      ctx.fillStyle = "#92400e";
      ctx.fillRect(
        Math.round(sx),
        Math.round(sy - 2.4 * px),
        Math.round(1.5 * px),
        Math.round(2.4 * px),
      );
    } else {
      const swingX = attackAnim * 4.5 * px;
      const swingY = -attackAnim * 2.6 * px;
      const sx = ox + 13 * px + swingX;
      const sy = oy + 7 * px + swingY;
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(
        Math.round(sx),
        Math.round(sy - px),
        Math.round(1.5 * px),
        Math.round(4 * px),
      );
      ctx.fillStyle = bladeMain;
      ctx.fillRect(
        Math.round(sx + 1.5 * px),
        Math.round(sy - 5.8 * px),
        Math.round(2.2 * px),
        Math.round(7.8 * px),
      );
      ctx.fillStyle = bladeEdge;
      ctx.fillRect(
        Math.round(sx + 2 * px),
        Math.round(sy - 5.8 * px),
        Math.round(px),
        Math.round(6.8 * px),
      );
      if (attackAnim > 0.25) {
        ctx.strokeStyle = hasWeaponLoot
          ? "rgba(253,224,71,0.88)"
          : "rgba(56,189,248,0.88)";
        ctx.lineWidth = Math.max(2, px * 1.15);
        ctx.beginPath();
        ctx.arc(sx + 3 * px, sy - px, 8.2 * px, -Math.PI * 0.45, Math.PI * 0.35);
        ctx.stroke();
      }
    }
    ctx.restore();
  } else if (heroClass === "mage") {
    drawPixelGrid(
      ctx,
      HERO_MAGE_GRID,
      flashWhite
        ? {
            P: "#fda4af",
            G: "#ffffff",
            K: "#881337",
            S: "#ffe4e6",
            W: "#ffffff",
            R: "#fb7185",
          }
        : {
            P: "#7c3aed",
            G: "#fbbf24",
            K: "#0f172a",
            S: "#fef08a",
            W: "#ffffff",
            R: "#4c1d95",
          },
      ox,
      oy,
      px,
    );

    // Tall Crystal Tuning Staff + Floating Layered Pixel Arcane Orb (zero shadowBlur!)
    const staffX = ox + 14.2 * px;
    const lift = isUp
      ? attackAnim * 2.8 * px
      : isDown
        ? -attackAnim * 1.8 * px
        : attackAnim * 2.2 * px;
    const staffTopY = oy - 0.8 * px - lift;
    ctx.fillStyle = "#92400e";
    ctx.fillRect(
      Math.round(staffX),
      Math.round(staffTopY + 3 * px),
      Math.round(1.4 * px),
      Math.round(11.4 * px),
    );
    ctx.fillStyle = "#fbbf24";
    ctx.fillRect(
      Math.round(staffX - 0.8 * px),
      Math.round(staffTopY + 2 * px),
      Math.round(3 * px),
      Math.round(1.3 * px),
    );

    const orbPulse = 1 + Math.sin(t * 9) * 0.2 + attackAnim * 0.45;
    const orbColor = hasWeaponLoot ? "#fde047" : "#d8b4fe";
    const haloColor = hasWeaponLoot ? "rgba(253,224,71,0.28)" : "rgba(192,132,252,0.28)";
    const orbY = isDown ? staffTopY + 13.5 * px : staffTopY - 1.2 * px;
    const coreSize = Math.round(px * 2.2 * orbPulse);
    const haloSize = coreSize + Math.round(px * 1.8);
    // Outer pixel halo (replaces expensive shadowBlur)
    ctx.fillStyle = haloColor;
    ctx.fillRect(
      Math.round(staffX + 0.4 * px - haloSize / 2),
      Math.round(orbY - haloSize / 2 + px),
      haloSize,
      haloSize,
    );
    // Core orb
    ctx.fillStyle = orbColor;
    ctx.fillRect(
      Math.round(staffX + 0.4 * px - coreSize / 2),
      Math.round(orbY - coreSize / 2 + px),
      coreSize,
      coreSize,
    );
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(
      Math.round(staffX - 0.1 * px),
      Math.round(orbY - 0.1 * px + px * 0.5),
      Math.round(px),
      Math.round(px),
    );
  } else {
    // Ranger (靜音遊俠)
    drawPixelGrid(
      ctx,
      HERO_RANGER_GRID,
      flashWhite
        ? {
            F: "#ffffff",
            H: "#fb7185",
            K: "#881337",
            S: "#ffe4e6",
            E: "#881337",
            W: "#ffffff",
            C: "#fda4af",
            G: "#ffffff",
            Q: "#be123c",
            B: "#9f1239",
            D: "#881337",
          }
        : {
            F: "#fde047",
            H: "#065f46",
            K: "#0f172a",
            S: "#fed7aa",
            E: "#0f172a",
            W: "#6ee7b7",
            C: "#047857",
            G: "#34d399",
            Q: "#92400e",
            B: "#1e293b",
            D: "#020617",
          },
      ox,
      oy,
      px,
    );

    // Recurve Acoustic Bow (UP / DOWN on Boss Waves, FORWARD on Mob Waves)
    const bowColor = hasWeaponLoot ? "#fde047" : "#a7f3d0";
    ctx.save();
    ctx.strokeStyle = "#d97706";
    ctx.lineWidth = Math.max(2, px * 0.9);
    if (isUp) {
      const bx = cx + 2.8 * px;
      const by = oy + 1 * px - attackAnim * 1.8 * px;
      ctx.beginPath();
      ctx.arc(bx, by + 3 * px, 5.2 * px, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      ctx.strokeStyle = bowColor;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(bx - 4.6 * px, by + 0.5 * px);
      ctx.lineTo(bx, by + (1.4 + attackAnim * 2.2) * px);
      ctx.lineTo(bx + 4.6 * px, by + 0.5 * px);
      ctx.stroke();
    } else if (isDown) {
      const bx = cx + 2.8 * px;
      const by = oy + 11 * px + attackAnim * 1.4 * px;
      ctx.beginPath();
      ctx.arc(bx, by - 2.6 * px, 5.2 * px, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
      ctx.strokeStyle = bowColor;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(bx - 4.6 * px, by - 0.2 * px);
      ctx.lineTo(bx, by - (1.2 + attackAnim * 2) * px);
      ctx.lineTo(bx + 4.6 * px, by - 0.2 * px);
      ctx.stroke();
    } else {
      const bx = ox + 13.5 * px;
      const by = oy + 8 * px;
      ctx.beginPath();
      ctx.arc(bx - 1 * px, by, 5.2 * px, -Math.PI * 0.38, Math.PI * 0.38);
      ctx.stroke();
      ctx.strokeStyle = bowColor;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(bx + 1 * px, by - 4.8 * px);
      ctx.lineTo(bx - attackAnim * 2.4 * px, by);
      ctx.lineTo(bx + 1 * px, by + 4.8 * px);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Translucent red damage tint bar around hero on distraction hit
  if (hurtAnim > 0.05) {
    ctx.save();
    ctx.strokeStyle = `rgba(244,63,94,${(hurtAnim * 0.72).toFixed(2)})`;
    ctx.lineWidth = 2;
    ctx.strokeRect(
      Math.round(ox + 1.5 * px),
      Math.round(oy - 0.5 * px),
      Math.round(13 * px),
      Math.round(15.5 * px),
    );
    ctx.restore();
  }

  // Equipped Boss Loot Crown (重低音王冠)
  const hasCrown = equipped.some((e) => e.slot === "head");
  if (hasCrown) {
    const crownX = cx - 3.5 * px;
    const crownY = oy - (heroClass === "mage" ? 2.6 : 2.1) * px;
    ctx.fillStyle = "#f59e0b";
    ctx.fillRect(
      Math.round(crownX),
      Math.round(crownY + px),
      Math.round(7 * px),
      Math.round(1.5 * px),
    );
    ctx.fillRect(Math.round(crownX), Math.round(crownY), Math.round(1.4 * px), Math.round(px));
    ctx.fillRect(
      Math.round(crownX + 2.8 * px),
      Math.round(crownY - 0.5 * px),
      Math.round(1.5 * px),
      Math.round(1.5 * px),
    );
    ctx.fillRect(
      Math.round(crownX + 5.6 * px),
      Math.round(crownY),
      Math.round(1.4 * px),
      Math.round(px),
    );
    ctx.fillStyle = "#fef08a";
    ctx.fillRect(
      Math.round(crownX + 3 * px),
      Math.round(crownY + 1.2 * px),
      Math.round(px),
      Math.round(px * 0.8),
    );
  }
}

export function drawPixelMob16Bit(
  ctx: CanvasRenderingContext2D,
  kind: Exclude<EnemySpriteKind, "capsule-boss">,
  x: number,
  y: number,
  px: number,
  t: number,
  hitAnim: number,
) {
  const shakeX = hitAnim > 0 ? Math.sin(hitAnim * 42) * 4 * hitAnim : 0;
  const bob = Math.sin(t * 4.5 + 1.3) * (px * 0.7);
  const ox = x - 8 * px + shakeX;
  const oy = y - 12 * px + bob;

  ctx.fillStyle = "rgba(0,0,0,0.42)";
  ctx.fillRect(
    Math.round(x - 6 * px),
    Math.round(y),
    Math.round(12 * px),
    Math.round(px * 1.25),
  );

  const grid =
    kind === "slime"
      ? MOB_SLIME_GRID
      : kind === "spark"
        ? MOB_SPARK_GRID
        : MOB_WRAITH_GRID;

  const palette: Record<string, string> =
    kind === "slime"
      ? {
          K: "#082f49",
          L: hitAnim > 0.35 ? "#ffffff" : "#38bdf8",
          W: "#ffffff",
          M: "#0284c7",
          D: "#0369a1",
        }
      : kind === "spark"
        ? {
            K: "#451a03",
            Y: hitAnim > 0.35 ? "#ffffff" : "#fbbf24",
            W: "#fef9c3",
          }
        : {
            K: "#1e1b4b",
            P: hitAnim > 0.35 ? "#ffffff" : "#8b5cf6",
            V: "#a78bfa",
            W: "#f8fafc",
            D: "#4c1d95",
          };

  drawPixelGrid(ctx, grid, palette, ox, oy, px);
}

export function drawRpgProjectiles(
  ctx: CanvasRenderingContext2D,
  projectiles: RpgProjectile[],
  heroOrigin: { x: number; y: number },
  mobTarget: { x: number; y: number },
  bossTarget: { x: number; y: number },
) {
  for (const p of projectiles) {
    const t = Math.max(0, Math.min(1, p.progress));
    const isBoss = p.target === "capsule-boss";
    const isDown = isBoss && bossTarget.y > heroOrigin.y;
    const sx = heroOrigin.x + (isBoss ? p.laneOffset : 10);
    const sy = heroOrigin.y + (isBoss ? (isDown ? 10 : -12) : p.laneOffset);
    const tx = isBoss ? bossTarget.x + p.laneOffset * 1.8 : mobTarget.x;
    const ty = isBoss ? bossTarget.y : mobTarget.y + p.laneOffset * 0.6;

    const x = sx + (tx - sx) * t;
    const y = sy + (ty - sy) * t;

    ctx.save();
    ctx.globalAlpha = t > 0.85 ? (1 - t) / 0.15 : 1;

    if (p.kind === "slash-wave") {
      // Sweeping crescent wave with layered outer pixel glow (no shadowBlur!)
      const drawArc = (stroke: string, width: number) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.beginPath();
        if (isBoss && !isDown) {
          ctx.arc(x, y + 8, 15, Math.PI * 1.18, Math.PI * 1.82);
        } else if (isBoss && isDown) {
          ctx.arc(x, y - 8, 15, Math.PI * 0.18, Math.PI * 0.82);
        } else {
          ctx.arc(x - 8, y, 14, -Math.PI * 0.36, Math.PI * 0.36);
        }
        ctx.stroke();
      };
      ctx.save();
      ctx.globalAlpha *= 0.35;
      drawArc(p.color, 7);
      ctx.restore();
      drawArc(p.color, 3.2);
      drawArc("#ffffff", 1.4);
    } else if (p.kind === "arcane-orb") {
      // Layered pixel star fireball + trailing sparks (no shadowBlur!)
      ctx.save();
      ctx.globalAlpha *= 0.3;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(x - 8), Math.round(y - 8), 16, 16);
      ctx.restore();
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(x - 5), Math.round(y - 5), 10, 10);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(Math.round(x - 2), Math.round(y - 2), 4, 4);
      const backX = isBoss ? 0 : -10;
      const backY = isBoss ? (isDown ? -10 : 10) : 0;
      ctx.fillStyle = "#e9d5ff";
      ctx.fillRect(Math.round(x + backX - 2), Math.round(y + backY - 2), 4, 4);
      ctx.fillRect(
        Math.round(x + backX * 1.8 - 1),
        Math.round(y + backY * 1.8 - 1),
        2,
        2,
      );
    } else {
      // Twin piercing sonic arrows with pixel halo (no shadowBlur!)
      ctx.save();
      ctx.globalAlpha *= 0.32;
      ctx.fillStyle = p.color;
      if (isBoss) {
        ctx.fillRect(Math.round(x - 3.5), Math.round(y - 9), 7, 18);
      } else {
        ctx.fillRect(Math.round(x - 9), Math.round(y - 3.5), 18, 7);
      }
      ctx.restore();

      ctx.fillStyle = p.color;
      if (isBoss) {
        ctx.fillRect(Math.round(x - 1.5), Math.round(y - 7), 3, 14);
        ctx.fillStyle = "#ffffff";
        const tipY = isDown ? y + 3 : y - 5;
        ctx.fillRect(Math.round(x - 3.5), Math.round(tipY), 7, 2.5);
      } else {
        ctx.fillRect(Math.round(x - 7), Math.round(y - 1.5), 14, 3);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(Math.round(x + 3), Math.round(y - 3.5), 2.5, 7);
      }
    }
    ctx.restore();
  }
}
