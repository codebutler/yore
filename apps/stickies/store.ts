// Stickies store — DOM-free helpers shared by index.ts (the window
// lifecycle) and view.ts: the paper palette, path/placement math, and VFS
// listing helpers. No window/DOM references here so it stays
// headless-importable (bun-test rule).

import {
  list as vfsList,
  stat as vfsStat,
  remove as vfsRemove,
  mkdir as vfsMkdir,
  move as vfsMove,
  patchById,
  write as vfsWrite,
  appDataFolder,
  folder,
  type FileIcon,
  type FileRecord,
} from "../../sdk/system/files.ts";
import { CELL } from "../../sdk/system/windows/state.ts";

/** A sticky note's record: a note plus how its window looks. */
export interface StickyRecord extends FileRecord {
  /** The note's colour id. */
  color?: string;
  /** Whether it stays above other windows. */
  pinned?: boolean;
  /** When it last had focus (restack order on launch). */
  lastFocused?: number;
}

/** Where the notes live: Stickies' own data folder. */
export function stickiesDir(): string {
  return appDataFolder("stickies");
}

/** Whether `path` lives inside Stickies' own managed notes folder (as opposed
 *  to an external file opened via Finder Open With / Filer). */
export function isManagedStickyPath(path: string, dir: string = stickiesDir()): boolean {
  const cleanPath = path.replace(/\/{2,}/g, "/");
  const cleanDir = dir.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return cleanPath.startsWith(`${cleanDir}/`);
}

/** Where the old Notes app kept them, in the user's Documents. */
export function legacyDir(): string {
  return `${folder("documents")}/Notes`;
}

// ── Migration ──────────────────────────────────────────────────────────
// Runs once on first launch (whatever the trigger — startup folder, Start
// menu, file open). Moves every record under Documents/Notes/ to
// stickiesDir() and updates the creator. Best-effort: per-record
// failures are logged but don't stop the rest. (Carried over verbatim from
// the classic app — dropping it would strand pre-Stickies notes.)
export async function migrateLegacyNotes(dirIcon: FileIcon): Promise<void> {
  const LEGACY_DIR = legacyDir();
  const STICKIES_DIR = stickiesDir();
  const legacy = await vfsStat(LEGACY_DIR).catch(() => null);
  if (!legacy || (legacy as { type?: string }).type !== "folder") return;
  const children = (await vfsList(LEGACY_DIR).catch(() => null)) as Array<{
    type?: string;
    name: string;
    path: string;
    id: string;
  }> | null;
  // Not listed is not empty: the folder stays.
  if (!children) return;
  if (!children.length) {
    try {
      await vfsRemove(LEGACY_DIR);
    } catch {
      /* may not be writable */
    }
    return;
  }
  try {
    await vfsMkdir(STICKIES_DIR, { icon: dirIcon });
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
    if (code !== "EEXIST" && code !== "EISDIR") {
      console.warn("[stickies] mkdir failed:", err);
    }
  }
  for (const child of children) {
    // Migrate every non-folder child. The old Notes app saved with
    // `writeById(id, { body })` which stripped `type` off the record, so
    // some legitimate notes no longer report `type: 'note'` — a type
    // filter here would silently leave them stranded.
    if (child.type === "folder") continue;
    const dst = STICKIES_DIR + "/" + child.name;
    try {
      await vfsMove(child.path, dst);
      await patchById(child.id, { type: "note", creator: "stickies" });
    } catch (e) {
      console.warn("[stickies] migrate failed for", child.path, e);
    }
  }
  try {
    const remaining = await vfsList(LEGACY_DIR);
    if (!remaining.length) await vfsRemove(LEGACY_DIR);
  } catch {
    /* leave non-empty legacy folder alone */
  }
}
export const DEFAULT_W = 220;
export const DEFAULT_H = 180;
export const SAVE_DEBOUNCE_MS = 400;
export const PLACEMENT_BASE_X = 80;
export const PLACEMENT_BASE_Y = 80;
export const PLACEMENT_STEP = 30;
// Height of the top "titlebar zone" (× button + drag region) that only
// shows while the sticky is active — the window grows upward by this
// amount on activation so the bottom edge and textarea contents stay
// pinned to their current screen position.
export const TITLEBAR_H = 14;

