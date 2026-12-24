import { aliasTarget } from "../../sdk/system/files/internal/alias-entry.ts";
import { isInTrash } from "../../sdk/system/files/internal/trash-path.ts";
import {
  duplicateFile,
  renameItem,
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
  listMounts,
  listVersionsById,
  stat as vfsStat,
  folder,
  appDataFolder,
  type FileIcon,
} from "../../sdk/system/files.ts";
import { isHostEntryId } from "../../sdk/system/files/internal/host-mount.ts";
import {
  type DialogParent,
  alertDialog,
  confirmDialog,
  promptDialog,
} from "../../sdk/system/dialog.ts";
import { copyText } from "../../sdk/system/clipboard.ts";
import { createSyncShare, statusProp } from "../../sdk/system/sync/internal/status.ts";
import { basename as pathBasename } from "../../sdk/system/sync/internal/paths.ts";
import { buildSyncMenuItems, type SyncMenuFolders } from "./sync-menu.ts";
import { showProperties } from "./properties-window.ts";
import { appContextItems, creatableFiles } from "../../sdk/system/apps.ts";
import { fileOpenersHost } from "../../sdk/platform/file-openers.ts";
import { isScript, runScript } from "./droplets.ts";
import { dropletIdForEntry } from "../../sdk/system/scripting/internal/droplet-manifest.ts";
import { candidateAppsFor, openEntryWith } from "../../sdk/system/files/internal/file-opener.ts";
import { collectFileActions, runFileAction } from "../../sdk/system/files/internal/file-actions.ts";
import { fileIconForGlyph, glyphForEntry } from "../../sdk/system/icons.ts";
import { createFile } from "../../sdk/system/files/internal/file-creator.ts";
import { openQuickLook } from "./quick-look.ts";
import { openVersionHistory } from "./version-history.ts";
import {
  hasQuickLaunch,
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "../taskbar/quick-launch.ts";
import { isUserWritableEntry } from "../../sdk/system/files/internal/user-write-policy.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import {
  connect as connectNeighbor,
  disconnect as disconnectNeighbor,
  hostAt,
  mountVolume as mountNeighborVolume,
} from "../../sdk/system/neighbors/internal/service.ts";

function openContextMenu(x: number, y: number, items: Menu[]) {
  const menu = new Menu().replaceItems(items);
  const environment = desktopEnvironment();
  environment.retirement.own(
    import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, menu, environment)),
  );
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
  /** Of a symbolic link: where it leads, its own id, and whether it may be
   *  changed itself (`writable` is of what it leads to). */
  linkTarget?: unknown;
  linkId?: unknown;
  linkWritable?: unknown;
  /** A registry `.app` entry's app id; a record's creator stamp. */
  appId?: string;
  launchable?: boolean;
  appError?: string;
  creator?: string;
  /** A neighbor's volume (the Neighbors backend marks its records). */
  volume?: boolean;
  mounted?: boolean;
};

const inTheTrash = (path: string | null | undefined) => isInTrash(path, folder("trash"));

// Entry-level writability — read-only-backend entries (apps, wallpapers,
// savers) and remote netFS entries (anything not in a peer's Drop Box)
// are read-only. The dispatcher now stamps a
// `writable` boolean on every entry; honor it when set, and fall back
// to backend + path checks for callers that synthesize entry objects by
// hand. Record type is not a permissions boundary.
function isWritableEntry(entry: IconEntry) {
  return isUserWritableEntry(entry, isWritablePath(entry.path));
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
  while (names.has(`${String(stem)} ${String(n)}${ext}`)) n++;
  return `${String(stem)} ${String(n)}${ext}`;
}

function syncFolders(): SyncMenuFolders {
  const data = appDataFolder("sync");
  const library = data.slice(0, data.lastIndexOf("/"));
  return {
    home: folder("home"),
    trash: folder("trash"),
    library,
    sync: folder("sync"),
  };
}

async function openSyncStatusWindow(): Promise<void> {
  const { openSyncStatus } = await import("../tray/sync-status.ts");
  await openSyncStatus();
}

async function shareFolderFromMenu(
  folderPath: string,
  defaultName: string,
  parent: DialogParent,
): Promise<void> {
  const name = await promptDialog("Name:", {
    parent,
    title: "Share Folder",
    defaultValue: defaultName,
    okLabel: "Share",
  });
  if (!name) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  await reportFileOperation("Couldn’t share folder", async () => {
    const { inviteUrl } = await createSyncShare({ name: trimmed, localRoot: folderPath });
    await copyText(inviteUrl).catch(() => {});
    await openSyncStatusWindow();
  });
}

