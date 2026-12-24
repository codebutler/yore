import { Menu } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Stickies — desktop-layer floating sticky notes, each a yore-window with
// `sticky` + `noTaskButton` so a pinned note sits in the band between the
// wallpaper and normal windows. Those two flags stay paired on pin/unpin
// (`applyStickyPin`) so an unpinned note gets a real taskbar / switcher
// button. Multi-window instanceKey app: one VFS record per note under
// Stickies' data folder (stickiesDir()), one yore-window per record.
//
// This file is DOM-free (the no-DOM gate). Window identity is the semantic
// Window from mountToolkitInstanceWindow — flags, title, and color go through
// that object, and per-note state lives in a WeakMap keyed by it.
// Geometry / contextmenu / paper-palette wiring lives in stickies-window.ts
// (also nodom: it uses the semantic window API and talks to platform seams).
// Pure logic (paper palette, path/placement math, VFS migration) lives in
// store.ts. The body widgets (banner + textarea) live in view.ts.

import { signal } from "../../sdk/std/signal.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import { reserveDesktopIconTop } from "../../sdk/system/desktop-icon-area.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  stat as vfsStat,
  list as vfsList,
  readById,
  readBlob as vfsReadBlob,
  patchById,
  beginSessionById,
  remove as vfsRemove,
  appFolderIcon,
  checkpointById,
  moveToTrash as vfsMoveToTrash,
  renameById as vfsRenameById,
  watch as vfsWatch,
  type FileWatch,
  type FileEntry,
  isWritablePath,
} from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import {
  windowWorkArea,
  showWindowGroup,
  hideWindowGroup,
  closeWindow,
  onWindowViewportResize,
} from "../../sdk/system/windows.ts";
import {
  isAppQuitting,
  isSessionEnding,
  setWindowClosePrompt,
  setWindowRevert,
  type WindowRevertOptions,
} from "../../sdk/system/windows/state.ts";
import {
  documentSaves,
  isUndecidedSave,
  type DocumentSaves,
} from "../../sdk/system/documents/saves.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import * as tray from "../../sdk/system/tray.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { buildStickyBody, type TearOff } from "./view.ts";
import {
  stickiesDir,
  isManagedStickyPath,
  createStickyFile,
  DEFAULT_W,
  DEFAULT_H,
  SAVE_DEBOUNCE_MS,
  TITLEBAR_H,
  PLACEMENT_BASE_X,
  PLACEMENT_BASE_Y,
  COLORS,
  snap,
  pathLabel,
  normalizeColor,
  isUnloved,
  pickPlacement,
  migrateLegacyNotes,
  nextStickyName,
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
  sheetLook,
  bringWindowToFront,
} from "./stickies-window.ts";

const STICKIES_DIR_ICON = appFolderIcon("px-sticker");
const TRAY_ID = "stickies";

interface StickyEntry {
  win: Window;
  body: ReturnType<typeof buildStickyBody>;
  readOnly: ReturnType<typeof signal<boolean>>;
  active: ReturnType<typeof signal<boolean>>;
  id: string;
  path: string;
  saves: DocumentSaves;
  saveTimer: ReturnType<typeof setTimeout> | null;
  geomTimer: ReturnType<typeof setTimeout> | null;
  focusTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  unwireEvents: (() => void) | null;
  lastX: number;
  lastY: number;
  lastW: number;
  lastH: number;
  detached: boolean;
  /** The user closes it without what could not be saved. */
  letGo: boolean;
  external: boolean;
  colorId: string;
  mobileCardLabel: { set(value: string): void } | null;
}

// One-time legacy migration, kicked off at module load exactly like the
// classic app (the registry loads this module lazily on first launch, so
// "module load" IS "first launch"). Launch entries await it so freshly
// migrated notes appear in the same open. Idempotent — instant no-op once
// the legacy Documents/Notes folder is gone.
const legacyMigration = migrateLegacyNotes(STICKIES_DIR_ICON).catch((e: unknown) =>
  console.warn("[stickies] legacy migration failed:", e),
);

