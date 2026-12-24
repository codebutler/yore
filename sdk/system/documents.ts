// System-level "Document window" helper. Owns:
//   - draft path/name allocation under <appDataFolder(app)>/Drafts/
//   - the document menu (New / Open / Move / Duplicate …), shown in the
//     title's Command Palette, and double-click-the-title rename
//
// Wired in by app-mount.js when a mountWindow manifest carries a
// `document: { type, app, appLabel, fileIcon, folderIcon, draftBody, open }`
// field:
//   - type       file-record type code (e.g. 'page', 'sheet', 'txt', 'image')
//   - app        the app's id ('page', 'text'): its drafts folder is
//                <appDataFolder(app)>/Drafts
//   - appLabel   human-cased dir segment ('Page', 'Sheet', 'Text', 'Paint')
//   - fileIcon   px-icon class for the title-bar file glyph
//   - folderIcon px-icon class used as the "inside" glyph in the
//                composited folder icon for the app's data folder
//                and Documents/<AppLabel>. Usually the app's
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

import { errorText, YoreError } from "../std/errors.ts";
import { withinTime } from "../std/internal/time-limit.ts";
import { environmentOf } from "../gui/environment.ts";
import { appFolderIcon } from "./files.ts";
import { boundFileSystem } from "./files/internal/files-binding.ts";
import type { AppVfs } from "./files/internal/vfs-instance.ts";
import { Command } from "../gui/commands.ts";
import { computed, signal, untrack } from "../std/signal.ts";
import type { EditOperation } from "../gui/internal/widgets/widget.ts";
import {
  beginSessionById,
  checkpointById,
  labelVersionById,
  type FileSession,
  type SessionParticipant,
} from "./files.ts";
import { literalCaption, liveMenu, openMenu } from "../gui/menu.ts";
import { Menu } from "../gui/toolkit.ts";
import type { Window as SemanticWindow } from "../gui/toolkit.ts";
import { onWindowTitlePress } from "./windows/internal/window-title.ts";
import { alertDialog, confirmDialog, messageDialog, promptDialog } from "./dialog.ts";
import { pickPath } from "./dialog/internal/file-picker.ts";
import { filePanelHost } from "../platform/file-panels.ts";
import { chooseDocumentFrom } from "./documents/internal/document-chooser.ts";
import { getProc, maybeQuit } from "./apps.ts";
import { destroyWindowGroup, setWindowDirty } from "./windows.ts";
import { followById } from "./files/follow.ts";
import { folderPolicyForPath } from "./files/policy.ts";
import { getInstanceWindow } from "./windows/mount.ts";
import { isSessionEnding } from "./windows/internal/session-end.ts";
import {
  buildExportMenuItem,
  exportFormatLabel,
  runExport,
} from "./documents/internal/doc-export.ts";
import { prepareFileDragSnapshot } from "./files/internal/file-transfer.ts";
import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
import { notify, type Notification } from "./notify.ts";
import {
  awaitsAnswer,
  closesUnfound,
  hasEndedSharing,
  hasFailedSave,
  isUnaskedSave,
  lastSave,
  LIMITS,
  noteFailedSave,
  noteSave,
  noteSaving,
  pathForClose,
  pathInTime,
  takeSharingEnd,
} from "./documents/internal/last-save.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import {
  getWindowHistory,
  getWindowRevert,
  isWindowDocumentEdited,
  onWindowHistoryChange,
  onWindowRevertChange,
  applyWindowDocumentDirty,
  setWindowDocumentDirtyApplier,
  setWindowDocumentEdited,
  setWindowClosePrompt,
  setWindowCloseAction,
} from "./windows/internal/window-policy-state.ts";
import { authorizeDocumentClose } from "./documents/internal/document-close-lifecycle.ts";
import {
  fileFailureReason,
  moveDocumentFile,
  moveToFreeName,
} from "./documents/internal/document-move.ts";
import { restoreOrAsk } from "./documents/internal/restore-version.ts";
import {
  recoveryAction,
  saveFailureNotice,
  sharingEndedText,
} from "./documents/internal/save-failure.ts";
import { documentVersions } from "./documents/internal/version-availability.ts";
import { documentsWorkerTransport } from "./documents/internal/transport.ts";
import {
  areChangesSaved,
  noteChange,
  noteChangesSaved,
  noteTyping,
} from "./documents/internal/unsaved-changes.ts";
import { windowSystem } from "../gui/internal/widgets/window.ts";
import {
  consumeRestoredDocumentEdited,
  createDraft as createPolicyDraft,
  currentPath as policyCurrentPath,
  documentId as policyDocumentId,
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
import { dateTimeText, timeText } from "./time-format.ts";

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
export async function nextDraftName(app: string, vfs: AppVfs = boundFileSystem()) {
  return nextPolicyDraftName({ app }, vfs);
}

// Allocate a draft path + write the initial record. Returns the
// absolute path of the newly-created draft. `named`: what to call it ("Draft").
export async function createDraft(documentCfg: DocumentCfg, named?: string) {
  return createPolicyDraft({ ...documentCfg, vfs: documentVfs(documentCfg) }, named);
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

// The document rows as commands. One set per window (`createDocumentCommands`):
// the rows' labels, glyph-less looks and enabled rules, kept current as the
// file moves, saves, and its history comes and goes.
//
// The asynchronous facts (the path, whether it is writable and a draft, the
// recents that still exist, the saved versions, the export formats) are read
// by `refresh()` — at install, when the file moves or is written, when the
// history or revert policy is swapped, and when the window becomes active —
// and applied to the commands. The synchronous ones (is there a history, is
// Revert on) are read on every apply.

/** The group the document commands are filed under. */
const DOCUMENT_COMMAND_GROUP = "File";

/** What `refresh()` found out about the document. */
interface DocumentFacts {
  path: string | null;
  writable: boolean;
  recents: string[];
  versions: VersionRow[];
  /** False when the file's filesystem keeps no versions (ENOTSUP). */
  versionsAvailable: boolean;
  /** The Export command as it was read: its label, and either the formats
   *  to choose from or (with one format) what runs it; null when there is no export. */
  exporting: { label: string; formats: Menu | null; run: (() => void) | null } | null;
}

interface DocumentCommandSet {
  /** The commands that apply now, in order. */
  members(): Command[];
  /** Reads the document's facts again and applies them. */
  refresh(): Promise<void>;
  /** Applies what is known (the history and revert policy are read live). */
  apply(): void;
  /** The facts `refresh()` last found. */
  facts(): DocumentFacts;
}

/** Whether the window's revert policy is installed and on now (read live:
 *  Text turns it off while a share is active). */
function revertAllowed(win: DocWin): boolean {
  const policy = getWindowRevert(win);
  return !!policy && (policy.enabled ? policy.enabled() : true);
}

/** Runs what a command does to a document's file. Nothing waits on a command,
 *  so a failure is said here, on the window: `failed` says what was not done. */
function attempt(win: DocWin, title: string, failed: string, run: () => Promise<unknown>): void {
  void run().catch((error: unknown) => {
    reportFailure(win, title, failed, error);
  });
}

const DRAFT_NOT_SAVED = "Couldn’t save the document. It is still a draft.";

function reportFailure(win: DocWin, title: string, failed: string, error: unknown): void {
  console.warn(`[document] ${title} failed:`, error);
  void alertDialog(`${failed}\n\n${fileFailureReason(error)}`, { title, parent: win }).catch(
    (alertError: unknown) => {
      console.error("[document] the alert about it failed too:", alertError);
    },
  );
}

/** Asks whether the item at `to` may go to the Trash for a document that is
 *  to have its name. */
function confirmReplace(win: DocWin): (to: string) => Promise<boolean> {
  return (to) =>
    confirmDialog(
      `Replace “${basename(to)}” in “${basename(dirname(to)) || "/"}”? The old one goes to the Trash.`,
      { title: "Replace", okLabel: "Replace", parent: win },
    );
}

function createDocumentCommands(win: DocWin, documentCfg: DocumentCfg): DocumentCommandSet {
  const vfs = documentVfs(documentCfg);
  let found: DocumentFacts = {
    path: null,
    writable: false,
    recents: [],
    versions: [],
    versionsAvailable: true,
    exporting: null,
  };
  const row = (id: string, label: string) =>
    new Command(`doc.${id}`, label).group(DOCUMENT_COMMAND_GROUP);

  const create = documentCfg.canCreate === false ? null : row("new", "New");
  create?.onRun(() => {
    const cfg = documentCfg;
    if (cfg.templates?.length) void openDocumentDialog(cfg, win, "new");
    else attempt(win, "New", `${cfg.appLabel} can't make a new document.`, () => doNew(cfg));
  });
  if (create && documentCfg.templates?.length) create.label("New…");
  const open = row("open", "Open…").onRun(() => void openDocumentDialog(documentCfg, win, "open"));
  // Filled as it opens, so an empty Recents is still a (disabled) submenu.
  const recents = row("recents", "Recents").submenu(
    liveMenu("Recents", () =>
      found.recents.map((p) =>
        new Menu(literalCaption(basename(p))).onClick(() => void documentCfg.open(p)),
      ),
    ),
  );
  const save = row("save", "Save…").onRun(() => {
    attempt(win, "Save", DRAFT_NOT_SAVED, () => doSave(win, documentCfg));
  });
  const move = row("move", "Move…").onRun(() => {
    attempt(win, "Move", "Couldn’t move the document.", () => doMove(win, documentCfg));
  });
  const duplicate = row("duplicate", "Duplicate").onRun(() => {
    attempt(win, "Duplicate", "The document could not be duplicated.", () =>
      doDuplicate(win, documentCfg),
    );
  });
  // Export (PDF + per-app formats) — saves a converted copy into the VFS.
  // Apps opt in via documentCfg.exporter; absent it, there is no command.
  const exporter = documentCfg.exporter
    ? row("export", "Export").onRun(() => found.exporting?.run?.())
    : null;
  const history = row("history", "History").onRun(() => {
    showDocumentHistory(win);
  });
  const revert = row("revert", "Revert to").submenu(
    liveMenu("Revert to", () => {
      const inode = windowSystem(win).instanceKey();
      if (!inode) return [];
      return found.versions.slice(0, REVERT_MENU_LIMIT).map((v) =>
        new Menu(v.label ? `${v.label} — ${dateTimeText(v.ts)}` : dateTimeText(v.ts)).onClick(
          () => {
            // The policy's predicate again: the row may be older than a
            // collaboration session that began since.
            if (!revertAllowed(win)) return;
            void doRevert(win, documentCfg, String(inode), v.vid, v.ts, v.label);
          },
        ),
      );
    }),
  );
  // Name This Version… — keep the document as it is now as a named version
  // (sdk/system/files.ts `checkpoint`): never thinned out, like a labelled floppy.
  const nameVersion = row("name-version", "Name This Version…").onRun(
    () => void nameDocumentVersion(win),
  );

  const apply = () => {
    const { path, writable, recents: recent, versions, versionsAvailable, exporting } = found;
    const draft = isDraftPath(documentCfg, path);
    recents.enabled(recent.length > 0);
    save.enabled(draft && !!path);
    move.enabled(!draft && !!path && writable);
    duplicate.enabled(!!path);
    if (exporter) {
      exporter.enabled(exporting !== null);
      if (exporting) exporter.label(exporting.label);
      exporter.submenu(exporting?.formats ?? null);
    }
    // Revert: a live predicate (off during a collab session, where a whole-doc
    // restore would clobber peers), and nothing to go back to is nothing.
    revert.enabled(revertAllowed(win) && versions.length > 0);
    // A file that keeps no versions (a real Mac file) cannot keep a named one.
    nameVersion.enabled(!!path && writable && versionsAvailable);
  };

  const members = (): Command[] => {
    const history_ = getWindowHistory(win);
    const policy = getWindowRevert(win);
    return [
      ...(create ? [create] : []),
      open,
      recents,
      save,
      move,
      duplicate,
      ...(exporter ? [exporter] : []),
      // History — the shared History panel, for any history that names its
      // steps (createHistory() does). Revert and Name This Version, for apps
      // that installed a version-history policy or a history.
      ...(history_?.timeline ? [history] : []),
      ...(policy ? [revert] : []),
      ...(history_ || policy ? [nameVersion] : []),
    ];
  };

  let revision = 0;
  return {
    members,
    facts: () => found,
    apply,
    async refresh() {
      const request = ++revision;
      const path = await currentPath(win, vfs);
      const writable = path ? vfs.isWritablePath(path) : false;
      // Only recents that still exist: `open` on a moved or deleted path would
      // write a blank document there.
      const recent = (await presentRecents(documentCfg)).filter((p) => p !== path);
      const inode = windowSystem(win).instanceKey();
      let versions: VersionRow[] = [];
      let versionsAvailable = true;
      // Revert and Name This Version both need the file's versions.
      if (inode && (getWindowRevert(win) || getWindowHistory(win))) {
        const listed = await documentVersions(() => vfs.listVersionsById(String(inode)));
        versionsAvailable = listed !== null;
        versions = listed ?? [];
      }
      if (request !== revision) return;
      // One format is the row itself ("Export to PDF…"); several are its submenu.
      const exportRow = documentCfg.exporter ? buildExportMenuItem(win, documentCfg) : null;
      const formats = exportRow?.items() ?? [];
      found = {
        path,
        writable,
        recents: recent,
        versions,
        versionsAvailable,
        exporting: exportRow
          ? {
              label: exportRow.getText(),
              formats: formats.length ? new Menu().replaceItems(formats) : null,
              run: formats.length ? null : () => void exportRow.click(),
            }
          : null,
      };
      apply();
    },
  };
}

/**
 * Gives a document window its `doc.*` commands (File group) and makes its
 * history the window's fallback target for Undo and Redo; the returned
 * function takes them away. They are the window system's
 * (`windowSystem(win).addCommand`), so no content generation takes them away:
 * a content rebuild keeps them, those added as the document settles included.
 */
export function installDocumentCommands(win: DocWin, documentCfg: DocumentCfg): () => void {
  const retirement = environmentOf(win).retirement;
  const set = createDocumentCommands(win, documentCfg);
  let active = true;
  const registered: Command[] = [];
  const reconcile = () => {
    const wanted = set.members();
    if (
      wanted.length === registered.length &&
      wanted.every((command, index) => command === registered[index])
    )
      return;
    for (const command of registered.splice(0)) {
      if (win.command(command.id) === command) win.removeCommand(command.id);
    }
    for (const command of wanted) {
      windowSystem(win).addCommand(command);
      registered.push(command);
    }
  };
  const update = () => {
    if (!active) return;
    reconcile();
    set.apply();
  };
  const refresh = (): Promise<void> => {
    if (!active) return Promise.resolve();
    update();
    return set.refresh().then(
      () => {
        if (active) reconcile();
      },
      (error: unknown) => {
        console.warn("[document] commands failed:", error);
      },
    );
  };

  // The window's history is the fallback target of Undo and Redo: a focused
  // field with its own history answers them first.
  const changes = signal(0);
  const edits = computed(() => {
    changes.get();
    const history = getWindowHistory(win);
    const operations: EditOperation[] = [];
    if (history?.canUndo()) operations.push("undo");
    if (history?.canRedo()) operations.push("redo");
    return operations;
  });
  win.bindEditOperations(edits);
  win.onEditCommand((operation) => {
    const history = active ? getWindowHistory(win) : null;
    if (!history) return;
    // The history's own answer, read now: it may have changed since the
    // command was last enabled (a history with no `subscribe`).
    if (operation === "undo" && history.canUndo()) history.undo();
    else if (operation === "redo" && history.canRedo()) history.redo();
  });
  let unsubscribe: () => void = () => {};
  const watchHistory = () => {
    unsubscribe();
    unsubscribe =
      getWindowHistory(win)?.subscribe?.(() => {
        changes.set(untrack(() => changes.get()) + 1);
      }) ?? (() => {});
    changes.set(untrack(() => changes.get()) + 1);
    void refresh();
  };

  const id = windowSystem(win).instanceKey();
  const stops = [
    // The palette is about to read the commands: bring the live reads (the
    // revert predicate, the history's counts) and the file's facts up to date.
    windowSystem(win).onPaletteOpening(() => {
      changes.set(untrack(() => changes.get()) + 1);
      return refresh();
    }),
    onWindowHistoryChange(win, watchHistory),
    onWindowRevertChange(win, () => {
      retirement.own(refresh());
    }),
    id
      ? followById(documentVfs(documentCfg), String(id), {
          onPath: refresh,
          onGone: refresh,
        })
      : () => {},
  ];
  win.onActiveChange((on) => {
    if (on) void refresh();
  });
  watchHistory();
  const dispose = () => {
    if (!active) return;
    active = false;
    unsubscribe();
    for (const stop of stops) stop();
    for (const command of registered.splice(0))
      if (win.command(command.id) === command) win.removeCommand(command.id);
  };
  win.own(dispose);
  return dispose;
}

/** Install the complete document-window behavior from the semantic frame
 * handle. Native title-label mechanics remain private to this DOM owner. */
// The DocumentCfg in force for each installed document window. The chrome
// installs once per frame, but the dev loop's hot rebuild swaps the app
// module — and its cfg: `open` and the exporter close over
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
    get app() {
      return current().app;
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
    get save() {
      return current().save;
    },
    get stopSharing() {
      return current().stopSharing;
    },
    get isSharing() {
      return current().isSharing;
    },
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
  };
  windowCfgs.set(win, live);
  noteSaving(win, live);
  installDocumentClose(win, live, options.ownerClose);
  // The title's first press opens the Command Palette (the Window does it,
  // for every app window); a double-click's second press closes it, and the
  // rename starts here.
  installDocumentRename(win, live, () => windowSystem(win).closeCommandPalette());
  installDocumentDirtyTracking(win, live);
  installDocumentProxy(win, live);
  installDocumentSession(win);
  installDocumentCommands(win, live);
}

// The title icon is a proxy for the window's file, as on a Mac: dragging it
// drags the file with Filer's payload (a Filer folder or the desktop moves
// it on the same backend and copies it across, Alt copies), and a
// right-click or ⌘-click opens the path menu. The drag's paths are read
// synchronously, so the path is kept here and followed by inode: after a
// drop moves the file, the window — and the next drag — go with it. A draft
// dropped out of its Drafts folder is a draft no more: the close prompt,
// the dirty flag and recents read the path (installDocumentDirtyTracking
// follows the same move), which is all rename's promotion changes beyond
// the move itself.
export function installDocumentProxy(
  win: DocWin,
  documentCfg: DocumentCfg,
  prepare: typeof prepareFileDragSnapshot = prepareFileDragSnapshot,
): void {
  const id = windowSystem(win).instanceKey();
  if (!id) return;
  const vfs = documentVfs(documentCfg);
  let path: string | null = null;
  let moved = false;
  let active = true;
  // When the content a drag out of the desktop was prepared from was saved.
  // The renderer keeps those bytes until told the file changed; a write no
  // newer than them (the prepare's own flush) changes nothing.
  let exportedAt: number | undefined;
  // Writes heard while that flush runs (their stamp, when they have one):
  // the flush's own is among them, and may be heard before its stamp is read.
  let flushing = false;
  let heardWhileFlushing: number | undefined;
  const newer = (at: number | undefined) =>
    at !== undefined && (exportedAt === undefined || at > exportedAt);
  const release = windowSystem(win).setTitleIconProxy({
    drag: {
      paths: () => (path ? [path] : []),
      // The editor's pending save first, as Duplicate does: the export is
      // the document as it is now.
      prepareExport: async (paths) => {
        flushing = true;
        heardWhileFlushing = undefined;
        try {
          await getWindowRevert(win)?.flush?.();
          exportedAt = savedAt(await vfs.statById(String(id)).catch(() => null));
        } finally {
          flushing = false;
        }
        // Someone else's save landed after this one: these bytes are old too.
        if (newer(heardWhileFlushing)) windowSystem(win).refreshTitleIconExport();
        return prepare(paths);
      },
      onExportError: (error) =>
        notify(`Couldn’t export “${basename(path ?? "")}”: ${errorText(error)}`),
    },
    menu: ({ x, y }) => {
      if (path)
        openMenu({ menu: documentPathMenu(path, vfs.folder("home")), x, y }, desktopEnvironment());
    },
  });
  void currentPath(win, vfs).then((resolved) => {
    // A move heard first is newer than this read.
    if (active && !moved) path = resolved;
  });
  const unfollow = followById(vfs, String(id), {
    onPath: (next) => {
      moved = true;
      path = next ?? null;
    },
    onGone: () => {
      moved = true;
      path = null;
    },
    onChange: (entry) => {
      if (!active) return;
      const at = savedAt(entry);
      if (flushing) {
        if (at !== undefined) heardWhileFlushing = Math.max(heardWhileFlushing ?? at, at);
        return;
      }
      // No stamp to compare: assume it changed.
      if (at === undefined || newer(at)) windowSystem(win).refreshTitleIconExport();
    },
  });
  win.own(() => {
    active = false;
    unfollow();
    release();
  });
}

function savedAt(entry: unknown): number | undefined {
  const at = (entry as { modifiedAt?: unknown } | null)?.modifiedAt;
  return typeof at === "number" ? at : undefined;
}

/**
 * The path menu of a document window's title icon: the file's folders from
 * the nearest out to `home`, the home folder (to the root for a file outside it). Choosing
 * one opens it through its `file:` URL (`dispatchUrl`, which Filer claims):
 * the nearest shows the file selected in it, the others open as folders.
 */
export function documentPathMenu(
  path: string,
  home: string,
  open: (url: string) => unknown = openFileUrl,
): Menu {
  const rows: Menu[] = [];
  let item = path;
  while (item !== "/" && item !== home) {
    const parent = dirname(item);
    // A file's URL shows it selected in its folder; a folder's opens it.
    const url = fileUrlOf(item === path ? path : parent);
    rows.push(
      new Menu(parent === "/" ? "Yore Computer" : basename(parent))
        .icon(parent === "/" ? "computer" : parent === home ? "home" : "folder")
        .onClick(() => open(url)),
    );
    item = parent;
  }
  return new Menu().replaceItems(rows);
}

/** The `file:` URL of a VFS path (`/a b.txt` → `file:///a%20b.txt`). */
function fileUrlOf(path: string): string {
  return "file://" + path.split("/").map(encodeURIComponent).join("/");
}

function openFileUrl(url: string): void {
  void (async () => {
    const { dispatchUrl } = await import("./urls.ts");
    if (!(await dispatchUrl(url))) console.warn("[document] nothing opens", url);
  })().catch((error: unknown) => {
    console.warn("[document] opening the path menu's folder failed:", error);
  });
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
  const end = (session: FileSession | null) =>
    session?.end().catch((e: unknown) => {
      console.warn("[document] session did not end:", e);
    });
  const opening = beginSessionById(String(id), { window: win }).then(
    (session) => {
      if (gone) void end(session);
      return gone ? null : session;
    },
    (e: unknown) => {
      // A filesystem that keeps no sessions (real Mac files) says ENOTSUP;
      // the document opens all the same.
      if (!(e instanceof Error && "code" in e && e.code === "ENOTSUP"))
        console.warn("[document] session did not open:", e);
      return null;
    },
  );
  documentSessions.set(win, opening);
  win.own(() => {
    gone = true;
    void opening.then(end);
  });
}

/** Record people taking part in a document window's session — a YoreLink
 *  collaborator joining. Nothing happens for a window with no session. */
export function noteDocumentParticipants(win: DocWin, people: SessionParticipant[]): void {
  const remote = documentsWorkerTransport();
  if (remote) {
    remote.noteDocumentParticipants(win, people);
    return;
  }
  void documentSessions.get(win)?.then((session) => session?.addParticipants(people));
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

/** Show the History panel for a document window — what the History
 *  command (`doc.history`) runs. Loads
 *  sdk/system/documents/internal/document-history.ts on first use. */
export function showDocumentHistory(win: DocWin): void {
  void import("./documents/internal/document-history.ts").then((m) => m.openDocumentHistory(win));
}

/** The history step a restore records: "Restore 10:42:03 AM", or
 *  "Restore “Sent to Ada”" for a named version. */
export function restoreStepLabel(ts: number, name?: string | null) {
  return {
    label: name ? `Restore “${name}”` : `Restore ${timeText(ts, { seconds: true })}`,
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
  const remote = documentsWorkerTransport();
  if (remote) return remote.nameDocumentVersion(win, vid, current);
  const inode = windowSystem(win).instanceKey();
  if (!inode) return;
  const name = await promptDialog("Name:", {
    parent: win,
    title: "Name Version",
    defaultValue: current ?? "",
    okLabel: "Name",
    trim: true,
  });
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
    reportFailure(win, "Name Version", "The version could not be named.", e);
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
  const remote = documentsWorkerTransport();
  if (remote) return remote.restoreDocumentVersion(win, vid, ts, name);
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
    const vfs = documentVfs(documentCfg);
    if (!(await restoreOrAsk((options) => vfs.restoreVersionById(inode, vid, options), win)))
      return;
    getWindowHistory(win)?.record?.(restoreStepLabel(ts, name));
    // Reverted content is user-chosen content — an untouched draft that
    // gets reverted has earned the close-prompt. (Before it is shown: then the
    // window holds what its file does.)
    markDocumentEdited(win);
    await getWindowRevert(win)?.apply?.();
  } catch (e) {
    reportFailure(win, "Revert", "The document could not be reverted.", e);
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
  const transport = documentsWorkerTransport();
  if (transport) return transport.chooseDocument(documentCfg, options);
  let choice: Awaited<ReturnType<typeof chooseDocumentFrom>>;
  try {
    const panels = filePanelHost();
    if (!panels) throw new Error("File panels are not bound");
    const [{ showDocumentDialog }, recents] = await Promise.all([
      import("./documents/internal/document-dialog.ts"),
      presentRecents(documentCfg),
    ]);
    choice = await chooseDocumentFrom(
      {
        panels,
        showDialog: showDocumentDialog,
        documentsFolder: documentVfs(documentCfg).folder("documents"),
      },
      documentCfg,
      {
        parent: options.parent ?? null,
        ...(options.signal ? { signal: options.signal } : {}),
        tab: options.tab ?? "open",
        recents,
      },
    );
  } catch (error) {
    // Its callers start it from a click and do not wait on it: a failure to
    // show a dialog is said, and the app keeps running.
    if (!options.signal?.aborted) await reportChooserFailure(documentCfg, options, error);
    return false;
  }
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
  const transport = documentsWorkerTransport();
  if (transport) return transport.launchDocumentDialog(app, documentCfg, options);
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
      setTimeout(() => {
        maybeQuit(app);
      }, 0);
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

/** Says why the document dialog could not be shown: an alert on the window
 *  that asked (or a free-standing one), and the console. */
async function reportChooserFailure(
  documentCfg: DocumentCfg,
  options: DocumentDialogOptions,
  error: unknown,
): Promise<void> {
  console.error(`[document] ${documentCfg.appLabel}'s Open dialog failed:`, error);
  const reason = error instanceof Error ? error.message : String(error);
  try {
    await alertDialog(`${documentCfg.appLabel} can’t show the Open dialog.\n\n${reason}`, {
      title: "Open",
      parent: options.parent ?? null,
    });
  } catch (alertError) {
    console.error("[document] the alert about it failed too:", alertError);
  }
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
    await alertDialog(`${documentCfg.appLabel} can’t open that document.\n\n${errorText(error)}`, {
      title: "Open",
      parent: win,
    });
  }
}

/** Whether the draft is a document now. */
async function doSave(win: DocWin, documentCfg: DocumentCfg): Promise<boolean> {
  const id = policyDocumentId(windowSystem(win));
  const path = await currentPath(win, documentVfs(documentCfg));
  if (!id || !path || !isDraftPath(documentCfg, path)) return false;
  // One made from a file (Page, of a text file) has that file's name.
  const name = path.slice(path.lastIndexOf("/") + 1);
  const next = await promptDialog("Name:", {
    parent: win,
    title: "Save",
    okLabel: "Save",
    defaultValue: /^Draft( \d+)?$/.test(name) ? "" : name,
  });
  if (next == null) return false;
  const trimmed = next.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/")) {
    await alertDialog("A name can’t contain “/”.", { parent: win, title: "Save" });
    return false;
  }
  await promoteDraftToDocuments(documentCfg, id, trimmed);
  return true;
}

// Move a draft into /Home/Documents/<AppLabel>/<unique name>. Returns
// the resolved target path. Used by both the "Save…" menu action and
// the inline-rename commit when the file was still a draft.
async function promoteDraftToDocuments(documentCfg: DocumentCfg, id: string, basename: string) {
  const docDir = await ensureDocumentsDir(documentCfg);
  const vfs = documentVfs(documentCfg);
  return moveToFreeName(vfs, id, docDir, basename);
}

async function doMove(win: DocWin, documentCfg: DocumentCfg) {
  const vfs = documentVfs(documentCfg);
  const id = policyDocumentId(windowSystem(win));
  const path = await currentPath(win, vfs);
  if (!id || !path) return;
  const picked = await pickPath({
    title: `Move ${basename(path)}`,
    mode: "directory",
    startPath: dirname(path),
    okLabel: "Move",
  });
  if (!picked) return;
  if (picked === dirname(path)) return;
  await moveDocumentFile(vfs, id, { folder: picked }, confirmReplace(win));
}

async function doDuplicate(win: DocWin, documentCfg: DocumentCfg) {
  // Copy the live editor contents, not the previous debounced save.
  await getWindowRevert(win)?.flush?.();
  const vfs = documentVfs(documentCfg);
  // Duplicate always lands in the drafts folder with a Draft-N name.
  await ensurePolicyDraftsDir({ ...documentCfg, vfs: documentVfs(documentCfg) });
  const dir = draftsDir(documentCfg, vfs);
  const name = await nextPolicyDraftName(documentCfg, vfs);
  const target = `${dir}/${name}`;
  // (Found last: the document may have moved meanwhile.)
  const id = policyDocumentId(windowSystem(win));
  const path = await currentPath(win, vfs);
  if (!id || !path) return;
  await vfs.copy(path, target, { id });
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
    if (!s) throw new Error("Duplicated document is missing");
    const newWin = getInstanceWindow(appId, s.id);
    if (!newWin) return;
    const isAsItsFile = areChangesSaved(newWin) !== false;
    markDocumentEdited(newWin);
    if (isAsItsFile) noteChangesSaved(newWin, noteChange(newWin));
  } catch (e) {
    console.warn("[document] mark duplicate edited failed:", e);
  }
}

// True when `path` lives inside the drafts dir for `documentCfg.app`.
// A file Moved out of the drafts folder (e.g. into Documents) is no
// longer a draft — close goes through the default hide flow.
export function isDraftPath(documentCfg: DocumentCfg, path: string | null): boolean {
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

// What Enter presses in both questions keeps the work.

/** Asks what becomes of an edited draft as its window closes, and does it;
 *  true: it is deleted, "kept": it was saved, false: the window stays. */
async function mayCloseDraft(win: DocWin, documentCfg: DocumentCfg): Promise<boolean | "kept"> {
  const answer = await messageDialog("Save this draft?", {
    parent: win,
    title: "Save Draft",
    buttons: ["Save…", "Delete", "Cancel"],
  });
  if (answer !== "Save…") return answer === "Delete";
  try {
    return (await doSave(win, documentCfg)) && "kept";
  } catch (error) {
    reportFailure(win, "Save", DRAFT_NOT_SAVED, error);
    return false;
  }
}

/** Asks whether a window closes whose last save failed; false: it stays. */
async function mayCloseUnsaved(win: DocWin, documentCfg: DocumentCfg): Promise<boolean> {
  const recovery = documentCfg.exporter?.recovery;
  const format = recovery && exportFormatLabel(recovery.format);
  const action = recoveryAction(recovery, format);
  const discard = "Close Without Saving";
  if (!recovery || !format || !action)
    return confirmDialog(
      `Close without saving? Your latest changes to “${win.label()}” will be lost.`,
      { parent: win, title: "Unsaved Changes", okLabel: discard, defaultButton: "cancel" },
    );
  const question = `Save your latest changes to “${win.label()}”?`;
  const makes = `This makes a ${format}, not a ${documentCfg.appLabel} document.`;
  const answer = await messageDialog(recovery.full ? question : `${question}\n\n${makes}`, {
    parent: win,
    title: "Unsaved Changes",
    buttons: [action, discard, "Cancel"],
  });
  return answer === action ? runExport(win, documentCfg, recovery.format) : answer === discard;
}

// Wire the draft-close prompt + delete action onto a yore-window. When the
// user clicks X on a window whose current path is still inside the drafts
// folder, ask first — Cancel aborts the close, Save… makes it a document,
// Delete deletes the file; both go on with the normal hide. Every accepted
// close awaits the end of the document's sharing and its last save, and stays
// when that save fails, then the app's optional beforeClose hook, before editor
// resources are released; windows moved out of Drafts skip only the delete
// prompt/action.
export function installDocumentClose(
  win: SemanticWindow,
  documentCfg: DocumentCfg,
  ownerClose?: () => void | Promise<void>,
) {
  const vfs = documentVfs(documentCfg);
  setWindowClosePrompt(win, async () => {
    // (Null: a draft that is not found in time stays one.)
    const path = await pathForClose(win, () => currentPath(win, vfs));
    try {
      return await authorizeDocumentClose({
        draft: isDraftPath(documentCfg, path) && !isSessionEnding(),
        edited: isWindowDocumentEdited(win),
        // (Not while whose version stays is open: the last save asks that.)
        unsaved: hasFailedSave(win) && !awaitsAnswer(win),
        confirmDiscard: () => mayCloseUnsaved(win, documentCfg),
        asksAfter: isUnaskedSave,
        confirmDelete: () => mayCloseDraft(win, documentCfg),
        save: async () => {
          try {
            await lastSave(win, documentCfg);
          } catch (error) {
            // Also when the app said nothing: the user has to know, and the
            // next close has to ask, or the window could never be closed.
            if (!isUnaskedSave(error)) documentSaveFailed(win, error);
            throw error;
          }
        },
        beforeClose: (closing) => documentCfg.beforeClose?.(win, closing),
      });
    } catch (error) {
      // The window stays, as after Cancel.
      console.error("[documents] a window stays open: its last save failed:", error);
      if (takeSharingEnd(win)) tellSharingEnded(win);
      return false;
    }
  });
  setWindowCloseAction(win, async () => {
    if (ownerClose) {
      await ownerClose();
      return;
    }
    await removeClosedDraft(win, documentCfg);
    // Keep physical teardown with the close operation that owns authorization.
    // Starting a separate animated destroy here lets native close resolve while
    // the document editor is still mounted.
    return "continue-default" as const;
  });
}

/** Removes the draft of a window that closes, for as long as that may take. */
async function removeClosedDraft(win: DocWin, documentCfg: DocumentCfg): Promise<void> {
  if (closesUnfound(win)) return;
  const vfs = documentVfs(documentCfg);
  try {
    if ((await pathInTime(win, () => currentPath(win, vfs))) === null) return;
    await withinTime(() => removeDocumentDraft(win, { ...documentCfg, vfs }), {
      ms: LIMITS.save,
      late: () => new YoreError("The draft was not removed in time", "ETIMEDOUT"),
      discard: () => {},
    });
  } catch (error) {
    // It loses nothing: the draft is still there, and opens with the app.
    console.error("[documents] a closed draft could not be removed:", error);
  }
}

async function discardAndDestroy(win: DocWin, documentCfg: DocumentCfg): Promise<void> {
  await removeClosedDraft(win, documentCfg);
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
    // A window leaving its desktop is done with its file: its draft may be
    // on its way to the Trash, which is no recent document.
    if (!windowSystem(win).onDesktop()) return;
    const dirty =
      (isDraftPath(documentCfg, path) && isWindowDocumentEdited(win)) || hasFailedSave(win);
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
  const observe = () => {
    apply().catch((error: unknown) => {
      console.warn("[document] dirty state failed:", error);
    });
  };
  observe();
  const unfollow = followById(vfs, String(id), {
    onPath: observe,
    onGone: () => {
      if (active) {
        revision++;
        setWindowDirty(win, hasFailedSave(win));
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

// ── Saves that fail ──────────────────────────────────────────────────
// A document window whose save failed holds edits its file does not: the
// file was removed or replaced outside Yore (the document's id names
// nothing now, so a save by it is refused rather than written over the
// other file), or it cannot be written. The window keeps the edits — its
// editor is untouched — says so once, offers to write them to a new file
// through Export, and asks before it closes, until a save succeeds again.
// A save that waits for the user to say whose version stays has no notice:
// the question was the notice, and the window shows that it is not saved.
const saveNotices = new WeakMap<DocWin, Notification>();

function tellSharingEnded(win: DocWin): void {
  const shown = notify(sharingEndedText(win.label()), {
    title: windowCfgs.get(win)?.appLabel ?? "Document",
  });
  win.own(() => {
    shown.dismiss();
  });
}

/** Reports that the window's latest edits could not be saved. Shown once
 *  until `documentSaved`; later failures are quiet, but for one with which the
 *  window's sharing has ended. */
export function documentSaveFailed(win: DocWin, error: unknown): void {
  if (win.isClosed()) return;
  const isNew = noteFailedSave(win, error);
  const hasLeft = takeSharingEnd(win);
  if (!isNew && !hasLeft) return;
  const remote = documentsWorkerTransport();
  if (remote) {
    remote.documentSaveFailed(win, error);
    return;
  }
  setWindowDirty(win, true);
  if (awaitsAnswer(win)) {
    if (hasLeft) tellSharingEnded(win);
    return;
  }
  saveNotices.get(win)?.dismiss();
  const cfg = windowCfgs.get(win);
  const recovery = cfg?.exporter?.recovery;
  const notice = saveFailureNotice(
    win.label(),
    cfg?.appLabel ?? "Document",
    error,
    recovery,
    recovery ? exportFormatLabel(recovery.format) : undefined,
    hasEndedSharing(win),
  );
  const shown = notify(
    notice.text,
    { title: notice.title, timeout: 0, ...(notice.action ? { actions: [notice.action] } : {}) },
    () => {
      if (cfg && recovery) void runExport(win, cfg, recovery.format);
    },
  );
  if (hasFailedSave(win)) saveNotices.set(win, shown);
  // It is about this window, and its button acts on it: they go together.
  win.own(() => {
    shown.dismiss();
  });
}

/** The window's save succeeded: a failure reported earlier is over. `changes`:
 *  the number that `noteChange` gave as the save began. */
export function documentSaved(win: DocWin, changes?: number): void {
  if (changes !== undefined) noteChangesSaved(win, changes);
  if (!noteSave(win)) return;
  saveNotices.get(win)?.dismiss();
  saveNotices.delete(win);
  const remote = documentsWorkerTransport();
  if (remote) {
    remote.documentSaved(win);
    return;
  }
  const applied = applyWindowDocumentDirty(win);
  // A window without the document chrome (a sticky) has only what its failed
  // save said.
  if (!applied) setWindowDirty(win, false);
  else
    void applied.catch((error: unknown) => {
      console.warn("[document] dirty state failed:", error);
    });
}

const RECENTS_LIMIT = 10;
function recentsKey(documentCfg: DocumentCfg) {
  return `yore.document.recents:${documentCfg.appLabel}`;
}
/** The app's recently opened documents that still exist, newest first —
 *  what a Recents list (`doc.recents`, Wrench's New Project dialog)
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
  if (!folderPolicyForPath(path).recents) return;
  const list = loadRecents(documentCfg);
  const filtered = list.filter((p) => p !== path);
  filtered.unshift(path);
  if (filtered.length > RECENTS_LIMIT) filtered.length = RECENTS_LIMIT;
  saveRecents(documentCfg, filtered);
}

// Apps call this on the first user-driven content change. Flips a
// monotonic "edited this session" flag on the window and recomputes
// data-dirty. Later calls only note that there is a change to save, so wiring
// it into a hot input handler is fine, and right: call it on every one.
export function markDocumentEdited(win: DocWin) {
  markPolicyDocumentEdited(win);
}

/** Says whether the user is typing in a box of the document whose text is in no
 *  save until the box is left. The document is told as unsaved meanwhile, when
 *  its app stops; it is no edit yet. */
export function setDocumentTyping(win: DocWin, isTyping: boolean): void {
  noteTyping(win, isTyping);
}

/** Whether the window's document was edited this session (markDocumentEdited). */
export function isDocumentEdited(win: DocWin): boolean {
  return isWindowDocumentEdited(win);
}

async function ensureDocumentsDir(documentCfg: DocumentCfg) {
  const vfs = documentVfs(documentCfg);
  const { appLabel, folderIcon } = documentCfg;
  const home = vfs.folder("home");
  const target = `${vfs.folder("documents")}/${appLabel}`;
  // Every folder below home down to Documents/<appLabel>, which wears the
  // app's icon.
  let cur = "";
  for (const segment of target.split("/").filter(Boolean)) {
    cur += "/" + segment;
    if (!cur.startsWith(`${home}/`)) continue;
    const opts = folderIcon && cur === target ? { icon: appFolderIcon(folderIcon) } : undefined;
    try {
      await vfs.mkdir(cur, opts);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
  return target;
}

// Double-clicking the title flips its label to an editable field (the
// first press of the double-click opened the Command Palette; `onStart`
// closes it).
// Enter / blur commits; Escape cancels. On commit, a draft is promoted
// out of the app's Drafts folder into Documents/<App>/<new> —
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
  const retirement = environmentOf(win).retirement;
  const originalText = win.getTitle();
  // Strip the leading dirty marker ("• ") so the user edits the bare
  // filename. The app's own updateTitle re-adds the marker if needed
  // after the rename completes.
  const editingFrom = originalText.replace(/^•\s*/, "");
  windowSystem(win).beginTitleEdit({
    initial: editingFrom,
    onCancel: () => {},
    onCommit: (next) => {
      const completion = (async () => {
        if (!next || next === editingFrom || next.includes("/")) {
          win.title(originalText);
          return;
        }
        const id = policyDocumentId(windowSystem(win));
        const path = await currentPath(win, vfs);
        if (!id || !path) {
          win.title(originalText);
          return;
        }
        try {
          if (isDraftPath(documentCfg, path)) await promoteDraftToDocuments(documentCfg, id, next);
          else if (!(await moveDocumentFile(vfs, id, { name: next }, confirmReplace(win))))
            win.title(originalText);
          // followById in the app fires updateTitle, which rewrites the
          // label. No manual textContent set needed here.
        } catch (e) {
          win.title(originalText);
          reportFailure(win, "Rename", `The document could not be named “${next}”.`, e);
        }
      })();
      retirement.own(completion);
    },
  });
}
