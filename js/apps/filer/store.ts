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
  subscribe as vfsSubscribe,
} from "../../vfs/index.js";
import { glyphForEntry } from "../../icon-glyph.js";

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
  if (path === "/") return "PC";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || "/";
}

// ── Navigation (per window) ──────────────────────────────────────────────
// History tracks inode ids (survives renames); current path is derived.

export interface NavController {
  navigate(path: string, opts?: { replace?: boolean; fromBack?: boolean }): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  goUp(): Promise<void>;
  canGoBack(): boolean;
  canGoForward(): boolean;
  canGoUp(): boolean;
  currentPath(): string;
  currentId(): string;
  /** Inode ids in traversal order — for pruning dead entries (recoverPath). */
  historyIds(): readonly string[];
  /** Replace the traversal history wholesale (post-prune) and clamp the
   *  cursor to the last surviving entry. */
  replaceHistory(ids: string[]): void;
}

export interface NavHooks {
  /** Called after the current id/path changes (navigate/back/forward/up) —
   *  `changed` is false for a same-id replace-only refresh (view toggle). */
  onNavigate: (path: string, id: string, changed: boolean) => void;
}

export function createNav(startId: string, startPath: string, hooks: NavHooks): NavController {
  const history: string[] = [startId];
  let index = 0;
  let curId = startId;
  let curPath = startPath;

  async function navigate(path: string, opts: { replace?: boolean; fromBack?: boolean } = {}) {
    const p = normalizePath(path);
    const stat = await vfsStat(p).catch(() => null);
    if (!stat) return;
    const id = stat.id;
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
  async function goBack() {
    if (index <= 0) return;
    index -= 1;
    const id = history[index];
    const p = await pathFor(id);
    if (!p) return;
    curId = id;
    curPath = p;
    hooks.onNavigate(p, id, true);
  }
  async function goForward() {
    if (index >= history.length - 1) return;
    index += 1;
    const id = history[index];
    const p = await pathFor(id);
    if (!p) return;
    curId = id;
    curPath = p;
    hooks.onNavigate(p, id, true);
  }
  async function goUp() {
    if (!curPath || curPath === "/") return;
    await navigate(parentOf(curPath));
  }
  return {
    navigate,
    goBack,
    goForward,
    goUp,
    canGoBack: () => index > 0,
    canGoForward: () => index < history.length - 1,
    canGoUp: () => !!curPath && curPath !== "/",
    currentPath: () => curPath,
    currentId: () => curId,
    historyIds: () => history.slice(),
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
// Folders only, lazily loaded on expand — mirrors the classic
// createFilerTree (js/apps/filer/tree-sidebar.js, now retired) but as plain
// data + callbacks instead of a <cb-tree>-owning module; view.ts drives the
// toolkit Tree widget from this.

export interface TreeNodeData {
  id: string;
  label: string;
  icon?: string;
  children?: TreeNodeData[];
}

function folderIcon(entry: unknown): string {
  const g = glyphForEntry(entry);
  return typeof g === "string" ? g : "px-folder";
}

function baseName(path: string): string {
  if (path === "/") return "PC";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || path;
}

function ancestorsOf(path: string): string[] {
  const out: string[] = [];
  let p = path;
  while (p && p !== "/") {
    p = parentOf(p);
    out.unshift(p);
  }
  return out;
}

export interface TreeStoreController {
  root(): TreeNodeData;
  expanded(): Set<string>;
  ensureLoaded(path: string): Promise<void>;
  toggle(path: string, expand: boolean): Promise<void>;
  reveal(path: string): Promise<void>;
  setCurrentPath(path: string): Promise<void>;
  destroy(): void;
}

export function createTreeStore(opts: { onChange: () => void }): TreeStoreController {
  const rootNode: TreeNodeData = { id: "/", label: "PC", icon: "px-computer", children: [] };
  const nodesById = new Map<string, TreeNodeData>([["/", rootNode]]);
  const loaded = new Set<string>();
  const expanded = new Set<string>(["/"]);
  let destroyed = false;

  async function fetchChildren(path: string): Promise<TreeNodeData[]> {
    let items: Array<{ type: string; name?: string; path: string }> = [];
    try {
      items = await vfsList(path);
    } catch {
      return [];
    }
    const folders = items
      .filter((e) => e.type === "folder")
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    return Promise.all(
      folders.map(async (e) => {
        const node: TreeNodeData = {
          id: e.path,
          label: e.name || baseName(e.path),
          icon: folderIcon(e),
        };
        let hasSub = false;
        try {
          hasSub = (await vfsList(e.path)).some((c: { type: string }) => c.type === "folder");
        } catch {
          /* ignore */
        }
        if (hasSub) node.children = [];
        return node;
      }),
    );
  }

  async function ensureLoaded(path: string): Promise<void> {
    const node = nodesById.get(path);
    if (!node || loaded.has(path) || !Array.isArray(node.children)) return;
    const kids = await fetchChildren(path);
    if (destroyed) return;
    node.children = kids;
    for (const k of kids) nodesById.set(k.id, k);
    loaded.add(path);
  }

  async function toggle(path: string, expand: boolean): Promise<void> {
    if (expand) {
      expanded.add(path);
      await ensureLoaded(path);
    } else expanded.delete(path);
    if (!destroyed) opts.onChange();
  }

  async function reveal(path: string): Promise<void> {
    for (const anc of ancestorsOf(path)) {
      await ensureLoaded(anc);
      if (destroyed) return;
      expanded.add(anc);
    }
  }

  let currentPath = "/";
  async function setCurrentPath(path: string): Promise<void> {
    const p = path || "/";
    const changed = p !== currentPath;
    currentPath = p;
    await reveal(p);
    if (!destroyed && changed) opts.onChange();
  }

  async function reload(): Promise<void> {
    const keepExpanded = new Set(expanded);
    nodesById.clear();
    nodesById.set("/", rootNode);
    rootNode.children = [];
    loaded.clear();
    const queue = ["/"];
    while (queue.length) {
      const path = queue.shift() as string;
      await ensureLoaded(path);
      if (destroyed) return;
      const node = nodesById.get(path);
      if (node && Array.isArray(node.children)) {
        for (const k of node.children) if (keepExpanded.has(k.id)) queue.push(k.id);
      }
    }
    for (const id of Array.from(expanded)) if (!nodesById.has(id)) expanded.delete(id);
    if (!destroyed) opts.onChange();
  }

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleReload(): void {
    if (reloadTimer || destroyed) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      reload();
    }, 120);
  }

  const unsub = vfsSubscribe(
    "/",
    async (evt: { kind: string; path?: string; from?: string; to?: string }) => {
      if (destroyed) return;
      const paths = evt.kind === "move" ? [evt.from, evt.to] : [evt.path];
      if (!paths.some((p) => p && loaded.has(parentOf(p)))) return;
      if (evt.kind === "move" || evt.kind === "remove" || evt.kind === "unmount") {
        scheduleReload();
        return;
      }
      try {
        const s = evt.path ? await vfsStat(evt.path) : null;
        if (s && s.type === "folder") scheduleReload();
      } catch {
        /* ignore */
      }
    },
  );

  function destroy(): void {
    destroyed = true;
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    unsub?.();
  }

  // Initial population (root expanded) — fire and forget.
  void (async () => {
    await ensureLoaded("/");
    if (!destroyed) opts.onChange();
  })();

  return {
    root: () => rootNode,
    expanded: () => expanded,
    ensureLoaded,
    toggle,
    reveal,
    setCurrentPath,
    destroy,
  };
}

// ── Find (recursive name search) ─────────────────────────────────────────

export const FIND_MAX_RESULTS = 500;
export const FIND_MAX_DEPTH = 16;

const SKIP_PREFIXES = ["/Home/Trash", "/Network"];

function shouldSkipChild(path: string, rootPath: string): boolean {
  for (const p of SKIP_PREFIXES) {
    if (rootPath === p || rootPath.startsWith(p + "/")) continue;
    if (path === p || path.startsWith(p + "/")) return true;
  }
  return false;
}

export interface FindEntry {
  path: string;
  type: string;
  name?: string;
  label?: string;
  [k: string]: unknown;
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
      entries = await vfsList(path);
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
      if (e.type === "folder" && e.path && !shouldSkipChild(e.path, rootPath)) {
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
