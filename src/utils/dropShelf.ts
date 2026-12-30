/**
 * Pure state, classification, parsing, and persistence helpers for the
 * Capsule_P Magnetic Drop Shelf Pocket.
 * Decoupled from `labPhysics.ts` and React/DOM so every rule is unit-tested.
 */

export type ShelfItemKind = "file" | "image" | "link" | "code" | "text";

export interface ShelfItem {
  id: string;
  kind: ShelfItemKind;
  label: string;
  value: string;
  createdAt: number;
}

export const MAX_SHELF_ITEMS = 5;
export const MAX_DROPPED_FILES = 16;
export const MAX_SHELF_TEXT_LENGTH = 65_536;
export const DROP_SHELF_STORAGE_KEY = "capsule_p_drop_shelf_v2";
export const LEGACY_DROP_SHELF_STORAGE_KEY = "capsule_p_drop_shelf_v1";
export const INTERNAL_SHELF_DRAG_MIME = "application/x-capsule-shelf-id";

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|ico|avif|heic)$/i;
const CODE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|kt|cs|cpp|c|h|hpp|json|toml|ya?ml|css|scss|html|xml|sql|sh|ps1|bat)$/i;
const VALID_KINDS = new Set<ShelfItemKind>(["file", "image", "link", "code", "text"]);

export function isWindowsAbsolutePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) return false;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  if (/^\\\\[^\\/\s]+[\\/][^\\/\s]+/.test(trimmed)) return true;
  return false;
}

export function isHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\s\0]/.test(trimmed)) return false;
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function extractBasename(filePath: string): string {
  const trimmed = filePath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return filePath.trim();
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export function inferShelfItemKind(
  value: string,
  opts?: { isFile?: boolean; mimeType?: string },
): ShelfItemKind {
  const trimmed = value.trim();
  const mime = opts?.mimeType?.toLowerCase() ?? "";
  const isFile = Boolean(opts?.isFile || isWindowsAbsolutePath(trimmed));

  if (mime.startsWith("image/") || IMAGE_EXT_RE.test(trimmed)) {
    return "image";
  }
  if (isFile) {
    if (CODE_EXT_RE.test(trimmed)) return "code";
    return "file";
  }
  if (isHttpUrl(trimmed)) {
    return "link";
  }
  if (/[{}();=>]|cargo |npm |git |const |let |function |fn |pub fn |import /i.test(trimmed)) {
    return "code";
  }
  return "text";
}

function truncateLabel(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

export function summarizeShelfLabel(value: string, kind: ShelfItemKind): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) return "Item";

  if (kind === "file" || kind === "image" || isWindowsAbsolutePath(clean)) {
    return truncateLabel(extractBasename(clean), 18);
  }

  if (kind === "link" && isHttpUrl(clean)) {
    try {
      const u = new URL(clean);
      const path = u.pathname === "/" ? "" : u.pathname;
      const compact = `${u.hostname.replace(/^www\./, "")}${path}`;
      return truncateLabel(compact, 20);
    } catch {
      // fall through to plain truncation
    }
  }

  return truncateLabel(clean, 16);
}

function makeShelfId(prefix: string, now: number, salt: string): string {
  let hash = 2166136261;
  for (let i = 0; i < salt.length; i += 1) {
    hash ^= salt.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16);
  return `${prefix}-${now}-${hex}`;
}

export function createShelfItemFromPath(filePath: string, now = Date.now()): ShelfItem | null {
  const value = filePath.trim();
  if (!value || value.includes("\0")) return null;
  const kind = inferShelfItemKind(value, { isFile: true });
  return {
    id: makeShelfId("path", now, value),
    kind,
    label: summarizeShelfLabel(value, kind),
    value,
    createdAt: now,
  };
}

export function createShelfItemFromTextOrUrl(
  raw: string,
  now = Date.now(),
): ShelfItem | null {
  const value = raw.trim().slice(0, MAX_SHELF_TEXT_LENGTH);
  if (!value || value.includes("\0")) return null;

  if (isWindowsAbsolutePath(value)) {
    return createShelfItemFromPath(value, now);
  }

  const kind = inferShelfItemKind(value);
  return {
    id: makeShelfId(kind === "link" ? "link" : "text", now, value),
    kind,
    label: summarizeShelfLabel(value, kind),
    value,
    createdAt: now,
  };
}

