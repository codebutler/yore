// Stickies store — DOM-free helpers shared by dom-host.js (the DOM-owning
// window lifecycle) and view.ts: the paper palette, path/placement math,
// and VFS listing helpers. No window/DOM references here so it stays
// headless-importable (bun-test rule).

import { list as vfsList } from "../../vfs/index.js";
import { CELL } from "../../state.js";

export const STICKIES_DIR = "/Home/Library/Stickies";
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

// Sticky paper palette. Keys are stable record values; the chrome CSS
// reads them via `data-color`. "yellow" is the default — applied
// implicitly when no color is set so existing records keep their look.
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

// Pick a fresh name for a new sticky inside STICKIES_DIR.
export async function nextStickyName(): Promise<string> {
  let items: Array<{ name: string }> = [];
  try {
    items = await vfsList(STICKIES_DIR);
  } catch {
    /* folder not there yet */
  }
  const names = new Set(items.map((i) => i.name));
  let n = 1;
  while (names.has("Sticky " + n)) n++;
  return "Sticky " + n;
}

// Pick a cascade placement that doesn't directly overlap any already-open
// sticky (given as a list of their current {x,y}). Falls back to the
// cascade base if nothing else fits.
export function pickPlacement(taken: ReadonlyArray<{ x: number; y: number }>): {
  x: number;
  y: number;
} {
  const occupied = new Set(taken.map((p) => p.x + "," + p.y));
  for (let i = 0; i < 12; i++) {
    const x = snap(PLACEMENT_BASE_X + i * PLACEMENT_STEP);
    const y = snap(PLACEMENT_BASE_Y + i * PLACEMENT_STEP);
    if (!occupied.has(x + "," + y)) return { x, y };
  }
  return { x: snap(PLACEMENT_BASE_X), y: snap(PLACEMENT_BASE_Y) };
}
