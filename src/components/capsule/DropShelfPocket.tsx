import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion, type MotionStyle, type Transition } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  Code2,
  ExternalLink,
  File,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Inbox,
  Link2,
  Trash2,
  X,
} from "lucide-react";
import type { AppLanguage, InkMode, ThemeMode } from "../../types/ipc";
import type { DynamicPalette } from "../../utils/colorExtract";
import {
  INTERNAL_SHELF_DRAG_MIME,
  addShelfItems,
  canOpenShelfItem,
  createShelfItemFromTextOrUrl,
  extractShelfItemsFromDataTransfer,
  isHttpUrl,
  loadShelfItemsFromStorage,
  removeShelfItem,
  saveShelfItemsToStorage,
  type ShelfItem,
  type ShelfItemKind,
} from "../../utils/dropShelf";
import { computeDropShelfOverflow } from "../../utils/capsuleLogic";
import { isTauriRuntime } from "../../utils/runtimeEnv";
import { useI18n } from "../../i18n";
import { LiquidGlassSurface } from "../LiquidGlassSurface";

export { extractShelfItemsFromDataTransfer };

interface NativeDragResult {
  status: "dropped" | "pasted" | "cancelled";
}

function renderKindIcon(
  kind: ShelfItemKind,
  theme: ThemeMode,
  isDarkInk: boolean,
) {
  if (theme === "spotify") {
    const cls = "h-3 w-3 text-[#1DB954]";
    switch (kind) {
      case "link":
        return <Link2 className={cls} />;
      case "image":
        return <ImageIcon className={cls} />;
      case "code":
        return <Code2 className={cls} />;
      case "file":
        return <File className={cls} />;
      default:
        return <FileText className={cls} />;
    }
  }

  if (theme === "dynamic") {
    const cls = "h-3 w-3 text-white/90";
    switch (kind) {
      case "link":
        return <Link2 className={cls} />;
      case "image":
        return <ImageIcon className={cls} />;
      case "code":
        return <Code2 className={cls} />;
      case "file":
        return <File className={cls} />;
      default:
        return <FileText className={cls} />;
    }
  }

  switch (kind) {
    case "link":
      return <Link2 className={`h-3 w-3 ${isDarkInk ? "text-sky-600" : "text-sky-300"}`} />;
    case "image":
      return <ImageIcon className={`h-3 w-3 ${isDarkInk ? "text-pink-600" : "text-pink-300"}`} />;
    case "code":
      return (
        <Code2 className={`h-3 w-3 ${isDarkInk ? "text-emerald-700" : "text-emerald-300"}`} />
      );
    case "file":
      return <File className={`h-3 w-3 ${isDarkInk ? "text-indigo-600" : "text-indigo-200"}`} />;
    default:
      return <FileText className={`h-3 w-3 ${isDarkInk ? "text-amber-700" : "text-amber-200"}`} />;
  }
}

interface FloatingPillThemeSpec {
  useLiveLiquidGlass: boolean;
  pillClass: string;
  pillStyle?: MotionStyle;
  textClass: string;
  actionBtnClass: string;
  clearBtnClass: string;
  clearBtnStyle?: MotionStyle;
  beaconClass: string;
  beaconStyle?: MotionStyle;
  ringColor: string;
  enterInitial: { opacity: number; scale: number; y: number };
  exitState: { opacity: number; scale: number; y: number };
  enterTransition: Transition;
  exitTransition: Transition;
  layoutTransition: Transition;
}

const CRISP_EASE = [0.22, 1, 0.36, 1] as const;
const EXIT_EASE = [0.32, 0, 0.67, 0] as const;
const SILKY_EASE = [0.16, 1, 0.3, 1] as const;

const LIQUID_LAYOUT_SPRING: Transition = {
  type: "spring",
  stiffness: 430,
  damping: 36,
  mass: 0.72,
};

const SPOTIFY_LAYOUT_SPRING: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 40,
  mass: 0.7,
};

const DYNAMIC_LAYOUT_SPRING: Transition = {
  type: "spring",
  stiffness: 400,
  damping: 34,
  mass: 0.72,
};

const DRAG_THRESHOLD_PX = 4;
const BUBBLE_SHADOW_PAD_LOGICAL = 10;
const BUBBLE_PILL_HEIGHT_LOGICAL = 30;