// Create an alias to `entry`. Lands in the entry's own folder when that
// folder is writable; otherwise lands on the desktop so the alias is
// always somewhere the user can find it.
async function makeAlias(entry: IconEntry) {
  const parent = dirname(entry.path);
  // Host mounts are writable but alias RECORDS can't live on a real
  // host filesystem — an alias to a host file lands on the desktop.
  const targetDir =
    isWritablePath(parent) && !isHostEntryId(entry.id || entry.path) ? parent : folder("desktop");
  const baseName = (entry.label || entry.name || "Item") + " alias";
  await reportFileOperation("Couldn’t make alias", async () => {
    const name = await uniqueName(targetDir, baseName);
    // Bake the target's effective icon onto the alias so renderers
    // (Filer, Desktop) don't need to resolve the alias to find a glyph.
    // Folders/docs/etc carry no explicit icon — the shared resolver
    // falls back to the registry's type→fileIcon mapping. Same
    // pattern as moveToTrash.
    await vfsMkAlias(targetDir + "/" + name, entry.path, {
      icon: fileIconForGlyph(glyphForEntry(entry)),
    });
  });
}

/** Shows a name's editor where the surface draws the name. */
export type EditName = (onCommit: (next: string) => void | Promise<void>) => void;

/** Whether the user may give `entry` another name here. */
export function mayRename(entry: IconEntry): boolean {
  if (desktopEnvironment().services.textInput !== true) return false;
  if (isEjectable(entry.path) || inTheTrash(entry.path)) return false;
  // Host folders can't be renamed — the File System Access API has
  // no directory move(); files rename fine.
  return isHostEntryId(entry.id || entry.path) ? entry.type !== "folder" : isWritableEntry(entry);
}

export function renameEntry(entry: IconEntry, edit: EditName) {
  edit((next) => reportFileOperation("Couldn’t rename file", () => renameItem(entry, next)));
}

/** The Eject row for the volume at `path`. */
export const ejectRow = (path: string, parent: DialogParent): Menu =>
  new Menu("Eject").icon("eject").onClick(() =>
    import("../../sdk/system/files/internal/mounters.ts")
      .then(({ ejectVolume }) => ejectVolume(path))
      .catch((error: unknown) =>
        alertDialog(error instanceof Error ? error.message : String(error), {
          title: "Eject",
          parent,
        }),
      ),
  );

