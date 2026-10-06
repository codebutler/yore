import {
  duplicateFile,
  renameFile,
  reportFileOperation,
  confirmEmptyTrash,
} from "./file-operations.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Shared context-menu builders for file/folder icons. Used by both the
// desktop (yore-desktop-icon right-click) and Filer (tile right-click +
// empty-area right-click). Same code path both places so behavior stays
// consistent.

import {
  moveToTrash as vfsMoveToTrash,
  restoreFromTrash as vfsRestoreFromTrash,
  mkAlias as vfsMkAlias,
  list as vfsList,
  remove as vfsRemove,
  isWritablePath,
  isUserReadOnly,
  isEjectable,
  stat as vfsStat,
  type FileIcon,
} from "../../sdk/system/files.ts";
import { isHostEntryId } from "../../sdk/system/files/internal/host-mount.ts";
import { type DialogParent, confirmDialog } from "../../sdk/system/dialog.ts";
import { showProperties } from "./properties-window.ts";
import { appContextItems, creatableFiles } from "../../sdk/system/apps.ts";
import { dropletIdForEntry } from "../../sdk/system/scripting/internal/droplet-manifest.ts";
import { candidateAppsFor, openEntryWith } from "../../sdk/system/files/internal/file-opener.ts";
import { collectFileActions, runFileAction } from "../../sdk/system/files/internal/file-actions.ts";
import { fileIconForGlyph, glyphForEntry } from "../../sdk/system/icons.ts";
import { createFile } from "../../sdk/system/files/internal/file-creator.ts";
import { openQuickLook } from "./quick-look.ts";
import { openVersionHistory } from "./version-history.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "../taskbar/quick-launch.ts";
import { isUserWritableEntry } from "../../sdk/system/files/internal/user-write-policy.ts";
import type { MenuItem } from "../../sdk/gui/menu.ts";
import { Icon } from "../../sdk/gui/toolkit.ts";

function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items, desktopEnvironment()));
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
  icon?: FileIcon | null;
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
      icon: fileIconForGlyph(glyphForEntry(entry)),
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
    onRename((next) =>
      reportFileOperation("Couldn’t rename file", () => renameFile(entry.id || entry.path, next)),
    );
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

// The app an icon stands for: an /Apps entry's app, a droplet's own file,
// or the target of a shortcut to either. Null for documents and folders.
async function ownAppId(entry: IconEntry): Promise<string | null> {
  const self =
    entry.type === "alias" && typeof entry.target === "string"
      ? ((await vfsStat(entry.target).catch(() => null)) as IconEntry | null)
      : entry;
  if (!self) return null;
  return typeof self.appId === "string" ? self.appId : dropletIdForEntry(self);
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
  // app with a console window; see sdk/wren/droplets.js), distinct
  // from Open which edits the script in Scribe.
  const runItem =
    entry.type === "wren" && !inTrash
      ? {
          label: "Run",
          action: async () => {
            const { runWrenEntry } = await import("../../sdk/wren/droplets.ts");
            runWrenEntry(entry);
          },
        }
      : null;

  // The app's own right-click verbs (manifest `contextItems`, e.g. a made
  // app's "Open in Wrench") — on the app's /Apps entry, on a droplet's file
  // (a script or made app IS its app), and on a shortcut to either.
  const appItems = inTrash ? [] : appContextItems(await ownAppId(entry));

  // "Eject" — mounted removable volumes. The volume root folder is the
  // ejectable thing; entries inside it are not. The mounter catalog
  // routes to whichever mount service owns the volume.
  const ejectItem = isVolumeRoot
    ? {
        label: "Eject",
        icon: new Icon("eject"),
        action: async () => {
          const { ejectVolume } = await import("../../sdk/system/files/internal/mounters.ts");
          await ejectVolume(entry.path);
        },
      }
    : null;

  const items = [
    { label: "Open", action: () => onOpen?.(entry) },
    ...(runItem ? [runItem] : []),
    ...appItems.map((item) => ({
      label: item.label,
      ...(item.icon ? { icon: new Icon(item.icon) } : {}),
      action: () => void item.action(),
    })),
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
      disabled:
        desktopEnvironment().services.textInput !== true ||
        !onRename ||
        !writable ||
        inTrash ||
        (isHost && entry.type === "folder"),
    },
    {
      label: "Duplicate",
      action: () => reportFileOperation("Couldn’t duplicate file", () => duplicateFile(entry.path)),
      disabled: !writable || inTrash || entry.type === "folder",
    },
    { label: "Make Alias", action: () => makeAlias(entry), disabled: !canMakeAlias },
    ...(pinItem ? [pinItem] : []),
    inTrash
      ? {
          label: "Restore",
          action: () =>
            reportFileOperation("Couldn’t restore file", () => vfsRestoreFromTrash(entry.path)),
        }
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
                { parent, title: "Delete", okLabel: "Delete" },
              );
              if (!ok) return;
              await reportFileOperation("Couldn’t delete file", () => vfsRemove(entry.path));
            },
            disabled: !writable,
          }
        : {
            label: "Move to Trash",
            action: () =>
              reportFileOperation("Couldn’t move file to Trash", () => vfsMoveToTrash(entry.path)),
            disabled: !writable,
          },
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
  { onRefresh, parent = null }: { onRefresh?: () => void; parent?: DialogParent } = {},
) {
  const writable = isWritablePath(folderPath) && !isUserReadOnly(folderPath);
  // Host folders are now mounted from the persistent "Host" node in the
  // places tree (shell/file-manager/places-tree.ts), not a menu item here — so there is no
  // "Mount Host Folder…" entry in the empty-area menu anymore.
  const items = [
    ...(folderPath === "/Home/Trash"
      ? [
          { label: "Empty Trash", action: () => confirmEmptyTrash(parent) },
          { separator: true as const },
        ]
      : []),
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