interface RenderedDragBubble {
  pixelsB64: string;
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
  originScreenX: number;
  originScreenY: number;
  originClientX: number;
  originClientY: number;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x2000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

/**
 * Draws crisp synchronous 12x12 vector icons matching the 5 `ShelfItemKind` types
 * so the native Win32 drag bubble matches the shelf chip with zero async SVG/Image latency.
 */
function drawShelfKindVectorIcon(
  ctx: CanvasRenderingContext2D,
  kind: ShelfItemKind,
  x: number,
  y: number,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.25;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  switch (kind) {
    case "link": {
      // Interlocked horizontal chain link (Link2 style)
      ctx.beginPath();
      ctx.moveTo(4.8, 3.5);
      ctx.lineTo(3.5, 3.5);
      ctx.arc(3.5, 6, 2.5, -Math.PI / 2, Math.PI / 2, true);
      ctx.lineTo(4.8, 8.5);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(7.2, 3.5);
      ctx.lineTo(8.5, 3.5);
      ctx.arc(8.5, 6, 2.5, -Math.PI / 2, Math.PI / 2, false);
      ctx.lineTo(7.2, 8.5);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(4.2, 6);
      ctx.lineTo(7.8, 6);
      ctx.stroke();
      break;
    }
    case "image": {
      // Rounded photo frame + sun + mountain polyline
      drawRoundedRectPath(ctx, 1.5, 1.8, 9, 8.4, 1.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(4.3, 4.4, 0.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(2.4, 9.2);
      ctx.lineTo(5.1, 6.4);
      ctx.lineTo(7.0, 8.1);
      ctx.lineTo(8.4, 6.7);
      ctx.lineTo(10.0, 9.0);
      ctx.stroke();
      break;
    }
    case "code": {
      // < / > chevrons
      ctx.beginPath();
      ctx.moveTo(4.2, 3.2);
      ctx.lineTo(1.5, 6.0);
      ctx.lineTo(4.2, 8.8);
      ctx.moveTo(7.8, 3.2);
      ctx.lineTo(10.5, 6.0);
      ctx.lineTo(7.8, 8.8);
      ctx.moveTo(6.7, 2.4);
      ctx.lineTo(5.3, 9.6);
      ctx.stroke();
      break;
    }
    case "file": {
      // Document with folded top-right dog-ear corner
      ctx.beginPath();
      ctx.moveTo(2.6, 1.5);
      ctx.lineTo(6.8, 1.5);
      ctx.lineTo(9.6, 4.3);
      ctx.lineTo(9.6, 10.5);
      ctx.lineTo(2.6, 10.5);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6.8, 1.5);
      ctx.lineTo(6.8, 4.3);
      ctx.lineTo(9.6, 4.3);
      ctx.stroke();
      break;
    }
    default: {
      // FileText: document with dog-ear + 2 inner text lines
      ctx.beginPath();
      ctx.moveTo(2.6, 1.5);
      ctx.lineTo(6.8, 1.5);
      ctx.lineTo(9.6, 4.3);
      ctx.lineTo(9.6, 10.5);
      ctx.lineTo(2.6, 10.5);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6.8, 1.5);
      ctx.lineTo(6.8, 4.3);
      ctx.lineTo(9.6, 4.3);
      ctx.moveTo(4.2, 6.5);
      ctx.lineTo(7.9, 6.5);
      ctx.moveTo(4.2, 8.5);
      ctx.lineTo(7.2, 8.5);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}

function truncateCanvasLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  maxWidth: number,
): string {
  if (maxWidth <= 8) return "";
  if (ctx.measureText(label).width <= maxWidth) return label;
  const ellipsis = "…";
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return ellipsis;
  let lo = 0;
  let hi = label.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(label.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return label.slice(0, lo) + ellipsis;
}

/**
 * Synchronously renders a premultiplied-BGRA themed floating pill bubble (<1ms)
 * for Win32 `UpdateLayeredWindow` during native OLE `DoDragDrop`.
 */
function renderDragBubbleCanvas(
  item: ShelfItem,
  rect: DOMRect,
  grabClientX: number,
  grabClientY: number,
  theme: ThemeMode,
  isDarkInk: boolean,
  palette: DynamicPalette,
): RenderedDragBubble | null {
  if (typeof document === "undefined") return null;
  const pillW = Math.max(64, Math.min(168, Math.round(rect.width || 116)));
  const pillH = BUBBLE_PILL_HEIGHT_LOGICAL;
  const pad = BUBBLE_SHADOW_PAD_LOGICAL;
  const logicalW = pillW + pad * 2;
  const logicalH = pillH + pad * 2;
  const dpr = Math.min(2.25, Math.max(1, window.devicePixelRatio || 1));
  const width = Math.max(1, Math.round(logicalW * dpr));
  const height = Math.max(1, Math.round(logicalH * dpr));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.setTransform(width / logicalW, 0, 0, height / logicalH, 0, 0);
  ctx.clearRect(0, 0, logicalW, logicalH);

  const px = pad;
  const py = pad;
  const r = pillH * 0.5;
  const iconColor = getDragGhostIconColor(item.kind, theme, isDarkInk);
  let textColor = "#fafbff";

  // 1. Ambient shadow + pill body fill
  ctx.save();
  drawRoundedRectPath(ctx, px, py, pillW, pillH, r);

  if (theme === "spotify") {
    ctx.shadowColor = "rgba(0, 0, 0, 0.50)";
    ctx.shadowBlur = 9;
    ctx.shadowOffsetY = 3;
    const fillGrad = ctx.createLinearGradient(px, py, px, py + pillH);
    fillGrad.addColorStop(0, "rgba(24, 29, 26, 0.96)");
    fillGrad.addColorStop(1, "rgba(14, 17, 15, 0.98)");
    ctx.fillStyle = fillGrad;
    ctx.fill();
    ctx.restore();

    // Subtle Spotify green outer glow + rim
    ctx.save();
    drawRoundedRectPath(ctx, px + 0.5, py + 0.5, pillW - 1, pillH - 1, r - 0.5);
    ctx.shadowColor = "rgba(29, 185, 84, 0.36)";
    ctx.shadowBlur = 7;
    ctx.strokeStyle = "rgba(29, 185, 84, 0.80)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // Top inner specular rim
    ctx.save();
    drawRoundedRectPath(ctx, px + 1, py + 1, pillW - 2, pillH - 2, r - 1);
    ctx.clip();
    const rimGrad = ctx.createLinearGradient(px, py, px, py + 10);
    rimGrad.addColorStop(0, "rgba(29, 185, 84, 0.32)");
    rimGrad.addColorStop(1, "rgba(29, 185, 84, 0)");
    ctx.fillStyle = rimGrad;
    ctx.fillRect(px, py, pillW, 10);
    ctx.restore();
    textColor = "#f4f4f5";
  } else if (theme === "dynamic") {
    ctx.shadowColor = "rgba(0, 0, 0, 0.44)";
    ctx.shadowBlur = 9;
    ctx.shadowOffsetY = 3;
    const fillGrad = ctx.createLinearGradient(px, py, px + pillW * 0.65, py + pillH);
    fillGrad.addColorStop(0, palette.surfaceTint);
    fillGrad.addColorStop(1, "rgba(16, 18, 26, 0.94)");
    ctx.fillStyle = fillGrad;
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, px + 0.5, py + 0.5, pillW - 1, pillH - 1, r - 0.5);
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = 8;
    ctx.strokeStyle = palette.rim;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, px + 1, py + 1, pillW - 2, pillH - 2, r - 1);
    ctx.clip();
    const sheen = ctx.createLinearGradient(px, py, px, py + 11);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.24)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(px, py, pillW, 11);
    ctx.restore();
    textColor = "#ffffff";
  } else if (isDarkInk) {
    // Liquid Glass dark-ink: frosty white gradient, top white specular rim, dark hairline, #0a0a0c text
    ctx.shadowColor = "rgba(15, 23, 42, 0.22)";
    ctx.shadowBlur = 9;
    ctx.shadowOffsetY = 3;
    const fillGrad = ctx.createLinearGradient(px, py, px, py + pillH);
    fillGrad.addColorStop(0, "rgba(255, 255, 255, 0.94)");
    fillGrad.addColorStop(0.55, "rgba(246, 249, 252, 0.88)");
    fillGrad.addColorStop(1, "rgba(232, 238, 246, 0.86)");
    ctx.fillStyle = fillGrad;
    ctx.fill();
    ctx.restore();

    // Oblique top-left glass sheen
    ctx.save();
    drawRoundedRectPath(ctx, px + 1, py + 1, pillW - 2, pillH - 2, r - 1);
    ctx.clip();
    const sheen = ctx.createRadialGradient(
      px + pillW * 0.24,
      py + 2,
      1,
      px + pillW * 0.24,
      py + 2,
      pillW * 0.72,
    );
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.75)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(px, py, pillW, pillH);

    // Top white specular rim
    const topRim = ctx.createLinearGradient(px, py, px, py + 3);
    topRim.addColorStop(0, "rgba(255, 255, 255, 0.96)");
    topRim.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = topRim;
    ctx.fillRect(px, py, pillW, 3);
    ctx.restore();

