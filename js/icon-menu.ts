// Shared context-menu builders for file/folder icons. Used by both the
// desktop (cb-desktop-icon right-click) and Filer (tile right-click +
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
} from "./vfs/index.ts";
import { isHostEntryId } from "./vfs/host-mount.ts";
import { confirmDialog } from "./dialog.ts";
import { showProperties } from "./properties-window.ts";
import { creatableFiles } from "./app-registry.ts";
import { candidateAppsFor, openEntryWith } from "./file-opener.ts";
import { glyphForEntry } from "./icon-glyph.ts";
import { createFile } from "./file-creator.ts";
import { startInlineRename } from "./icon-tile.ts";
import { openQuickLook } from "./quick-look.ts";
import { openVersionHistory } from "./version-history.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./taskbar/quick-launch.ts";
import { MenuItem } from "../sdk/gui/menu.ts";

// Dynamic import: this module is statically imported by js/desktop/index.js
// (part of main.js's pre-swControlled boot graph), so a static import of the
// .ts engine would break the first uncontrolled page load — see main.js's
// `swControlled` comment.
function openContextMenu(x: number, y: number, items: MenuItem[] | ({ label: string; items: { label: string; icon: string; action: () => Promise<any>; }[]; } | {
        label: string; action: () => any; separator?: undefined;
        // Host folders can't be renamed — the File System Access API has
        // no directory move(); files rename fine.
        disabled?: undefined;
    } | {
        separator: boolean; label?: undefined; action?: undefined;
        // Host folders can't be renamed — the File System Access API has
        // no directory move(); files rename fine.
        disabled?: undefined;
    } | {
        label: string; action: () => void;
        // Host folders can't be renamed — the File System Access API has
        // no directory move(); files rename fine.
        disabled: boolean; separator?: undefined;
    })[] | ({
        label: string; disabled: boolean;
        // Lazy so each open re-reads the registry — picks up any newly
        // installed app's `creates:` without a menu rebuild here.
        items: () => { label: any; icon: any; action: () => Promise<any>; }[]; separator?: undefined; action?: undefined;
    } | {
        separator: boolean; label?: undefined;
        // Host folders can't be renamed — the File System Access API has
        // no directory move(); files rename fine.
        disabled?: undefined;
        // Lazy so each open re-reads the registry — picks up any newly
        // installed app's `creates:` without a menu rebuild here.
        items?: undefined; action?: undefined;
    } | {
        label: string; action: () => any;
        // Host folders can't be renamed — the File System Access API has
        // no directory move(); files rename fine.
        disabled?: undefined;
        // Lazy so each open re-reads the registry — picks up any newly
        // installed app's `creates:` without a menu rebuild here.
        items?: undefined; separator?: undefined;
    })[]) {
  import("../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

const TRASH_PREFIX = "/Home/Trash/";
function isInTrash(path: string) {
  return typeof path === "string" && path.startsWith(TRASH_PREFIX);
}

// Entry-level writability — read-only-backend entries (apps, wallpapers,
// savers) and remote netFS entries (anything not in a peer's Drop Box)
// are read-only. The dispatcher now stamps a
// `writable` boolean on every entry; honor it when set, and fall back
// to type + path checks for callers that synthesize entry objects by
// hand.
const WRITABLE_TYPES = new Set(["folder", "note", "page", "alias", "image", "wren"]);
function isWritableEntry(entry: { type: string; path: any; writable: boolean; }) {
  if (!entry) return false;
  if (!WRITABLE_TYPES.has(entry.type)) return false;
  // System subtrees (/Home/Library, /Home/Trash and below) are read-
  // only from the shell — even if the backend would accept the write,
  // the user can't rename them, move them, or trash them.
  if (isUserReadOnly(entry.path)) return false;
  if (entry.writable === false) return false;
  if (entry.writable === true) return true;
  return isWritablePath(entry.path);
}

function dirname(path: string | string[]) {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

async function uniqueName(parent: any, base: unknown) {
  const items = await vfsList(parent);
  const names = new Set(items.map((e: { name: any; }) => e.name));
  if (!names.has(base)) return base;
  const m = base.match(/^(.*?)(\.[^.]+)?$/);
  const stem = m[1];
  const ext = m[2] || "";
  let n = 2;
  while (names.has(`${stem} ${n}${ext}`)) n++;
  return `${stem} ${n}${ext}`;
}

// Create an alias to `entry`. Lands in the entry's own folder when that
// folder is writable; otherwise lands on the desktop so the alias is
// always somewhere the user can find it.
async function makeAlias(entry: unknown) {
  const parent = dirname(entry.path);
  // Host mounts are writable but alias RECORDS can't live on a real
  // host filesystem — an alias to a host file lands on the desktop.
  const targetDir = isWritablePath(parent) && !isHostEntryId(entry.id) ? parent : "/Home/Desktop";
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

function renameEntry(entry: { path: any; id: any; }, root: any) {
  // Inline rename — the tile's name label flips to a text input,
  // commit/cancel via Enter/Escape (or blur). Renames by inode id
  // (id stays the same; only `name` changes), so any open editor /
  // Properties window holding this id stays attached. `root` scopes the
  // tile lookup to the right tree (a window's shadow root, or document).
  startInlineRename(entry.path, {
    root,
    onCommit: async (next: any) => {
      try {
        await vfsRenameById(entry.id, { name: next, parentId: undefined });
      } catch (err) {
        console.error("[icon-menu] rename failed:", err);
      }
    },
  });
}

// Build the dynamic "New ▸" submenu items from the registry's
// `creates:` entries — same source the desktop right-click menu uses.
function newItemsFor(parentPath: string) {
  return creatableFiles().map((spec) => ({
    label: spec.label,
    icon: spec.icon,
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
function pinTargetFor(entry: { type: string; target: any; path: any; }) {
  if (!entry) return null;
  if (entry.type === "alias") return entry.target || entry.path;
  return entry.path;
}

// onOpen: callback that opens the entry (caller supplies — usually
// passes desktop's or Filer's openEntry).
/**
 * @param {number} x
 * @param {number} y
 * @param {*} entry
 * @param {{ onOpen?: any, root?: any }} [opts]
 */
export async function openIconMenu(x: number, y: number, entry: any, { onOpen, root }: { onOpen?: any; root?: any; } = {}) {
  // Host-mount entries are plain host files/folders — writable whatever
  // their `type`, except the volume root itself (an ejectable mount
  // point is never renamed/trashed; Eject is its verb).
  const isHost = isHostEntryId(entry.id);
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
              icon: entry.icon || null,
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
          icon: c.icon,
          action: () => openEntryWith(c.id, entry),
        })),
      }
    : null;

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

  // "Eject" — mounted removable volumes. The volume root folder is the
  // ejectable thing; entries inside it are not. The mounter catalog
  // routes to whichever mount service owns the volume.
  const ejectItem = isVolumeRoot
    ? {
        label: "Eject",
        icon: "px-eject",
        action: async () => {
          const { ejectVolume } = await import("./vfs/mounters.ts");
          await ejectVolume(entry.path);
        },
      }
    : null;

  const items = [
    { label: "Open", action: () => onOpen?.(entry) },
    ...(runItem ? [runItem] : []),
    ...(ejectItem ? [ejectItem] : []),
    ...(openWithItem ? [openWithItem] : []),
    { label: "Quick Look", action: () => openQuickLook(entry) },
    { separator: true },
    {
      label: "Rename",
      action: () => renameEntry(entry, root),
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
              const ok = await confirmDialog(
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
      ? [{ label: "Version History", action: () => openVersionHistory(entry) }]
      : []),
    { label: "Info", action: () => showProperties(entry) },
  ];
  openContextMenu(x, y, items);
}

// Right-click on the empty area of a folder.
/**
 * @param {number} x
 * @param {number} y
 * @param {string} folderPath
 * @param {{ onRefresh?: any }} [opts]
 */
export function openFolderMenu(x: number, y: number, folderPath: string, { onRefresh }: { onRefresh?: any; } = {}) {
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
