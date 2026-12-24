// Renderer-neutral document identity, draft, dirty-state, and close policy.
// The document commands, file pickers, dialogs, recents, rename controls,
// and export presentation remain in sdk/system/documents.ts.

import type { Dispose } from "../../gui/widget-kernel.ts";
import type { Window } from "../../gui/toolkit.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import {
  authorizeDocumentClose,
  type DocumentClosing,
} from "./internal/document-close-lifecycle.ts";
import { lastSave, saveForQuit as saveAllForQuit } from "./internal/last-save.ts";
import { tellNotSaved } from "./internal/not-saved.ts";
import { documentsWorkerTransport } from "./internal/transport.ts";
import { noteChange } from "./internal/unsaved-changes.ts";
import { followById } from "../files/follow.ts";
import type { AppVfs } from "../files/internal/vfs-instance.ts";
import { appFolderIcon } from "../files/internal/vfs-instance.ts";
import { boundFileSystem } from "../files/internal/files-binding.ts";
import {
  applyWindowDocumentDirty,
  isWindowDocumentEdited,
  setWindowCloseAction,
  setWindowClosePrompt,
  setWindowDocumentDirtyApplier,
  setWindowDocumentEdited,
} from "../windows/internal/window-policy-state.ts";
import { isSessionEnding } from "../windows/internal/session-end.ts";

export type DocWin = Window;

/** The last saves of an app that quits (`internal/last-save.ts`). The user is
 *  told of each document that was not saved: its window goes all the same. */
export function saveForQuit(windows: readonly DocWin[], cfg: DocumentCfg): Promise<void> {
  return saveAllForQuit(windows, cfg, (win, name, outcome) => {
    try {
      const remote = documentsWorkerTransport();
      if (remote) remote.lastSaveOver(win, name, outcome);
      else if (outcome !== "saved") tellNotSaved(name, outcome);
    } catch (error) {
      // The desktop itself ends.
      console.warn(`[documents] nobody is told that “${name}” was not saved:`, error);
    }
  });
}

export interface ExporterCfg {
  formats: string[] | ((win: DocWin) => string[]);
  build: (win: DocWin, formatId: string) => Promise<unknown>;
  /** The export offered when the document's save fails
   *  (`documentSaveFailed`): `full` when it keeps everything the document
   *  holds, else `loses` says what the copy lacks. */
  recovery?:
    | { readonly format: string; readonly full: true }
    | {
        readonly format: string;
        readonly full: false;
        readonly loses: string;
      };
}

export interface DocumentCfg {
  /** Public document helpers default to the selected desktop filesystem.
   * Direct model callers supply their composition-owned VFS explicitly. */
  vfs?: AppVfs;
  type?: string;
  /** The app's id (its manifest's `id`): its drafts are kept in
   *  `<appDataFolder(app)>/Drafts`. */
  app: string;
  /** A folder of its own inside the app's Drafts (a Wren document kind's
   *  label), so that two kinds of documents one app shows keep their drafts
   *  apart. Absent: the app's Drafts folder itself. */
  draftsFolder?: string;
  /** The app's name as a person reads it: dialog titles, its Documents
   *  subfolder. */
  appLabel: string;
  fileIcon?: string;
  folderIcon?: string;
  draftBody?: unknown;
  open: (path: string) => unknown;
  /** Readers can open existing files without offering a blank document. */
  canCreate?: boolean;
  /** What the Open dialog lets the user pick: comma-separated extensions or
   *  MIME types, as in an HTML file input (any file when absent). */
  fileAccept?: string;
  /** Where the Open dialog's Existing tab starts when there are no recents
   *  (the Documents folder when absent). */
  startFolder?: string;
  /** What a new document can start from. The Open dialog's New tab shows
   *  them, and the titlebar menu's New… opens it there. Without templates a
   *  creatable app's New tab has one blank document and New makes one. */
  templates?: readonly DocumentTemplate[];
  /** Collections of existing documents the Open dialog shows as tabs of
   *  their own between New and Existing (Wrench's installed apps). */
  sources?: readonly DocumentSource[];
  /** The Open dialog's Help button: it closes the dialog, then this runs. */
  help?: () => void;
  /** Writes what the window holds to its file, an edit still open in it
   *  included, and resolves once it is there. A closing window runs it last:
   *  it closes only when that succeeded or the user gave the edits up. Every
   *  app that writes its documents has one. */
  save?: (win: DocWin) => Promise<unknown> | undefined;
  /** Ends the window's YoreLink session, if it is in one, and resolves once
   *  what the others changed until then is in the window. A closing window runs
   *  it right before its last `save`. Nothing, or a promise of `false`, says
   *  that there was no session to end. Every app that shares its documents has
   *  one. */
  stopSharing?: (win: DocWin) => Promise<unknown> | undefined;
  /** Whether the window is in a YoreLink session, as the one whose file it is. */
  isSharing?: (win: DocWin) => boolean;
  /** The close is accepted and the document saved: the app ends what the
   *  window did besides. */
  beforeClose?: (win: DocWin, closing: DocumentClosing) => void | Promise<void>;
  exporter?: ExporterCfg;
}

