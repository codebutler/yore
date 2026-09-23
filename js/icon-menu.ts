import { desktopEnvironment } from "./ui-environment.ts";
// Shared context-menu builders for file/folder icons. Used by both the
// desktop (yore-desktop-icon right-click) and Filer (tile right-click +
// empty-area right-click). Same code path both places so behavior stays
// consistent.

import {
  moveToTrash as vfsMoveToTrash,
  restoreFromTrash as vfsRestoreFromTrash,
  renameById as vfsRenameById,
  mkAlias as vfsMkAlias,
  list as vfsList,
  remove as vfsRemove,
  isWritablePath,
  isUserReadOnly,
  isEjectable,
  stat as vfsStat,
} from "./vfs/index.ts";
import { isHostEntryId } from "./vfs/host-mount.ts";
import { dialogsFor, type DialogParent } from "./dialog.ts";
import { showProperties } from "./properties-window.ts";
import { APPS, creatableFiles } from "./app-registry.ts";
import { DROPLETS_DIR, isDropletEntry, isDropletId } from "./scripting/droplet-manifest.ts";
import { candidateAppsFor, openEntryWith } from "./file-opener.ts";
import { collectFileActions, runFileAction } from "./file-actions.ts";
import { glyphForEntry, type GlyphSpec } from "./icon-glyph.ts";
import { createFile } from "./file-creator.ts";
import { openQuickLook } from "./quick-look.ts";
import { openVersionHistory } from "./version-history.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./taskbar/quick-launch.ts";
import { isUserWritableEntry } from "./vfs/user-write-policy.ts";
import type { MenuItem } from "../sdk/gui/menu.ts";
import { Icon } from "../sdk/gui/toolkit.ts";

function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items, desktopEnvironment()));
}

// The slice of a VFS entry the icon menus read. Callers (desktop, Filer,
// places-tree) pass entries of varying shapes; openIconMenu narrows an
// `unknown` argument to this once. id/type/path are always present on a
// real entry.
export type IconEntry = {
  id?: string;
  type: string;
  path: string;
  label?: string;
  name?: string;
  icon?: GlyphSpec | string | null;
  target?: string;
  writable?: boolean;
  /** A registry `.app` entry's app id; a record's creator stamp. */
  appId?: string;
  creator?: string;
};

const TRASH_PREFIX = "/Home/Trash/";
function isInTrash(path: string) {
  return typeof path === "string" && path.startsWith(TRASH_PREFIX);
}

// Entry-level writability — read-only-backend entries (apps, wallpapers,
// savers) and remote netFS entries (anything not in a peer's Drop Box)
// are read-only. The dispatcher now stamps a
// `writable` boolean on every entry; honor it when set, and fall back
// to backend + path checks for callers that synthesize entry objects by
// hand. Record type is not a permissions boundary.
function isWritableEntry(entry: IconEntry) {
  return isUserWritableEntry(entry, !!entry && isWritablePath(entry.path));
}

