import { isAliasEntry } from "../../sdk/system/files/internal/alias-entry.ts";
import { builtinPosition, parseBuiltinPositions } from "./builtin-positions.ts";
import { shownEntries } from "../../sdk/system/files/hidden.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { startBackgroundServices } from "../background-service-lifetime.ts";
import type { DesktopBackgroundServices } from "../background-service-lifetime.ts";
import { inTurns } from "../in-turns.ts";
export type { DesktopBackgroundServices } from "../background-service-lifetime.ts";
import { confirmEmptyTrash } from "../file-manager/file-operations.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Desktop icon renderer. Reads /Home/Desktop entries from the VFS,
// stamps a desktop-icon host for each, and re-renders on any change
// under that prefix (and on viewport resize). Subscribes once at init.
//
// Layout is section-based (see section-layout.js). The Trash owns a
// reserved band along the bottom; everything else lives in the main
// section. Icons with a saved {x, y} render there (free positioning,
// clamped out of the trash band); icons without one auto-flow down a
// column and wrap into a new column when the column reaches the band —
// so shrinking the window re-flows icons instead of overlapping Trash.
//
// Every icon — VFS entries (which now includes Home and Neighbors, both
// standard seeded aliases — see shell/system-defaults.ts's DESKTOP_ITEMS) and
// the two remaining built-ins (PC, Trash) — runs through the same
// renderDesktopIcon() so display/drag behave identically. The two sources
// differ only in how they produce an IconSpec (where the glyph comes from,
// what double-click does, what context-menu shows, where a dragged
// position persists to). PC has no VFS folder identity of its own (it
// represents the whole computer, "/"); Trash is section-managed (owns the
// bottom band, can't be dragged or deleted) — both stay hard-coded.
//
// Double-click goes through sdk/system/files/internal/file-opener.js — see openEntry there
// for the full resolution order (alias → launch types → shortcut →
// creator → opens lookup).

import {
  stat as vfsStat,
  patch as vfsPatch,
  resolveAlias,
  watch as vfsWatch,
  remove as vfsRemove,
  moveToTrash as vfsMoveToTrash,
  isWritablePath,
  isSharedPath,
  isUserReadOnly,
  folder,
  type FileIcon,
} from "../../sdk/system/files.ts";
import { listForView } from "../../sdk/system/files/internal/files-binding.ts";
import { openEntry as openFileEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { glyphForEntry, glyphForPath } from "../../sdk/system/icons.ts";
import { upgradeGlyph } from "../../sdk/system/icons/internal/thumbnails.ts";
import { desktopIconSurface, type DesktopIconModel } from "./surface.ts";
import { pushHandler, isTextInput } from "../../sdk/system/keyboard.ts";
import { toggleHelp } from "../window-shortcuts.ts";
import { restoreWallpaper, stopWallpaperObserver } from "./wallpaper.ts";
import { openIconMenu } from "../file-manager/icon-menu.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import {
  deactivateAllWindows,
  listSemanticWindows,
  workingArea,
} from "../../sdk/system/windows/internal/index.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { TOPIC_EDGE } from "../taskbar/edge.ts";
import {
  trashPosition,
  clampToMain,
  snapToCell,
  resolvePositions,
  COL_W,
  ROW_H,
  ICON_W,
  ICON_H,
} from "./section-layout.ts";
import { dropOpener } from "../file-manager/droplets.ts";
import { dropKeys, dropOnFolder } from "../file-manager/drop-action.ts";
import { importExternalDropFilesInto } from "../file-manager/external-drop.ts";
import { prepareFileDragSnapshot } from "../../sdk/system/files/internal/file-transfer.ts";
import { openQuickLook, closeQuickLook, isQuickLookOpen } from "../file-manager/quick-look.ts";
import { notify } from "../../sdk/system/notify.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import type { GlyphSpec } from "../../sdk/system/icons.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { inputRoutingScopeFor } from "../../sdk/gui/internal/input-routing-scope.ts";
import {
  insetDesktopIconArea,
  onDesktopIconAreaChange,
} from "../../sdk/system/desktop-icon-area.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

