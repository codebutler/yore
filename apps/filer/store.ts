// Filer's headless state: path helpers, per-window navigation history, the
// places-sidebar folder tree, and the recursive Find walker. No DOM here —
// the view wires these into toolkit widgets/signals; dom-host.js wires the
// bits that must touch real elements (the adopted path-bar/folder-view
// modules, followById, geometry).

import {
  list as vfsList,
  stat as vfsStat,
  pathFor,
  statById,
  folder,
} from "../../sdk/system/files.ts";
import type { TextHit, TextIndexState } from "../../sdk/system/files/contents.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { folderPolicyForPath } from "../../sdk/system/files/policy.ts";
import { hasFolderAbove } from "../../sdk/system/files/path-field.ts";

export function normalizePath(p: string | null | undefined): string {
  if (!p) return "/";
  if (p === "/") return "/";
  return p.replace(/\/+$/, "") || "/";
}

export function parentOf(path: string): string {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export function pathLabel(path: string): string {
  if (path === "/") return "Yore Computer";
  // (Its folder on a disk is called `files`, or `.Trash`.)
  if (path === folder("trash")) return "Trash";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || "/";
}

/** Nothing while the folder is not listed: not that it is empty. */
export function itemCount(entries: readonly unknown[] | null): string {
  if (!entries) return "";
  return `${String(entries.length)} ${entries.length === 1 ? "item" : "items"}`;
}

// ── Icon size ────────────────────────────────────────────────────────────
// The icon view's picture sizes, small to large; the status bar's slider
// steps through them. Thumbnails are drawn for the chosen one.

export const ICON_SIZES = [24, 32, 48, 64, 96, 128] as const;
export const DEFAULT_FILER_ICON_SIZE = 48;
const ICON_SIZE_KEY = "yore.filer.iconSize";

/** The step of `ICON_SIZES` nearest `px`. */
export function iconSizeStep(px: number): number {
  let best = 0;
  let bestSize: number = ICON_SIZES[0];
  ICON_SIZES.forEach((size, i) => {
    if (Math.abs(size - px) < Math.abs(bestSize - px)) {
      best = i;
      bestSize = size;
    }
  });
  return best;
}

/** The icon size the user last chose (every Filer window shares it). */
export function loadIconSize(): number {
  const size = ICON_SIZES[iconSizeStep(storage.getNumber(ICON_SIZE_KEY, DEFAULT_FILER_ICON_SIZE))];
  if (size === undefined) throw new RangeError("Unknown Filer icon size step");
  return size;
}

export function saveIconSize(px: number): void {
  storage.setNumber(ICON_SIZE_KEY, px);
}

/** Where the folder `id` is shown: the Trash in its own place, whatever link
 *  led there, so that what is in it is known to be in the Trash. */
export async function shownPath(path: string, id: string): Promise<string> {
  const trash = folder("trash");
  if (path === trash) return path;
  const stat = await vfsStat(trash).catch(() => null);
  return stat?.id === id ? trash : path;
}

// ── Navigation (per window) ──────────────────────────────────────────────
// History tracks inode ids (survives renames); current path is derived.

export interface NavController {
  navigate(path: string, opts?: { replace?: boolean; fromBack?: boolean }): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  goUp(): Promise<void>;
  canGoBack(this: void): boolean;
  canGoForward(this: void): boolean;
  canGoUp(this: void): boolean;
  currentPath(): string;
  currentId(): string;
  /** Inode ids in traversal order — for pruning dead entries (recoverPath). */
  historyIds(): readonly string[];
  historyState(): { ids: string[]; index: number };
  /** Replace the traversal history wholesale (post-prune) and clamp the
   *  cursor to the last surviving entry. */
  replaceHistory(ids: string[]): void;
}

export interface NavHooks {
  /** Called after the current id/path changes (navigate/back/forward/up) —
   *  `changed` is false for a same-id replace-only refresh (view toggle). */
  onNavigate: (path: string, id: string, changed: boolean) => void;
  /** The folder of the user's last move takes its time to answer (its path, or
   *  "" where only its id is known); null once it did, or is not there. */
  onWait?: (path: string | null) => void;
}

/** How long a folder may take to answer before the window says so. */
const WAIT_MS = 1000;

async function folderAt(path: string): Promise<{ id: string; path: string } | null> {
  const id = (await vfsStat(path))?.id;
  return id == null ? null : { id, path: await shownPath(path, id) };
}

export function createNav(
  startId: string,
  startPath: string,
  hooks: NavHooks,
  restored?: { ids: string[]; index: number },
): NavController {
  const history: string[] = restored?.ids.length ? [...restored.ids] : [startId];
  const historyIdAt = (at: number): string => {
    const id = history[at];
    if (id === undefined)
      throw new RangeError(`Navigation history index ${String(at)} is out of range`);
    return id;
  };
  let index = restored ? Math.max(0, Math.min(restored.index, history.length - 1)) : 0;
  let curId = startId;
  let curPath = startPath;

  // The user's last move is the one that counts: a folder that is slow to
  // answer does not open over where they went meanwhile.
  let moves = 0;
  /** What `asked` answers for `move`; null when the user moved on. */
  async function arrive<T>(move: number, path: string, asked: Promise<T | null>) {
    const waiting = setTimeout(() => {
      if (move === moves) hooks.onWait?.(path);
    }, WAIT_MS);
    const answer = await asked.catch(() => null);
    clearTimeout(waiting);
    if (move !== moves) return null;
    hooks.onWait?.(null);
    return answer;
  }

  async function navigate(path: string, opts: { replace?: boolean; fromBack?: boolean } = {}) {
    const asked = normalizePath(path);
    const move = opts.replace ? moves : ++moves;
    const found = await arrive(move, asked, folderAt(asked));
    if (!found) return;
    const { id, path: p } = found;
    const changed = id !== curId;
    if (opts.replace) {
      history[index] = id;
    } else if (!opts.fromBack) {
      history.length = index + 1;
      history.push(id);
      index = history.length - 1;
    }
    curId = id;
    curPath = p;
    hooks.onNavigate(p, id, changed);
  }
  async function goTo(at: number) {
    index = at;
    const id = historyIdAt(index);
    const p = await arrive(
      ++moves,
      "",
      pathFor(id).then((path) => path && shownPath(path, id)),
    );
    if (!p) return;
    curId = id;
    curPath = p;
    hooks.onNavigate(p, id, true);
  }
  async function goBack() {
    if (index > 0) await goTo(index - 1);
  }
  async function goForward() {
    if (index < history.length - 1) await goTo(index + 1);
  }
  async function goUp() {
    if (!hasFolderAbove(curPath)) return;
    await navigate(parentOf(curPath));
  }
  return {
    navigate,
    goBack,
    goForward,
    goUp,
    canGoBack: () => index > 0,
    canGoForward: () => index < history.length - 1,
    canGoUp: () => hasFolderAbove(curPath),
    currentPath: () => curPath,
    currentId: () => curId,
    historyIds: () => history.slice(),
    historyState: () => ({ ids: history.slice(), index }),
    replaceHistory: (ids: string[]) => {
      history.length = 0;
      history.push(...ids);
      index = Math.max(0, history.length - 1);
    },
  };
}

// Walk up to the nearest still-existing ancestor of `path`, pruning dead
// ids out of `history`. Used when the current folder's inode is removed
// entirely (followById's onGone).
export async function recoverPath(
  path: string,
  history: ReadonlyArray<string>,
): Promise<{ path: string; history: string[] }> {
  let p = path;
  while (p && p !== "/") {
    p = parentOf(p);
    const s = await vfsStat(p).catch(() => null);
    if (s && s.type === "folder") break;
  }
  const keep: string[] = [];
  for (const hid of history) {
    if (await statById(hid).catch(() => null)) keep.push(hid);
  }
  return { path: p || "/", history: keep };
}

// ── Places sidebar tree ──────────────────────────────────────────────────
// The tree/forest model (PC + Neighbors + volumes + Host) is shared with the
// file picker, so it lives in shell/file-manager/places-tree.ts. Re-exported here so Filer's
// view/window keep importing it from the store.
export {
  connectServer,
  connectsServers,
  createTreeStore,
  HOST_SLOT_ID,
  isHostSlotId,
  type TreeNodeData,
  type TreeStoreController,
} from "../../shell/file-manager/places-tree.ts";

// ── Find (recursive name search) ─────────────────────────────────────────

export const FIND_MAX_RESULTS = 500;
export const FIND_MAX_DEPTH = 16;

/** Places a Find never walks into unless it starts there. */
const skipPrefixes = () => [folder("trash"), "/Neighbors"];

function shouldSkipChild(path: string, rootPath: string): boolean {
  for (const p of skipPrefixes()) {
    if (rootPath === p || rootPath.startsWith(p + "/")) continue;
    if (path === p || path.startsWith(p + "/")) return true;
  }
  if (!folderPolicyForPath(path).searchIndex && folderPolicyForPath(rootPath).searchIndex) {
    return true;
  }
  return false;
}

const LOOK_INSIDE_KEY = "yore.filer.findInside";
/** Whether Find looks inside files, too (every Filer window shares it). */
export const loadLookInside = (): boolean => storage.getBool(LOOK_INSIDE_KEY, false);
export const saveLookInside = (on: boolean): void => {
  storage.setBool(LOOK_INSIDE_KEY, on);
};

/** The files that were found by what is in them, as Find's matches; those that
 *  are not there any more are left out. */
export async function insideMatches(hits: readonly TextHit[]): Promise<FindEntry[]> {
  const entries = await Promise.all(
    hits.map(async ({ path, around }): Promise<FindEntry | null> => {
      const entry = (await vfsStat(path).catch(() => null)) as FindEntry | null;
      return entry && { ...entry, path, around };
    }),
  );
  return entries.filter((entry) => entry !== null);
}

/** Those whose name matches, then those that only hold it. */
export function joinMatches(
  names: readonly FindEntry[],
  inside: readonly FindEntry[],
): FindEntry[] {
  const held = new Map(inside.map((entry) => [entry.path, entry]));
  const all = names.map((entry) => {
    const around = held.get(entry.path)?.around;
    held.delete(entry.path);
    return around ? { ...entry, around } : entry;
  });
  return [...all, ...held.values()];
}

/** What Find says while not every file was looked into yet. */
export function insideNote(state: Pick<TextIndexState, "left" | "waits">): string {
  if (state.waits === "stuck") return "Can’t look inside new files right now";
  if (!state.left) return "";
  const why = { "": "", battery: ", when plugged in", busy: ", when the computer is less busy" };
  return `${state.left.toLocaleString("en")} ${state.left === 1 ? "file" : "files"} still to read${why[state.waits]}`;
}

export interface FindEntry {
  path: string;
  /** What is in it around the words that were looked for. */
  around?: string;
  type: string;
  name?: string;
  label?: string;
  [k: string]: unknown;
}

/** One match as the Find panel lists it. */
export interface FindRow {
  /** The match's path: the row's key. */
  readonly id: string;
  readonly name: string;
  /** Where in `name` the query matched, as [start, end), or null. */
  readonly match: readonly [number, number] | null;
  /** The enclosing folder, relative to the searched folder (whose own name
   *  stands for a match directly inside it). */
  readonly location: string;
  /** What is in it around the words that were looked for; "" for a match by
   *  its name alone. */
  readonly around: string;
  readonly entry: FindEntry;
}

/** The Find panel's rows for `hits` found under `root` by `query`. */
export function findRows(hits: readonly FindEntry[], root: string, query: string): FindRow[] {
  const needle = query.trim().toLowerCase();
  const prefix = root === "/" ? "/" : root + "/";
  return hits.map((entry) => {
    const name = entry.label || entry.name || pathLabel(entry.path);
    const at = needle ? name.toLowerCase().indexOf(needle) : -1;
    const parent = parentOf(entry.path);
    const inside = parent.startsWith(prefix) ? parent.slice(prefix.length) : "";
    return {
      id: entry.path,
      name,
      match: at < 0 ? null : [at, at + needle.length],
      location: inside || pathLabel(root),
      around: entry.around ?? "",
      entry,
    };
  });
}

/** What the Find panel says about a tab's search, above its matches. */
export function findStatus(
  root: string,
  count: number | null,
  opts: { searching: boolean; capped: boolean },
): string {
  const where = pathLabel(root);
  if (count === null || (count === 0 && opts.searching)) return `Searching ${where}…`;
  if (count === 0) return `No matches in ${where}`;
  return `${String(count)}${opts.capped ? "+" : ""} ${count === 1 ? "match" : "matches"} in ${where}`;
}

// Recursive walk, yielding to the event loop periodically so the UI stays
// responsive. `onBatch` fires with a growing snapshot as results stream in
// (throttled by the caller); returns true if capped at FIND_MAX_RESULTS.
export async function walkFind(
  rootPath: string,
  query: string,
  onBatch: (hits: FindEntry[]) => void,
  isActive: () => boolean,
): Promise<boolean> {
  const hits: FindEntry[] = [];
  const queue: string[] = [rootPath];
  const depths = new Map<string, number>([[rootPath, 0]]);
  let lastYield = 0;
  let lastReport = 0;
  let batchSinceReport = 0;

  function flush() {
    if (batchSinceReport > 0) {
      onBatch(hits.slice());
      lastReport = Date.now();
      batchSinceReport = 0;
    }
  }

  while (queue.length) {
    if (!isActive()) return false;
    const path = queue.shift() as string;
    const depth = depths.get(path) || 0;
    if (depth > FIND_MAX_DEPTH) continue;

    let entries: FindEntry[] = [];
    try {
      entries = (await vfsList(path)) as FindEntry[];
    } catch {
      continue;
    }
    if (!isActive()) return false;

    for (const e of entries) {
      if (hits.length >= FIND_MAX_RESULTS) {
        flush();
        return true;
      }
      const name = (e.label || e.name || "").toLowerCase();
      if (name && name.includes(query)) {
        hits.push(e);
        batchSinceReport++;
      }
      // (Not through a link, which may lead back up.)
      if (e.type === "folder" && !e.linkTarget && e.path && !shouldSkipChild(e.path, rootPath)) {
        queue.push(e.path);
        depths.set(e.path, depth + 1);
      }
    }

    if (batchSinceReport > 0 && Date.now() - lastReport > 120) flush();
    if (Date.now() - lastYield > 50) {
      await new Promise((r) => setTimeout(r, 0));
      lastYield = Date.now();
      if (!isActive()) return false;
    }
  }
  flush();
  return hits.length >= FIND_MAX_RESULTS;
}