    // Dark hairline outer stroke
    ctx.save();
    drawRoundedRectPath(ctx, px + 0.5, py + 0.5, pillW - 1, pillH - 1, r - 0.5);
    ctx.strokeStyle = "rgba(15, 23, 42, 0.16)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    textColor = "#0a0a0c";
  } else {
    // Liquid Glass light-ink: deep translucent slate glass, bright top specular + bottom Fresnel rim, oblique sheen, #fafbff text
    ctx.shadowColor = "rgba(0, 0, 0, 0.44)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    const fillGrad = ctx.createLinearGradient(px, py, px, py + pillH);
    fillGrad.addColorStop(0, "rgba(42, 50, 68, 0.88)");
    fillGrad.addColorStop(0.55, "rgba(24, 30, 44, 0.90)");
    fillGrad.addColorStop(1, "rgba(18, 22, 34, 0.92)");
    ctx.fillStyle = fillGrad;
    ctx.fill();
    ctx.restore();

    // Oblique radial sheen + top specular + bottom Fresnel rim
    ctx.save();
    drawRoundedRectPath(ctx, px + 1, py + 1, pillW - 2, pillH - 2, r - 1);
    ctx.clip();
    const sheen = ctx.createRadialGradient(
      px + pillW * 0.22,
      py + 1,
      2,
      px + pillW * 0.28,
      py + pillH * 0.4,
      pillW * 0.78,
    );
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.26)");
    sheen.addColorStop(0.55, "rgba(255, 255, 255, 0.06)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(px, py, pillW, pillH);

    // Bright top specular rim
    const topRim = ctx.createLinearGradient(px, py, px, py + 3.5);
    topRim.addColorStop(0, "rgba(255, 255, 255, 0.56)");
    topRim.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = topRim;
    ctx.fillRect(px, py, pillW, 3.5);

    // Subtle bottom Fresnel rim
    const bottomRim = ctx.createLinearGradient(px, py + pillH - 4, px, py + pillH);
    bottomRim.addColorStop(0, "rgba(186, 230, 253, 0)");
    bottomRim.addColorStop(1, "rgba(186, 230, 253, 0.24)");
    ctx.fillStyle = bottomRim;
    ctx.fillRect(px, py + pillH - 4, pillW, 4);
    ctx.restore();

    // Translucent glass hairline border
    ctx.save();
    drawRoundedRectPath(ctx, px + 0.5, py + 0.5, pillW - 1, pillH - 1, r - 0.5);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    textColor = "#fafbff";
  }

  // 2. Synchronous 2D vector icon
  const iconX = px + 10;
  const iconY = py + (pillH - 12) * 0.5;
  drawShelfKindVectorIcon(ctx, item.kind, iconX, iconY, iconColor);

  // 3. Ellipsis-clipped label (600 10.5px)
  ctx.save();
  ctx.font = '600 10.5px "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif';
  ctx.fillStyle = textColor;
  ctx.textBaseline = "middle";
  const textX = iconX + 12 + 6;
  const maxTextW = pillW - (textX - px) - 11;
  const clipped = truncateCanvasLabel(ctx, item.label, maxTextW);
  if (clipped) {
    ctx.fillText(clipped, textX, py + pillH * 0.5 + 0.5);
  }
  ctx.restore();

  // 4. Convert RGBA ImageData -> premultiplied BGRA for Win32 UpdateLayeredWindow
  const imgData = ctx.getImageData(0, 0, width, height);
  const src = imgData.data;
  const bgra = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a === 0) continue;
    if (a === 255) {
      bgra[i] = src[i + 2];
      bgra[i + 1] = src[i + 1];
      bgra[i + 2] = src[i];
      bgra[i + 3] = 255;
    } else {
      bgra[i] = ((src[i + 2] * a + 127) / 255) | 0;
      bgra[i + 1] = ((src[i + 1] * a + 127) / 255) | 0;
      bgra[i + 2] = ((src[i] * a + 127) / 255) | 0;
      bgra[i + 3] = a;
    }
  }

  const originClientX = rect.left - pad;
  const originClientY = rect.top - pad;
  const padPx = Math.round(pad * dpr);
  const rawHotspotX = Math.round((grabClientX - originClientX) * dpr);
  const rawHotspotY = Math.round((grabClientY - originClientY) * dpr);
  const hotspotX = Math.max(padPx, Math.min(width - padPx, rawHotspotX));
  const hotspotY = Math.max(padPx, Math.min(height - padPx, rawHotspotY));

  const winScreenX = typeof window.screenX === "number" ? window.screenX : 0;
  const winScreenY = typeof window.screenY === "number" ? window.screenY : 0;
  const originScreenX = Math.round((winScreenX + originClientX) * dpr);
  const originScreenY = Math.round((winScreenY + originClientY) * dpr);

  return {
    pixelsB64: uint8ArrayToBase64(bgra),
    width,
    height,
    hotspotX,
    hotspotY,
    originScreenX,
    originScreenY,
    originClientX,
    originClientY,
  };
}

function getDragGhostIconColor(
  kind: ShelfItemKind,
  theme: ThemeMode,
  isDarkInk: boolean,
): string {
  if (theme === "spotify") return "#1DB954";
  if (theme === "dynamic") return "rgba(255, 255, 255, 0.92)";
  switch (kind) {
    case "link":
      return isDarkInk ? "#0284c7" : "#7dd3fc";
    case "image":
      return isDarkInk ? "#db2777" : "#f9a8d4";
    case "code":
      return isDarkInk ? "#047857" : "#6ee7b7";
    case "file":
      return isDarkInk ? "#4f46e5" : "#c7d2fe";
    default:
      return isDarkInk ? "#b45309" : "#fde68a";
  }
}

/**
 * Builds an off-screen themed pill element for browser HTML5 `DataTransfer.setDragImage`
 * (used in non-Tauri browser preview; Tauri runtime uses native Win32 OLE `DoDragDrop`).
 */