/** One thing a new document can start from. */
export interface DocumentTemplate {
  readonly id: string;
  readonly title: string;
  /** One line, shown under the grid while the tile is selected. */
  readonly description?: string;
  /** An icon name (no `px-` prefix). */
  readonly icon: string;
  /** The record the draft is written with (the cfg's `draftBody` when
   *  absent). */
  readonly draftBody?: () => unknown;
}

/** A document a source lists. */
export interface DocumentSourceItem {
  readonly path: string;
  readonly title: string;
  readonly description?: string;
  /** An icon name (no `px-` prefix). */
  readonly icon?: string;
  /** A heading the item is listed under. */
  readonly group?: string;
}

/** A collection of existing documents, listed when the Open dialog opens. */
export interface DocumentSource {
  readonly id: string;
  readonly label: string;
  list(): Promise<readonly DocumentSourceItem[]>;
}

interface VfsListEntry {
  id?: string;
  type: string;
  name: string;
}

export type DocumentDraftConfirmation = "confirmed" | "canceled" | "unavailable";

export interface SemanticDocumentPolicyServices {
  /** Native destructive confirmation is an explicit semantic capability.
   * `unavailable` fails closed and never means confirmation. */
  confirmDeleteDraft(input: {
    readonly appLabel: string;
    readonly path: string;
    readonly edited: boolean;
  }): Promise<DocumentDraftConfirmation>;
  setDirty?(win: Window, dirty: boolean): void;
  notePath?(path: string | null): void;
  reportError(error: unknown): void;
}

const pendingRestoredEdited = new WeakMap<AppVfs, Map<string, Set<string>>>();

function restoredEditedIds(documentCfg: DocumentCfg, create: true): Set<string>;
function restoredEditedIds(documentCfg: DocumentCfg, create: false): Set<string> | null;
function restoredEditedIds(documentCfg: DocumentCfg, create: boolean): Set<string> | null {
  const vfs = requiredVfs(documentCfg);
  let byApp = pendingRestoredEdited.get(vfs);
  if (!byApp) {
    if (!create) return null;
    byApp = new Map();
    pendingRestoredEdited.set(vfs, byApp);
  }
  const key = draftsDir(documentCfg, vfs);
  let ids = byApp.get(key);
  if (!ids && create) {
    ids = new Set();
    byApp.set(key, ids);
  }
  return ids ?? null;
}

export function consumeRestoredDocumentEdited(documentCfg: DocumentCfg, id: string): boolean {
  const ids = restoredEditedIds(documentCfg, false);
  if (!ids?.delete(id)) return false;
  discardEmptyRestoredEditedScope(documentCfg, ids);
  return true;
}

export function markRestoredDocumentEdited(documentCfg: DocumentCfg, id: string): void {
  restoredEditedIds(documentCfg, true).add(id);
}

export function unmarkRestoredDocumentEdited(documentCfg: DocumentCfg, id: string): void {
  const ids = restoredEditedIds(documentCfg, false);
  if (!ids?.delete(id)) return;
  discardEmptyRestoredEditedScope(documentCfg, ids);
}

function discardEmptyRestoredEditedScope(documentCfg: DocumentCfg, ids: Set<string>): void {
  if (ids.size !== 0) return;
  const vfs = requiredVfs(documentCfg);
  const byApp = pendingRestoredEdited.get(vfs);
  byApp?.delete(draftsDir(documentCfg, vfs));
  if (byApp?.size === 0) pendingRestoredEdited.delete(vfs);
}