// Build the dynamic "New ▸" submenu items from the registry's
// `creates:` entries — same source the desktop right-click menu uses.
function newItemsFor(parentPath: string): Menu[] {
  return creatableFiles().map((spec) =>
    new Menu(spec.label).icon(spec.icon ?? null).onClick(() => createFile(spec, parentPath)),
  );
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
// the app itself end up at the same place in /Home/Library/launcher.
function pinTargetFor(entry: IconEntry) {
  return aliasTarget(entry) ?? entry.path;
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
    onOpen?: (entry?: unknown) => unknown;
    /** None: the surface has no editable name, and Rename is unavailable. */
    onRename?: EditName;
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
  const mountFor = (path: string) =>
    listMounts()
      .filter((mount) => path === mount.path || path.startsWith(mount.path + "/"))
      .sort((a, b) => b.path.length - a.path.length)[0]?.path;
  const canMoveToTrash = mountFor(entry.path) === mountFor(folder("trash"));
  const writable = isHost ? !isVolumeRoot : isWritableEntry(entry) && !isVolumeRoot;
  const inTrash = inTheTrash(entry.path);
  // Items in the trash get Restore instead of Move to Trash.
  // Aliases / manifest shortcuts have nothing to alias themselves to —
  // skip the row for them. Trash items also opt out.
  const canMakeAlias = entry.type !== "alias" && entry.type !== "shortcut" && !inTrash;

  // Pin / Unpin row. Async-pre-compute pinned state so the label is
  // accurate at menu-open time. Skipped for trashed items and types
  // we don't pin in v1.
  const pinTarget =
    hasQuickLaunch() && !inTrash && PINNABLE_TYPES.has(entry.type) ? pinTargetFor(entry) : null;
  const alreadyPinned = pinTarget ? await isQlPinned(pinTarget) : false;
  const pinItem = pinTarget
    ? alreadyPinned
      ? new Menu("Unpin from Taskbar").onClick(() => {
          return findPinByTarget(pinTarget).then((pinPath) => {
            if (pinPath) return unpinFromQuickLaunch(pinPath);
            return;
          });
        })
      : new Menu("Pin to Taskbar").onClick(() =>
          pinToQuickLaunch({
            name: entry.label || entry.name,
            target: pinTarget,
            icon: glyphForEntry(entry),
          }),
        )
    : null;

  // "Open With ▸" — only when a secondary handler (an app that declared
  // this entry under `secondaryOpens`) exists beyond the default. The
  // submenu lists every candidate, default first ("… (default)"), each
  // routing through openEntryWith → the app's openFile().
  const candidates = await candidateAppsFor(entry);
  // Where the system remembers which program opens what, the dialog that sets
  // it is always at hand.
  const mayChoose = !inTrash && entry.type === "file" && !!fileOpenersHost()?.kindOf;
  const openWithItem =
    mayChoose || candidates.some((c) => !c.isDefault)
      ? new Menu("Open With").replaceItems([
          ...candidates.map((c) =>
            new Menu(c.isDefault ? `${c.label} (default)` : c.label)
              .icon(c.icon ?? null)
              .onClick(() => openEntryWith(c.id, entry, parent)),
          ),
          ...(mayChoose
            ? [
                ...(candidates.length ? [new Menu().separator()] : []),
                new Menu("Other…").onClick(async () => {
                  const { openWithDialog } = await import("./open-with-dialog.ts");
                  await openWithDialog(entry, parent);
                }),
              ]
            : []),
        ])
      : null;

  // Plugin-contributed file actions (e.g. Archiver's "Extract"). Resolved
  // from manifest data — the shell never imports the contributing app.
  // Suppressed for trashed items (their verb is Restore, not "do work on
  // this file"). Each row loads the owning app lazily on click.
  const actionItems = inTrash
    ? []
    : collectFileActions(entry).map((a) =>
        new Menu(a.label)
          // The contributing app's glyph sits on the FAR RIGHT of the row
          // (trailing slot) so plugin actions read as distinct from the
          // shell's own left-icon verbs (Open, Quick Look, …).
          .trailingIcon(a.icon ?? null)
          .onClick(() => runFileAction(a.appId, a.id, entry, parent)),
      );

  // Ask the owning backend whether this inode supports version history.
  const canShowVersions =
    typeof entry.id === "string" &&
    !entry.id.startsWith("listing:") &&
    entry.type !== "folder" &&
    entry.type !== "alias" &&
    (await listVersionsById(entry.id)
      .then(() => true)
      .catch(() => false));

  // "Run" — Wren scripts route through the droplet runner (an app with a
  // console window; see droplets.ts), distinct from Open which edits the
  // script in Scribe.
  const runItem =
    isScript(entry) && !inTrash
      ? new Menu("Run").onClick(() =>
          reportFileOperation("Couldn’t run the script", () => runScript(entry, parent)),
        )
      : null;

  // The app's own right-click verbs (manifest `contextItems`, e.g. a made
  // app's "Open in Wrench") — on the app's /Apps entry, on a droplet's file
  // (a script or made app IS its app), and on a shortcut to either.
  const appItems = inTrash ? [] : appContextItems(await ownAppId(entry));

  // "Eject" — mounted removable volumes. The volume root folder is the
  // ejectable thing; entries inside it are not. The mounter catalog
  // routes to whichever mount service owns the volume.
  // A neighbor host: Connect / Sign In As… / Disconnect. Its volumes: Mount
  // when not mounted; Eject (below) when mounted. A permanent host (this
  // desktop's own entry) has none of these. Read from the Neighbors service
  // and the record, never from the path's depth.
  const neighbor = hostAt(entry.path);
  const sessionHost =
    neighbor && !neighbor.permanent && neighbor.path === entry.path ? neighbor : null;
  const sessionVolume = !!neighbor && !neighbor.permanent && entry.volume === true;
  const neighborItems: Menu[] = [];
  if (sessionHost) {
    const connected = sessionHost.state === "connected";
    if (!connected)
      neighborItems.push(
        new Menu("Connect").onClick(() => connectNeighbor(entry.path, { parent })),
      );
    if (sessionHost.signIn.includes("password"))
      neighborItems.push(
        new Menu("Sign In As…").onClick(() =>
          connectNeighbor(entry.path, { parent, signInAs: true }),
        ),
      );
    if (connected)
      neighborItems.push(new Menu("Disconnect").onClick(() => disconnectNeighbor(entry.path)));
  }
  if (sessionVolume && entry.mounted === false) {
    neighborItems.push(
      new Menu("Mount").onClick(() => mountNeighborVolume(entry.path, { parent })),
    );
  }

  const ejectItem =
    isVolumeRoot || (sessionVolume && entry.mounted === true) ? ejectRow(entry.path, parent) : null;

  const syncItems = buildSyncMenuItems(
    {
      path: entry.path,
      isFolder: entry.type === "folder",
      // (What is shared is what a link leads to.)
      writable: writable && entry.writable !== false,
      inTrash,
      isHost,
      isVolumeRoot,
      shares: statusProp.get().shares,
      folders: syncFolders(),
    },
    {
      onShareFolder: () =>
        shareFolderFromMenu(
          entry.path,
          entry.label || entry.name || pathBasename(entry.path),
          parent,
        ),
      onSyncStatus: () => openSyncStatusWindow(),
    },
  );

  const items: Menu[] = [
    new Menu(entry.launchable ? "Launch App" : "Open").onClick(() => onOpen?.(entry)),
    ...(entry.appError
      ? [
          new Menu("Installation Error…").onClick(() => {
            // Keep the click-time field lookup, including legacy entries whose
            // error was revoked after the menu opened. The dialog retains its
            // existing handling of that raw value; do not invent a message.
            const completion: unknown = Reflect.apply(alertDialog, undefined, [
              entry.appError,
              { title: "App installation error", parent },
            ]);
            return completion;
          }),
        ]
      : []),
    ...neighborItems,
    ...(runItem ? [runItem] : []),
    ...appItems.map((item) =>
      new Menu(item.label).icon(item.icon ?? null).onClick(() => item.action()),
    ),
    ...(ejectItem ? [ejectItem] : []),
    ...(openWithItem ? [openWithItem] : []),
    ...actionItems,
    new Menu("Quick Look").onClick(() => openQuickLook(entry)),
    new Menu().separator(),
    new Menu("Rename").enabled(!!onRename && mayRename(entry)).onClick(() => {
      if (onRename) renameEntry(entry, onRename);
    }),
    new Menu("Duplicate")
      .enabled(writable && !inTrash && !(isHost && entry.type === "folder"))
      .onClick(() =>
        reportFileOperation("Couldn’t duplicate file", () => duplicateFile(entry.path)),
      ),
    new Menu("Make Alias").enabled(canMakeAlias).onClick(() => makeAlias(entry)),
    ...(pinItem ? [pinItem] : []),
    inTrash
      ? new Menu("Restore").onClick(() =>
          reportFileOperation("Couldn’t restore file", () => vfsRestoreFromTrash(entry.path)),
        )
      : !canMoveToTrash
        ? // Trash is a move into /Home/Trash and cannot cross a mount.
          // Other writable mounts use a confirmed delete.
          new Menu("Delete").enabled(writable).onClick(async () => {
            const name = entry.label || entry.name || "this item";
            const ok = await confirmDialog(`Delete “${name}”? This cannot be undone.`, {
              parent,
              title: "Delete",
              okLabel: "Delete",
              destructive: true,
            });
            if (!ok) return;
            await reportFileOperation("Couldn’t delete file", () => vfsRemove(entry.path));
          })
        : new Menu("Move to Trash")
            .enabled(writable)
            .onClick(() =>
              reportFileOperation("Couldn’t move file to Trash", () => vfsMoveToTrash(entry.path)),
            ),
    new Menu().separator(),
    ...(syncItems.length ? [...syncItems, new Menu().separator()] : []),
    ...(canShowVersions
      ? [
          new Menu("Version History").onClick(() =>
            openVersionHistory({ ...entry, id: entry.id || entry.path }, parent),
          ),
        ]
      : []),
    new Menu("Info").onClick(() => showProperties(entry)),
  ];
  openContextMenu(x, y, items);
}

// Right-click on the empty area of a folder.
export function openFolderMenu(
  x: number,
  y: number,
  folderPath: string,
  { onRefresh, parent = null }: { onRefresh?: () => unknown; parent?: DialogParent } = {},
) {
  const writable = isWritablePath(folderPath) && !isUserReadOnly(folderPath);
  const isHost = isHostEntryId(folderPath);
  const isVolumeRoot = isEjectable(folderPath);
  const inTrash = folderPath === folder("trash") || inTheTrash(folderPath);
  // Host folders are now mounted from the persistent "Host" node in the
  // places tree (shell/file-manager/places-tree.ts), not a menu item here — so there is no
  // "Mount Host Folder…" entry in the empty-area menu anymore.
  // "New" fills as it opens, so each open re-reads the registry — it picks
  // up any newly installed app's `creates:` without a menu rebuild here.
  const newMenu = new Menu("New").enabled(writable);
  newMenu.onOpen(() => newMenu.replaceItems(newItemsFor(folderPath)));
  const syncItems = buildSyncMenuItems(
    {
      path: folderPath,
      isFolder: true,
      writable,
      inTrash,
      isHost,
      isVolumeRoot,
      shares: statusProp.get().shares,
      folders: syncFolders(),
    },
    {
      onShareFolder: () => shareFolderFromMenu(folderPath, pathBasename(folderPath), parent),
      onSyncStatus: () => openSyncStatusWindow(),
    },
  );
  const items = [
    ...(folderPath === folder("trash")
      ? [new Menu("Empty Trash").onClick(() => confirmEmptyTrash(parent)), new Menu().separator()]
      : []),
    newMenu,
    ...(syncItems.length ? [new Menu().separator(), ...syncItems] : []),
    new Menu().separator(),
    new Menu("Refresh").onClick(() => onRefresh?.()),
  ];
  openContextMenu(x, y, items);
}