function createDragGhostElement(
  item: ShelfItem,
  theme: ThemeMode,
  isDarkInk: boolean,
  palette: DynamicPalette,
  sourceEl?: HTMLElement | null,
): HTMLDivElement {
  const pill = document.createElement("div");
  pill.style.position = "fixed";
  pill.style.top = "-9999px";
  pill.style.left = "-9999px";
  pill.style.pointerEvents = "none";
  pill.style.zIndex = "2147483647";
  pill.style.display = "inline-flex";
  pill.style.alignItems = "center";
  pill.style.gap = "6px";
  pill.style.height = "30px";
  pill.style.maxWidth = "168px";
  pill.style.padding = "0 12px";
  pill.style.borderRadius = "9999px";
  pill.style.fontFamily =
    '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif';
  pill.style.fontSize = "11px";
  pill.style.fontWeight = "600";
  pill.style.lineHeight = "1";
  pill.style.whiteSpace = "nowrap";
  pill.style.boxSizing = "border-box";

  const iconColor = getDragGhostIconColor(item.kind, theme, isDarkInk);

  if (theme === "spotify") {
    pill.style.background =
      "linear-gradient(164deg, rgba(24, 28, 25, 0.96) 0%, rgba(12, 14, 13, 0.98) 100%)";
    pill.style.border = "1px solid rgba(29, 185, 84, 0.78)";
    pill.style.color = "#f4f4f5";
    pill.style.boxShadow =
      "0 6px 16px rgba(0, 0, 0, 0.46), 0 0 10px rgba(29, 185, 84, 0.30), inset 0 1px 0.5px rgba(29, 185, 84, 0.42)";
  } else if (theme === "dynamic") {
    pill.style.background = `linear-gradient(145deg, ${palette.surfaceTint}, rgba(16, 18, 26, 0.94))`;
    pill.style.border = `1px solid ${palette.rim}`;
    pill.style.color = "#ffffff";
    pill.style.boxShadow = `0 6px 16px rgba(0, 0, 0, 0.42), 0 0 10px ${palette.glow}, inset 0 1px 0.5px rgba(255, 255, 255, 0.28)`;
  } else if (isDarkInk) {
    pill.style.background =
      "linear-gradient(160deg, rgba(255, 255, 255, 0.94) 0%, rgba(241, 245, 249, 0.88) 100%)";
    pill.style.border = "1px solid rgba(15, 23, 42, 0.16)";
    pill.style.color = "#0f172a";
    pill.style.boxShadow =
      "0 6px 16px rgba(15, 23, 42, 0.18), inset 0 1px 0.5px rgba(255, 255, 255, 0.85)";
  } else {
    pill.style.background =
      "linear-gradient(160deg, rgba(30, 36, 50, 0.90) 0%, rgba(18, 22, 34, 0.92) 100%)";
    pill.style.border = "1px solid rgba(255, 255, 255, 0.34)";
    pill.style.color = "#f8fafc";
    pill.style.boxShadow =
      "0 6px 16px rgba(0, 0, 0, 0.42), inset 0 1px 0.5px rgba(255, 255, 255, 0.36)";
  }

  const sourceSvg = sourceEl?.querySelector("svg");
  if (sourceSvg) {
    const clonedIcon = sourceSvg.cloneNode(true) as SVGSVGElement;
    clonedIcon.style.width = "12px";
    clonedIcon.style.height = "12px";
    clonedIcon.style.flexShrink = "0";
    clonedIcon.style.color = iconColor;
    clonedIcon.style.stroke = iconColor;
    pill.appendChild(clonedIcon);
  } else {
    const dot = document.createElement("span");
    dot.style.width = "7px";
    dot.style.height = "7px";
    dot.style.borderRadius = "9999px";
    dot.style.flexShrink = "0";
    dot.style.background = iconColor;
    pill.appendChild(dot);
  }

  const label = document.createElement("span");
  label.textContent = item.label;
  label.style.overflow = "hidden";
  label.style.textOverflow = "ellipsis";
  label.style.whiteSpace = "nowrap";

  pill.appendChild(label);
  return pill;
}

function getFloatingThemeSpec(
  theme: ThemeMode,
  isDarkInk: boolean,
  palette: DynamicPalette,
): FloatingPillThemeSpec {
  if (theme === "spotify") {
    const spotifyPillStyle: MotionStyle = {
      background:
        "linear-gradient(164deg, rgba(22, 26, 23, 0.94) 0%, rgba(12, 14, 13, 0.97) 100%)",
      boxShadow:
        "0 5px 12px -4px rgba(0, 0, 0, 0.42), 0 1px 3px -1px rgba(0, 0, 0, 0.24), inset 0 1px 0.5px rgba(29, 185, 84, 0.36), inset 0 -1px 1px rgba(255, 255, 255, 0.06)",
    };
    const spotifyClearStyle: MotionStyle = {
      background:
        "linear-gradient(164deg, rgba(22, 26, 23, 0.93) 0%, rgba(12, 14, 13, 0.96) 100%)",
      boxShadow:
        "0 5px 11px -4px rgba(0, 0, 0, 0.38), 0 1px 2px -1px rgba(0, 0, 0, 0.22), inset 0 1px 0.5px rgba(29, 185, 84, 0.28)",
    };
    const spotifyBeaconStyle: MotionStyle = {
      background:
        "linear-gradient(164deg, rgba(22, 26, 23, 0.95) 0%, rgba(12, 14, 13, 0.98) 100%)",
      boxShadow:
        "0 6px 14px -4px rgba(0, 0, 0, 0.44), 0 0 12px -3px rgba(29, 185, 84, 0.32), inset 0 1px 0.5px rgba(29, 185, 84, 0.45)",
    };
    return {
      useLiveLiquidGlass: false,
      pillClass:
        "border-[#1DB954]/45 bg-[#141715]/95 hover:border-[#1DB954]/85 hover:brightness-110 active:opacity-90",
      pillStyle: spotifyPillStyle,
      textClass: "text-zinc-100",
      actionBtnClass: "text-zinc-400 hover:bg-[#1DB954]/20 hover:text-[#1DB954]",
      clearBtnClass:
        "border-[#1DB954]/35 bg-[#141715]/95 text-zinc-400 hover:border-rose-400/70 hover:bg-rose-500/20 hover:text-rose-300 active:opacity-90",
      clearBtnStyle: spotifyClearStyle,
      beaconClass: "border-[#1DB954]/75 bg-[#141715]/95 text-[#1DB954]",
      beaconStyle: spotifyBeaconStyle,
      ringColor: "border-[#1DB954]/80",
      enterInitial: { opacity: 0, scale: 0.9, y: -4 },
      exitState: { opacity: 0, scale: 0.82, y: -3 },
      enterTransition: { duration: 0.16, ease: CRISP_EASE },
      exitTransition: { duration: 0.14, ease: [0.4, 0, 1, 1] },
      layoutTransition: SPOTIFY_LAYOUT_SPRING,
    };
  }

  if (theme === "dynamic") {
    const dynStyle: MotionStyle = {
      background: `linear-gradient(145deg, ${palette.surfaceTint}, rgba(16, 18, 26, 0.90))`,
      borderColor: palette.rim,
      boxShadow: `0 5px 12px -4px rgba(0, 0, 0, 0.32), 0 1px 3px -1px rgba(0, 0, 0, 0.18), 0 0 10px -4px ${palette.glow}, inset 0 1px 0.5px rgba(255, 255, 255, 0.24)`,
    };
    return {
      useLiveLiquidGlass: false,
      pillClass: "hover:brightness-110 active:opacity-90",
      pillStyle: dynStyle,
      textClass: "text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.45)]",
      actionBtnClass: "text-white/75 hover:bg-white/20 hover:text-white",
      clearBtnClass: "text-white/75 hover:text-rose-200 hover:brightness-110 active:opacity-90",
      clearBtnStyle: dynStyle,
      beaconClass: "text-white",
      beaconStyle: {
        background: `linear-gradient(145deg, ${palette.surfaceTint}, rgba(16, 18, 26, 0.92))`,
        borderColor: palette.primary,
        boxShadow: `0 6px 14px -4px rgba(0, 0, 0, 0.40), 0 0 12px -3px ${palette.glow}, inset 0 1px 0.5px rgba(255, 255, 255, 0.28)`,
      },
      ringColor: "border-white/75",
      enterInitial: { opacity: 0, scale: 0.84, y: -4 },
      exitState: { opacity: 0, scale: 0.74, y: -3 },
      enterTransition: { duration: 0.22, ease: SILKY_EASE },
      exitTransition: { duration: 0.16, ease: EXIT_EASE },
      layoutTransition: DYNAMIC_LAYOUT_SPRING,
    };
  }

  // Apple Liquid Glass (SKILL.md §1-§6)
  return {
    useLiveLiquidGlass: true,
    pillClass: "",
    textClass: "lg-text-primary",
    actionBtnClass: isDarkInk
      ? "lg-text-secondary hover:bg-slate-900/15 hover:text-slate-900"
      : "lg-text-secondary hover:bg-white/20 hover:text-white",
    clearBtnClass: isDarkInk
      ? "lg-text-secondary hover:text-rose-600"
      : "lg-text-secondary hover:text-rose-300",
    beaconClass: isDarkInk ? "text-sky-700" : "text-sky-200",
    ringColor: "border-sky-400/80",
    enterInitial: { opacity: 0, scale: 0.78, y: -4 },
    exitState: { opacity: 0, scale: 0.68, y: -3 },
    enterTransition: { type: "spring", stiffness: 420, damping: 32, mass: 0.78 },
    exitTransition: { duration: 0.17, ease: EXIT_EASE },
    layoutTransition: LIQUID_LAYOUT_SPRING,
  };
}