function requiredVfs(documentCfg: DocumentCfg): AppVfs {
  if (!documentCfg.vfs) throw new Error("Document policy requires an instance-owned VFS");
  return documentCfg.vfs;
}

/** The folder a document's drafts are kept in on `vfs` (the filesystem the
 *  document lives on): `<appDataFolder(app)>/Drafts`, and inside it the
 *  config's own `draftsFolder` when it has one. */
export function draftsDir(
  documentCfg: Pick<DocumentCfg, "app" | "draftsFolder">,
  vfs: Pick<AppVfs, "appDataFolder">,
): string {
  const drafts = `${vfs.appDataFolder(documentCfg.app)}/Drafts`;
  return documentCfg.draftsFolder ? `${drafts}/${documentCfg.draftsFolder}` : drafts;
}

export async function ensureDraftsDir(documentCfg: DocumentCfg): Promise<string> {
  const vfs = requiredVfs(documentCfg);
  const { app, folderIcon } = documentCfg;
  const appFolder = vfs.appDataFolder(app);
  const home = vfs.folder("home");
  // Every folder below home down to the app's own, then its Drafts: the
  // app's folder wears the app's icon.
  const segments = appFolder.split("/").filter(Boolean);
  let current = "";
  for (const segment of segments) {
    current += `/${segment}`;
    if (!current.startsWith(`${home}/`)) continue;
    const options =
      folderIcon && current === appFolder ? { icon: appFolderIcon(folderIcon) } : undefined;
    await mkdirIfMissing(vfs, current, options);
  }
  // The app's Drafts, then the config's own folder inside it.
  const appDrafts = draftsDir({ app }, vfs);
  await mkdirIfMissing(vfs, appDrafts);
  const directory = draftsDir(documentCfg, vfs);
  if (directory !== appDrafts) await mkdirIfMissing(vfs, directory);
  return directory;
}

async function mkdirIfMissing(
  vfs: AppVfs,
  path: string,
  options?: { icon: ReturnType<typeof appFolderIcon> },
): Promise<void> {
  try {
    await vfs.mkdir(path, options);
  } catch (error) {
    const code = (error as { code?: string } | undefined)?.code;
    if (code !== "EEXIST" && code !== "EISDIR") throw error;
  }
}

/** What a draft is written under until it has its name. */
const UNNAMED = ".draft-";

/** `name` as a file may be called: not hidden, one name and no path, and short
 *  enough for any disk with a number after it. */
function draftName(name: string): string {
  let cut = "";
  let bytes = 0;
  // oxlint-disable-next-line no-control-regex
  for (const char of name.replace(/[/\0]/g, "-").replace(/^[\s.]+/, "")) {
    bytes += new TextEncoder().encode(char).length;
    if (bytes > 120) break;
    cut += char;
  }
  return cut.trimEnd() || "Draft";
}

/** `name`, then `name 2`, `name 3`, …, but for those the folder is seen to
 *  have. That a name is free is only known once something has it. */
async function* draftNames(
  documentCfg: Pick<DocumentCfg, "app" | "draftsFolder">,
  vfs: AppVfs,
  name: string,
): AsyncGenerator<string, never> {
  let entries: VfsListEntry[] = [];
  try {
    entries = (await vfs.list(draftsDir(documentCfg, vfs))) as VfsListEntry[];
  } catch {
    entries = [];
  }
  const used = new Set(entries.map((entry) => entry.name));
  for (let number = 1; ; number++) {
    const candidate = number === 1 ? name : `${name} ${String(number)}`;
    if (!used.has(candidate)) yield candidate;
  }
}

export async function nextDraftName(
  documentCfg: Pick<DocumentCfg, "app" | "draftsFolder">,
  vfs: AppVfs,
): Promise<string> {
  return (await draftNames(documentCfg, vfs, "Draft").next()).value;
}

/** A new draft called `named` ("Draft"), or that with a number. It never
 *  replaces a file: a write would, so it is written under a name of its own
 *  and moved, which refuses a name that is taken (as the disk compares them). */