// The slice of a VFS entry the desktop reads (structural — listForView's
// inferred union is looser than any single record type).
type DesktopEntry = {
  id?: string;
  type?: string;
  path: string;
  target?: string;
  icon?: FileIcon | null;
  label?: string;
  name?: string;
  x?: number | null;
  y?: number | null;
  ordinal?: number;
};

type IconPos = { x: number; y: number };

// Normalized icon spec — see the adapter comment below for field docs.
type IconSpec = {
  id: string;
  name: string;
  glyph: GlyphSpec | null;
  entry?: DesktopEntry;
  isAlias: boolean;
  isShared?: boolean;
  isBuiltin: boolean;
  savedPos?: IconPos | null;
  position?: IconPos;
  fixed?: boolean;
  folderDropPath?: string | null;
  open: () => unknown;
  contextMenu: (cx: number, cy: number) => unknown;
  persistPosition?: (pos: IconPos) => unknown;
  onTrash?: null;
  onAcceptDrop?: (srcPath: string) => Promise<unknown>;
  /** Opens what is dropped on it: a droplet, or a program. */
  openDropped?: ((paths: readonly string[]) => Promise<void>) | null;
  isTrashItself: boolean;
};

function openContextMenu(x: number, y: number, menu: Menu) {
  return import("../../sdk/gui/menu.ts").then((m) =>
    m.openContextMenu(x, y, menu, desktopEnvironment()),
  );
}

// ── Built-in icon positions ──────────────────────────────────────────
// PC lives in the DOM only, never in the VFS (Trash is section-managed —
// see trashSpec — so it never has a saved position at all). A user-dragged
// PC position lives in localStorage; absent one, it auto-flows into the
// main section like any unplaced file (see rerender()). Home and Neighbors
// used to live here too; they're now standard VFS aliases and persist
// their position the normal way (entry.x/y, patched via vfsPatch — see
// vfsEntryToSpec) — see migrateBuiltinPosition() below for the one-time
// carry-over of a pre-existing dragged position.