export interface StickyColor {
  id: string;
  label: string;
}

// Sticky color ids. Keys are stable record values; the per-color palette
// (light + dark) lives as data in colors.ts, applied per window by
// stickies-window.ts as inline custom properties. "yellow" is the default —
// applied implicitly when no color is set so existing records keep their look.
export const COLORS: readonly StickyColor[] = [
  { id: "yellow", label: "Yellow" },
  { id: "pink", label: "Pink" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" },
  { id: "gray", label: "Gray" },
];

export function snap(v: number): number {
  return Math.round(v / CELL) * CELL;
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Sticky";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Sticky";
}

export function normalizeColor(color: string | undefined): string | undefined {
  const valid = COLORS.find((c) => c.id === color);
  return valid && valid.id !== "yellow" ? valid.id : undefined;
}

/** A note that hasn't been touched — empty body AND still carrying the
 *  default "Sticky N" name — deletes without a confirmation prompt.
 *  The regex matches what nextStickyName produces; a manual rename to
 *  e.g. "Sticky 5" is a false-negative, same tradeoff as the classic app. */
export function isUnloved(name: string, body: string): boolean {
  return !body.trim() && /^Sticky \d+$/.test(name);
}

/** Every note in stickiesDir(); none before the folder exists (first launch). */
export async function listStickies(): Promise<Array<{ name: string; path: string; id: string }>> {
  try {
    return (await vfsList(stickiesDir())) as Array<{ name: string; path: string; id: string }>;
  } catch {
    return []; // folder not there yet
  }
}

/** Makes stickiesDir() if it is missing. */
export async function ensureStickiesFolder(dirIcon: FileIcon): Promise<void> {
  try {
    await vfsMkdir(stickiesDir(), { icon: dirIcon });
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
    if (code !== "EEXIST" && code !== "EISDIR") throw err;
  }
}

/** Writes a new sticky at `placement` (empty unless `sheet` says what is
 *  on it) and answers its path. */
export async function createStickyFile(
  placement: { x: number; y: number },
  dirIcon: FileIcon,
  sheet: {
    name?: string;
    body?: string;
    color?: string;
    pinned?: boolean;
    w?: number;
    h?: number;
  } = {},
): Promise<string> {
  await ensureStickiesFolder(dirIcon);
  const path = stickiesDir() + "/" + (sheet.name ?? (await nextStickyName()));
  await vfsWrite(path, {
    type: "note",
    creator: "stickies",
    body: sheet.body ?? "",
    ...(sheet.color ? { color: sheet.color } : {}),
    ...(sheet.pinned === undefined ? {} : { pinned: sheet.pinned }),
    x: placement.x,
    y: placement.y,
    w: sheet.w ?? DEFAULT_W,
    h: sheet.h ?? DEFAULT_H,
  });
  return path;
}

// Pick a fresh name for a new sticky inside stickiesDir().
export async function nextStickyName(): Promise<string> {
  const items = await listStickies();
  const names = new Set(items.map((i) => i.name));
  let n = 1;
  while (names.has("Sticky " + String(n))) n++;
  return "Sticky " + String(n);
}

// Pick a cascade placement that doesn't directly overlap any already-open
// sticky (given as a list of their current {x,y}). Falls back to the
// cascade base if nothing else fits.
export function pickPlacement(taken: ReadonlyArray<{ x: number; y: number }>): {
  x: number;
  y: number;
} {
  const occupied = new Set(taken.map((p) => String(p.x) + "," + String(p.y)));
  for (let i = 0; i < 12; i++) {
    const x = snap(PLACEMENT_BASE_X + i * PLACEMENT_STEP);
    const y = snap(PLACEMENT_BASE_Y + i * PLACEMENT_STEP);
    if (!occupied.has(String(x) + "," + String(y))) return { x, y };
  }
  return { x: snap(PLACEMENT_BASE_X), y: snap(PLACEMENT_BASE_Y) };
}