export interface DropShelfPocketProps {
  enabled: boolean;
  theme: ThemeMode;
  inkMode: InkMode;
  language?: AppLanguage;
  palette: DynamicPalette;
  paused?: boolean;
  motionNonce?: number;
  externalDragOver: boolean;
  externalDropEvent: { id: number; items: ShelfItem[] } | null;
  onKeepExpanded?: () => void;
  onMouseLeave?: () => void;
  onInternalDragChange?: (dragging: boolean) => void;
  onDropCompleted?: () => void;
  onVisibleChange?: (visible: boolean) => void;
}

export const DropShelfPocket: React.FC<DropShelfPocketProps> = React.memo(({
  enabled,
  theme,
  inkMode,
  language,
  palette,
  paused = false,
  motionNonce = 0,
  externalDragOver,
  externalDropEvent,
  onKeepExpanded,
  onMouseLeave,
  onInternalDragChange,
  onDropCompleted,
  onVisibleChange,
}) => {
  const t = useI18n(language);
  const prefersReducedMotion = useReducedMotion();
  const [items, setItems] = useState<ShelfItem[]>(() => loadShelfItemsFromStorage());
  const [localDragOver, setLocalDragOver] = useState(false);
  const [pulseTarget, setPulseTarget] = useState<{ seq: number; itemId: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [isExiting, setIsExiting] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [frozenExitWidth, setFrozenExitWidth] = useState(0);
  const [layoutNonce, setLayoutNonce] = useState(0);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [overflowBudgetPx, setOverflowBudgetPx] = useState(356);
  const [scrollEdges, setScrollEdges] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });
  const [pointerInside, setPointerInside] = useState(false);
  const [focusInside, setFocusInside] = useState(false);

  const lastDropIdRef = useRef<number>(0);
  const pulseSeqRef = useRef<number>(0);
  const copiedTimerRef = useRef<number | null>(null);
  const pulseClearTimerRef = useRef<number | null>(null);
  const draggingIdRef = useRef<string | null>(null);
  const internalDragCooldownUntilRef = useRef<number>(0);
  const pointerDragCandidateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    item: ShelfItem;
    captureEl: HTMLElement;
    rect: DOMRect;
    startedNativeDrag: boolean;
  } | null>(null);
  const itemsCountRef = useRef<number>(items.length);
  itemsCountRef.current = items.length;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const inTauri = isTauriRuntime();

  useEffect(() => {
    saveShelfItemsToStorage(items);
  }, [items]);

  useEffect(() => {
    onVisibleChange?.(enabled && items.length > 0);
  }, [enabled, items.length, onVisibleChange]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (pulseClearTimerRef.current !== null) window.clearTimeout(pulseClearTimerRef.current);
    };
  }, []);

  const syncHorizontalScrollEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setScrollEdges((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 2) {
      setScrollEdges((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const nextLeft = el.scrollLeft > 2;
    const nextRight = el.scrollLeft < maxScroll - 2;
    setScrollEdges((prev) =>
      prev.left === nextLeft && prev.right === nextRight
        ? prev
        : { left: nextLeft, right: nextRight },
    );
  }, []);

  useLayoutEffect(() => {
    if (!enabled || items.length === 0) {
      setHasOverflow(false);
      setScrollEdges({ left: false, right: false });
      return;
    }
    const checkOverflow = () => {
      const trackEl = trackRef.current;
      if (!trackEl) return;
      const vpW = typeof window !== "undefined" ? window.innerWidth : undefined;
      const { hasOverflow: next, budgetWidth } = computeDropShelfOverflow(
        trackEl.offsetWidth,
        vpW,
      );
      setOverflowBudgetPx((prev) => (prev === budgetWidth ? prev : budgetWidth));
      setHasOverflow((prev) => (prev === next ? prev : next));
      if (!next && scrollRef.current && scrollRef.current.scrollLeft !== 0) {
        scrollRef.current.scrollLeft = 0;
      }
      window.requestAnimationFrame(syncHorizontalScrollEdges);
    };
    checkOverflow();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(checkOverflow);
    if (trackRef.current) ro.observe(trackRef.current);
    window.addEventListener("resize", checkOverflow);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", checkOverflow);
    };
  }, [enabled, items, syncHorizontalScrollEdges]);

  const pushItems = useCallback(
    (incoming: readonly ShelfItem[]) => {
      if (incoming.length === 0) return;
      setIsExiting(false);
      setClearingAll(false);
      setFrozenExitWidth(0);
      setItems((prev) => addShelfItems(prev, incoming));
      setLayoutNonce((n) => n + 1);
      pulseSeqRef.current += 1;
      const seq = pulseSeqRef.current;
      const headId = incoming[0]?.id ?? "";
      if (headId) {
        setPulseTarget({ seq, itemId: headId });
        if (pulseClearTimerRef.current !== null) {
          window.clearTimeout(pulseClearTimerRef.current);
        }
        pulseClearTimerRef.current = window.setTimeout(() => {
          setPulseTarget((cur) => (cur?.seq === seq ? null : cur));
          pulseClearTimerRef.current = null;
        }, 420);
      }
      onDropCompleted?.();
    },
    [onDropCompleted],
  );

  useEffect(() => {
    if (!externalDropEvent || externalDropEvent.id === lastDropIdRef.current) return;
    lastDropIdRef.current = externalDropEvent.id;
    pushItems(externalDropEvent.items);
  }, [externalDropEvent, pushItems]);

  // Allow explicit Ctrl+V / Cmd+V manual paste while hovering or focusing a floating item
  useEffect(() => {
    if (!enabled || (!pointerInside && !focusInside)) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const pasted = e.clipboardData?.getData("text/plain")?.trim() ?? "";
      if (!pasted) return;
      e.preventDefault();
      const created = createShelfItemFromTextOrUrl(pasted);
      if (created) {
        pushItems([created]);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [enabled, pointerInside, focusInside, pushItems]);

  const triggerCopyItem = useCallback(
    (item: ShelfItem) => {
      onKeepExpanded?.();
      navigator.clipboard?.writeText(item.value).catch(() => {});
      setCopiedId(item.id);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
        copiedTimerRef.current = null;
      }, 1100);
    },
    [onKeepExpanded],
  );

  const launchNativeDrag = useCallback(
    (item: ShelfItem, rect: DOMRect, grabClientX: number, grabClientY: number) => {
      if (draggingIdRef.current !== null) return;
      draggingIdRef.current = item.id;
      setDraggingId(item.id);
      onInternalDragChange?.(true);

      const bubble = renderDragBubbleCanvas(
        item,
        rect,
        grabClientX,
        grabClientY,
        theme,
        inkMode === "dark",
        palette,
      );

      invoke<NativeDragResult>("start_shelf_native_drag", {
        kind: item.kind,
        value: item.value,
        pixelsB64: bubble?.pixelsB64 ?? null,
        width: bubble?.width ?? 0,
        height: bubble?.height ?? 0,
        hotspotX: bubble?.hotspotX ?? 0,
        hotspotY: bubble?.hotspotY ?? 0,
        originScreenX: bubble?.originScreenX ?? 0,
        originScreenY: bubble?.originScreenY ?? 0,
        originClientX: bubble?.originClientX ?? null,
        originClientY: bubble?.originClientY ?? null,
        reducedMotion: Boolean(prefersReducedMotion),
      })
        .then((res) => {
          if (res?.status === "dropped" || res?.status === "pasted") {
            setClearingAll(false);
            if (itemsCountRef.current <= 1) {
              setFrozenExitWidth(trackRef.current?.offsetWidth ?? 0);
              setIsExiting(true);
            }
            setItems((prev) => removeShelfItem(prev, item.id));
            setLayoutNonce((n) => n + 1);
          }
        })
        .catch(() => {})
        .finally(() => {
          draggingIdRef.current = null;
          setDraggingId(null);
          internalDragCooldownUntilRef.current = performance.now() + 260;
          onInternalDragChange?.(false);
        });
    },
    [inkMode, onInternalDragChange, palette, prefersReducedMotion, theme],
  );

  // Global window pointer move/up listeners for Tauri native drag-out threshold detection
  useEffect(() => {
    if (!inTauri || !enabled) return;

    const releaseCaptureSafe = (el: HTMLElement, pointerId: number) => {
      try {
        if (el.hasPointerCapture(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if pointer capture was already lost
      }
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      const cand = pointerDragCandidateRef.current;
      if (!cand || cand.pointerId !== e.pointerId || cand.startedNativeDrag) return;
      const dx = e.clientX - cand.startX;
      const dy = e.clientY - cand.startY;
      if (dx * dx + dy * dy >= DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) {
        cand.startedNativeDrag = true;
        pointerDragCandidateRef.current = null;
        releaseCaptureSafe(cand.captureEl, e.pointerId);
        launchNativeDrag(cand.item, cand.rect, cand.startX, cand.startY);
      }
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      const cand = pointerDragCandidateRef.current;
      if (!cand || cand.pointerId !== e.pointerId) return;
      pointerDragCandidateRef.current = null;
      releaseCaptureSafe(cand.captureEl, e.pointerId);
      if (!cand.startedNativeDrag) {
        triggerCopyItem(cand.item);
      }
    };

    const handleWindowPointerCancel = (e: PointerEvent) => {
      const cand = pointerDragCandidateRef.current;
      if (cand && cand.pointerId === e.pointerId) {
        pointerDragCandidateRef.current = null;
        releaseCaptureSafe(cand.captureEl, e.pointerId);
      }
    };

    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerCancel);
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerCancel);
    };
  }, [inTauri, enabled, launchNativeDrag, triggerCopyItem]);

  if (!enabled) return null;

  const isMagnetActive = externalDragOver || localDragOver;
  const showBeacon = items.length === 0 && isMagnetActive;
  const isEmptyAndIdle = items.length === 0 && !isMagnetActive && !isExiting;
  const keepTrackHeight = items.length > 0 || isExiting || showBeacon;

  const isDarkInk = inkMode === "dark";
  const spec = getFloatingThemeSpec(theme, isDarkInk, palette);
  const chipMotionNonce = motionNonce + layoutNonce * 7;

  const handleOpenItem = (e: React.MouseEvent, item: ShelfItem) => {
    e.stopPropagation();
    onKeepExpanded?.();
    if (inTauri) {
      invoke("open_shelf_item", { target: item.value }).catch(() => {});
      return;
    }
    if (isHttpUrl(item.value)) {
      window.open(item.value, "_blank", "noopener,noreferrer");
    }
  };

  const handleRemoveItem = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    onKeepExpanded?.();
    setClearingAll(false);
    if (items.length <= 1) {
      setFrozenExitWidth(trackRef.current?.offsetWidth ?? 0);
      setIsExiting(true);
    }
    setItems((prev) => removeShelfItem(prev, id));
    setLayoutNonce((n) => n + 1);
  };

  const handleClearAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    onKeepExpanded?.();
    if (items.length > 0) {
      setFrozenExitWidth(trackRef.current?.offsetWidth ?? 0);
      setClearingAll(true);
      setIsExiting(true);
    }
    setItems([]);
    setLayoutNonce((n) => n + 1);
  };

  const handleWheelScroll = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.currentTarget.scrollWidth <= e.currentTarget.clientWidth) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.scrollLeft += Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    syncHorizontalScrollEdges();
  };

  // SKILL.md §5.3: Directional horizontal scroll edge dissolution
  const horizontalMaskImage = (() => {
    if (!hasOverflow || (!scrollEdges.left && !scrollEdges.right)) return undefined;
    const leftStops = scrollEdges.left
      ? "transparent 0px, rgba(0,0,0,0.025) 6px, rgba(0,0,0,0.21) 12px, rgba(0,0,0,0.91) 19px, black 22px"
      : "black 0px";
    const rightStops = scrollEdges.right
      ? "black calc(100% - 22px), rgba(0,0,0,0.91) calc(100% - 19px), rgba(0,0,0,0.21) calc(100% - 12px), rgba(0,0,0,0.025) calc(100% - 6px), transparent 100%"
      : "black 100%";
    return `linear-gradient(to right, ${leftStops}, ${rightStops})`;
  })();

  const instantTransition: Transition = { duration: 0.08 };

  return (
    <div
      ref={rootRef}
      data-testid="drop-shelf-pocket"
      onMouseEnter={() => {
        setPointerInside(true);
        onKeepExpanded?.();
      }}
      onPointerMove={() => {
        onKeepExpanded?.();
      }}
      onMouseLeave={() => {
        setPointerInside(false);
        setLocalDragOver(false);
        onMouseLeave?.();
      }}
      onFocus={() => setFocusInside(true)}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
          setFocusInside(false);
        }
      }}
      onDragOver={(e) => {
        if (
          Array.from(e.dataTransfer.types).includes(INTERNAL_SHELF_DRAG_MIME) ||
          draggingIdRef.current !== null ||
          performance.now() < internalDragCooldownUntilRef.current
        ) {
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!localDragOver) setLocalDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
          setLocalDragOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setLocalDragOver(false);
        if (
          Array.from(e.dataTransfer.types).includes(INTERNAL_SHELF_DRAG_MIME) ||
          draggingIdRef.current !== null ||
          performance.now() < internalDragCooldownUntilRef.current
        ) {
          return;
        }
        const dropped = extractShelfItemsFromDataTransfer(e.dataTransfer);
        if (dropped.length > 0) pushItems(dropped);
      }}
      style={hasOverflow ? { width: overflowBudgetPx } : undefined}
      className={`relative z-10 max-w-[356px] shrink-0 overflow-visible ${
        hasOverflow ? "" : "w-fit"
      } ${isEmptyAndIdle ? "pointer-events-none" : ""}`}
    >
      {/* Shared single-row height container: Beacon renders as an absolute overlay
          so transitioning 0 -> 1 item NEVER causes a 40px vertical jump! */}
      <div
        ref={scrollRef}
        onScroll={syncHorizontalScrollEdges}
        onWheel={handleWheelScroll}
        style={
          horizontalMaskImage
            ? {
                maskImage: horizontalMaskImage,
                WebkitMaskImage: horizontalMaskImage,
              }
            : undefined
        }
        className={`capsule-no-scrollbar relative flex items-center ${
          keepTrackHeight
            ? `-mx-5 -my-6 min-h-[34px] px-5 py-6 ${
                hasOverflow ? "overflow-x-auto" : "overflow-visible"
              }`
            : "h-0 min-h-0 overflow-visible"
        }`}
      >
        {/* Active drag beacon overlaid inside the exact same vertical slot (zero layout shift) */}
        <AnimatePresence>
          {showBeacon && (
            <motion.div
              key="drop-shelf-beacon"
              data-capsule-hit-region="true"
              data-capsule-hit-kind="drop-shelf"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.88 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
              transition={prefersReducedMotion ? instantTransition : spec.enterTransition}
              className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
            >
              {spec.useLiveLiquidGlass ? (
                <LiquidGlassSurface
                  theme="liquid-glass"
                  surfaceVariant="chip"
                  materialTier="regular-small"
                  inkModeOverride={inkMode}
                  dynamicPalette={palette}
                  borderRadius={15}
                  bezelWidth={7.5}
                  refractionScale={24}
                  frostRadius={2.6}
                  paused={paused}
                  motionNonce={chipMotionNonce}
                  disableRefraction
                  className="h-[30px] rounded-full px-3.5"
                >
                  <div
                    className={`flex h-[30px] items-center gap-1.5 text-[11px] font-medium ${spec.beaconClass}`}
                  >
                    <Inbox className="h-3.5 w-3.5 shrink-0" />
                    <span className="whitespace-nowrap">{t.dropShelf.dropActiveHint}</span>
                  </div>
                </LiquidGlassSurface>
              ) : (
                <div
                  style={spec.beaconStyle as React.CSSProperties | undefined}
                  className={`flex h-[30px] items-center gap-1.5 rounded-full border px-3.5 text-[11px] font-medium ${spec.beaconClass}`}
                >
                  <Inbox className="h-3.5 w-3.5 shrink-0" />
                  <span className="whitespace-nowrap">{t.dropShelf.dropActiveHint}</span>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <div
          ref={trackRef}
          style={
            isExiting && items.length === 0 && frozenExitWidth > 0
              ? { minWidth: frozenExitWidth }
              : showBeacon && items.length === 0
                ? { minWidth: 164 }
                : undefined
          }
          className={`relative flex w-max items-center gap-2 ${
            keepTrackHeight ? "min-h-[30px]" : ""
          }`}
        >
          <AnimatePresence
            initial={false}
            mode="popLayout"
            onExitComplete={() => {
              if (itemsCountRef.current === 0) {
                setIsExiting(false);
                setClearingAll(false);
                setFrozenExitWidth(0);
              }
            }}
          >
            {items.map((item, idx) => {
              const isCopied = copiedId === item.id;
              const showCheck = isCopied;
              const isDragging = draggingId === item.id;
              const isPulsing = pulseTarget?.itemId === item.id;
              const openable = canOpenShelfItem(item);

              const ghostSlotClass =
                theme === "spotify"
                  ? "border-[#1DB954]/55 bg-[#141715]/30"
                  : theme === "dynamic"
                    ? "border-white/45 bg-black/20"
                    : isDarkInk
                      ? "border-slate-900/35 bg-slate-900/[0.06]"
                      : "border-white/45 bg-white/[0.07]";

              const chipExitTransition: Transition = prefersReducedMotion
                ? instantTransition
                : clearingAll
                  ? { ...spec.exitTransition, delay: idx * 0.025 }
                  : spec.exitTransition;

              const chipInner = (
                <div
                  className={`flex h-[30px] max-w-[156px] select-none items-center gap-0.5 pl-2.5 pr-1 ${
                    isDragging ? "pointer-events-none opacity-0" : ""
                  }`}
                >
                  {/* Unified drag + click pill body (no nested <button> trapping HTML5/pointer drag) */}
                  <div
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        triggerCopyItem(item);
                      }
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!inTauri) {
                        triggerCopyItem(item);
                      }
                    }}
                    aria-label={`${t.dropShelf.copyTooltip} ${item.label}`}
                    title={`${t.dropShelf.copyTooltip}: ${item.value}`}
                    className={`flex h-full min-w-0 flex-1 items-center gap-1.5 text-[10.5px] font-medium outline-none ${spec.textClass}`}
                  >
                    <span className="relative flex h-3 w-3 shrink-0 items-center justify-center">
                      <AnimatePresence mode="wait" initial={false}>
                        {showCheck ? (
                          <motion.span
                            key="check"
                            initial={
                              prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.4, rotate: -18 }
                            }
                            animate={{ opacity: 1, scale: 1, rotate: 0 }}
                            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
                            transition={
                              prefersReducedMotion
                                ? instantTransition
                                : { type: "spring", stiffness: 520, damping: 24 }
                            }
                            className="flex items-center justify-center"
                          >
                            <Check
                              className={`h-3 w-3 ${
                                theme === "spotify"
                                  ? "text-[#1DB954]"
                                  : isDarkInk
                                    ? "text-emerald-700"
                                    : "text-emerald-300"
                              }`}
                            />
                          </motion.span>
                        ) : (
                          <motion.span
                            key="icon"
                            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
                            transition={{ duration: 0.12 }}
                            className="flex items-center justify-center"
                          >
                            {renderKindIcon(item.kind, theme, isDarkInk)}
                          </motion.span>
                        )}
                      </AnimatePresence>
                    </span>
                    <span className="truncate whitespace-nowrap">{item.label}</span>
                  </div>

                  {openable && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => handleOpenItem(e, item)}
                      aria-label={t.dropShelf.openTooltip}
                      title={t.dropShelf.openTooltip}
                      className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${spec.actionBtnClass}`}
                    >
                      {item.kind === "link" ? (
                        <ExternalLink className="h-2.5 w-2.5" />
                      ) : (
                        <FolderOpen className="h-2.5 w-2.5" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => handleRemoveItem(e, item.id)}
                    aria-label={t.dropShelf.removeLabel(item.label)}
                    title={t.dropShelf.removeLabel(item.label)}
                    className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${spec.actionBtnClass}`}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              );

              return (
                <motion.div
                  key={item.id}
                  layout="position"
                  data-capsule-hit-region="true"
                  data-capsule-hit-kind="drop-shelf-item"
                  initial={prefersReducedMotion ? { opacity: 0 } : spec.enterInitial}
                  animate={{
                    opacity: 1,
                    scale: 1,
                    y: isMagnetActive ? -1 : 0,
                  }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0, transition: instantTransition }
                      : { ...spec.exitState, transition: chipExitTransition }
                  }
                  transition={
                    prefersReducedMotion
                      ? instantTransition
                      : {
                          ...spec.enterTransition,
                          layout: spec.layoutTransition,
                        }
                  }
                  onPointerDown={
                    inTauri
                      ? (e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onKeepExpanded?.();
                          const captureEl = e.currentTarget;
                          const rect = captureEl.getBoundingClientRect();
                          try {
                            captureEl.setPointerCapture(e.pointerId);
                          } catch {
                            // Ignore if synthetic event lacks active pointer
                          }
                          pointerDragCandidateRef.current = {
                            pointerId: e.pointerId,
                            startX: e.clientX,
                            startY: e.clientY,
                            item,
                            captureEl,
                            rect,
                            startedNativeDrag: false,
                          };
                        }
                      : undefined
                  }
                  draggable={!inTauri}
                  onDragStart={
                    !inTauri
                      ? (e) => {
                          const ev = e as unknown as React.DragEvent<HTMLDivElement>;
                          draggingIdRef.current = item.id;
                          setDraggingId(item.id);
                          onInternalDragChange?.(true);
                          if (ev.dataTransfer) {
                            ev.dataTransfer.effectAllowed = "copyMove";
                            ev.dataTransfer.setData("text/plain", item.value);
                            if (item.kind === "link") {
                              ev.dataTransfer.setData("text/uri-list", item.value);
                            }
                            ev.dataTransfer.setData(INTERNAL_SHELF_DRAG_MIME, item.id);
                            if (typeof document !== "undefined" && ev.dataTransfer.setDragImage) {
                              const ghostEl = createDragGhostElement(
                                item,
                                theme,
                                isDarkInk,
                                palette,
                                ev.currentTarget,
                              );
                              document.body.appendChild(ghostEl);
                              const rect = ghostEl.getBoundingClientRect();
                              ev.dataTransfer.setDragImage(
                                ghostEl,
                                Math.max(16, Math.round(rect.width / 2)),
                                Math.max(12, Math.round(rect.height / 2)),
                              );
                              window.requestAnimationFrame(() => {
                                ghostEl.remove();
                              });
                            }
                          }
                        }
                      : undefined
                  }
                  onDragEnd={
                    !inTauri
                      ? () => {
                          draggingIdRef.current = null;
                          setDraggingId(null);
                          internalDragCooldownUntilRef.current = performance.now() + 250;
                          onInternalDragChange?.(false);
                        }
                      : undefined
                  }
                  title={item.value}
                  className="relative shrink-0 cursor-grab active:cursor-grabbing"
                >
                  {/* Tightly chip-bound magnetic capture shockwave ring */}
                  <AnimatePresence>
                    {isPulsing && !prefersReducedMotion && (
                      <motion.span
                        key={`ring-${pulseTarget?.seq ?? 0}`}
                        aria-hidden="true"
                        initial={{ opacity: 0.72, scale: 0.94 }}
                        animate={{ opacity: 0, scale: 1.16 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.36, ease: CRISP_EASE }}
                        className={`pointer-events-none absolute -inset-0.5 rounded-full border ${spec.ringColor}`}
                      />
                    )}
                  </AnimatePresence>

                  {isDragging ? (
                    <div
                      aria-hidden="true"
                      className={`h-[30px] rounded-full border border-dashed opacity-[0.36] ${ghostSlotClass}`}
                    >
                      {chipInner}
                    </div>
                  ) : spec.useLiveLiquidGlass ? (
                    <LiquidGlassSurface
                      theme="liquid-glass"
                      surfaceVariant="chip"
                      materialTier="regular-small"
                      inkModeOverride={inkMode}
                      dynamicPalette={palette}
                      borderRadius={15}
                      bezelWidth={7}
                      refractionScale={24}
                      frostRadius={2.6}
                      paused={paused}
                      motionNonce={chipMotionNonce}
                      disableRefraction
                      className="h-[30px] rounded-full"
                    >
                      {chipInner}
                    </LiquidGlassSurface>
                  ) : (
                    <div
                      style={spec.pillStyle as React.CSSProperties | undefined}
                      className={`h-[30px] rounded-full border transition-[border-color,box-shadow,filter] duration-150 ${spec.pillClass}`}
                    >
                      {chipInner}
                    </div>
                  )}
                </motion.div>
              );
            })}

            {/* Detached floating clear-all droplet */}
            {items.length > 0 && (
              <motion.div
                key="drop-shelf-clear"
                layout="position"
                data-capsule-hit-region="true"
                data-capsule-hit-kind="drop-shelf-item"
                initial={prefersReducedMotion ? { opacity: 0 } : spec.enterInitial}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: instantTransition }
                    : {
                        ...spec.exitState,
                        transition: clearingAll
                          ? { ...spec.exitTransition, delay: items.length * 0.025 }
                          : spec.exitTransition,
                      }
                }
                transition={
                  prefersReducedMotion
                    ? instantTransition
                    : {
                        ...spec.enterTransition,
                        layout: spec.layoutTransition,
                      }
                }
                className="shrink-0"
              >
                {spec.useLiveLiquidGlass ? (
                  <LiquidGlassSurface
                    theme="liquid-glass"
                    surfaceVariant="chip"
                    materialTier="regular-small"
                    inkModeOverride={inkMode}
                    dynamicPalette={palette}
                    borderRadius={14}
                    bezelWidth={6.5}
                    refractionScale={22}
                    frostRadius={2.4}
                    paused={paused}
                    motionNonce={chipMotionNonce}
                    disableRefraction
                    className="h-[28px] w-[28px] rounded-full"
                  >
                    <button
                      type="button"
                      onClick={handleClearAll}
                      aria-label={t.dropShelf.clearAllTooltip}
                      title={t.dropShelf.clearAllTooltip}
                      className={`flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-full transition-colors ${spec.clearBtnClass}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </LiquidGlassSurface>
                ) : (
                  <button
                    type="button"
                    onClick={handleClearAll}
                    aria-label={t.dropShelf.clearAllTooltip}
                    title={t.dropShelf.clearAllTooltip}
                    style={spec.clearBtnStyle as React.CSSProperties | undefined}
                    className={`flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-full border transition-colors ${spec.clearBtnClass}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
});

DropShelfPocket.displayName = "DropShelfPocket";