const BUILTIN_POS_KEY = "yore.desktop-builtin-positions";
function loadBuiltinPositions() {
  try {
    return parseBuiltinPositions(readLocalStorage(BUILTIN_POS_KEY) || "{}");
  } catch {
    return {};
  }
}
export function saveBuiltinPosition(id: string, pos: IconPos) {
  const all = loadBuiltinPositions();
  all[id] = pos;
  try {
    writeLocalStorage(BUILTIN_POS_KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
}

let currentDesktop: ReturnType<typeof createDesktop> | null = null;

export async function initDesktop(services: DesktopBackgroundServices): Promise<() => void> {
  if (currentDesktop) throw new Error("Desktop icons are already initialized");
  const owner = createDesktop(services);
  currentDesktop = owner;
  const dispose = () => {
    if (currentDesktop === owner) currentDesktop = null;
    owner.dispose();
  };
  try {
    await owner.start();
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

function createDesktop(services: DesktopBackgroundServices) {
  let disposed = false;
  const isDisposed = () => disposed;
  const stops: Array<() => void> = [];
  let desktop: ReturnType<typeof desktopIconSurface> | null = null;
  const iconArea = () => insetDesktopIconArea(workingArea());
  const savedPosition = (position: IconPos, area = iconArea()): IconPos => ({
    x: position.x,
    y: position.y + area.top - workingArea().top,
  });
  function ensureDesktop() {
    if (disposed) throw new Error("Desktop icons are disposed");
    return (desktop ??= desktopIconSurface(
      desktopEnvironment(),
      {
        workingArea: iconArea,
        clampPosition: (position, area) => clampToMain(position, area),
        snapPosition: (position, area) => snapToCell(position, area),
        slotSize: { width: COL_W, height: ROW_H },
        onFocusGained: deactivateAllWindows,
        onDesktopDrop: async (paths, point) => {
          for (let index = 0; index < paths.length; index += 1) {
            const source = paths[index];
            if (source === undefined)
              throw new RangeError(`Desktop drop path ${String(index)} is missing`);
            const landed = await dropOnFolder(source, folder("desktop"), dropKeys(point));
            if (landed) {
              const area = iconArea();
              const position = snapToCell(
                {
                  x: area.right - point.x - ICON_W / 2,
                  y: point.y - ICON_H / 2 + index * ROW_H - area.top,
                },
                area,
              );
              await vfsPatch(landed, savedPosition(position, area)).catch((error: unknown) =>
                console.warn("[desktop] drop position patch failed:", error),
              );
            }
          }
        },
        onExternalDrop: async (files, point) => {
          const paths = await importExternalDropFilesInto(files, folder("desktop"));
          const area = iconArea();
          for (let index = 0; index < paths.length; index += 1) {
            const position = snapToCell(
              {
                x: area.right - point.x - ICON_W / 2,
                y: point.y - ICON_H / 2 + index * ROW_H - area.top,
              },
              area,
            );
            const path = paths[index];
            if (path === undefined)
              throw new RangeError(`External drop path ${String(index)} is missing`);
            await vfsPatch(path, savedPosition(position, area)).catch((error: unknown) =>
              console.warn("[desktop] external drop position patch failed:", error),
            );
          }
        },
        onResize: () => {
          void rerender();
        },
      },
      () => folder("desktop"),
    ));
  }

  function nameOf(entry: { label?: string; name?: string }) {
    return entry.label || entry.name || "";
  }

  // ── IconSpec adapters ────────────────────────────────────────────────
  // A normalized shape so the renderer doesn't have to care where the
  // icon came from. Shape:
  //   id                stable selector value (path for VFS, 'yore-pc'/'trash' for builtins)
  //   name              user-visible label
  //   glyph             Pixelarticon class or null (null → mini-window fallback)
  //   isAlias        true → arrow-overlay badge
  //   isBuiltin        true → 'is-builtin' class + dataset.builtin
  //   savedPos          { x, y } if the user has placed it (free position),
  //                     else null → auto-flow into the next free main slot
  //   position          { x, y } final render position (filled in by rerender)
  //   fixed             bool — section-managed, not draggable (the Trash)
  //   open()            double-click handler
  //   contextMenu(x,y)  right-click handler
  //   persistPosition({x, y})  drag-drop persistence
  //   onTrash           optional — fires when dropped on the Trash icon
  //   isTrashItself     bool — if true, no trash-self hit-testing

  async function vfsEntryToSpec(entry: DesktopEntry): Promise<IconSpec> {
    // Aliases: chase the chain so the desktop tile shows the target's
    // glyph (Filer pin → folder, app pin → launcher icon, etc.). The
    // Trash gets a content-aware override since the icon flips when
    // there's something inside.
    let glyph: GlyphSpec | null = null;
    let isTrash = false;
    let resolvedTarget: Awaited<ReturnType<typeof resolveAlias>> | null = null;
    if (entry.type === "alias") {
      resolvedTarget = await resolveAlias(entry.path).catch(() => null);
      const trash = folder("trash");
      if (entry.target === trash) {
        const items = await listForView(trash).catch(() => []);
        glyph = items.length > 0 ? "px-trash-filled" : "px-trash";
        isTrash = true;
      } else {
        glyph = entry.icon ? glyphForEntry(entry) : await glyphForPath(entry.target as string);
      }
    } else {
      glyph = glyphForEntry(entry);
    }
    // Folder drop target: a desktop icon can accept dropped files when it
    // represents a folder, the underlying folder is writable, and it's not
    // the Trash (Trash has its own onTrash path with distinct semantics).
    let folderDropPath: string | null = null;
    if (!isTrash) {
      if (entry.type === "folder" && isWritablePath(entry.path) && !isUserReadOnly(entry.path)) {
        folderDropPath = entry.path;
      } else if (
        entry.type === "alias" &&
        resolvedTarget?.type === "folder" &&
        isWritablePath(resolvedTarget.path as string) &&
        !isUserReadOnly(resolvedTarget.path as string)
      ) {
        folderDropPath = resolvedTarget.path as string;
      }
    }
    return {
      id: entry.path,
      name: nameOf(entry),
      glyph,
      entry, // renderer upgrades generic file glyphs via libmagic detection
      isAlias: isAliasEntry(entry),
      isShared: entry.type === "folder" && isSharedPath(entry.path),
      isBuiltin: false,
      savedPos: entry.x != null && entry.y != null ? { x: entry.x, y: entry.y } : null,
      folderDropPath,
      openDropped: isTrash ? null : dropOpener(resolvedTarget ?? entry),
      open: () => openEntry(entry),
      contextMenu: (cx: number, cy: number) =>
        openIconMenu(
          cx,
          cy,
          { ...entry, type: entry.type || "file" },
          {
            onOpen: () => openEntry(entry),
            onRename: (onCommit) =>
              desktop?.beginRename(
                entry.path,
                onCommit,
                entry.type === "folder",
                (name) => entry.path.slice(0, entry.path.lastIndexOf("/") + 1) + name,
              ),
          },
        ),
      persistPosition: ({ x, y }: IconPos) =>
        vfsPatch(entry.path, { x, y }).catch((err: unknown) => {
          console.error("[desktop] persist position failed:", err);
        }),
      isTrashItself: isTrash,
    };
  }

  // Screen modal: About is about the SYSTEM, not any one window.
  function showAboutPC() {
    return alertDialog("Yore\n\n© 2026 Eric Butler", { title: "About Yore" });
  }

  function pcSpec(): Promise<IconSpec> {
    return promiseFrom(() => {
      const positions = loadBuiltinPositions();
      return {
        id: "yore-pc",
        name: "Yore Computer",
        glyph: "px-computer",
        isAlias: false,
        isBuiltin: true,
        savedPos: builtinPosition(positions["yore-pc"]),
        open: () => openFileEntry({ type: "folder", path: "/" }),
        contextMenu: (cx: number, cy: number) => {
          return openContextMenu(
            cx,
            cy,
            new Menu().replaceItems([
              new Menu("Open").onClick(() => openFileEntry({ type: "folder", path: "/" })),
              new Menu().separator(),
              new Menu("About").onClick(() => showAboutPC()),
            ]),
          );
        },
        persistPosition: ({ x, y }: IconPos) => {
          saveBuiltinPosition("yore-pc", { x, y });
        },
        onTrash: null,
        isTrashItself: false,
      };
    });
  }

  async function trashSpec(): Promise<IconSpec> {
    const trash = folder("trash");
    const items = await listForView(trash).catch(() => []);
    const isEmpty = items.length === 0;
    const glyph = isEmpty ? "px-trash" : "px-trash-filled";
    return {
      id: "trash",
      name: "Trash",
      glyph,
      isAlias: false,
      isBuiltin: true,
      // Trash is its own bottom section — section-managed, never dragged.
      fixed: true,
      open: () => openFileEntry({ type: "folder", path: trash }),
      contextMenu: (cx: number, cy: number) => {
        return openContextMenu(
          cx,
          cy,
          new Menu().replaceItems([
            new Menu("Open").onClick(() => void openFileEntry({ type: "folder", path: trash })),
            new Menu().separator(),
            new Menu("Empty Trash").enabled(!isEmpty).onClick(() => confirmEmptyTrash()),
          ]),
        );
      },
      onAcceptDrop: (srcPath: string) =>
        vfsMoveToTrash(srcPath).catch((err: unknown) => {
          // Read-only source (e.g. /Home/Library/cards/Address Book —
          // owned by an app) can't be removed from its mount. Surface a
          // toast rather than silently failing.
          const name = srcPath.slice(srcPath.lastIndexOf("/") + 1) || srcPath;
          const e = err as { code?: string; message?: string } | null | undefined;
          const msg =
            e?.code === "EROFS"
              ? `“${name}” belongs to an app and can’t be moved to the Trash.`
              : // Preserve interpolation (including its Symbol refusal) for legacy thrown values.
                // oxlint-disable-next-line typescript/restrict-template-expressions
                `Couldn’t move “${name}” to the Trash: ${e?.message || err}`;
          notify(msg);
          console.error("[desktop] moveToTrash failed:", err);
        }),
      isTrashItself: true,
    };
  }

  // ── Shared renderer ──────────────────────────────────────────────────

  async function openEntry(entry: DesktopEntry) {
    try {
      await openFileEntry(entry);
    } catch (err) {
      const e = err as { code?: string; entry?: DesktopEntry } | null;
      if (e && e.code === "EBROKENALIAS") {
        showBrokenAliasToast(e.entry || entry);
        return;
      }
      throw err;
    }
  }

  // Resolve a desktop-icon element to a VFS entry (or a synthetic one for
  // the built-ins) and hand it off to Quick Look. Built-ins are rendered
  // as folder previews because their double-click action is to open a
  // Filer at the corresponding path.
  async function openQuickLookForIcon(id: string) {
    const builtin = id === "yore-pc" || id === "trash" ? id : null;
    if (builtin === "yore-pc") {
      return openQuickLook({
        type: "folder",
        name: "Yore Computer",
        label: "Yore Computer",
        path: "/",
        icon: "px-computer",
      });
    }
    if (builtin === "trash") {
      return openQuickLook({
        type: "folder",
        name: "Trash",
        label: "Trash",
        path: folder("trash"),
        icon: "px-trash",
      });
    }
    const path = id;
    if (!path) return;
    let entry;
    try {
      entry = await vfsStat(path);
    } catch (err) {
      console.warn("[desktop] quick-look stat failed:", err);
      return;
    }
    if (entry) return openQuickLook(entry);
  }

  function showBrokenAliasToast(entry: DesktopEntry) {
    notify(`Can’t find “${nameOf(entry)}”.`, { timeout: 5000, actions: ["Remove"] }, () => {
      vfsRemove(entry.path).catch(() => {});
    });
  }

  // ── Rerender ─────────────────────────────────────────────────────────
  // Concurrency: two subscriptions (Desktop + Trash) can fire nearly
  // simultaneously during a moveToTrash (write→trash notify, remove→desktop
  // notify). A generation counter guarantees only the most-recent run
  // touches the DOM.
  let rerenderGen = 0;
  async function rerender() {
    if (disposed) return;
    const surface = ensureDesktop();
    const myGen = ++rerenderGen;
    // Snapshot the current selection so a rerender triggered by a move /
    // reposition doesn't drop the user's multi-select. Restored by id
    // after re-mounting; icons that no longer exist (moved to trash etc.)
    // naturally fall out of the set.
    const entries = shownEntries((await listForView(folder("desktop"))) as DesktopEntry[], false);
    if (isDisposed() || myGen !== rerenderGen) return;

    // Stable order for auto-flowed icons (those without a saved position):
    // PC first, then files by seed `ordinal` (curated default order — Home
    // and Neighbors seed at ordinal 0/1, so they lead the pack same as
    // before), then by name. Placed icons keep their own spot regardless,
    // so their order here only affects the auto-flow sequence.
    entries.sort((a, b) => {
      const ao = a.ordinal ?? Infinity,
        bo = b.ordinal ?? Infinity;
      if (ao !== bo) return ao - bo;
      return nameOf(a).localeCompare(nameOf(b));
    });

    // Build all specs (built-in PC + VFS entries) before touching the DOM.
    // Order: PC, then seeded aliases/shortcuts (Home/Neighbors lead, by
    // ordinal — see shell/system-defaults.ts's DESKTOP_ITEMS).
    const pc = await pcSpec();
    const trash = await trashSpec();
    if (isDisposed() || myGen !== rerenderGen) return;
    /** @type {IconSpec[]} */
    const mainSpecs: IconSpec[] = [pc];
    for (const entry of entries) {
      mainSpecs.push(await vfsEntryToSpec(entry));
      if (isDisposed() || myGen !== rerenderGen) return;
    }

    // ── Section layout ──────────────────────────────────────────────
    // Trash owns the bottom band; everything else is the main section.
    // resolvePositions honors each icon's saved position when it fits and
    // its cell is free, otherwise flows it down a column and wraps into a
    // new column. So a shrunken viewport (or two icons saved to the same
    // spot) re-flows the main section instead of piling icons up or
    // letting them collide with the Trash.
    const area = iconArea();
    const offset = area.top - workingArea().top;
    surface.setInset(area);
    trash.position = trashPosition(area);
    const positions = resolvePositions(
      mainSpecs.map((spec) => ({
        savedPos: spec.savedPos && { x: spec.savedPos.x, y: spec.savedPos.y - offset },
      })),
      area,
    );
    mainSpecs.forEach((s, i) => {
      s.position = positions[i];
    });

    /** @type {IconSpec[]} */
    const specs: IconSpec[] = [...mainSpecs, trash];
    surface.render(
      specs.map((spec): DesktopIconModel => {
        const position = spec.position;
        if (!position) throw new Error(`Desktop icon ${spec.id} has no resolved position`);
        return {
          id: spec.id,
          name: spec.name,
          glyph: spec.glyph,
          isAlias: spec.isAlias,
          isShared: spec.isShared,
          isBuiltin: spec.isBuiltin,
          position,
          fixed: spec.fixed,
          srcPath: spec.isBuiltin ? null : spec.id,
          prepareExport: spec.isBuiltin ? undefined : (paths) => prepareFileDragSnapshot(paths),
          folderDropPath: spec.folderDropPath,
          onOpen: spec.open,
          onContextMenu: ({ x, y }) => spec.contextMenu(x, y),
          onReposition: spec.persistPosition
            ? (position) => {
                if (!spec.persistPosition)
                  throw new Error(`Desktop icon ${spec.id} lost its position writer`);
                return spec.persistPosition(savedPosition(position));
              }
            : undefined,
          onDrop: spec.folderDropPath
            ? async (paths, point) => {
                for (const path of paths) {
                  if (!spec.folderDropPath)
                    throw new Error(`Desktop icon ${spec.id} lost its folder drop target`);
                  await dropOnFolder(path, spec.folderDropPath, dropKeys(point));
                }
              }
            : spec.onAcceptDrop
              ? async (paths) => {
                  for (const path of paths) {
                    if (!spec.onAcceptDrop)
                      throw new Error(`Desktop icon ${spec.id} lost its drop handler`);
                    await spec.onAcceptDrop(path);
                  }
                }
              : (spec.openDropped ?? undefined),
          onExternalDrop: spec.folderDropPath
            ? async (files) => {
                if (!spec.folderDropPath)
                  throw new Error(`Desktop icon ${spec.id} lost its folder drop target`);
                await importExternalDropFilesInto(files, spec.folderDropPath);
              }
            : undefined,
          onGlyphUpgrade: spec.entry
            ? (() => {
                const entry = spec.entry;
                return (apply) => {
                  upgradeGlyph(entry, apply, { thumbnail: 32 });
                };
              })()
            : undefined,
        };
      }),
    );
  }

  async function start() {
    const surface = ensureDesktop();
    // Kick the net-fs subsystem in the background. It waits for the
    // network to be online before doing anything, so this is cheap and
    // safe — once the user dials (via Buzz / the tray icon / the
    // Neighbors desktop icon below), the yore-netfs lobby joins and peers
    // populate /Neighbors.
    // The background network services: each starts once its module loads
    // and stops with this desktop, so a finished session leaves no lobby
    // heartbeat running (it once announced into a released app runtime).
    startBackgroundServices(
      services,
      () => !disposed,
      (stop) => stops.push(stop),
    );
    // Re-inset + reflow when the taskbar is re-docked to another edge or
    // first reports its size — the working area changes shape, so icons
    // must move clear of the bar. Subscribed before the first render: the
    // bar can lay out while that render waits on the VFS. (A viewport
    // resize is already handled by the resize listener below.)
    stops.push(
      busOn(TOPIC_EDGE, () => {
        surface.setInset(iconArea());
        void rerender();
      }),
    );
    await rerender();
    if (disposed) return;
    stops.push(onDesktopIconAreaChange(() => void rerender()));
    // Clicks anywhere outside a desktop icon deselect the desktop's
    // selection. Document-level so clicking into a window also clears
    // (yore-desktop only sees its own empty area now).
    surface.install();

    // Arrow keys move the selection between desktop icons — but only
    // when no window is active (otherwise the active app owns arrows)
    // and no text input is focused. Global-tier so semantic window
    // input and transient menus preempt.
    stops.push(
      pushHandler(
        "desktop-icons",
        (e) => {
          if (isTextInput(e)) return false;
          // The desktop's keys are its own while it holds the focus. With
          // nothing focused (at boot) they work too, unless a window is
          // active; anything else focused (the taskbar) keeps them.
          if (!surface.hasFocus()) {
            if (inputRoutingScopeFor(desktopEnvironment()).focus.current() !== null) return false;
            // Presentation flag, not the focus-history handle: a desktop click
            // strips `.active` while history may still name the last window.
            if (listSemanticWindows().some((w) => windowSystem(w).frameState().active))
              return false;
          }
          // ? (Shift+/) toggles the shortcut cheat-sheet. It lives HERE — in the
          // desktop's handler, behind the same no-active-window /
          // no-text-input guards as the rest of the desktop keys — so a `?`
          // typed into a terminal, game, or dialog never opens it.
          if (e.key === "?" && !e.meta && !e.ctrl && !e.alt) {
            toggleHelp();
            return true;
          }
          // Enter: open the selected desktop icon (same as double-click).
          if (e.key === "Enter" && !e.meta && !e.ctrl && !e.alt && !e.shift) {
            return surface.openSelected();
          }
          // Space: Quick Look the selected desktop icon. Built-ins (PC/Home/
          // Trash/Neighbors) get a synthetic folder/info entry; VFS icons resolve via
          // stat. If the panel is already open, Space dismisses (Quick Look's
          // own handler runs higher in the stack, but this guards against
          // races where focus skips it).
          if ((e.key === " " || e.code === "Space") && !e.meta && !e.ctrl && !e.alt && !e.shift) {
            if (isQuickLookOpen()) {
              closeQuickLook();
              return true;
            }
            const sel = surface.selectedId();
            if (!sel) return false;
            desktopEnvironment().retirement.own(openQuickLookForIcon(sel));
            return true;
          }
          const consumed = surface.handleKey(e.key, e);
          if (consumed && isQuickLookOpen()) {
            const sel = surface.selectedId();
            if (sel) desktopEnvironment().retirement.own(openQuickLookForIcon(sel));
          }
          return consumed;
        },
        { tier: "global" },
      ),
    );
    const follow = inTurns(rerender);
    const desktopWatch = vfsWatch(folder("desktop"), follow, { itemsOnly: true });
    stops.push(() => {
      desktopWatch.cancel();
    });
    // Trash glyph + drop-target hit-testing depend on the Trash's contents.
    const trashWatch = vfsWatch(folder("trash"), follow, { itemsOnly: true });
    stops.push(() => {
      trashWatch.cancel();
    });
    stops.push(stopWallpaperObserver);
    await restoreWallpaper();
    if (isDisposed()) stopWallpaperObserver();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    rerenderGen++;
    const surface = desktop;
    desktop = null;
    const failures: unknown[] = [];
    for (const stop of [...stops.splice(0).reverse(), () => surface?.dispose()]) {
      try {
        stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Desktop icon disposal failed");
  }
  return { start, dispose };
}