function shelfValueKey(value: string): string {
  const trimmed = value.trim();
  if (isHttpUrl(trimmed)) {
    try {
      return new URL(trimmed).href;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function addShelfItems(
  existing: readonly ShelfItem[],
  incoming: readonly ShelfItem[],
  maxItems = MAX_SHELF_ITEMS,
): ShelfItem[] {
  const limit = Math.max(1, maxItems);
  const validIncoming = incoming.filter((item) => item && item.value.trim().length > 0);
  if (validIncoming.length === 0) return existing.slice(0, limit);

  const seenValues = new Set<string>();
  const merged: ShelfItem[] = [];

  for (const item of validIncoming) {
    const trimmed = item.value.trim();
    const key = shelfValueKey(trimmed);
    if (seenValues.has(key)) continue;
    seenValues.add(key);
    merged.push({ ...item, value: trimmed });
  }
  for (const item of existing) {
    const trimmed = item.value.trim();
    const key = shelfValueKey(trimmed);
    if (!trimmed || seenValues.has(key)) continue;
    seenValues.add(key);
    merged.push(item);
  }

  return merged.slice(0, limit);
}

export function removeShelfItem(
  existing: readonly ShelfItem[],
  id: string,
): ShelfItem[] {
  return existing.filter((item) => item.id !== id);
}

export function parseStoredShelfItems(raw: string | null): ShelfItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ShelfItem[] = [];
    const seen = new Set<string>();
    for (const candidate of parsed) {
      if (!candidate || typeof candidate !== "object") continue;
      const item = candidate as Record<string, unknown>;
      if (
        typeof item.id !== "string" ||
        typeof item.label !== "string" ||
        typeof item.value !== "string" ||
        typeof item.kind !== "string" ||
        !VALID_KINDS.has(item.kind as ShelfItemKind)
      ) {
        continue;
      }
      const value = item.value.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push({
        id: item.id,
        kind: item.kind as ShelfItemKind,
        label: item.label.trim() || summarizeShelfLabel(value, item.kind as ShelfItemKind),
        value,
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
          ? item.createdAt
          : 0,
      });
      if (out.length >= MAX_SHELF_ITEMS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function loadShelfItemsFromStorage(): ShelfItem[] {
  if (typeof window === "undefined") return [];
  try {
    // Purge legacy v1 key so pre-fix clipboard/sample entries never leak back.
    window.localStorage.removeItem(LEGACY_DROP_SHELF_STORAGE_KEY);
    return parseStoredShelfItems(window.localStorage.getItem(DROP_SHELF_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveShelfItemsToStorage(items: readonly ShelfItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DROP_SHELF_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export function canOpenShelfItem(item: ShelfItem): boolean {
  return isHttpUrl(item.value) || isWindowsAbsolutePath(item.value);
}

export interface NativeShelfDropPayloadLike {
  paths?: string[] | null;
  url?: string | null;
  text?: string | null;
}

/**
 * Extracts shelf items from a native Win32 OLE drop payload with strict priority:
 * paths > url > text.
 * Browsers routinely populate BOTH `UniformResourceLocatorW` (url) AND `CF_UNICODETEXT`
 * (anchor title or URL string) for a single dragged link; preferring `url` exclusively
 * prevents a single dragged link from creating two duplicate/split items.
 */
export function extractShelfItemsFromNativePayload(
  payload: NativeShelfDropPayloadLike | null | undefined,
  now = Date.now(),
): ShelfItem[] {
  if (!payload) return [];

  if (Array.isArray(payload.paths) && payload.paths.length > 0) {
    const pathItems: ShelfItem[] = [];
    payload.paths.forEach((p, idx) => {
      const created = createShelfItemFromPath(p, now + idx);
      if (created) pathItems.push(created);
    });
    if (pathItems.length > 0) return pathItems;
  }

  if (typeof payload.url === "string" && payload.url.trim()) {
    const urlItem = createShelfItemFromTextOrUrl(payload.url, now);
    if (urlItem) return [urlItem];
  }

  if (typeof payload.text === "string" && payload.text.trim()) {
    const textItem = createShelfItemFromTextOrUrl(payload.text, now);
    if (textItem) return [textItem];
  }

  return [];
}

/**
 * Extracts shelf items from a browser HTML5 DataTransfer (used for Vite preview,
 * Playwright tests, and fallback drags when native OLE drop target is not active).
 * Ignores internal drags originating from the Drop Shelf itself.
 */
export function extractShelfItemsFromDataTransfer(
  dt: Pick<DataTransfer, "files" | "getData" | "types">,
  now = Date.now(),
): ShelfItem[] {
  const types = dt.types ? Array.from(dt.types) : [];
  if (types.includes(INTERNAL_SHELF_DRAG_MIME) || dt.getData(INTERNAL_SHELF_DRAG_MIME)) {
    return [];
  }

  const items: ShelfItem[] = [];

  if (dt.files && dt.files.length > 0) {
    const count = Math.min(dt.files.length, MAX_DROPPED_FILES);
    for (let i = 0; i < count; i += 1) {
      const file = dt.files[i];
      const maybePath = (file as File & { path?: string }).path;
      const value = typeof maybePath === "string" && maybePath.trim() ? maybePath.trim() : file.name;
      if (!value) continue;
      const kind = inferShelfItemKind(value, { isFile: true, mimeType: file.type });
      items.push({
        id: makeShelfId("file", now + i, value),
        kind,
        label: summarizeShelfLabel(file.name || value, kind),
        value,
        createdAt: now + i,
      });
    }
    if (items.length > 0) return items;
  }

  const uriList = dt.getData("text/uri-list").trim();
  if (uriList) {
    const firstUrl = uriList
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith("#"));
    if (firstUrl) {
      const item = createShelfItemFromTextOrUrl(firstUrl, now);
      if (item) return [item];
    }
  }

  const plain = dt.getData("text/plain").trim();
  if (plain) {
    const item = createShelfItemFromTextOrUrl(plain, now);
    if (item) return [item];
  }

  return [];
}