export async function createDraft(documentCfg: DocumentCfg, named = "Draft"): Promise<string> {
  const vfs = requiredVfs(documentCfg);
  const directory = await ensureDraftsDir(documentCfg);
  const body =
    typeof documentCfg.draftBody === "function"
      ? (documentCfg.draftBody as () => unknown)()
      : documentCfg.draftBody;
  const unnamed = `${directory}/${UNNAMED}${crypto.randomUUID()}`;
  await vfs.write(unnamed, body as object);
  try {
    for await (const name of draftNames(documentCfg, vfs, draftName(named))) {
      const path = `${directory}/${name}`;
      try {
        await vfs.move(unnamed, path);
        return path;
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "EEXIST") throw error;
      }
    }
    throw new Error("No name is left for a draft");
  } catch (error) {
    await vfs.remove(unnamed).catch(() => {});
    throw error;
  }
}

/** The file a document window shows, by its id. */
export function documentId(win: {
  instanceKey(): string | number | null | undefined;
}): string | null {
  const id = win.instanceKey();
  return id ? String(id) : null;
}

/** Where that file is now. */
export async function currentPath(
  win: { instanceKey(): string | number | null | undefined },
  vfs: Pick<AppVfs, "pathFor">,
): Promise<string | null> {
  const id = documentId(win);
  if (!id) return null;
  try {
    return await vfs.pathFor(id);
  } catch {
    return null;
  }
}

/** Whether `path` is one of the app's drafts. `documentCfg.vfs` answers
 *  where its drafts are kept; without one, the desktop's filesystem does. */
export function isDraftPath(
  documentCfg: Pick<DocumentCfg, "app" | "draftsFolder" | "vfs">,
  path: string | null,
): boolean {
  if (!path || !documentCfg.app) return false;
  const vfs = documentCfg.vfs ?? boundFileSystem();
  return path.startsWith(`${draftsDir(documentCfg, vfs)}/`);
}

function defaultDraftBody(documentCfg: DocumentCfg): unknown {
  const body =
    typeof documentCfg.draftBody === "function"
      ? (documentCfg.draftBody as () => unknown)()
      : documentCfg.draftBody;
  return (body as { body?: unknown } | null | undefined)?.body;
}

export async function restoreDrafts(documentCfg: DocumentCfg): Promise<number> {
  const vfs = requiredVfs(documentCfg);
  const directory = draftsDir(documentCfg, vfs);
  let entries: VfsListEntry[];
  try {
    entries = (await vfs.list(directory)) as VfsListEntry[];
  } catch {
    return 0;
  }
  const initialBody = defaultDraftBody(documentCfg);
  let opened = 0;
  for (const entry of entries) {
    // (One without its name yet is being made, or never was.)
    if (entry.type === "folder" || entry.name.startsWith(UNNAMED)) continue;
    const path = `${directory}/${entry.name}`;
    let restoredId: string | null = null;
    const remote = documentsWorkerTransport();
    try {
      const record = (await vfs.read(path)) as { id?: string; body?: unknown };
      if (record.id && record.body !== initialBody) {
        restoredId = record.id;
        restoredEditedIds(documentCfg, true).add(record.id);
        if (remote) {
          await remote.markRestoredEdited(
            {
              app: documentCfg.app,
              ...(documentCfg.draftsFolder ? { draftsFolder: documentCfg.draftsFolder } : {}),
            },
            record.id,
            true,
          );
        }
      }
    } catch (error) {
      // Preserve the browser policy: an unreadable row remains present and is
      // opened, while the read failure is diagnostic rather than fabricated
      // content or identity.
      console.warn("[document] restoreDrafts read failed:", error);
    }
    const forget = () => {
      if (!restoredId) return;
      const ids = restoredEditedIds(documentCfg, false);
      ids?.delete(restoredId);
      if (ids) discardEmptyRestoredEditedScope(documentCfg, ids);
      if (remote) {
        void remote
          .markRestoredEdited(
            {
              app: documentCfg.app,
              ...(documentCfg.draftsFolder ? { draftsFolder: documentCfg.draftsFolder } : {}),
            },
            restoredId,
            false,
          )
          .catch(() => undefined);
      }
    };
    let result: unknown;
    try {
      result = await documentCfg.open(path);
    } catch (error) {
      forget();
      throw error;
    }
    // An open that resolves to exactly `false` opened no window (the app
    // could not load the draft): it is not counted, so the caller still
    // creates a fresh one.
    if (result === false) forget();
    else opened++;
  }
  return opened;
}

