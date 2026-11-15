// Renderer-neutral document identity, draft, dirty-state, and close policy.
// The document commands, file pickers, dialogs, recents, rename controls,
// and export presentation remain in sdk/system/documents.ts.

import type { Dispose } from "../../gui/widget-kernel.ts";
import type { Window } from "../../gui/toolkit.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import { authorizeDocumentClose } from "./internal/document-close-lifecycle.ts";
import { followById } from "../files/follow.ts";
import type { AppVfs } from "../files/internal/vfs-instance.ts";
import { appFolderIcon } from "../files/internal/vfs-instance.ts";
import {
  applyWindowDocumentDirty,
  isWindowDocumentEdited,
  setWindowCloseAction,
  setWindowClosePrompt,
  setWindowDocumentDirtyApplier,
  setWindowDocumentEdited,
} from "../windows/internal/window-policy-state.ts";

export type DocWin = Window;

export interface ExporterCfg {
  formats: string[] | ((win: DocWin) => string[]);
  build: (win: DocWin, formatId: string) => Promise<unknown>;
}

export interface DocumentCfg {
  /** Public document helpers default to the selected desktop filesystem.
   * Direct model callers supply their composition-owned VFS explicitly. */
  vfs?: AppVfs;
  type?: string;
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
   *  (/Home/Documents when absent). */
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
  beforeClose?: (win: DocWin) => void | Promise<void>;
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

export const DOCUMENT_LIBRARY_ROOT = "/Home/Library";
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
  let ids = byApp.get(documentCfg.appLabel);
  if (!ids && create) {
    ids = new Set();
    byApp.set(documentCfg.appLabel, ids);
  }
  return ids ?? null;
}

export function consumeRestoredDocumentEdited(documentCfg: DocumentCfg, id: string): boolean {
  const ids = restoredEditedIds(documentCfg, false);
  if (!ids?.delete(id)) return false;
  discardEmptyRestoredEditedScope(documentCfg, ids);
  return true;
}

function discardEmptyRestoredEditedScope(documentCfg: DocumentCfg, ids: Set<string>): void {
  if (ids.size !== 0) return;
  const vfs = requiredVfs(documentCfg);
  const byApp = pendingRestoredEdited.get(vfs);
  byApp?.delete(documentCfg.appLabel);
  if (byApp?.size === 0) pendingRestoredEdited.delete(vfs);
}

function requiredVfs(documentCfg: DocumentCfg): AppVfs {
  if (!documentCfg.vfs) throw new Error("Document policy requires an instance-owned VFS");
  return documentCfg.vfs;
}

export function draftsDir(appLabel: string): string {
  return `${DOCUMENT_LIBRARY_ROOT}/${appLabel}/Drafts`;
}

export async function ensureDraftsDir(documentCfg: DocumentCfg): Promise<string> {
  const vfs = requiredVfs(documentCfg);
  const { appLabel, folderIcon } = documentCfg;
  const segments = ["Home", "Library", appLabel, "Drafts"];
  const iconedIndex = segments.length - 2;
  let current = "";
  for (let index = 0; index < segments.length; index++) {
    current += `/${String(segments[index])}`;
    if (current === "/Home") continue;
    const options =
      folderIcon && index === iconedIndex ? { icon: appFolderIcon(folderIcon) } : undefined;
    try {
      await vfs.mkdir(current, options);
    } catch (error) {
      const code = (error as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw error;
    }
  }
  return draftsDir(appLabel);
}

export async function nextDraftName(appLabel: string, vfs: AppVfs): Promise<string> {
  let entries: VfsListEntry[] = [];
  try {
    entries = (await vfs.list(draftsDir(appLabel))) as VfsListEntry[];
  } catch {
    entries = [];
  }
  const used = new Set(entries.map((entry) => entry.name));
  if (!used.has("Draft")) return "Draft";
  for (let number = 2; number < 10_000; number++) {
    const candidate = `Draft ${String(number)}`;
    if (!used.has(candidate)) return candidate;
  }
  return `Draft ${String(Date.now())}`;
}

export async function createDraft(documentCfg: DocumentCfg): Promise<string> {
  const vfs = requiredVfs(documentCfg);
  const directory = await ensureDraftsDir(documentCfg);
  const name = await nextDraftName(documentCfg.appLabel, vfs);
  const path = `${directory}/${name}`;
  const body =
    typeof documentCfg.draftBody === "function"
      ? (documentCfg.draftBody as () => unknown)()
      : documentCfg.draftBody;
  await vfs.write(path, body as object);
  return path;
}

export async function currentPath(
  win: { instanceKey(): string | number | null | undefined },
  vfs: Pick<AppVfs, "pathFor">,
): Promise<string | null> {
  const id = win.instanceKey();
  if (!id) return null;
  try {
    return await vfs.pathFor(String(id));
  } catch {
    return null;
  }
}

export function isDraftPath(
  documentCfg: Pick<DocumentCfg, "appLabel">,
  path: string | null,
): boolean {
  if (!path || !documentCfg.appLabel) return false;
  return path.startsWith(`${draftsDir(documentCfg.appLabel)}/`);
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
  const directory = draftsDir(documentCfg.appLabel);
  let entries: VfsListEntry[];
  try {
    entries = (await vfs.list(directory)) as VfsListEntry[];
  } catch {
    return 0;
  }
  const initialBody = defaultDraftBody(documentCfg);
  let opened = 0;
  for (const entry of entries) {
    if (entry.type === "folder") continue;
    const path = `${directory}/${entry.name}`;
    let restoredId: string | null = null;
    try {
      const record = (await vfs.read(path)) as { id?: string; body?: unknown };
      if (record.id && record.body !== initialBody) {
        restoredId = record.id;
        restoredEditedIds(documentCfg, true).add(record.id);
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
  if (isWindowDocumentEdited(win)) return;
  setWindowDocumentEdited(win, true);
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
  const path = await currentPath(windowSystem(win), vfs);
  if (!current()) return false;
  if (!path || !isDraftPath(documentCfg, path)) return false;
  if (isWindowDocumentEdited(win)) await vfs.moveToTrash(path);
  else await vfs.remove(path);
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
    const draft = isDraftPath(documentCfg, path);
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
      beforeClose: () => documentCfg.beforeClose?.(win),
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
