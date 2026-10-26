import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
// System-level "Document window" helper. Owns:
//   - draft path/name allocation under /Home/Library/<AppLabel>/Drafts/
//   - the click-the-title menu (New / Open / Rename / Move / Duplicate)
//
// Wired in by app-mount.js when a mountWindow manifest carries a
// `document: { type, appLabel, fileIcon, folderIcon, draftBody, open }`
// field:
//   - type       file-record type code (e.g. 'page', 'sheet', 'txt', 'image')
//   - appLabel   human-cased dir segment ('Page', 'Sheet', 'Text', 'Paint')
//   - fileIcon   px-icon class for the title-bar file glyph
//   - folderIcon px-icon class used as the "inside" glyph in the
//                composited folder icon for /Home/Library/<AppLabel>
//                and /Home/Documents/<AppLabel>. Usually the app's
//                manifest icon (e.g. 'px-pen-square' for Page) — distinct
//                from fileIcon, which is for the file itself.
//   - draftBody  record body to write for a freshly-created draft
//                (object — type/creator/body fields, same shape an app
//                 normally writes via vfs.write)
//   - open(path) called for New (with no arg) and Open/Duplicate (with
//                the path of the file to open). Returns whatever the
//                app's show() returns; the menu doesn't await it.
//
// The current path of a document window is resolved at action time via
// vfs.pathFor(win.dataset.instanceKey), so renames + moves don't need
// the app to push updates here — followById on the app side keeps the
// label fresh, and pathFor keeps menu actions correct.

import { appFolderIcon } from "./files.ts";
import { boundFileSystem } from "./files/internal/files-binding.ts";
import type { AppVfs } from "./files/internal/vfs-instance.ts";
import { standardShortcut } from "../gui/shortcuts.ts";
import {
  beginSessionById,
  checkpointById,
  labelVersionById,
  type FileSession,
  type SessionParticipant,
} from "./files.ts";
import { closeAllMenus, literalCaption, liveMenu, openMenu } from "../gui/menu.ts";
import { Menu } from "../gui/toolkit.ts";
import type { Window as SemanticWindow } from "../gui/toolkit.ts";
import { onWindowTitlePress } from "./windows/internal/window-title.ts";
import { alertDialog, confirmDialog, promptDialog } from "./dialog.ts";
import { pickPath } from "./dialog/internal/file-picker.ts";
import { getProc, maybeQuit } from "./apps.ts";
import { destroyWindowGroup, setWindowDirty } from "./windows.ts";
import { followById } from "./files/follow.ts";
import { getInstanceWindow } from "./windows/mount.ts";
import { buildExportMenuItem } from "./documents/internal/doc-export.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import {
  getWindowHistory,
  getWindowRevert,
  isWindowDocumentEdited,
  setWindowDocumentDirtyApplier,
  setWindowDocumentEdited,
  setWindowClosePrompt,
  setWindowCloseAction,
} from "./windows/internal/window-policy-state.ts";
import { authorizeDocumentClose } from "./documents/internal/document-close-lifecycle.ts";
import { windowSystem } from "../gui/internal/widgets/window.ts";
import {
  consumeRestoredDocumentEdited,
  createDraft as createPolicyDraft,
  currentPath as policyCurrentPath,
  draftsDir,
  ensureDraftsDir as ensurePolicyDraftsDir,
  isDraftPath as policyIsDraftPath,
  markDocumentEdited as markPolicyDocumentEdited,
  nextDraftName as nextPolicyDraftName,
  removeDocumentDraft,
  restoreDrafts as restorePolicyDrafts,
  type DocWin,
  type DocumentCfg,
} from "./documents/model.ts";

export type {
  DocWin,
  DocumentCfg,
  DocumentSource,
  DocumentSourceItem,
  DocumentTemplate,
  ExporterCfg,
} from "./documents/model.ts";

// Typed document policy for editors; applications need not reach into windows/internal.
export {
  setWindowHistory as setDocumentHistory,
  setWindowRevert as setDocumentRevert,
} from "./windows/internal/window-policy-state.ts";

// Shared structural shape of the yore-window/yore-window handle every document
// app (Page, Sheet, Text, Paint, …) passes through this module. Each app's
// own window type is a superset of this — document-window.ts only ever
// touches the fields below, so a single loose interface (rather than a
// per-app one like page/driver.ts's PageWin) is the right level of typing
// here: this module is app-agnostic plumbing, not a Page-specific driver.
type WindowIdentity = DocWin;

function documentVfs(documentCfg: DocumentCfg): AppVfs {
  return documentCfg.vfs ?? boundFileSystem();
}