// Custom create() override used by the registry's `creates:` entry — lands
// the new record in stickiesDir() regardless of where the menu fired, then
// opens it via the standard openApp lifecycle. `extras.x`/`extras.y` (the
// desktop right-click cursor) seed the initial position; the desktop menu
// pre-flips x to a right-edge offset (desktop icons use style.right), so
// it's flipped back here.
function finiteCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
function entryId(entry: FileEntry): string {
  const id = entry.id;
  if (typeof id !== "string") throw new Error("Stickies requires a VFS entry id");
  return id;
}
function entryPath(entry: FileEntry): string {
  const path = entry.path;
  if (typeof path !== "string") throw new Error("Stickies requires a VFS entry path");
  return path;
}

/** Reads a sticky's plain-text body from its record (or blob fallback for
 *  external plain-text files). Refuses folders and binary / non-UTF-8 files. */
async function readStickyBody(entryStat: FileEntry, rec: FileEntry | null): Promise<string> {
  if (entryStat.type === "folder" || rec?.type === "folder")
    throw new Error("Folders can’t be opened as sticky notes.");
  if (typeof rec?.body === "string") return rec.body;
  if (typeof entryStat.body === "string") return entryStat.body;
  if (rec?.type === "note" || entryStat.type === "note") return "";
  const blob = await vfsReadBlob(entryPath(entryStat)).catch(() => null);
  if (!blob) throw new Error("Only text files can be opened as stickies.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.includes(0)) throw new Error("Only text files can be opened as stickies.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Only text files can be opened as stickies.");
  }
}

export async function createStickyRecord(
  extras: { x?: unknown; y?: unknown } | null = {},
): Promise<string> {
  await legacyMigration;
  const placement =
    extras && finiteCoordinate(extras.x) && finiteCoordinate(extras.y)
      ? { x: snap(viewportWidth() - extras.x), y: snap(extras.y) }
      : pickPlacement(openStickyPositions());
  return createStickyFile(placement, STICKIES_DIR_ICON);
}

// Custom create() override consumed by the registry's `creates:` entry
// (manifest.js). `_parentPath` is unused — every sticky always lands in
// stickiesDir() regardless of where the menu was invoked.
export async function createSticky(
  _parentPath: string | null,
  extras: Record<string, unknown> | null = {},
): Promise<string> {
  const { openApp } = await import("../../sdk/system/apps.ts");
  const path = await createStickyRecord(extras || {});
  await openApp("stickies", path);
  return path;
}

