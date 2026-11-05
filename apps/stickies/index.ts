import { Menu } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Stickies — desktop-layer floating sticky notes, each a yore-window with
// `sticky` + `noTaskButton` so a pinned note sits in the band between the
// wallpaper and normal windows. Those two flags stay paired on pin/unpin
// (`applyStickyPin`) so an unpinned note gets a real taskbar / switcher
// button. Multi-window instanceKey app: one VFS record per note under
// /Home/Library/Stickies/, one yore-window per record.
//
// This file is DOM-free (the no-DOM gate). Window identity is the semantic
// Window from mountToolkitInstanceWindow — flags, title, and color go through
// that object, and per-note state lives in a WeakMap keyed by it.
// Geometry / contextmenu / paper-palette wiring lives in stickies-window.ts
// (also nodom: it uses the semantic window API and talks to platform seams).
// Pure logic (paper palette, path/placement math, VFS migration) lives in
// store.ts. The body widgets (banner + textarea) live in view.ts.

import { signal } from "../../sdk/std/signal.ts";
import { onPageHide } from "../../sdk/platform/lifecycle.ts";
import { reserveDesktopIconTop } from "../../sdk/system/desktop-icon-area.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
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
  watch as vfsWatch,
  type FileWatch,
  isWritablePath,
} from "../../sdk/system/files.ts";
import type { FileEntry } from "../../sdk/system/files/internal/entries.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import {
  showWindowGroup,
  hideWindowGroup,
  onWindowViewportResize,
} from "../../sdk/system/windows.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import * as tray from "../../sdk/system/tray.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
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
  type StickyRecord,
} from "./store.ts";
import {
  liveStickyWindows,
  isWinVisible,
  viewportWidth,
  isMobileViewport,
  openStickyPositions,
  placeStickyWindow,
  MOBILE_ICON_INSET,
  applyColor,
  isPinned,
  applyPinned,
  applyActiveOffset,
  readGeom,
  removeWindow,
  wireStickyWindowEvents,
  wireDarkModeSync,
  paperSwatch,
  bringWindowToFront,
} from "./stickies-window.ts";

const STICKIES_DIR_ICON = appFolderIcon("px-sticker");
const TRAY_ID = "stickies";

interface StickyEntry {
  win: Window;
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
  colorId: string;
  mobileCardLabel: { set(value: string): void } | null;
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
  const { openApp } = await import("../../sdk/system/apps.ts");
  const path = await createStickyRecord(extras || {});
  await openApp("stickies", path);
  return path;
}