function basename(p: string) {
  if (!p) return "";
  return p.slice(p.lastIndexOf("/") + 1);
}
function dirname(p: string) {
  if (!p) return "";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

// Next unused "Draft" / "Draft 2" / "Draft 3" basename in the drafts dir.
// Walks the directory listing once; picks the smallest N ≥ 1 such that
// "Draft" (N=1) or "Draft N" (N≥2) is unused. Skipped names (user
// deleted Draft 3 while Draft 2 and 4 remain) get reclaimed.
export async function nextDraftName(appLabel: string, vfs: AppVfs = boundFileSystem()) {
  return nextPolicyDraftName(appLabel, vfs);
}

// Allocate a draft path + write the initial record. Returns the
// absolute path of the newly-created draft.
export async function createDraft(documentCfg: DocumentCfg) {
  return createPolicyDraft({ ...documentCfg, vfs: documentVfs(documentCfg) });
}

// Returns the current absolute path of the document this yore-window is
// showing. Reads dataset.instanceKey (the inode) and resolves to a
// path via vfs.pathFor — survives renames/moves without callbacks.
// Returns null if the window has no instanceKey or the inode is gone.
export async function currentPath(
  win: WindowIdentity,
  vfs: Pick<AppVfs, "pathFor"> = boundFileSystem(),
): Promise<string | null> {
  // The semantic Window's key is the window system's.
  return policyCurrentPath(windowSystem(win), vfs);
}

// Opens the document-window menu anchored to the clicked title region.
// Entry point app-mount dispatches to from a title click.
// Renaming lives on the title label (double-click) rather than in the
// menu. Move is hidden on drafts — the draft → saved-doc flow is to
// rename in place; an explicit relocate isn't useful while it's still
// in /Home/Library/<App>/Drafts/.
export async function openDocumentMenu(
  win: DocWin,
  documentCfg: DocumentCfg,
  anchor: { readonly left: number; readonly bottom: number },
  shouldOpen: () => boolean = () => true,
) {
  const menu = await documentMenu(win, documentCfg);
  if (readLocalStorage("yore.window.presentationDebug") === "1")
    console.debug("[window-presentation] document menu ready", {
      window: win.name(),
      items: menu.items().length,
      current: shouldOpen(),
      anchor,
    });
  if (shouldOpen()) openMenu({ menu, x: anchor.left, y: anchor.bottom }, desktopEnvironment());
}

/** The document menu as it is now (built on every open; `titleMenu` hands
 *  it to a command palette). */
export async function documentMenu(win: DocWin, documentCfg: DocumentCfg): Promise<Menu> {
  const vfs = documentVfs(documentCfg);
  const path = await currentPath(win, vfs);
  const writable = path ? vfs.isWritablePath(path) : false;

  const draft = isDraftPath(documentCfg, path);
  // Only recents that still exist: `open` on a moved or deleted path would
  // write a blank document there.
  const recents = (await presentRecents(documentCfg)).filter((p) => p !== path);
  const separator = () => new Menu().separator();
  const items: Menu[] = [
    ...(documentCfg.canCreate === false
      ? []
      : [
          documentCfg.templates?.length
            ? new Menu("New…").onClick(() => void openDocumentDialog(documentCfg, win, "new"))
            : new Menu("New").onClick(() => doNew(documentCfg)),
        ]),
    new Menu("Open…").onClick(() => void openDocumentDialog(documentCfg, win, "open")),
    // Filled as it opens, so an empty Recents is still a (disabled) submenu.
    liveMenu("Recents", () =>
      recents.map((p) => new Menu(literalCaption(basename(p))).onClick(() => documentCfg.open(p))),
    )
      .enabled(recents.length > 0)
      .inCommandPalette(false),
    separator(),
  ];
  // Undo/Redo — present for any document app that has installed a history
  // manager on the window's history policy. Disabled state is read
  // live when the menu opens; apps gate it (e.g. off during a Share
  // session) through the manager's enabled() predicate.
  const history = getWindowHistory(win);
  if (history) {
    items.push(
      new Menu("Undo")
        .shortcutHint(standardShortcut("undo"))
        .enabled(history.canUndo())
        .onClick(() => history.undo()),
      new Menu("Redo")
        .shortcutHint(standardShortcut("redo"))
        .enabled(history.canRedo())
        .onClick(() => history.redo()),
    );
    // History — the shared History panel, for any history that names its
    // steps (createHistory() does). Loaded on first use.
    if (history.timeline) {
      items.push(new Menu("History").onClick(() => showDocumentHistory(win)));
    }
    items.push(separator());
  }
  if (draft) {
    items.push(new Menu("Save…").enabled(!!path).onClick(() => doSave(win, documentCfg)));
  } else {
    items.push(
      new Menu("Move…").enabled(!!path && writable).onClick(() => doMove(win, documentCfg)),
    );
  }
  // Export (PDF + per-app formats) — saves a converted copy into the VFS.
  // Apps opt in via documentCfg.exporter; absent it, no item is added.
  const exportItem = buildExportMenuItem(win, documentCfg);
  if (exportItem) items.push(exportItem);
  items.push(new Menu("Duplicate").enabled(!!path).onClick(() => doDuplicate(win, documentCfg)));
  // Revert to ▸ — VFS version history (see sdk/system/files/internal/user-fs.js header). Shown
  // only for apps that installed a version-history policy:
  //   enabled() — live predicate, e.g. off during a collab session (a
  //               whole-doc restore would clobber peers).
  //   flush()   — await the app's pending debounced save so the latest
  //               keystrokes are captured as a version before reverting
  //               (and a stale timer can't clobber the restore after it).
  //   apply()   — reload the restored record into the live editor.
  const revert = getWindowRevert(win);
  if (revert) {
    const inode = windowSystem(win).instanceKey();
    let versions: VersionRow[] = [];
    if (inode) {
      try {
        versions = await vfs.listVersionsById(String(inode));
      } catch {}
    }
    const revertEnabled = revert.enabled ? !!revert.enabled() : true;
    items.push(
      new Menu("Revert to")
        .enabled(revertEnabled && versions.length > 0)
        .inCommandPalette(false)
        .replaceItems(
          // `versions` is only ever non-empty when `inode` resolved above, so
          // the cast just recovers what the runtime already guarantees.
          versions
            .slice(0, REVERT_MENU_LIMIT)
            .map((v) =>
              new Menu(
                v.label
                  ? `${v.label} — ${new Date(v.ts).toLocaleString()}`
                  : new Date(v.ts).toLocaleString(),
              ).onClick(() => doRevert(win, documentCfg, inode as string, v.vid, v.ts, v.label)),
            ),
        ),
    );
  }
  // Name This Version… — keep the document as it is now as a named version
  // (sdk/system/files.ts `checkpoint`): never thinned out, like a labelled
  // floppy.
  if (getWindowHistory(win) || revert) {
    items.push(
      new Menu("Name This Version…")
        .enabled(!!path && writable)
        .onClick(() => nameDocumentVersion(win)),
    );
  }
  // Optional per-app extension: extraMenuItems(win) → extra items appended
  // after the built-in set. Field is omitted by most apps; skipping it
  // produces the same menu as before.
  if (typeof documentCfg.extraMenuItems === "function") {
    const extras = documentCfg.extraMenuItems(win);
    for (const item of extras) items.push(item);
  }
  return new Menu().replaceItems(items);
}

/** The menu a window's titlebar would show now — a document window's
 *  document menu, or the one given to `installAuxiliaryTitleMenu` — for a
 *  command palette (sdk/system/command-palette.ts). Null for a window with none. */
export async function titleMenu(win: DocWin): Promise<Menu | null> {
  const cfg = documentCfgs.get(win);
  if (cfg) return documentMenu(win, cfg);
  return auxiliaryMenus.get(win) ?? null;
}

/** Install the complete document-window behavior from the semantic frame
 * handle. Native title-label mechanics remain private to this DOM owner. */
// The DocumentCfg in force for each installed document window. The chrome
// installs once per frame, but the dev loop's hot rebuild swaps the app
// module — and its cfg: `open`, the exporter, and `extraMenuItems` close over
// the NEW module's instance state (Text's per-module window-instance key, its
// share/speak closures). Every installed callback therefore reads the current
// cfg through this map, and a second `installDocumentWindow` for the same
// frame only replaces the entry.
const documentCfgs = new WeakMap<DocWin, DocumentCfg>();

/** How a document window is mounted beyond its cfg. */
export interface DocumentWindowOptions {
  /** The window's owner closes it (a made app's form runs its QueryUnload
   *  first, or closes to the tray). The chrome still asks "Delete this
   *  draft?", then hands the close to the owner, which calls
   *  `closeDocumentWindow` once the window really goes. */
  readonly ownerClose?: () => void | Promise<void>;
}

// Each document window's live cfg, for closeDocumentWindow.
const windowCfgs = new WeakMap<DocWin, DocumentCfg>();

export function installDocumentWindow(
  win: DocWin,
  documentCfg: DocumentCfg,
  options: DocumentWindowOptions = {},
): void {
  // A mounted document retains its filesystem even if the desktop binding
  // is subsequently retired or replaced.
  documentCfg = { ...documentCfg, vfs: documentVfs(documentCfg) };
  if (documentCfgs.has(win)) {
    documentCfgs.set(win, documentCfg);
    return;
  }
  documentCfgs.set(win, documentCfg);
  const current = () => documentCfgs.get(win) ?? documentCfg;
  const live: DocumentCfg = {
    get type() {
      return current().type;
    },
    get vfs() {
      return documentVfs(current());
    },
    get appLabel() {
      return current().appLabel;
    },
    get fileIcon() {
      return current().fileIcon;
    },
    get folderIcon() {
      return current().folderIcon;
    },
    get draftBody() {
      return current().draftBody;
    },
    get canCreate() {
      return current().canCreate;
    },
    open: (path) => current().open(path),
    get beforeClose() {
      return current().beforeClose;
    },
    get fileAccept() {
      return current().fileAccept;
    },
    get templates() {
      return current().templates;
    },
    get sources() {
      return current().sources;
    },
    get help() {
      return current().help;
    },
    get exporter() {
      return current().exporter;
    },
    get extraMenuItems() {
      return current().extraMenuItems;
    },
  };
  let menuRequest = 0;
  windowCfgs.set(win, live);
  installDocumentClose(win, live, options.ownerClose);
  installDocumentRename(win, live, () => {
    menuRequest++;
    closeAllMenus(desktopEnvironment());
  });
  installDocumentDirtyTracking(win, live);
  installDocumentSession(win);
  win.own(
    onWindowTitlePress(win, (clickCount, title) => {
      if (clickCount > 1) return;
      const request = ++menuRequest;
      void openDocumentMenu(
        win,
        live,
        title,
        () => win.lifecycle === "mounted" && request === menuRequest,
      );
    }),
  );
}

// Every document window is a session on its file (sdk/system/files.ts
// `beginSession`): opening it keeps the file's state as the session's start,
// the app's saves (which pass `{ window }`) join it, and the window going
// away — closed, its app quit — keeps the state as the session's close. A
// tab that dies first leaves it to the next boot's sweep.
const documentSessions = new WeakMap<DocWin, Promise<FileSession | null>>();

function installDocumentSession(win: DocWin) {
  const id = windowSystem(win).instanceKey();
  if (!id || documentSessions.has(win)) return;
  let gone = false;
  const opening = beginSessionById(String(id), { window: win }).then(
    (session) => {
      if (gone) void session.end();
      return gone ? null : session;
    },
    (e: unknown) => {
      console.warn("[document] session did not open:", e);
      return null;
    },
  );
  documentSessions.set(win, opening);
  win.own(() => {
    gone = true;
    void opening.then((session) => session?.end());
  });
}

/** Record people taking part in a document window's session — a YoreLink
 *  collaborator joining. Nothing happens for a window with no session. */
export function noteDocumentParticipants(win: DocWin, people: SessionParticipant[]): void {
  void documentSessions.get(win)?.then((session) => session?.addParticipants(people));
}

/** Title-bar menu for a window that is not a document. Peer windows use this
 *  so a closed dock panel can be shown again without New/Open/Save. Mount the
 *  window with `titleMenu: true` — the disclosure chevron is part of the title
 *  pill, which is built once, and this function only wires the click. */
const auxiliaryMenus = new WeakMap<DocWin, Menu>();

export function installAuxiliaryTitleMenu(
  win: DocWin,
  menu: Menu,
  opts: { readonly blocked?: () => boolean } = {},
): () => void {
  auxiliaryMenus.set(win, menu);
  const off = onWindowTitlePress(win, (clickCount, anchor) => {
    if (clickCount > 1 || opts.blocked?.()) return;
    openMenu({ menu, x: anchor.left, y: anchor.bottom }, desktopEnvironment());
  });
  return () => {
    off();
    if (auxiliaryMenus.get(win) === menu) auxiliaryMenus.delete(win);
  };
}

// Older versions surfaced in the Revert-to submenu. The full history
// lives in the Filer "Version History" dialog; the menu shows the most
// recent handful.
const REVERT_MENU_LIMIT = 10;

// Newest-first version metadata row, as returned by vfs's listVersionsById
// (see sdk/system/files/internal/backends/user-fs.js's listVersionsById — an untyped .js
// export, so the shape is restated here).
interface VersionRow {
  vid: number;
  ts: number;
  size: number;
  type?: string;
  label?: string | null;
}

/** Show the History panel for a document window — the titlebar menu's
 *  "History" item, and what an app's toolbar History button calls. Loads
 *  sdk/system/documents/internal/document-history.ts on first use. */
export function showDocumentHistory(win: DocWin): void {
  void import("./documents/internal/document-history.ts").then((m) => m.openDocumentHistory(win));
}

/** The history step a restore records: "Restore 10:42:03 AM", or
 *  "Restore “Sent to Ada”" for a named version. */
export function restoreStepLabel(ts: number, name?: string | null) {
  return {
    label: name ? `Restore “${name}”` : `Restore ${new Date(ts).toLocaleTimeString()}`,
    icon: "reload",
  };
}

/**
 * Name a version of a document window's file — or, with no `vid`, keep the
 * document as it is now as a named version. Asks for the name on the
 * window; an empty name removes an existing one.
 */
export async function nameDocumentVersion(
  win: DocWin,
  vid?: number,
  current?: string | null,
): Promise<void> {
  const inode = windowSystem(win).instanceKey();
  if (!inode) return;
  const name = await promptDialog(
    vid == null ? "Name this version of the document:" : "Name this version:",
    {
      parent: win,
      title: "Name Version",
      defaultValue: current ?? "",
      okLabel: "Name",
      trim: true,
    },
  );
  if (name == null) return;
  try {
    if (vid == null) {
      if (!name) return;
      // The latest keystrokes belong in the named state.
      await getWindowRevert(win)?.flush?.();
      await checkpointById(String(inode), { label: name });
    } else {
      await labelVersionById(String(inode), vid, name);
    }
  } catch (e) {
    console.warn("[document] naming failed:", e);
  }
}

// Restore a saved version into the live editor as ONE undoable step: flush
// the pending save (so the latest edits become a version too), write the
// version back onto the record, record the pre-restore state as a named
// step, then reload the editor through the app's own apply(). Shared by
// Revert to ▸ and the History panel's Restore.
export async function restoreDocumentVersion(
  win: DocWin,
  vid: number,
  ts: number,
  name?: string | null,
) {
  const inode = windowSystem(win).instanceKey();
  if (!inode) return;
  const cfg = documentCfgs.get(win);
  if (!cfg) throw new Error("Document policy is not installed");
  await doRevert(win, cfg, String(inode), vid, ts, name);
}

async function doRevert(
  win: DocWin,
  documentCfg: DocumentCfg,
  inode: string,
  vid: number,
  ts: number,
  name?: string | null,
) {
  try {
    await getWindowRevert(win)?.flush?.();
    await documentVfs(documentCfg).restoreVersionById(inode, vid);
    getWindowHistory(win)?.record?.(restoreStepLabel(ts, name));
    await getWindowRevert(win)?.apply?.();
    // Reverted content is user-chosen content — an untouched draft that
    // gets reverted has earned the close-prompt.
    markDocumentEdited(win);
  } catch (e) {
    console.warn("[document] revert failed:", e);
  }
}

async function doNew(documentCfg: DocumentCfg) {
  const path = await createDraft(documentCfg);
  documentCfg.open(path);
}

/** How `chooseDocument` shows the document dialog. */
export interface DocumentDialogOptions {
  /** The window it is a sheet on; none: a centered screen modal. */
  readonly parent?: SemanticWindow | null;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  readonly signal?: AbortSignal;
  /** "new" opens on the New tab; "open" (the default) on Recent, or on
   *  Existing when there are no recents. */
  readonly tab?: "new" | "open";
}

/** Show the document dialog and open what the user picks: a template becomes
 *  a new draft, an existing document opens through `cfg.open`. Resolves true
 *  when something was opened. */
export async function chooseDocument(
  documentCfg: DocumentCfg,
  options: DocumentDialogOptions = {},
): Promise<boolean> {
  const [{ showDocumentDialog }, recents] = await Promise.all([
    import("./documents/internal/document-dialog.ts"),
    presentRecents(documentCfg),
  ]);
  const choice = await showDocumentDialog(documentCfg, {
    parent: options.parent ?? null,
    signal: options.signal,
    tab: options.tab ?? "open",
    recents,
  });
  if (choice === "help") {
    documentCfg.help?.();
    return false;
  }
  if (!choice) return false;
  if (choice.kind === "file") {
    await documentCfg.open(choice.path);
    return true;
  }
  const body = choice.template.draftBody ? await choice.template.draftBody() : undefined;
  const path = await createDraft(
    body === undefined ? documentCfg : { ...documentCfg, draftBody: body },
  );
  await documentCfg.open(path);
  return true;
}

// One launch dialog per app: a second Start-menu launch joins the first.
const launches = new Map<string, Promise<boolean>>();

/** A launch with no file, for an app whose window always shows a document:
 *  the document dialog as a screen modal owned by the app's process. When
 *  nothing opens, the app quits unless something else keeps it running —
 *  there is never an empty window. Resolves true when a document opened. */
export function launchDocumentDialog(
  app: string,
  documentCfg: DocumentCfg,
  options: Pick<DocumentDialogOptions, "tab"> = {},
): Promise<boolean> {
  const inFlight = launches.get(app);
  if (inFlight) return inFlight;
  const launch = (async () => {
    let opened = false;
    try {
      opened = await chooseDocument(documentCfg, { ...options, signal: getProc(app).signal });
    } finally {
      launches.delete(app);
      // After the launch that awaited this settles, a process with nothing
      // open ends — whatever was chosen: an open can still end with no
      // window (Wrench's Save a Copy, cancelled). maybeQuit keeps an app
      // that still has a window.
      setTimeout(() => maybeQuit(app), 0);
    }
    return opened;
  })();
  launches.set(app, launch);
  return launch;
}

/** Remember `path` among the app's recent documents, for an app that opens
 *  documents without a document window (a document window records its own). */
export function noteDocumentRecent(documentCfg: DocumentCfg, path: string): void {
  noteRecent(documentCfg, path);
}

/** The app's recent documents as stored, newest first, without checking that
 *  they still exist (`presentRecents` does) — for a menu built as it opens. */
export function storedDocumentRecents(documentCfg: DocumentCfg): string[] {
  return loadRecents(documentCfg);
}

/** Forget `path` among the app's recent documents, or all of them. */
export function forgetDocumentRecent(documentCfg: DocumentCfg, path?: string): void {
  saveRecents(documentCfg, path ? loadRecents(documentCfg).filter((p) => p !== path) : []);
}

async function openDocumentDialog(
  documentCfg: DocumentCfg,
  win: DocWin,
  tab: "new" | "open",
): Promise<void> {
  try {
    await chooseDocument(documentCfg, { parent: win, tab });
  } catch (error) {
    console.error("[document] open failed:", error);
    await alertDialog(`${documentCfg.appLabel} can't open that document.\n\n${String(error)}`, {
      title: "Open",
      parent: win,
    });
  }
}

async function doSave(win: DocWin, documentCfg: DocumentCfg) {
  const path = await currentPath(win, documentVfs(documentCfg));
  if (!path || !isDraftPath(documentCfg, path)) return;
  const next = await promptDialog("Save as:", { parent: win, title: "Save", okLabel: "Save" });
  if (next == null) return;
  const trimmed = next.trim();
  if (!trimmed) return;
  if (trimmed.includes("/")) {
    await alertDialog('Name cannot contain "/".', { parent: win, title: "Save" });
    return;
  }
  try {
    await promoteDraftToDocuments(documentCfg, path, trimmed);
  } catch (e) {
    console.warn("[document] save failed:", e);
  }
}

// Move a draft into /Home/Documents/<AppLabel>/<unique name>. Returns
// the resolved target path. Used by both the "Save…" menu action and
// the inline-rename commit when the file was still a draft.
async function promoteDraftToDocuments(
  documentCfg: DocumentCfg,
  srcPath: string,
  basename: string,
) {
  const docDir = await ensureDocumentsDir(documentCfg);
  const vfs = documentVfs(documentCfg);
  const unique = await vfs.uniqueName(docDir, basename);
  const target = `${docDir}/${unique}`;
  await vfs.move(srcPath, target);
  return target;
}

async function doMove(win: DocWin, documentCfg: DocumentCfg) {
  const vfs = documentVfs(documentCfg);
  const path = await currentPath(win, vfs);
  if (!path) return;
  const picked = await pickPath({
    title: `Move ${basename(path)}`,
    mode: "directory",
    startPath: dirname(path),
    okLabel: "Move",
  });
  if (!picked) return;
  if (picked === dirname(path)) return;
  const name = basename(path);
  const target = `${picked === "/" ? "" : picked}/${name}`;
  await vfs.move(path, target);
}

async function doDuplicate(win: DocWin, documentCfg: DocumentCfg) {
  // Copy the live editor contents, not the previous debounced save. Resolve the
  // source path afterward because saving may overlap an inode-preserving move.
  await getWindowRevert(win)?.flush?.();
  const vfs = documentVfs(documentCfg);
  const path = await currentPath(win, vfs);
  if (!path) return;
  // Duplicate always lands in the drafts folder with a Draft-N name.
  await ensurePolicyDraftsDir({ ...documentCfg, vfs: documentVfs(documentCfg) });
  const dir = draftsDir(documentCfg.appLabel);
  const name = await nextDraftName(documentCfg.appLabel, vfs);
  const target = `${dir}/${name}`;
  await vfs.copy(path, target);
  await documentCfg.open(target);
  // If the source was dirty (an edited draft), the duplicate inherits
  // unsaved-looking content and closing it should prompt + trash like
  // any other edited draft. If the source was clean (untouched draft
  // or saved file), the duplicate is just a copy of on-disk content —
  // nothing to lose on close.
  if (!isWindowDocumentEdited(win)) return;
  try {
    const s = await vfs.stat(target);
    const appId = win.app() ?? "";
    // s is never null here (the duplicate was just written); the assertion
    // keeps the pre-conversion throw-into-catch behavior for the impossible case.
    const newWin = getInstanceWindow(appId, s!.id);
    if (newWin) markDocumentEdited(newWin);
  } catch (e) {
    console.warn("[document] mark duplicate edited failed:", e);
  }
}

// True when `path` lives inside the drafts dir for `documentCfg.appLabel`.
// A file Moved out of the drafts folder (e.g. into /Home/Documents) is no
// longer a draft — close goes through the default hide flow.
export function isDraftPath(documentCfg: DocumentCfg, path: string | null): path is string {
  return policyIsDraftPath(documentCfg, path);
}

// Open every persisted draft for this app as its own window. Returns the
// number of drafts whose window actually opened (0 if the drafts dir doesn't
// exist or is empty, or every open failed or resolved `false`).
// Used by app show() at cold launch — the app then only createDraft's if
// the return value is 0.
// A draft that survived a tab/system restart wasn't necessarily
// "untouched" — the user may well have typed real work into it before
// the reload. The handle-keyed edited flag lives only in memory, so without this
// queue every restored draft would be treated as clean on open and
// then silently hard-deleted on close. Data loss.
//
// Bridge: at restore time we compare each draft's body to the app's
// default draftBody.body. Differences mean the user edited it before
// the restart — record the inode id here so installDocumentDirtyTracking
// can restore the edited flag after the window mounts.
export async function restoreDrafts(documentCfg: DocumentCfg) {
  return restorePolicyDrafts({ ...documentCfg, vfs: documentVfs(documentCfg) });
}

// Wire the draft-close prompt + delete action onto a yore-window. When the
// user clicks X on a window whose current path is still inside the drafts
// folder, ask before deleting — Cancel aborts the close, OK deletes the
// file and proceeds with the normal hide. Every accepted close also awaits
// the app's optional beforeClose persistence hook before editor resources are
// released; windows moved out of Drafts skip only the delete prompt/action.
export function installDocumentClose(
  win: SemanticWindow,
  documentCfg: DocumentCfg,
  ownerClose?: () => void | Promise<void>,
) {
  const vfs = documentVfs(documentCfg);
  setWindowClosePrompt(win, async () => {
    const path = await currentPath(win, vfs);
    return authorizeDocumentClose({
      draft: isDraftPath(documentCfg, path),
      edited: isWindowDocumentEdited(win),
      confirmDelete: async () =>
        !!(await confirmDialog("Delete this draft?", {
          parent: win,
          title: "Close Draft",
          okLabel: "Delete",
          cancelLabel: "Cancel",
        })),
      beforeClose: () => documentCfg.beforeClose?.(win),
    });
  });
  setWindowCloseAction(win, async () => {
    if (ownerClose) {
      await ownerClose();
      return;
    }
    await removeDocumentDraft(win, { ...documentCfg, vfs });
    // Keep physical teardown with the close operation that owns authorization.
    // Starting a separate animated destroy here lets native close resolve while
    // the document editor is still mounted.
    return "continue-default" as const;
  });
}

async function discardAndDestroy(win: DocWin, documentCfg: DocumentCfg): Promise<void> {
  await removeDocumentDraft(win, { ...documentCfg, vfs: documentVfs(documentCfg) });
  // closeWindow already ran the draft-delete prompt and
  // fired TOPIC_BEFORE_CLOSE (where the app stops collab + destroys its
  // editor) before invoking the close action, so destroy the window now.
  destroyWindowGroup(win);
}

/**
 * Finish closing a document window whose owner took the close
 * (`DocumentWindowOptions.ownerClose`): a draft goes (untouched: deleted;
 * edited: to the Trash, after the prompt already asked), then the window.
 */
export async function closeDocumentWindow(win: DocWin): Promise<void> {
  const cfg = windowCfgs.get(win);
  if (cfg) await discardAndDestroy(win, cfg);
  else destroyWindowGroup(win);
}

// Drafts are inherently unsaved — the red close-button tint and the
// unsaved-cluster check both key off the data-dirty attribute, so we
// flip it on for any draft path the user has actually edited, and off
// the moment a Move / rename promotion takes it out of /Drafts/ (or the
// inode is gone). Untouched drafts stay clean: they didn't earn the
// confirm-on-close that an edited draft gets.
// Subscribes via followById so the path change fires the update without
// the app having to push anything to us. Apps must call
// markDocumentEdited(win) on the user's first content mutation.
// The same followById callback notes the document into the per-app
// recents list whenever the path resolves to a non-draft location.
export function installDocumentDirtyTracking(win: DocWin, documentCfg: DocumentCfg) {
  const id = windowSystem(win).instanceKey();
  if (!id) return;
  const vfs = documentVfs(documentCfg);
  let active = true;
  let revision = 0;
  const apply = async () => {
    const request = ++revision;
    const path = await currentPath(win, vfs);
    if (!active || request !== revision) return;
    const dirty = isDraftPath(documentCfg, path) && isWindowDocumentEdited(win);
    setWindowDirty(win, dirty);
    noteRecent(documentCfg, path);
  };
  setWindowDocumentDirtyApplier(win, apply);
  // Any draft restored with user-typed content (see restoreDrafts) gets
  // its edited flag back on so close still prompts instead of silently
  // hard-deleting work that survived the reload.
  if (consumeRestoredDocumentEdited({ ...documentCfg, vfs }, String(id))) {
    setWindowDocumentEdited(win, true);
  }
  const observe = () =>
    void apply().catch((error) => console.warn("[document] dirty state failed:", error));
  observe();
  const unfollow = followById(vfs, String(id), {
    onPath: observe,
    onGone: () => {
      if (active) {
        revision++;
        setWindowDirty(win, false);
      }
    },
  });
  win.own(() => {
    active = false;
    revision++;
    unfollow();
    setWindowDocumentDirtyApplier(win, null);
  });
}

const RECENTS_LIMIT = 10;
function recentsKey(documentCfg: DocumentCfg) {
  return `yore.document.recents:${documentCfg.appLabel}`;
}
/** The app's recently opened documents that still exist, newest first —
 *  what a Recents list (the titlebar menu's, Wrench's New Project dialog)
 *  may offer to open. Drafts never appear. A path that has moved or gone is
 *  left out but stays stored, so one on an unmounted volume returns with it. */
export async function presentRecents(documentCfg: DocumentCfg): Promise<string[]> {
  const recents = loadRecents(documentCfg);
  const present = await Promise.all(
    recents.map((p) =>
      documentVfs(documentCfg)
        .stat(p)
        .then(Boolean, () => false),
    ),
  );
  return recents.filter((_, i) => present[i]);
}
function loadRecents(documentCfg: DocumentCfg): string[] {
  try {
    const stored: unknown = JSON.parse(readLocalStorage(recentsKey(documentCfg)) || "[]");
    return Array.isArray(stored) ? stored.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}
function saveRecents(documentCfg: DocumentCfg, list: string[]) {
  writeLocalStorage(recentsKey(documentCfg), JSON.stringify(list));
}
function noteRecent(documentCfg: DocumentCfg, path: string | null) {
  if (!path || isDraftPath(documentCfg, path)) return;
  const list = loadRecents(documentCfg);
  const filtered = list.filter((p) => p !== path);
  filtered.unshift(path);
  if (filtered.length > RECENTS_LIMIT) filtered.length = RECENTS_LIMIT;
  saveRecents(documentCfg, filtered);
}

// Apps call this on the first user-driven content change. Flips a
// monotonic "edited this session" flag on the window and recomputes
// data-dirty. Subsequent calls are no-ops, so wiring it into a hot
// input handler is fine.
export function markDocumentEdited(win: DocWin) {
  markPolicyDocumentEdited(win);
}

const DOCUMENTS_ROOT = "/Home/Documents";

async function ensureDocumentsDir(documentCfg: DocumentCfg) {
  const vfs = documentVfs(documentCfg);
  const { appLabel, folderIcon } = documentCfg;
  const segments = ["Home", "Documents", appLabel];
  const iconedIndex = segments.length - 1; // /Home/Documents/<appLabel>
  let cur = "";
  for (let i = 0; i < segments.length; i++) {
    cur += "/" + segments[i];
    if (cur === "/Home") continue;
    const opts = folderIcon && i === iconedIndex ? { icon: appFolderIcon(folderIcon) } : undefined;
    try {
      await vfs.mkdir(cur, opts);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
  return `${DOCUMENTS_ROOT}/${appLabel}`;
}

// Double-click on the title label flips it to a contenteditable field.
// Enter / blur commits; Escape cancels. On commit, a draft is promoted
// out of /Home/Library/<App>/Drafts/ into /Home/Documents/<App>/<new> —
// the file stops being a draft and the close-prompt no longer fires.
// Saved files are renamed in place. followById on the app side picks up
// the new path and refreshes the displayed label.
export function installDocumentRename(
  win: DocWin,
  documentCfg: DocumentCfg,
  onStart: () => void = () => undefined,
) {
  const vfs = documentVfs(documentCfg);
  win.own(
    onWindowTitlePress(win, (clickCount) => {
      if (clickCount < 2) return;
      onStart();
      void (async () => {
        const renamePath = await currentPath(win, vfs);
        if (!renamePath || !vfs.isWritablePath(renamePath)) return;
        beginRename(win, documentCfg);
      })();
    }),
  );
}

function beginRename(win: DocWin, documentCfg: DocumentCfg) {
  const vfs = documentVfs(documentCfg);
  const originalText = win.getTitle();
  // Strip the leading dirty marker ("• ") so the user edits the bare
  // filename. The app's own updateTitle re-adds the marker if needed
  // after the rename completes.
  const editingFrom = originalText.replace(/^•\s*/, "");
  windowSystem(win).beginTitleEdit({
    initial: editingFrom,
    onCancel: () => {},
    onCommit: async (next) => {
      if (!next || next === editingFrom || next.includes("/")) {
        win.title(originalText);
        return;
      }
      const path = await currentPath(win, vfs);
      if (!path) {
        win.title(originalText);
        return;
      }
      try {
        if (isDraftPath(documentCfg, path)) {
          await promoteDraftToDocuments(documentCfg, path, next);
        } else {
          const parent = dirname(path);
          await vfs.move(path, `${parent === "/" ? "" : parent}/${next}`);
        }
        // followById in the app fires updateTitle, which rewrites the
        // label. No manual textContent set needed here.
      } catch (e) {
        console.warn("[document] rename failed:", e);
        win.title(originalText);
      }
    },
  });
}
