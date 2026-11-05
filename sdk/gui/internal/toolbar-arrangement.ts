// toolbar-arrangement.ts — the pure model of a window's toolbar arrangement:
// which entries it shows and in what order, how a saved arrangement is read
// back, and the edits the Customize sheet makes. Headless: no widgets, no
// storage (the Window reads and writes the saved JSON).

import type { ToolbarEntry, ToolbarLabels } from "../toolbar-item.ts";

/** The entries that are not commands or items: they may appear any number of
 *  times. */
export const TOOLBAR_SPACERS: ReadonlySet<ToolbarEntry> = new Set([
  "separator",
  "space",
  "flexible-space",
]);

/** What is saved for one toolbar: each field null for the app's default. */
export interface SavedToolbar {
  readonly entries: readonly ToolbarEntry[] | null;
  readonly labels: ToolbarLabels | null;
  readonly hidden: boolean | null;
}

/** Nothing saved: the app's defaults throughout. */
export const NOTHING_SAVED: SavedToolbar = Object.freeze({
  entries: null,
  labels: null,
  hidden: null,
});

/**
 * The entries a toolbar shows: the saved list when there is one, else the
 * defaults; an id `known` lacks (a command since removed, or not added yet)
 * is dropped, and a command or item that appears twice keeps its first place.
 * Separators and spaces are always known and may repeat.
 */
export function resolveArrangement(
  defaults: readonly ToolbarEntry[],
  saved: readonly ToolbarEntry[] | null,
  known: ReadonlySet<ToolbarEntry>,
): ToolbarEntry[] {
  const seen = new Set<ToolbarEntry>();
  const out: ToolbarEntry[] = [];
  for (const entry of saved ?? defaults) {
    if (TOOLBAR_SPACERS.has(entry)) {
      out.push(entry);
      continue;
    }
    if (!known.has(entry) || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/** The list with `entry` at `index` (clamped). A command or item already in
 *  the list moves there instead of appearing twice. */
export function addEntry(
  list: readonly ToolbarEntry[],
  entry: ToolbarEntry,
  index: number,
): ToolbarEntry[] {
  const from = TOOLBAR_SPACERS.has(entry) ? -1 : list.indexOf(entry);
  if (from >= 0) return moveEntry(list, from, index);
  const out = list.slice();
  out.splice(clamp(index, out.length), 0, entry);
  return out;
}

/** The list without the entry at `index` (unchanged when out of range). */
export function removeAt(list: readonly ToolbarEntry[], index: number): ToolbarEntry[] {
  const out = list.slice();
  if (index >= 0 && index < out.length) out.splice(index, 1);
  return out;
}

/** The list with the entry at `from` moved so that it ends up at `to`
 *  (clamped); unchanged when `from` is out of range. */
export function moveEntry(list: readonly ToolbarEntry[], from: number, to: number): ToolbarEntry[] {
  if (from < 0 || from >= list.length) return list.slice();
  const out = list.slice();
  const [entry] = out.splice(from, 1);
  if (entry === undefined) return list.slice();
  out.splice(clamp(to, out.length), 0, entry);
  return out;
}

/** Where a toolbar's arrangement is saved: per app (or "system" for a
 *  window that belongs to none) and per toolbar id. */
export function arrangementKey(app: string | null, id: string): string {
  return `yore-toolbar.${app ?? "system"}.${id}`;
}

/** The saved state in its stored JSON form. */
export function serializeSavedToolbar(saved: SavedToolbar): string {
  return JSON.stringify({
    entries: saved.entries ? saved.entries.slice() : null,
    labels: saved.labels,
    hidden: saved.hidden,
  });
}

/** Reads stored JSON back. Anything malformed counts as nothing saved. */
export function parseSavedToolbar(raw: string | null): SavedToolbar {
  if (raw === null) return NOTHING_SAVED;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return NOTHING_SAVED;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return NOTHING_SAVED;
  const { entries = null, labels = null, hidden = null } = value as Record<string, unknown>;
  const entriesOk =
    entries === null || (Array.isArray(entries) && entries.every((e) => typeof e === "string"));
  const labelsOk = labels === null || labels === "icons" || labels === "icons-and-text";
  const hiddenOk = hidden === null || typeof hidden === "boolean";
  if (!entriesOk || !labelsOk || !hiddenOk) return NOTHING_SAVED;
  return {
    entries: entries as ToolbarEntry[] | null,
    labels: labels as ToolbarLabels | null,
    hidden: hidden as boolean | null,
  };
}

function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(Math.trunc(index), length));
}