export function create() {
  let pageHideBound = false;
  let unbindPageHide: (() => void) | null = null;
  let unwireDarkMode: (() => void) | null = null;
  let unsubscribeDir: FileWatch | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let trayRegistered = false;
  let releaseIconInset: (() => void) | null = null;
  let stopMobileResize: (() => void) | null = null;
  let mobileSelectedId: string | null = null;
  let mobileOrder: Window[] = [];
  const instances = new WeakMap<Window, StickyEntry>();

  function entryOf(win: Window): StickyEntry | undefined {
    return instances.get(win);
  }

  function layoutMobileCards(): void {
    if (!isMobileViewport()) return;
    for (const [index, win] of mobileOrder.entries()) {
      const entry = entryOf(win);
      if (!entry) continue;
      placeStickyWindow(win, {
        x: entry.lastX,
        y: entry.lastY,
        w: entry.lastW,
        h: entry.lastH,
      });
      entry.mobileCardLabel?.set(`${pathLabel(entry.path)}  ·  ${index + 1}/${mobileOrder.length}`);
      win.setVisibility(entry.id === mobileSelectedId);
    }
    const selected = mobileOrder.find((win) => entryOf(win)?.id === mobileSelectedId);
    selected?.activate();
  }

  function selectMobileCard(step: number): void {
    const index = mobileOrder.findIndex((win) => entryOf(win)?.id === mobileSelectedId);
    if (index < 0 || mobileOrder.length < 2) return;
    const nextWindow = mobileOrder[(index + step + mobileOrder.length) % mobileOrder.length];
    const nextEntry = nextWindow ? entryOf(nextWindow) : undefined;
    if (nextEntry) mobileSelectedId = nextEntry.id;
    layoutMobileCards();
  }

  function showMobileCards(
    files: ReadonlyArray<{ id: string; path: string }>,
    focusPath: string | null,
  ) {
    if (!isMobileViewport()) return;
    mobileOrder = files
      .map((file) => liveStickyWindows().find((win) => entryOf(win)?.id === file.id))
      .filter((win): win is Window => !!win);
    const focused = focusPath && files.find((file) => file.path === focusPath);
    if (focused) mobileSelectedId = focused.id;
    if (!mobileOrder.some((win) => entryOf(win)?.id === mobileSelectedId)) {
      const firstWindow = mobileOrder[0];
      mobileSelectedId = firstWindow ? (entryOf(firstWindow)?.id ?? null) : null;
    }
    if (mobileOrder.length && !releaseIconInset)
      releaseIconInset = reserveDesktopIconTop(MOBILE_ICON_INSET);
    if (!mobileOrder.length && releaseIconInset) {
      releaseIconInset();
      releaseIconInset = null;
    }
    layoutMobileCards();
  }

  function bindLifecycleListeners(): void {
    if (pageHideBound) return;
    pageHideBound = true;
    unbindPageHide = onPageHide(() => {
      for (const win of liveStickyWindows()) flushSave(entryOf(win));
    });
    unwireDarkMode = wireDarkModeSync();
    if (isMobileViewport()) stopMobileResize = onWindowViewportResize(layoutMobileCards);
    if (!unsubscribeDir) {
      unsubscribeDir = vfsWatch(STICKIES_DIR, () => {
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
    });
    tray.onClick(TRAY_ID, openTrayMenu);
    tray.onContextMenu(TRAY_ID, openTrayMenu);
    refreshTray();
  }
  function refreshTray(): void {
    if (!trayRegistered) {
      ensureTrayIcon();
      return;
    }
    const count = isMobileViewport()
      ? mobileOrder.length
      : liveStickyWindows().filter(isWinVisible).length;
    const label = count ? `Stickies (${count})` : "Stickies";
    tray.update(TRAY_ID, { label });
  }
  function openTrayMenu(e: { x: number; y: number } | undefined): void {
    const x = e?.x ?? 0;
    const y = e?.y ?? 0;
    openMenu(
      {
        menu: new Menu().replaceItems([
          new Menu("New Sticky").onClick(() => void createSticky(null)),
          new Menu().separator(),
          new Menu("Quit").onClick(() => void quitStickies()),
        ]),
        x,
        y,
      },
      desktopEnvironment(),
    );
  }
  async function quitStickies(): Promise<void> {
    const { quitApp } = await import("../../sdk/system/apps.ts");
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
    if (isMobileViewport() || !isWritablePath(entry.path)) return;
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
      patchById<StickyRecord>(entry.id, { lastFocused: Date.now() }).catch((e: unknown) => {
        console.error("[stickies] focus save failed:", e);
      });
    }, SAVE_DEBOUNCE_MS);
  }

  // ── Context menu ─────────────────────────────────────────────────────
  async function setColor(entry: StickyEntry, color: string | undefined): Promise<void> {
    entry.colorId = color || "yellow";
    applyColor(entry.win, color);
    try {
      await patchById<StickyRecord>(entry.id, { color });
    } catch (e) {
      console.error("[stickies] color save failed:", e);
    }
  }
  async function setPinned(entry: StickyEntry, pinned: boolean): Promise<void> {
    if (!isMobileViewport()) applyPinned(entry.win, pinned);
    try {
      await patchById<StickyRecord>(entry.id, { pinned });
    } catch (e) {
      console.error("[stickies] pin save failed:", e);
    }
  }
  async function renameSticky(entry: StickyEntry): Promise<void> {
    const current = pathLabel(entry.path);
    // Renaming/deleting a sticky is a question about THAT note's window.
    const result = await promptDialog("", {
      parent: entry.win,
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
    const current = entry.colorId;
    const pinned = isPinned(entry.win);
    const menu = new Menu().replaceItems(
      COLORS.map((c) =>
        new Menu(c.label)
          .swatch(paperSwatch(c.id))
          .indicator("radio")
          .checked(c.id === current)
          .onClick(() => void setColor(entry, c.id)),
      ),
    );
    menu.add(new Menu().separator());
    if (!isMobileViewport()) {
      menu.add(
        new Menu("Pin to Desktop")
          .indicator("check")
          .checked(pinned)
          .onClick(() => void setPinned(entry, !pinned)),
      );
      menu.add(new Menu().separator());
    }
    menu.add(new Menu("Rename…").onClick(() => void renameSticky(entry)));
    menu.add(new Menu("Delete").onClick(() => void confirmDelete(entry.win)));
    openMenu({ menu, x, y }, desktopEnvironment());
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
    entry.unfollow = followById(browserVfs, entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        if (!newPath.startsWith(STICKIES_DIR + "/")) return;
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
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
          if (!isMobileViewport() && desired !== isPinned(entry.win))
            applyPinned(entry.win, desired);
        }
      },
    });
  }

  // Mount-or-focus the sticky at `path`. The record must already exist —
  // every creation flow writes the record first and lets syncAllStickies
  // pick it up.
  async function openSticky(path: string, opts: { focus?: boolean } = {}): Promise<Window | null> {
    const wantFocus = opts.focus === true;
    bindLifecycleListeners();
    const entryStat = await vfsStat(path).catch(() => null);
    if (!entryStat) return null;
    const id = entryStat.id!;
    // The sticky record's app-owned payload fields, beyond the base entry.
    const rec = (await readById(id).catch(() => entryStat)) as
      | (FileEntry & { w?: number; h?: number; pinned?: boolean; color?: string })
      | null;
    const finiteOr = (v: number | undefined, fallback: number) =>
      Number.isFinite(v) ? (v as number) : fallback;
    const initialX = finiteOr(rec?.x, snap(PLACEMENT_BASE_X));
    const initialY = finiteOr(rec?.y, snap(PLACEMENT_BASE_Y));
    const initialW = finiteOr(rec?.w, DEFAULT_W);
    const initialH = finiteOr(rec?.h, DEFAULT_H);
    const pinned = rec?.pinned !== false;

    const readOnly = signal(!isWritablePath(entryStat.path!));
    let mobileCardLabel: ReturnType<typeof signal<string>> | null = null;
    const { win, value: body } = await mountToolkitInstanceWindow(
      {
        app: "stickies",
        instanceKey: id,
        title: "sticky:" + id,
        label: pathLabel(entryStat.path!),
        paper: true,
        sticky: isMobileViewport() || pinned,
        noTaskButton: isMobileViewport() || pinned,
        noMaximize: true,
        noMinimize: true,
        minimized: true,
        width: initialW,
        height: initialH,
        rememberGeom: false,
        onClose: (closedWin) => confirmDelete(closedWin),
      },
      (window): ReturnType<typeof buildStickyBody> => {
        mobileCardLabel = isMobileViewport() ? signal(pathLabel(entryStat.path!)) : null;
        return buildStickyBody(window, {
          readOnly,
          onInput: () => scheduleSave(entryOf(win)),
          onBlur: () => flushSave(entryOf(win)),
          mobileCard: mobileCardLabel
            ? {
                label: mobileCardLabel,
                onPrevious: () => selectMobileCard(-1),
                onNext: () => selectMobileCard(1),
                onClose: () => void confirmDelete(window),
              }
            : undefined,
        });
      },
    );
    const mountedWin = win;

    // First mount only (cache hits skip straight through — the WeakMap
    // already has this handle from the earlier mount).
    if (!instances.has(mountedWin)) {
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
        colorId: normalizeColor(rec?.color) ?? "yellow",
        mobileCardLabel,
        lastSavedBody: "",
      };
      instances.set(mountedWin, entry);
      wireStickyWindow(entry);
      body.setValue((rec && rec.body) || "");
      entry.lastSavedBody = body.getValue();
    }

    if (mountedWin.isClosed() || mountedWin.isMinimized()) {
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
  async function confirmDelete(win: Window): Promise<void> {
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
      parent: win,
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
  function tearDownWindow(win: Window): void {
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
  function detachStickyWindow(win: Window): void {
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
    showMobileCards(files, focusPath);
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
    releaseIconInset?.();
    releaseIconInset = null;
    refreshTray();
  }
  function openFile(entry: { path?: string } | null | undefined): void {
    if (entry?.path) showStickies(entry.path);
  }
  function onQuit(): void {
    releaseIconInset?.();
    releaseIconInset = null;
    stopMobileResize?.();
    stopMobileResize = null;
    for (const win of liveStickyWindows()) tearDownWindow(win);
    unbindPageHide?.();
    unbindPageHide = null;
    unwireDarkMode?.();
    unwireDarkMode = null;
    pageHideBound = false;
    if (unsubscribeDir) {
      unsubscribeDir.cancel();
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
        | (FileEntry & { color?: string; pinned?: boolean })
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

import * as browserVfs from "../../sdk/system/files.ts";