export function create() {
  const retirement = new AsyncRetirement();
  retirement.own(legacyMigration);
  let quitCompletion: Promise<void> | null = null;
  function track<T>(completion: Promise<T>): Promise<T> {
    retirement.own(completion);
    return completion;
  }
  /** Awaits settlement during quit without re-throwing rejections that belong
   *  to the caller (such as openFile refusing a folder or binary file). */
  function trackCaller<T>(completion: Promise<T>): Promise<T> {
    retirement.own(
      completion.then(
        () => undefined,
        () => undefined,
      ),
    );
    return completion;
  }
  let quitting = false;
  const isQuitting = (): boolean => quitting;
  /** Whether the notes are closed by the end of the app or of the session: they
   *  are kept then, and shown again the next time. */
  const isLeaving = (): boolean => isAppQuitting("stickies") || isSessionEnding();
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
  const detachTimers = new Map<Window, ReturnType<typeof setTimeout>>();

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
      entry.mobileCardLabel?.set(
        `${pathLabel(entry.path)}  ·  ${String(index + 1)}/${String(mobileOrder.length)}`,
      );
      win.visible(entry.id === mobileSelectedId);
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
    if (isQuitting() || pageHideBound) return;
    pageHideBound = true;
    unbindPageHide = onPageHide(() => {
      for (const win of liveStickyWindows()) void flushSave(entryOf(win));
    });
    unwireDarkMode = wireDarkModeSync((win) => entryOf(win)?.body.handle.repaintPeel());
    if (isMobileViewport()) stopMobileResize = onWindowViewportResize(layoutMobileCards);
    if (!unsubscribeDir) {
      unsubscribeDir = vfsWatch(stickiesDir(), () => {
        if (syncTimer) return;
        syncTimer = setTimeout(() => {
          syncTimer = null;
          // (The last save of a note that just closed would bring it back.)
          if (isLeaving()) return;
          retirement.own(
            syncAllStickies().catch((e: unknown) => console.error("[stickies] watch sync:", e)),
          );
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
    const label = count ? `Stickies (${String(count)})` : "Stickies";
    tray.update(TRAY_ID, { label });
  }
  function openTrayMenu(e: { x: number; y: number } | undefined): void {
    const x = e?.x ?? 0;
    const y = e?.y ?? 0;
    openMenu(
      {
        menu: new Menu().replaceItems([
          new Menu("New Sticky").onClick(() => track(createSticky(null))),
          new Menu().separator(),
          new Menu("Quit").onClick(() => quitStickies()),
        ]),
        x,
        y,
      },
      desktopEnvironment(),
    );
  }
  async function quitStickies(): Promise<void> {
    const { quitApp } = await import("../../sdk/system/apps.ts");
    await quitApp("stickies");
  }

  // ── Save / geometry plumbing ────────────────────────────────────────
  function scheduleSave(entry: StickyEntry | undefined): void {
    if (isQuitting()) return;
    if (!entry) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      void flushSave(entry);
    }, SAVE_DEBOUNCE_MS);
  }
  /** Writes what the note holds, if that is not in its file yet. The user is
   *  told of a save that fails, and asked whose text stays where another
   *  program has changed the file (`documentSaves`). */
  function flushSave(entry: StickyEntry | undefined): Promise<"saved" | "undecided" | "failed"> {
    if (!entry) return Promise.resolve("saved");
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return Promise.resolve("saved");
    return track(
      entry.saves.save(entry.body.handle.getValue()).then(
        () => "saved" as const,
        (error: unknown) => {
          if (isUndecidedSave(error)) return "undecided" as const;
          console.error("[stickies] save failed:", error);
          return "failed" as const;
        },
      ),
    );
  }
  /** Whether the note's window may go: its text is saved, or the user lets go
   *  of it. */
  async function mayClose(entry: StickyEntry): Promise<boolean> {
    const outcome = await flushSave(entry);
    entry.letGo = false;
    if (outcome !== "failed") return outcome === "saved";
    entry.letGo = await confirmDialog(
      `Close without saving? Unsaved changes in “${pathLabel(entry.path)}” will be lost.`,
      {
        parent: entry.win,
        title: "Unsaved Changes",
        okLabel: "Close Without Saving",
        cancelLabel: "Cancel",
        defaultButton: "cancel",
      },
    );
    return entry.letGo;
  }
  /** Shows the file as it is now (`setWindowRevert`). */
  async function showFile(
    entry: StickyEntry,
    { ifUnedited, replacing }: WindowRevertOptions = {},
  ): Promise<void> {
    const shown = entry.body.handle.getValue();
    const file = await readById(entry.id);
    const body = await readStickyBody({ ...file, path: entry.path }, file);
    // (What was typed is saved in a moment, and that asks whose text stays.)
    if (ifUnedited && (entry.saveTimer || entry.body.handle.getValue() !== shown)) return;
    if (body !== entry.body.handle.getValue()) {
      if (replacing?.() === false) return;
      entry.body.handle.setValue(body);
    }
    entry.saves.loaded(file, entry.body.handle.getValue());
  }
  /** While its window is open a note has a session on its file, as a document
   *  has: what the window writes is the user's own then. */
  function openSession(entry: StickyEntry): void {
    const opening = beginSessionById(entry.id, { window: entry.win }).catch((error: unknown) => {
      // (A file that keeps no versions has no sessions either.)
      if (!(error instanceof Error && "code" in error && error.code === "ENOTSUP"))
        console.warn("[stickies] session did not open:", error);
      return null;
    });
    const end = async () => {
      const session = await opening;
      // The last save is part of it.
      await entry.saves.settled().catch(() => {});
      await session?.end();
    };
    entry.win.own(() => {
      retirement.own(
        end().catch((error: unknown) => {
          console.warn("[stickies] session did not end:", error);
        }),
      );
    });
  }
  function scheduleGeomSave(entry: StickyEntry): void {
    if (isQuitting()) return;
    if (isMobileViewport()) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.geomTimer) clearTimeout(entry.geomTimer);
    entry.geomTimer = setTimeout(() => {
      flushGeomSave(entry);
    }, SAVE_DEBOUNCE_MS);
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
    // The x and y of a file from elsewhere are its icon's place, not the note's.
    const kept: Partial<typeof geom> = entry.external ? { w: geom.w, h: geom.h } : geom;
    retirement.own(
      patchById(entry.id, kept).catch((e: unknown) => {
        console.error("[stickies] geom save failed:", e);
      }),
    );
  }
  function scheduleFocusSave(entry: StickyEntry): void {
    if (isQuitting()) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.focusTimer) clearTimeout(entry.focusTimer);
    entry.focusTimer = setTimeout(() => {
      entry.focusTimer = null;
      retirement.own(
        patchById<StickyRecord>(entry.id, { lastFocused: Date.now() }).catch((e: unknown) => {
          console.error("[stickies] focus save failed:", e);
        }),
      );
    }, SAVE_DEBOUNCE_MS);
  }

  // ── Context menu ─────────────────────────────────────────────────────
  async function setColor(entry: StickyEntry, color: string | undefined): Promise<void> {
    entry.colorId = color || "yellow";
    applyColor(entry.win, color);
    entry.body.handle.repaintPeel();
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
          .onClick(() => track(setColor(entry, c.id))),
      ),
    );
    menu.add(new Menu().separator());
    if (!isMobileViewport()) {
      menu.add(
        new Menu("Pin to Desktop")
          .indicator("check")
          .checked(pinned)
          .onClick(() => track(setPinned(entry, !pinned))),
      );
      menu.add(new Menu().separator());
    }
    menu.add(new Menu("Rename…").onClick(() => track(renameSticky(entry))));
    menu.add(
      new Menu(entry.external ? "Close" : "Delete").onClick(() => track(closeWindow(entry.win))),
    );
    openMenu({ menu, x, y }, desktopEnvironment());
  }

  function applyWritability(entry: StickyEntry): void {
    entry.readOnly.set(!isWritablePath(entry.path));
  }

  function wireStickyWindow(entry: StickyEntry): void {
    applyWritability(entry);
    openSession(entry);
    setWindowRevert(entry.win, {
      enabled: () => isWritablePath(entry.path),
      flush: () => entry.saves.save(entry.body.handle.getValue()),
      apply: (options) => showFile(entry, options),
    });
    setWindowClosePrompt(entry.win, () => mayClose(entry));
    entry.unwireEvents = wireStickyWindowEvents(entry.win, {
      canOpenMenu: () => isWritablePath(entry.path),
      onContextMenu: (x, y) => {
        openStickyMenu(entry, x, y);
      },
      onGeomChange: () => {
        scheduleGeomSave(entry);
      },
      onActiveChange: (isActive) => {
        entry.active.set(isActive);
        applyActiveOffset(entry.win, isActive);
        if (isActive) scheduleFocusSave(entry);
      },
    });
    entry.unfollow = followById(browserVfs, entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        if (!entry.external && !isManagedStickyPath(newPath)) return;
        entry.path = newPath;
        entry.external = !isManagedStickyPath(newPath);
        entry.win.title(pathLabel(newPath));
        applyWritability(entry);
      },
      onGone: () => {
        if (!entry.external) return;
        detachStickyWindow(entry.win);
        refreshTray();
      },
      onChange: (raw) => {
        // (The text is `documentSaves`' to follow.)
        const fresh = raw as { color?: string; pinned?: boolean } | null;
        if (!fresh) return;
        if ("color" in fresh) {
          entry.colorId = normalizeColor(fresh.color) ?? "yellow";
          applyColor(entry.win, normalizeColor(fresh.color));
          entry.body.handle.repaintPeel();
        }
        if ("pinned" in fresh) {
          const desired = fresh.pinned !== false;
          if (!isMobileViewport() && desired !== isPinned(entry.win))
            applyPinned(entry.win, desired);
        }
      },
    });
  }

  // Mount-or-focus the sticky at `path`. Managed stickies live in stickiesDir();
  // external plain-text files opened via Open With / Finder mount directly too.
  async function openSticky(path: string, opts: { focus?: boolean } = {}): Promise<Window | null> {
    const wantFocus = opts.focus === true;
    bindLifecycleListeners();
    const entryStat = await vfsStat(path).catch(() => null);
    if (isQuitting() || !entryStat) return null;
    const id = entryId(entryStat);
    const resolvedPath = entryPath(entryStat);
    const external = !isManagedStickyPath(resolvedPath);
    // The sticky record's app-owned payload fields, beyond the base entry.
    const rec = (await readById(id).catch(() => entryStat)) as
      | (FileEntry & { w?: number; h?: number; pinned?: boolean; color?: string })
      | null;
    if (isQuitting()) return null;
    const initialBody = await readStickyBody(entryStat, rec);
    if (isQuitting()) return null;
    const finiteOr = (v: number | undefined, fallback: number) =>
      Number.isFinite(v) ? (v as number) : fallback;
    const placement = external
      ? pickPlacement(openStickyPositions())
      : {
          x: finiteOr(rec?.x, snap(PLACEMENT_BASE_X)),
          y: finiteOr(rec?.y, snap(PLACEMENT_BASE_Y)),
        };
    const { x: initialX, y: initialY } = placement;
    const initialW = finiteOr(rec?.w, DEFAULT_W);
    const initialH = finiteOr(rec?.h, DEFAULT_H);
    const pinned = rec?.pinned !== false;

    const readOnly = signal(!isWritablePath(resolvedPath));
    const active = signal(false);
    let mobileCardLabel: ReturnType<typeof signal<string>> | null = null;
    const { win, value: body } = await mountToolkitInstanceWindow(
      {
        app: "stickies",
        instanceKey: id,
        title: "sticky:" + id,
        label: pathLabel(resolvedPath),
        paper: true,
        sticky: isMobileViewport() || pinned,
        noTaskButton: isMobileViewport() || pinned,
        noMaximize: true,
        noMinimize: true,
        minimized: true,
        width: initialW,
        height: initialH,
        rememberGeom: false,
        onClose: (closedWin) => track(handleClose(closedWin)),
      },
      (window): ReturnType<typeof buildStickyBody> => {
        mobileCardLabel = isMobileViewport() ? signal(pathLabel(resolvedPath)) : null;
        return buildStickyBody(window, {
          readOnly,
          active,
          onInput: () => {
            scheduleSave(entryOf(win));
          },
          onBlur: () => {
            // (A question that was left open is not asked again for this.)
            const entry = entryOf(win);
            if (entry?.saveTimer) void flushSave(entry);
          },
          sheet: () => sheetLook(window.paperColorId() ?? undefined),
          onTearOff:
            isMobileViewport() || external
              ? undefined
              : (at) => {
                  const entry = entryOf(win);
                  return entry ? tearOff(entry, at) : null;
                },
          mobileCard: mobileCardLabel
            ? {
                label: mobileCardLabel,
                onPrevious: () => {
                  selectMobileCard(-1);
                },
                onNext: () => {
                  selectMobileCard(1);
                },
                onClose: () => track(closeWindow(window)),
              }
            : undefined,
        });
      },
    );
    const mountedWin = win;
    if (isQuitting()) {
      removeWindow(mountedWin);
      return null;
    }

    // First mount only (cache hits skip straight through — the WeakMap
    // already has this handle from the earlier mount).
    if (!instances.has(mountedWin)) {
      placeStickyWindow(mountedWin, { x: initialX, y: initialY, w: initialW, h: initialH });
      applyColor(mountedWin, normalizeColor(rec?.color));
      const entry: StickyEntry = {
        win: mountedWin,
        body,
        readOnly,
        active,
        saveTimer: null,
        geomTimer: null,
        focusTimer: null,
        unfollow: null,
        unwireEvents: null,
        id,
        path: resolvedPath,
        saves: documentSaves(mountedWin, (text, to) => patchById(id, { body: text }, to), {
          file: id,
        }),
        lastX: initialX,
        lastY: initialY,
        lastW: initialW,
        lastH: initialH,
        detached: false,
        letGo: false,
        external,
        colorId: normalizeColor(rec?.color) ?? "yellow",
        mobileCardLabel,
      };
      instances.set(mountedWin, entry);
      wireStickyWindow(entry);
      active.set(mountedWin.isActive());
      body.handle.setValue(initialBody);
      entry.saves.loaded(rec ?? entryStat, body.handle.getValue());
    }

    if (mountedWin.isClosed() || mountedWin.isMinimized()) {
      showWindowGroup(mountedWin, { bringToFront: wantFocus });
    } else if (wantFocus) {
      bringWindowToFront(mountedWin);
    }
    if (wantFocus) {
      setTimeout(() => {
        if (!isQuitting()) entryOf(mountedWin)?.body.handle.focusEnd();
      }, 80);
    }
    ensureTrayIcon();
    return mountedWin;
  }

  // ── Tear-off ──────────────────────────────────────────────────────────
  // The sheet you wrote on comes away where it was dropped, as a sticky of
  // its own; this sticky stays behind as the pad, a fresh blank sheet of
  // the same colour. Its old text stays in the file's Version History.
  // Where the torn sheet will land is decided at once, so the view can fly
  // the sheet there once its writing is saved; the files are written once it
  // has landed, so that work does not stall the flight.
  function tearOff(entry: StickyEntry, at: { x: number; y: number }): TearOff | null {
    if (entry.external || !isWritablePath(entry.path) || isQuitting()) return null;
    const geom = readGeom(entry.win);
    const w = geom?.w ?? DEFAULT_W;
    const h = geom?.h ?? DEFAULT_H;
    // Centred on where it was let go, kept on the desktop.
    const area = windowWorkArea();
    const clamp = (v: number, lo: number, hi: number) =>
      Math.max(lo, Math.min(v, Math.max(lo, hi)));
    const x = snap(clamp(at.x - w / 2, area.left, area.left + area.width - w));
    const y = snap(clamp(at.y - h / 2, area.top, area.top + area.height - h));
    // The new note opens with the focus: its frame is the full rect, a
    // one-pixel border around the titlebar and the body.
    const text = entry.body.handle.getValue();
    return {
      body: { x: x + 1, y: y + TITLEBAR_H + 1, w: w - 2, h: h - TITLEBAR_H - 1 },
      saved: flushSave(entry).then(
        (outcome) => outcome === "saved" && entry.body.handle.getValue() === text,
      ),
      land: () => track(finishTearOff(entry, { x, y, w, h })),
    };
  }

  async function finishTearOff(
    entry: StickyEntry,
    place: { x: number; y: number; w: number; h: number },
  ): Promise<void> {
    const text = entry.body.handle.getValue();
    // Land the sheet's writing and keep it as a named version of the pad,
    // so blanking the pad can be undone from Version History. A sheet that
    // could not be saved, or that the file's text took the place of, stays.
    if ((await flushSave(entry)) !== "saved" || entry.body.handle.getValue() !== text) return;
    if (text.trim()) {
      await checkpointById(entry.id, { label: "Before tearing off" }).catch((e: unknown) => {
        console.warn("[stickies] tear-off checkpoint failed:", e);
      });
    }
    // A note's own name goes with its writing; the pad takes a fresh one.
    const name = pathLabel(entry.path);
    const named = !/^Sticky \d+$/.test(name);
    if (named) await vfsRenameById(entry.id, { name: await nextStickyName() });
    if (isQuitting()) return;
    const path = await createStickyFile({ x: place.x, y: place.y }, STICKIES_DIR_ICON, {
      name: named ? name : undefined,
      body: text,
      color: normalizeColor(entry.colorId),
      pinned: isPinned(entry.win),
      w: place.w,
      h: place.h,
    });
    if (isQuitting()) return;
    // (What was typed on the pad meanwhile stays on it.)
    if (entry.body.handle.getValue() === text) entry.body.handle.setValue("");
    await flushSave(entry);
    await openSticky(path, { focus: true });
  }

  // ── X-button / close / delete flow ────────────────────────────────────
  // What the note holds is saved by then (`mayClose`).
  // Closing a managed sticky deletes (trashes) it; closing an external file
  // opened via Open With flushes any pending edits and closes the window
  // without deleting the user's file on disk; so does any as Stickies quits or
  // the session ends: the next one finds them here again. One that is closed
  // without its last words stays as it was saved: that was the question.
  async function handleClose(win: Window): Promise<void> {
    const entry = entryOf(win);
    if (!entry) {
      hideWindowGroup(win);
      return;
    }
    if (entry.external || entry.letGo || isLeaving()) {
      tearDownWindow(win);
      refreshTray();
      return;
    }
    await confirmDelete(win);
  }

  async function confirmDelete(win: Window): Promise<void> {
    const entry = entryOf(win);
    if (!entry) {
      hideWindowGroup(win);
      return;
    }
    const body = entry.body.handle.getValue().trim();
    const name = pathLabel(entry.path);
    if (isUnloved(name, body)) {
      try {
        await vfsRemove(entry.path, { id: entry.id });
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
      await vfsMoveToTrash(entry.path, { id: entry.id });
    } catch (e) {
      console.error("[stickies] move-to-trash failed:", e);
    }
  }

  // ── Teardown / sync ────────────────────────────────────────────────────
  function tearDownWindow(win: Window): void {
    const detachTimer = detachTimers.get(win);
    if (detachTimer !== undefined) {
      clearTimeout(detachTimer);
      detachTimers.delete(win);
    }
    const entry = entryOf(win);
    if (entry) {
      if (!entry.letGo) void flushSave(entry);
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
          clearTimeout(entry[key]);
          entry[key] = null;
        }
      }
    }
    removeWindow(win);
  }

  /** The file of a note went elsewhere, or is gone: what was typed since its
   *  last save goes with it, or else becomes a note of its own. */
  async function keepLastWords(entry: StickyEntry): Promise<void> {
    const text = entry.body.handle.getValue();
    if ((await flushSave(entry)) !== "failed" || !text.trim()) return;
    try {
      await createStickyFile({ x: entry.lastX, y: entry.lastY }, STICKIES_DIR_ICON, {
        body: text,
        color: normalizeColor(entry.colorId),
        w: entry.lastW,
        h: entry.lastH,
      });
    } catch (error) {
      console.error("[stickies] what was typed last is not kept:", error);
    }
  }

  const DETACH_REMOVE_MS = 240;
  function detachStickyWindow(win: Window): void {
    if (isQuitting()) return;
    const entry = entryOf(win);
    if (entry?.detached) return;
    if (entry) entry.detached = true;
    hideWindowGroup(win, { skipDirtyCheck: true });
    if (entry) {
      retirement.own(keepLastWords(entry));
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
          clearTimeout(entry[key]);
          entry[key] = null;
        }
      }
    }
    const timer = setTimeout(() => {
      detachTimers.delete(win);
      removeWindow(win);
    }, DETACH_REMOVE_MS);
    detachTimers.set(win, timer);
  }

  async function syncAllStickies(opts: { focusPath?: string | null } = {}): Promise<void> {
    if (isQuitting()) return;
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
      items = (await vfsList(stickiesDir())) as typeof items;
    } catch {
      items = [];
    }
    if (isQuitting()) return;
    const files = items.filter((it) => it.type !== "folder");
    const livingIds = new Set(files.map((it) => it.id));
    for (const win of liveStickyWindows()) {
      const entry = entryOf(win);
      if (!entry || entry.external) continue;
      if (!livingIds.has(entry.id)) detachStickyWindow(win);
    }
    files.sort((a, b) => {
      const af = a.lastFocused || 0;
      const bf = b.lastFocused || 0;
      if (af !== bf) return af - bf;
      return (a.name || "").localeCompare(b.name || "");
    });
    for (const it of files) {
      if (isQuitting()) return;
      await openSticky(it.path, { focus: it.path === focusPath }).catch((e: unknown) =>
        console.error("[stickies] open failed:", it.path, e),
      );
    }
    if (isQuitting()) return;
    const externalFiles = liveStickyWindows()
      .map((win) => entryOf(win))
      .filter((entry): entry is StickyEntry => !!entry && entry.external && !entry.detached)
      .map((entry) => ({ id: entry.id, path: entry.path }));
    showMobileCards([...files, ...externalFiles], focusPath);
    refreshTray();
  }

  // Public launch entry. With no `path`, opens any existing managed stickies
  // (creating a fresh one only when stickiesDir() is empty). With an external
  // `path` (e.g. Finder Open With / Filer), opens that file directly without
  // creating a blank note or discarding it on the next sync.
  async function showStickies(path?: string): Promise<void> {
    if (isQuitting()) return;
    bindLifecycleListeners();
    await legacyMigration;
    if (isQuitting()) return;
    if (path && !isManagedStickyPath(path)) {
      const win = await openSticky(path, { focus: true });
      if (isQuitting()) return;
      if (!win) throw new Error(`File not found: ${path}`);
      const openFiles = liveStickyWindows()
        .map((w) => entryOf(w))
        .filter((e): e is StickyEntry => !!e && !e.detached)
        .map((e) => ({ id: e.id, path: e.path }));
      showMobileCards(openFiles, entryOf(win)?.path ?? path);
      refreshTray();
      return;
    }
    let target = path;
    if (!target) {
      const existing = await vfsList(stickiesDir()).catch(() => []);
      if (isQuitting()) return;
      const hasStickies = existing.some((it: { type?: string }) => it.type !== "folder");
      if (!hasStickies) {
        if (isQuitting()) return;
        target = await createStickyFile(pickPlacement(openStickyPositions()), STICKIES_DIR_ICON);
      }
    }
    await syncAllStickies({ focusPath: target });
  }

  async function openUrlStickies(parsed: { rest?: string } | null | undefined): Promise<void> {
    if (isQuitting()) return;
    if (parsed?.rest === "startup") {
      const items = await vfsList(stickiesDir()).catch(() => []);
      if (isQuitting()) return;
      const hasStickies = items.some((it: { type?: string }) => it.type !== "folder");
      if (!hasStickies) {
        await quitStickies();
        return;
      }
    }
    await track(showStickies());
  }

  function isVisible(): boolean {
    return liveStickyWindows().some(isWinVisible);
  }
  function hide(): void {
    for (const win of liveStickyWindows()) {
      if (isWinVisible(win)) {
        void flushSave(entryOf(win));
        hideWindowGroup(win, { skipDirtyCheck: true });
      }
    }
    releaseIconInset?.();
    releaseIconInset = null;
    refreshTray();
  }
  function openFile(entry: { path?: string } | null | undefined): Promise<void> | undefined {
    if (entry?.path) return trackCaller(showStickies(entry.path));
    return undefined;
  }
  function onQuit(): Promise<void> {
    if (quitCompletion) return quitCompletion;
    // Publish the completion before cleanup: synchronous callbacks can reenter quit.
    const completion: { resolve?: () => void; reject?: (error: unknown) => void } = {};
    const receipt = new Promise<void>((resolve, reject) => {
      completion.resolve = resolve;
      completion.reject = reject;
    });
    quitCompletion = receipt;
    const resolve = completion.resolve;
    const reject = completion.reject;
    if (!resolve || !reject) throw new Error("Stickies quit completion was not initialized");
    let cleanupFailed = false;
    let cleanupFailure: unknown;
    try {
      quitting = true;
      releaseIconInset?.();
      releaseIconInset = null;
      stopMobileResize?.();
      stopMobileResize = null;
      const windows = new Set(liveStickyWindows());
      for (const win of detachTimers.keys()) windows.add(win);
      for (const win of windows) tearDownWindow(win);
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
    } catch (error) {
      cleanupFailed = true;
      cleanupFailure = error;
    }
    retirement.settled().then(
      () => {
        if (cleanupFailed) reject(cleanupFailure);
        else resolve();
      },
      (error: unknown) => {
        reject(
          cleanupFailed
            ? new AggregateError([cleanupFailure, error], "Stickies cleanup failed")
            : error,
        );
      },
    );
    return receipt;
  }

  async function listStickyRecords(): Promise<Array<{ id: string; path: string; name?: string }>> {
    const items = (await vfsList(stickiesDir()).catch(() => [])) as Array<{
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
      if (st) await patchById(entryId(st), { body: text });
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
    show: (path?: string) => trackCaller(showStickies(path)),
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

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn" | "error"> & {
  warn(...args: unknown[]): unknown;
  error(...args: unknown[]): unknown;
};
