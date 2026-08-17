// Stickies — desktop-layer floating sticky notes, each a yore-window with
// `sticky` + `noTaskButton` so it sits in the band between the wallpaper
// and normal windows. Multi-window instanceKey app: one VFS record per
// note under /Home/Library/Stickies/, one yore-window per record.
//
// This file is DOM-free (the no-DOM gate) — every yore-window handle it
// touches is treated as an opaque value (never typed/introspected as a DOM
// element), which is what keeps it compiling under tsconfig.nodom.json
// despite orchestrating real yore-windows (same pattern as scribe's
// index.ts). The handful of things that genuinely need window geometry/
// events (style reads/writes, contextmenu/geom-changed wiring, pagehide, the
// dark-scheme flip) live in stickies-window.ts, which is now ALSO DOM-free
// (#627 Phase 3) — it routes every DOM touch through `sdk/platform/dom.ts`'s
// `HTMLElement` handle and window-level seams instead of raw DOM types, so both files
// compile under tsconfig.nodom.json. Pure logic (paper palette, path/
// placement math, VFS migration) lives in store.ts. The body widgets (banner
// + textarea) live in view.ts.

import { signal } from "../../../sdk/gui/toolkit.ts";
import {
  stat as vfsStat,
  list as vfsList,
  readById,
  write as vfsWrite,
  patchById,
  remove as vfsRemove,
  mkdir as vfsMkdir,
  appFolderIcon,
  moveToTrash as vfsMoveToTrash,
  renameById as vfsRenameById,
  subscribe as vfsSubscribe,
  isWritablePath,
} from "../../vfs/index.ts";
import type { VfsEntry } from "../../vfs/entries.ts";
import { followById } from "../../follow-by-id.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { mountToolkitInstanceWindow } from "../../gui-app.ts";
import * as tray from "../../taskbar/tray.ts";
import { openMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { confirmDialog, promptDialog } from "../../dialog.ts";
import { buildStickyBody } from "./view.ts";
import {
  STICKIES_DIR,
  DEFAULT_W,
  DEFAULT_H,
  SAVE_DEBOUNCE_MS,
  PLACEMENT_BASE_X,
  PLACEMENT_BASE_Y,
  COLORS,
  snap,
  pathLabel,
  normalizeColor,
  isUnloved,
  nextStickyName,
  pickPlacement,
  migrateLegacyNotes,
} from "./store.ts";
import {
  liveStickyWindows,
  isWinVisible,
  viewportWidth,
  isMobileViewport,
  openStickyPositions,
  placeStickyWindow,
  applyColor,
  isPinned,
  applyPinned,
  applyActiveOffset,
  readGeom,
  removeWindow,
  wireStickyWindowEvents,
  bindPageHide,
  wireDarkModeSync,
  paperSwatch,
  bringWindowToFront,
} from "./stickies-window.ts";

const STICKIES_DIR_ICON = appFolderIcon("px-sticker");
const TRAY_ID = "stickies";

// Minimal, DOM-lib-independent view of the members this DOM-free lifecycle
// file touches DIRECTLY on a yore-window element (stickies-window.ts's own
// helpers all take `winEl: unknown` already, so only these direct accesses
// — dataset/classList/setTitle/the app's own `_instance` stash — need a
// local structural cast, same posture as page/paint/sheet's WinHandle).
interface WinHandle {
  dataset: Record<string, string | undefined>;
  classList: { contains(name: string): boolean };
  setTitle(label: string): void;
  _instance?: StickyEntry;
}

interface StickyEntry {
  win: unknown;
  body: ReturnType<typeof buildStickyBody>;
  readOnly: ReturnType<typeof signal<boolean>>;
  id: string;
  path: string;
  saveTimer: ReturnType<typeof setTimeout> | null;
  geomTimer: ReturnType<typeof setTimeout> | null;
  focusTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  unwireEvents: (() => void) | null;
  lastSavedBody: string;
  lastX: number;
  lastY: number;
  lastW: number;
  lastH: number;
  detached: boolean;
}

// One-time legacy migration, kicked off at module load exactly like the
// classic app (the registry loads this module lazily on first launch, so
// "module load" IS "first launch"). Launch entries await it so freshly
// migrated notes appear in the same open. Idempotent — instant no-op once
// /Home/Documents/Notes is gone.
const legacyMigration = migrateLegacyNotes(STICKIES_DIR_ICON).catch((e) =>
  console.warn("[stickies] legacy migration failed:", e),
);

async function ensureStickiesDir(): Promise<void> {
  await legacyMigration;
  try {
    await vfsMkdir(STICKIES_DIR, { icon: STICKIES_DIR_ICON });
  } catch (err) {
    const code = (err as { code?: string } | undefined)?.code;
    if (code !== "EEXIST" && code !== "EISDIR") throw err;
  }
}

// Custom create() override used by the registry's `creates:` entry — lands
// the new record in STICKIES_DIR regardless of where the menu fired, then
// opens it via the standard openApp lifecycle. `extras.x`/`extras.y` (the
// desktop right-click cursor) seed the initial position; the desktop menu
// pre-flips x to a right-edge offset (desktop icons use style.right), so
// it's flipped back here.
export async function createStickyRecord(extras: { x?: number; y?: number } = {}): Promise<string> {
  await ensureStickiesDir();
  const name = await nextStickyName();
  const placement =
    extras && Number.isFinite(extras.x) && Number.isFinite(extras.y)
      ? { x: snap(viewportWidth() - (extras.x as number)), y: snap(extras.y as number) }
      : pickPlacement(openStickyPositions());
  const path = STICKIES_DIR + "/" + name;
  await vfsWrite(path, {
    type: "note",
    creator: "stickies",
    body: "",
    x: placement.x,
    y: placement.y,
    w: DEFAULT_W,
    h: DEFAULT_H,
  });
  return path;
}

// Custom create() override consumed by the registry's `creates:` entry
// (manifest.js). `_parentPath` is unused — every sticky always lands in
// STICKIES_DIR regardless of where the menu was invoked.
export async function createSticky(
  _parentPath: string | null,
  extras: Record<string, unknown> = {},
): Promise<string> {
  const { openApp } = await import("../../app-registry.ts");
  const path = await createStickyRecord(extras || {});
  await openApp("stickies", path);
  return path;
}

export function create() {
  let pageHideBound = false;
  let unbindPageHide: (() => void) | null = null;
  let unwireDarkMode: (() => void) | null = null;
  let unsubscribeDir: (() => void) | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let trayRegistered = false;

  function entryOf(win: unknown): StickyEntry | undefined {
    return (win as WinHandle)._instance;
  }

  function bindLifecycleListeners(): void {
    if (pageHideBound) return;
    pageHideBound = true;
    unbindPageHide = bindPageHide(() => {
      for (const win of liveStickyWindows()) flushSave(entryOf(win));
    });
    unwireDarkMode = wireDarkModeSync();
    if (!unsubscribeDir) {
      unsubscribeDir = vfsSubscribe(STICKIES_DIR, () => {
        if (syncTimer) return;
        syncTimer = setTimeout(() => {
          syncTimer = null;
          syncAllStickies().catch((e) => console.error("[stickies] watch sync:", e));
        }, 50);
      });
    }
  }

  // ── Tray ─────────────────────────────────────────────────────────────
  function ensureTrayIcon(): void {
    if (trayRegistered) {
      refreshTray();
      return;
    }
    trayRegistered = true;
    tray.add({
      id: TRAY_ID,
      label: "Stickies",
      icon: "px-sticker",
      onClick: openTrayMenu,
      onContextMenu: openTrayMenu,
    });
    refreshTray();
  }
  function refreshTray(): void {
    if (!trayRegistered) {
      ensureTrayIcon();
      return;
    }
    const visible = liveStickyWindows().filter(isWinVisible);
    const label = visible.length ? `Stickies (${visible.length})` : "Stickies";
    tray.update(TRAY_ID, { label });
  }
  function openTrayMenu(e: { clientX?: number; clientY?: number } | undefined): void {
    const x = e?.clientX ?? 0;
    const y = e?.clientY ?? 0;
    openMenu({
      x,
      y,
      items: [
        { label: "New Sticky", action: () => createSticky(null) },
        { separator: true },
        { label: "Quit", action: () => quitStickies() },
      ],
    });
  }
  async function quitStickies(): Promise<void> {
    const { quitApp } = await import("../../app-registry.ts");
    quitApp("stickies");
  }

  // ── Save / geometry plumbing ────────────────────────────────────────
  function scheduleSave(entry: StickyEntry | undefined): void {
    if (!entry) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }
  function flushSave(entry: StickyEntry | undefined): void {
    if (!entry?.body) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    const body = entry.body.getValue();
    if (body === entry.lastSavedBody) return;
    entry.lastSavedBody = body;
    patchById(entry.id, { body }).catch((e: unknown) => {
      console.error("[stickies] save failed:", e);
    });
  }
  function scheduleGeomSave(entry: StickyEntry): void {
    if (isMobileViewport()) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.geomTimer) clearTimeout(entry.geomTimer);
    entry.geomTimer = setTimeout(() => flushGeomSave(entry), SAVE_DEBOUNCE_MS);
  }
  function flushGeomSave(entry: StickyEntry): void {
    if (entry.geomTimer) {
      clearTimeout(entry.geomTimer);
      entry.geomTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    const geom = readGeom(entry.win);
    if (!geom) return;
    if (
      geom.x === entry.lastX &&
      geom.y === entry.lastY &&
      geom.w === entry.lastW &&
      geom.h === entry.lastH
    ) {
      return;
    }
    entry.lastX = geom.x;
    entry.lastY = geom.y;
    entry.lastW = geom.w;
    entry.lastH = geom.h;
    patchById(entry.id, geom).catch((e: unknown) => {
      console.error("[stickies] geom save failed:", e);
    });
  }
  function scheduleFocusSave(entry: StickyEntry): void {
    if (!isWritablePath(entry.path)) return;
    if (entry.focusTimer) clearTimeout(entry.focusTimer);
    entry.focusTimer = setTimeout(() => {
      entry.focusTimer = null;
      patchById(entry.id, { lastFocused: Date.now() }).catch((e: unknown) => {
        console.error("[stickies] focus save failed:", e);
      });
    }, SAVE_DEBOUNCE_MS);
  }

  // ── Context menu ─────────────────────────────────────────────────────
  async function setColor(entry: StickyEntry, color: string | undefined): Promise<void> {
    applyColor(entry.win, color);
    try {
      await patchById(entry.id, { color });
    } catch (e) {
      console.error("[stickies] color save failed:", e);
    }
  }
  async function setPinned(entry: StickyEntry, pinned: boolean): Promise<void> {
    applyPinned(entry.win, pinned);
    try {
      await patchById(entry.id, { pinned });
    } catch (e) {
      console.error("[stickies] pin save failed:", e);
    }
  }
  async function renameSticky(entry: StickyEntry): Promise<void> {
    const current = pathLabel(entry.path);
    const result = await promptDialog("", {
      title: "Rename sticky",
      defaultValue: current,
      okLabel: "Rename",
      cancelLabel: "Cancel",
    });
    if (result == null) return;
    const next = result.trim();
    if (!next || next === current) return;
    try {
      await vfsRenameById(entry.id, { name: next });
    } catch (e) {
      console.error("[stickies] rename failed:", e);
    }
  }
  function openStickyMenu(entry: StickyEntry, x: number, y: number): void {
    const current = (entry.win as WinHandle).dataset.color || "yellow";
    const pinned = isPinned(entry.win);
    const items: MenuItem[] = COLORS.map((c) => ({
      label: c.label,
      swatch: paperSwatch(c.id),
      indicator: "radio",
      current: c.id === current,
      action: () => setColor(entry, c.id),
    }));
    items.push({ separator: true });
    items.push({
      label: "Pin to Desktop",
      indicator: "check",
      current: pinned,
      action: () => setPinned(entry, !pinned),
    });
    items.push({ separator: true });
    items.push({ label: "Rename…", action: () => renameSticky(entry) });
    items.push({ label: "Delete", action: () => confirmDelete(entry.win) });
    openMenu({ x, y, items });
  }

  function applyWritability(entry: StickyEntry): void {
    entry.readOnly.set(!isWritablePath(entry.path));
  }

  function wireStickyWindow(entry: StickyEntry): void {
    applyWritability(entry);
    entry.unwireEvents = wireStickyWindowEvents(entry.win, {
      canOpenMenu: () => isWritablePath(entry.path),
      onContextMenu: (x, y) => openStickyMenu(entry, x, y),
      onGeomChange: () => scheduleGeomSave(entry),
      onActiveChange: (isActive) => {
        applyActiveOffset(entry.win, isActive);
        if (isActive) scheduleFocusSave(entry);
      },
    });
    entry.unfollow = followById(entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        if (!newPath.startsWith(STICKIES_DIR + "/")) return;
        entry.path = newPath;
        (entry.win as WinHandle).setTitle(pathLabel(newPath));
        applyWritability(entry);
      },
      onChange: (raw) => {
        const fresh = raw as { body?: string; color?: string; pinned?: boolean } | null;
        if (!fresh) return;
        const incoming = fresh.body || "";
        if (incoming !== entry.body.getValue()) {
          entry.body.setValue(incoming);
          entry.lastSavedBody = incoming;
        }
        if ("color" in fresh) applyColor(entry.win, normalizeColor(fresh.color));
        if ("pinned" in fresh) {
          const desired = fresh.pinned !== false;
          if (desired !== isPinned(entry.win)) applyPinned(entry.win, desired);
        }
      },
    });
  }

  // Mount-or-focus the sticky at `path`. The record must already exist —
  // every creation flow writes the record first and lets syncAllStickies
  // pick it up.
  async function openSticky(path: string, opts: { focus?: boolean } = {}): Promise<unknown> {
    const wantFocus = opts.focus === true;
    bindLifecycleListeners();
    const entryStat = await vfsStat(path).catch(() => null);
    if (!entryStat) return null;
    const id = entryStat.id!;
    // The sticky record's app-owned payload fields, beyond the base entry.
    const rec = (await readById(id).catch(() => entryStat)) as
      | (VfsEntry & { w?: number; h?: number; pinned?: boolean; color?: string })
      | null;
    const finiteOr = (v: number | undefined, fallback: number) =>
      Number.isFinite(v) ? (v as number) : fallback;
    const initialX = finiteOr(rec?.x, snap(PLACEMENT_BASE_X));
    const initialY = finiteOr(rec?.y, snap(PLACEMENT_BASE_Y));
    const initialW = finiteOr(rec?.w, DEFAULT_W);
    const initialH = finiteOr(rec?.h, DEFAULT_H);
    const pinned = rec?.pinned !== false;

    const readOnly = signal(!isWritablePath(entryStat.path!));
    const { win, value: body } = await mountToolkitInstanceWindow(
      {
        app: "stickies",
        instanceKey: id,
        title: "sticky:" + id,
        label: pathLabel(entryStat.path!),
        skin: "paper",
        sticky: pinned,
        noTaskButton: pinned,
        noMaximize: true,
        noMinimize: true,
        minimized: true,
        width: initialW,
        height: initialH,
        rememberGeom: false,
        onClose: (closedWin: unknown) => confirmDelete(closedWin),
      },
      (chrome): ReturnType<typeof buildStickyBody> =>
        buildStickyBody(chrome, {
          readOnly,
          onInput: () => scheduleSave(entryOf(win)),
          onBlur: () => flushSave(entryOf(win)),
        }),
    );
    const mountedWin = win as unknown as WinHandle;

    // First mount only (cache hits skip straight through — win._instance is
    // already set from the earlier mount).
    if (!mountedWin._instance) {
      placeStickyWindow(mountedWin, { x: initialX, y: initialY, w: initialW, h: initialH });
      applyColor(mountedWin, normalizeColor(rec?.color));
      const entry: StickyEntry = {
        win: mountedWin,
        body,
        readOnly,
        saveTimer: null,
        geomTimer: null,
        focusTimer: null,
        unfollow: null,
        unwireEvents: null,
        id,
        path: entryStat.path!,
        lastX: initialX,
        lastY: initialY,
        lastW: initialW,
        lastH: initialH,
        detached: false,
        lastSavedBody: "",
      };
      mountedWin._instance = entry;
      wireStickyWindow(entry);
      body.setValue((rec && rec.body) || "");
      entry.lastSavedBody = body.getValue();
    }

    if (mountedWin.dataset.closed || mountedWin.classList.contains("minimized")) {
      showWindowGroup(mountedWin, { bringToFront: wantFocus });
    } else if (wantFocus) {
      bringWindowToFront(mountedWin);
    }
    if (wantFocus) {
      setTimeout(() => entryOf(mountedWin)?.body.focusEnd(), 80);
    }
    ensureTrayIcon();
    return mountedWin;
  }

  // ── X-button / delete flow ────────────────────────────────────────────
  async function confirmDelete(win: unknown): Promise<void> {
    const entry = entryOf(win);
    if (!entry) {
      hideWindowGroup(win);
      return;
    }
    flushSave(entry);
    const body = entry.body?.getValue()?.trim() || "";
    const name = pathLabel(entry.path);
    if (isUnloved(name, body)) {
      try {
        await vfsRemove(entry.path);
      } catch (e) {
        console.error("[stickies] delete failed:", e);
      }
      return;
    }
    const ok = await confirmDialog(`Move "${name}" to the Trash?`, {
      title: "Delete Sticky",
      okLabel: "Move to Trash",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
    try {
      await vfsMoveToTrash(entry.path);
    } catch (e) {
      console.error("[stickies] move-to-trash failed:", e);
    }
  }

  // ── Teardown / sync ────────────────────────────────────────────────────
  function tearDownWindow(win: unknown): void {
    const entry = entryOf(win);
    if (entry) {
      flushSave(entry);
      try {
        entry.unfollow?.();
      } catch {
        /* ignore */
      }
      try {
        entry.unwireEvents?.();
      } catch {
        /* ignore */
      }
      for (const key of ["saveTimer", "geomTimer", "focusTimer"] as const) {
        if (entry[key]) {
          clearTimeout(entry[key] as ReturnType<typeof setTimeout>);
          entry[key] = null;
        }
      }
    }
    removeWindow(win);
  }

  const DETACH_REMOVE_MS = 240;
  function detachStickyWindow(win: unknown): void {
    const entry = entryOf(win);
    if (entry?.detached) return;
    if (entry) entry.detached = true;
    hideWindowGroup(win);
    if (entry) {
      try {
        entry.unfollow?.();
      } catch {
        /* ignore */
      }
      try {
        entry.unwireEvents?.();
      } catch {
        /* ignore */
      }
      for (const key of ["saveTimer", "geomTimer", "focusTimer"] as const) {
        if (entry[key]) {
          clearTimeout(entry[key] as ReturnType<typeof setTimeout>);
          entry[key] = null;
        }
      }
    }
    setTimeout(() => removeWindow(win), DETACH_REMOVE_MS);
  }

  async function syncAllStickies(opts: { focusPath?: string | null } = {}): Promise<void> {
    const focusPath = opts.focusPath ?? null;
    bindLifecycleListeners();
    let items: Array<{
      type?: string;
      id: string;
      path: string;
      name?: string;
      lastFocused?: number;
    }> = [];
    try {
      items = (await vfsList(STICKIES_DIR)) as typeof items;
    } catch {
      items = [];
    }
    const files = items.filter((it) => it.type !== "folder");
    const livingIds = new Set(files.map((it) => it.id));
    for (const win of liveStickyWindows()) {
      const id = entryOf(win)?.id;
      if (id != null && !livingIds.has(id)) detachStickyWindow(win);
    }
    files.sort((a, b) => {
      const af = a.lastFocused || 0;
      const bf = b.lastFocused || 0;
      if (af !== bf) return af - bf;
      return (a.name || "").localeCompare(b.name || "");
    });
    for (const it of files) {
      await openSticky(it.path, { focus: it.path === focusPath }).catch((e: unknown) =>
        console.error("[stickies] open failed:", it.path, e),
      );
    }
    refreshTray();
  }

  // Public launch entry. With no `path`, opens any existing stickies;
  // creates a fresh one only when the dir is empty.
  async function showStickies(path?: string): Promise<void> {
    bindLifecycleListeners();
    await legacyMigration;
    let target = path;
    if (!target) {
      const existing = await vfsList(STICKIES_DIR).catch(() => []);
      const hasStickies = existing.some((it: { type?: string }) => it.type !== "folder");
      if (!hasStickies) {
        await ensureStickiesDir();
        const name = await nextStickyName();
        target = STICKIES_DIR + "/" + name;
        const placement = pickPlacement(openStickyPositions());
        await vfsWrite(target, {
          type: "note",
          creator: "stickies",
          body: "",
          x: placement.x,
          y: placement.y,
          w: DEFAULT_W,
          h: DEFAULT_H,
        });
      }
    }
    await syncAllStickies({ focusPath: target });
  }

  async function openUrlStickies(parsed: { rest?: string } | null | undefined): Promise<void> {
    if (parsed?.rest === "startup") {
      const items = await vfsList(STICKIES_DIR).catch(() => []);
      const hasStickies = items.some((it: { type?: string }) => it.type !== "folder");
      if (!hasStickies) {
        await quitStickies();
        return;
      }
    }
    await showStickies();
  }

  function isVisible(): boolean {
    return liveStickyWindows().some(isWinVisible);
  }
  function hide(): void {
    for (const win of liveStickyWindows()) {
      if (isWinVisible(win)) {
        flushSave(entryOf(win));
        hideWindowGroup(win);
      }
    }
    refreshTray();
  }
  function openFile(entry: { path?: string } | null | undefined): void {
    if (entry?.path) showStickies(entry.path);
  }
  function onQuit(): void {
    for (const win of liveStickyWindows()) tearDownWindow(win);
    unbindPageHide?.();
    unbindPageHide = null;
    unwireDarkMode?.();
    unwireDarkMode = null;
    pageHideBound = false;
    if (unsubscribeDir) {
      unsubscribeDir();
      unsubscribeDir = null;
    }
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (trayRegistered) {
      tray.remove(TRAY_ID);
      trayRegistered = false;
    }
  }

  async function listStickyRecords(): Promise<Array<{ id: string; path: string; name?: string }>> {
    const items = (await vfsList(STICKIES_DIR).catch(() => [])) as Array<{
      id: string;
      path: string;
      name?: string;
      type?: string;
    }>;
    return items.filter((it) => it.type !== "folder");
  }
  async function newNote(args: { text?: string } = {}): Promise<string> {
    const path = await createSticky(null);
    const text = typeof args.text === "string" ? args.text : "";
    if (text) {
      const st = await vfsStat(path).catch(() => null);
      if (st) await patchById(st.id!, { body: text });
    }
    return path;
  }
  async function count(): Promise<number> {
    return (await listStickyRecords()).length;
  }
  async function notes(): Promise<
    Array<{ path: string; name?: string; text: string; color: string; pinned: boolean }>
  > {
    const out: Array<{
      path: string;
      name?: string;
      text: string;
      color: string;
      pinned: boolean;
    }> = [];
    for (const it of await listStickyRecords()) {
      const rec = (await readById(it.id).catch(() => null)) as
        | (VfsEntry & { color?: string; pinned?: boolean })
        | null;
      out.push({
        path: it.path,
        name: it.name,
        text: rec?.body || "",
        color: rec?.color || "yellow",
        pinned: rec?.pinned !== false,
      });
    }
    return out;
  }

  return {
    show: (path?: string) => showStickies(path),
    hide,
    isVisible,
    openFile,
    openUrl: (_url: string, parsed: { rest?: string } | null | undefined) =>
      openUrlStickies(parsed),
    onQuit,
    newNote,
    count,
    notes,
  };
}