function dirname(path: string) {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

async function uniqueName(parent: string, base: string) {
  const items = await vfsList(parent);
  const names = new Set(items.map((e: { name?: string }) => e.name));
  if (!names.has(base)) return base;
  const m = base.match(/^(.*?)(\.[^.]+)?$/) as RegExpMatchArray;
  const stem = m[1];
  const ext = m[2] || "";
  let n = 2;
  while (names.has(`${stem} ${n}${ext}`)) n++;
  return `${stem} ${n}${ext}`;
}

// Create an alias to `entry`. Lands in the entry's own folder when that
// folder is writable; otherwise lands on the desktop so the alias is
// always somewhere the user can find it.
async function makeAlias(entry: IconEntry) {
  const parent = dirname(entry.path);
  // Host mounts are writable but alias RECORDS can't live on a real
  // host filesystem — an alias to a host file lands on the desktop.
  const targetDir =
    isWritablePath(parent) && !isHostEntryId(entry.id || entry.path) ? parent : "/Home/Desktop";
  const baseName = (entry.label || entry.name || "Item") + " alias";
  const name = await uniqueName(targetDir, baseName);
  try {
    // Bake the target's effective icon onto the alias so renderers
    // (Filer, Desktop) don't need to resolve the alias to find a glyph.
    // Folders/docs/etc carry no explicit icon — the shared resolver
    // falls back to the registry's type→fileIcon mapping. Same
    // pattern as moveToTrash.
    await vfsMkAlias(targetDir + "/" + name, entry.path, {
      icon: glyphForEntry(entry),
    });
  } catch (err) {
    console.error("[icon-menu] makeAlias failed:", err);
  }
}

function renameEntry(
  entry: IconEntry,
  onRename?: (onCommit: (next: string) => void | Promise<void>) => void,
) {
  if (onRename) {
    onRename(async (next) => {
      try {
        await vfsRenameById(entry.id || entry.path, { name: next, parentId: undefined });
      } catch (error) {
        console.error("[icon-menu] rename failed:", error);
      }
    });
    return;
  }
  // Surface owners provide the inline editor callback. A caller that does
  // not own an editable tile simply leaves Rename unavailable.
}

// Build the dynamic "New ▸" submenu items from the registry's
// `creates:` entries — same source the desktop right-click menu uses.
function newItemsFor(parentPath: string) {
  return creatableFiles().map((spec) => ({
    label: spec.label,
    icon: spec.icon ? new Icon(spec.icon.slice(3)) : undefined,
    action: () => createFile(spec, parentPath),
  }));
}

// Types whose entries are launchable and worth a Quick Launch pin.
// Plain documents/images are out of scope for v1.
const PINNABLE_TYPES = new Set([
  "folder",
  "alias",
  "shortcut",
  "app",
  "game",
  "wallpaper",
  "saver",
  "webpage",
]);

// What an icon menu's "Pin" item would actually pin. For aliases we
// pin the underlying target so pinning a desktop alias and pinning
// the app itself end up at the same place in /Home/Library/Launcher.
function pinTargetFor(entry: IconEntry) {
  if (!entry) return null;
  if (entry.type === "alias") return entry.target || entry.path;
  return entry.path;
}

// onOpen: callback that opens the entry (caller supplies — usually
// passes desktop's or Filer's openEntry).
export async function openIconMenu(
  x: number,
  y: number,
  entry: IconEntry,
  {
    onOpen,
    onRename,
    parent = null,
  }: {
    onOpen?: (entry?: unknown) => void;
    onRename?: (onCommit: (next: string) => void | Promise<void>) => void;
    /** The window this menu was opened in (a Filer folder). Its dialogs sheet
     *  onto that window; the desktop passes nothing and keeps screen modals. */
    parent?: DialogParent;
  } = {},
) {
  // Host-mount entries are plain host files/folders — writable whatever
  // their `type`, except the volume root itself (an ejectable mount
  // point is never renamed/trashed; Eject is its verb).
  const isHost = isHostEntryId(entry.id || entry.path);
  const isVolumeRoot = isEjectable(entry.path);
  const writable = isHost ? !isVolumeRoot : isWritableEntry(entry) && !isVolumeRoot;
  const inTrash = isInTrash(entry.path);
  // Items in the trash get Restore instead of Move to Trash.
  // Aliases / manifest shortcuts have nothing to alias themselves to —
  // skip the row for them. Trash items also opt out.
  const canMakeAlias = entry.type !== "alias" && entry.type !== "shortcut" && !inTrash;

  // Pin / Unpin row. Async-pre-compute pinned state so the label is
  // accurate at menu-open time. Skipped for trashed items and types
  // we don't pin in v1.
  const pinTarget = !inTrash && PINNABLE_TYPES.has(entry.type) ? pinTargetFor(entry) : null;
  const alreadyPinned = pinTarget ? await isQlPinned(pinTarget) : false;
  const pinItem = pinTarget
    ? alreadyPinned
      ? {
          label: "Unpin from Taskbar",
          action: async () => {
            const pinPath = await findPinByTarget(pinTarget);
            if (pinPath) unpinFromQuickLaunch(pinPath);
          },
        }
      : {
          label: "Pin to Taskbar",
          action: () =>
            pinToQuickLaunch({
              name: entry.label || entry.name,
              target: pinTarget,
              icon: glyphForEntry(entry),
            }),
        }
    : null;

  // "Open With ▸" — only when a secondary handler (an app that declared
  // this entry under `secondaryOpens`) exists beyond the default. The
  // submenu lists every candidate, default first ("… (default)"), each
  // routing through openEntryWith → the app's openFile().
  const candidates = candidateAppsFor(entry);
  const openWithItem = candidates.some((c) => !c.isDefault)
    ? {
        label: "Open With",
        items: candidates.map((c) => ({
          label: c.isDefault ? `${c.label} (default)` : c.label,
          icon: c.icon ? new Icon(c.icon.slice(3)) : undefined,
          action: () => openEntryWith(c.id, entry, parent),
        })),
      }
    : null;

  // Plugin-contributed file actions (e.g. Archiver's "Extract"). Resolved
  // from manifest data — the shell never imports the contributing app.
  // Suppressed for trashed items (their verb is Restore, not "do work on
  // this file"). Each row loads the owning app lazily on click.
  const actionItems = inTrash
    ? []
    : collectFileActions(entry).map((a) => ({
        label: a.label,
        // The contributing app's glyph sits on the FAR RIGHT of the row
        // (trailing slot) so plugin actions read as distinct from the
        // shell's own left-icon verbs (Open, Quick Look, …).
        trailingIcon: a.icon ? new Icon(a.icon.slice(3)) : undefined,
        action: () => runFileAction(a.appId, a.id, entry),
      }));

  // Version history exists only for userFS-backed content records —
  // /Home subtree, real inode id (not a synthesized listing: id), and a
  // type that carries content (folders/aliases never version).
  const canShowVersions =
    typeof entry.path === "string" &&
    entry.path.startsWith("/Home/") &&
    typeof entry.id === "string" &&
    !entry.id.startsWith("listing:") &&
    entry.type !== "folder" &&
    entry.type !== "alias";

  // "Run" — Wren scripts route through the droplet runner (a synthetic
  // app with a console window; see js/scripting/droplets.js), distinct
  // from Open which edits the script in Scribe.
  const runItem =
    entry.type === "wren" && !inTrash
      ? {
          label: "Run",
          action: async () => {
            const { runWrenEntry } = await import("./scripting/droplets.ts");
            runWrenEntry(entry);
          },
        }
      : null;

  // "Open in Wrench" — a made app (Wrench's Make App, F10): its file in the
  // Droplets folder, its Start-menu entry, or a shortcut to either opens the
  // project it was made from in Wrench (the app's own file when that project
  // is gone). A made app is the only droplet with a Start-menu (/Apps) entry.
  const madeAppShortcut =
    entry.type === "alias" &&
    typeof entry.target === "string" &&
    entry.target.startsWith(DROPLETS_DIR + "/") &&
    /\.wrench$/i.test(entry.target);
  const isMadeApp =
    madeAppShortcut ||
    (entry.type === "wrench" && isDropletEntry(entry)) ||
    (typeof entry.appId === "string" &&
      isDropletId(entry.appId) &&
      APPS[entry.appId]?.category === "app");
  const editItem =
    isMadeApp && !inTrash
      ? {
          label: "Open in Wrench",
          action: async () => {
            const { madeAppSourcePath } = await import("./scripting/droplets.ts");
            const app = madeAppShortcut ? await vfsStat(entry.target as string) : entry;
            const path = app ? await madeAppSourcePath(app) : null;
            const source = path ? await vfsStat(path) : null;
            if (source) await openEntryWith("wrench", source, parent);
          },
        }
      : null;

  // "Eject" — mounted removable volumes. The volume root folder is the
  // ejectable thing; entries inside it are not. The mounter catalog
  // routes to whichever mount service owns the volume.
  const ejectItem = isVolumeRoot
    ? {
        label: "Eject",
        icon: new Icon("eject"),
        action: async () => {
          const { ejectVolume } = await import("./vfs/mounters.ts");
          await ejectVolume(entry.path);
        },
      }
    : null;

  const items = [
    { label: "Open", action: () => onOpen?.(entry) },
    ...(runItem ? [runItem] : []),
    ...(editItem ? [editItem] : []),
    ...(ejectItem ? [ejectItem] : []),
    ...(openWithItem ? [openWithItem] : []),
    ...actionItems,
    { label: "Quick Look", action: () => openQuickLook(entry) },
    { separator: true },
    {
      label: "Rename",
      action: () => renameEntry(entry, onRename),
      // Host folders can't be renamed — the File System Access API has
      // no directory move(); files rename fine.
      disabled: !writable || inTrash || (isHost && entry.type === "folder"),
    },
    { label: "Make Alias", action: () => makeAlias(entry), disabled: !canMakeAlias },
    ...(pinItem ? [pinItem] : []),
    inTrash
      ? { label: "Restore", action: () => vfsRestoreFromTrash(entry.path) }
      : isHost
        ? {
            // Trash is a move into /Home/Trash — it can't cross the
            // mount boundary. Host entries get a real delete instead,
            // gated on a confirm since there's no undo.
            label: "Delete",
            action: async () => {
              const name = entry.label || entry.name || "this item";
              const ok = await dialogsFor(parent).confirm(
                `Delete “${name}” from the host folder? This deletes the real file and can’t be undone.`,
                { title: "Delete", okLabel: "Delete" },
              );
              if (!ok) return;
              try {
                await vfsRemove(entry.path);
              } catch (err) {
                console.error("[icon-menu] host delete failed:", err);
              }
            },
            disabled: !writable,
          }
        : { label: "Move to Trash", action: () => vfsMoveToTrash(entry.path), disabled: !writable },
    { separator: true },
    ...(canShowVersions
      ? [
          {
            label: "Version History",
            action: () => openVersionHistory({ ...entry, id: entry.id || entry.path }, parent),
          },
        ]
      : []),
    { label: "Info", action: () => showProperties(entry) },
  ];
  openContextMenu(x, y, items);
}

// Right-click on the empty area of a folder.
export function openFolderMenu(
  x: number,
  y: number,
  folderPath: string,
  { onRefresh }: { onRefresh?: () => void } = {},
) {
  const writable = isWritablePath(folderPath) && !isUserReadOnly(folderPath);
  // Host folders are now mounted from the persistent "Host" node in the
  // places tree (js/places-tree.ts), not a menu item here — so there is no
  // "Mount Host Folder…" entry in the empty-area menu anymore.
  const items = [
    {
      label: "New",
      disabled: !writable,
      // Lazy so each open re-reads the registry — picks up any newly
      // installed app's `creates:` without a menu rebuild here.
      items: () => newItemsFor(folderPath),
    },
    { separator: true },
    { label: "Refresh", action: () => onRefresh?.() },
  ];
  openContextMenu(x, y, items);
}