export function markDocumentEdited(win: DocWin): void {
  noteChange(win);
  if (isWindowDocumentEdited(win)) return;
  setWindowDocumentEdited(win, true);
  documentsWorkerTransport()?.markDocumentEdited(win);
  void applyWindowDocumentDirty(win);
}

/** Apply the shared accepted-close draft disposition. Confirmation and the
 * concrete window teardown remain composition-owned. */
export async function removeDocumentDraft(
  win: Window,
  documentCfg: DocumentCfg,
  current: () => boolean = () => true,
): Promise<boolean> {
  if (!current()) return false;
  const vfs = requiredVfs(documentCfg);
  const id = documentId(windowSystem(win));
  const path = await currentPath(windowSystem(win), vfs);
  if (!current()) return false;
  if (!id || !path || !isDraftPath(documentCfg, path)) return false;
  // This file, there: neither another one, nor this one where it was saved to.
  if (isWindowDocumentEdited(win)) {
    // It opens again with the app (`restoreDrafts`).
    if (isSessionEnding()) return false;
    await vfs.moveToTrash(path, path, { id });
  } else await vfs.remove(path, { id });
  return true;
}

/** Install finite document policy on one semantic window. The host owns only
 * confirmation presentation; draft/path/save/delete policy stays shared. */
export function installSemanticDocumentPolicy(
  win: Window,
  documentCfg: DocumentCfg,
  services: SemanticDocumentPolicyServices,
): Dispose {
  const vfs = requiredVfs(documentCfg);
  const id = windowSystem(win).instanceKey();
  if (!id) throw new Error("Document window requires an inode instance key");
  let active = true;
  const isActive = () => active;
  let latestApply: object | null = null;

  const applyDirty = async () => {
    if (!active) return;
    const receipt = {};
    latestApply = receipt;
    const path = await currentPath(windowSystem(win), vfs);
    if (!isActive() || latestApply !== receipt) return;
    services.setDirty?.(win, isDraftPath(documentCfg, path) && isWindowDocumentEdited(win));
    services.notePath?.(path);
  };
  const applyDirtyObserved = () => void applyDirty().catch(services.reportError.bind(services));

  if (consumeRestoredDocumentEdited(documentCfg, String(id))) setWindowDocumentEdited(win, true);
  setWindowDocumentDirtyApplier(win, applyDirty);
  setWindowClosePrompt(win, async () => {
    const path = await currentPath(windowSystem(win), vfs);
    // The end of the session throws nothing of the user's away: nothing to ask.
    const draft = isDraftPath(documentCfg, path) && !isSessionEnding();
    const edited = isWindowDocumentEdited(win);
    return authorizeDocumentClose({
      draft,
      // Unlike the browser's established untouched-draft behavior, a native
      // composition must explicitly confirm every destructive draft removal.
      edited: draft || edited,
      confirmDelete: async () =>
        !!path &&
        (await services.confirmDeleteDraft({ appLabel: documentCfg.appLabel, path, edited })) ===
          "confirmed",
      save: () => lastSave(win, documentCfg),
      beforeClose: (closing) => documentCfg.beforeClose?.(win, closing),
      current: () => active,
    });
  });
  setWindowCloseAction(win, async () => {
    if (!active) return "handled" as const;
    await removeDocumentDraft(win, documentCfg, () => active);
    if (!isActive()) return "handled" as const;
    return "continue-default" as const;
  });

  const unfollow = followById(vfs, String(id), {
    onPath: applyDirtyObserved,
    onGone: () => {
      if (!active) return;
      latestApply = null;
      services.setDirty?.(win, false);
      services.notePath?.(null);
    },
  });
  applyDirtyObserved();

  return () => {
    if (!active) return;
    active = false;
    latestApply = null;
    unfollow();
    setWindowDocumentDirtyApplier(win, null);
    setWindowClosePrompt(win, null);
    setWindowCloseAction(win, null);
  };
}
