// A made app's documents (G7.1) — headless; the file system and the window
// chrome are injected, so this is bun-tested and runtime.ts only wires it.
//
// A made app with a document form (the project's `app.document` block,
// project-model.ts's DocumentSpec) opens
// one window per file: a copy of that form, keyed by the file's path,
// mounted with the file's inode as its instance key and the DocumentCfg built
// here, so drafts, recents, Save…/rename, rename-follow, the dirty mark and
// the close prompt are the desktop's shared document chrome
// (sdk/system/documents.ts). The program never answers the chrome's hooks —
// they are synchronous, and its VM runs in a worker. It sees the file as a
// Document (sdk/gui/internal/document.ts): the content as one value it reads
// and replaces. This module owns that value: it decodes the file into it,
// writes it back (debounced, through `writeById(…, { window })` so the
// saves join the window's file session) and follows the file when it moves.

import type { JsonValue } from "../../std/json-value.ts";
import type { DocumentCfg } from "../../system/documents.ts";
import type { Menu } from "../../gui/internal/menu-tree.ts";
import type { Window } from "../../gui/internal/widgets/window.ts";
import {
  documentMoved,
  makeDocument,
  replaceDocumentValue,
  type WindowDocument,
} from "../../gui/internal/document.ts";
import { createHistory } from "../../lib/history.ts";
import type { DocumentContent, DocumentSpec } from "./project-model.ts";

/** A file's body as the document's value. A JSON file that does not parse
 *  is an error (opening it must not become an empty document that saves
 *  over it). */
export function decodeDocument(content: DocumentContent, body: string): JsonValue {
  if (content === "text") return body;
  if (body.trim() === "") return {};
  return JSON.parse(body) as JsonValue;
}

/** The value as the file's body. */
export function encodeDocument(content: DocumentContent, value: JsonValue): string {
  if (content === "text") return typeof value === "string" ? value : String(value);
  return JSON.stringify(value);
}

/** What the document windows need from the made app, to build its cfg. */
export interface DocumentCfgHooks {
  /** Open a file: the app shows it in a document window (a copy of the
   *  document form). False when it could not. */
  open(path: string): Promise<boolean>;
  /** The form's own menus, as the document menu's extra rows. */
  menuItems(win: Window): Menu[];
  /** The payload of exporting the window's document as `format`
   *  (buildDocumentExport). */
  export?(win: Window, format: string): Promise<unknown>;
}

/** The DocumentCfg the shared chrome uses for this app's windows. */
export function documentCfgFor(
  spec: DocumentSpec,
  creator: string,
  hooks: DocumentCfgHooks,
): DocumentCfg {
  const icon = spec.icon ? `px-${spec.icon}` : undefined;
  return {
    type: spec.type,
    appLabel: spec.label,
    ...(icon ? { fileIcon: icon } : {}),
    draftBody: { type: spec.type, creator, body: "" },
    open: (path) => hooks.open(path),
    extraMenuItems: (win) => hooks.menuItems(win),
    ...(spec.exports.length && hooks.export
      ? {
          exporter: {
            formats: [...spec.exports],
            build: hooks.export,
          },
        }
      : {}),
  };
}

/** The file system and window chrome one document uses (injected). */
export interface DocumentFileDeps {
  readById(id: string): Promise<{ readonly body?: unknown } | null>;
  writeById(
    id: string,
    record: Record<string, unknown>,
    opts: { window?: Window },
  ): Promise<unknown>;
  pathFor(id: string): Promise<string | null>;
  /** Follow the file by inode: a new path, or gone; returns the stop. */
  follow(id: string, on: { onPath(path: string): void; onGone(): void }): () => void;
  isDraftPath(path: string): boolean;
  /** Whether the file at `path` may be written (a peer's read-only share
   *  may not): Revert is offered only then. */
  isWritable(path: string): boolean;
  markEdited(win: Window): void;
  isEdited(win: Window): boolean;
  /** Timers (a test drives them). */
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** How long typing must pause before the file is written. */
export const DOCUMENT_SAVE_DELAY_MS = 600;

/** How long one kind of edit keeps growing one Undo step (typing). */
export const DOCUMENT_STEP_MS = 1000;

/** The document's Undo history: every `set` is a step, named by its label. */
export type DocumentHistory = ReturnType<typeof createHistory<JsonValue>>;

/** The document menu's Revert to ▸ policy for one document (the shape
 *  `setWindowRevert` takes). */
export interface DocumentRevert {
  enabled(): boolean;
  flush(): Promise<void>;
  apply(): Promise<void>;
}

/** One open document: its handle, and the embedder's controls. */
export interface OpenDocument {
  readonly document: WindowDocument;
  /** Its Undo history, for the window (`setWindowHistory`). */
  readonly history: DocumentHistory;
  /** Its Revert to ▸, for the window (`setWindowRevert`). */
  readonly revert: DocumentRevert;
  /** Write any pending change now (close, page hide, `save()`). */
  flush(): Promise<void>;
  /** Stop following the file (the window went away); flushes first. */
  close(): Promise<void>;
}

/**
 * Open the file with inode `id`: read and decode it, and make the Document
 * the program sees. `windowOf` is the window showing it, once there is one
 * (the program shows it after this): its saves join that window's file
 * session, and edits mark it. The program follows the file when it moves;
 * `onGone` runs when it is deleted.
 */
export async function openDocumentFile(
  deps: DocumentFileDeps,
  spec: DocumentSpec,
  creator: string,
  id: string,
  windowOf: () => Window | null,
  events: { onGone(): void; onPath?(path: string): void; step?(label: string): void } = {
    onGone: () => {},
  },
): Promise<OpenDocument> {
  const rec = await deps.readById(id);
  if (!rec) throw new Error("The file is gone.");
  const body = typeof rec.body === "string" ? rec.body : "";
  const value = decodeDocument(spec.content, body);
  let path = (await deps.pathFor(id)) ?? "";
  let pending: unknown = null;
  let dirty = false;

  function scheduleSave(): void {
    dirty = true;
    if (pending !== null) deps.clearTimeout(pending);
    pending = deps.setTimeout(() => void write(), DOCUMENT_SAVE_DELAY_MS);
  }

  async function write(): Promise<void> {
    if (pending !== null) deps.clearTimeout(pending);
    pending = null;
    if (!dirty) return;
    dirty = false;
    const win = windowOf();
    await deps.writeById(
      id,
      { type: spec.type, creator, body: encodeDocument(spec.content, doc.value) },
      win ? { window: win } : {},
    );
  }

  const doc = makeDocument(
    {
      path: () => path,
      isDraft: () => deps.isDraftPath(path),
      edited: () => {
        const win = windowOf();
        return win ? deps.isEdited(win) : false;
      },
      changed(_next, label) {
        history.commit(label);
        events.step?.(label);
        const win = windowOf();
        if (win) deps.markEdited(win);
        scheduleSave();
      },
      markEdited: () => {
        const win = windowOf();
        if (win) deps.markEdited(win);
      },
      save: () => write(),
    },
    value,
  );

  // Undo puts a value back as content from elsewhere (onChange, local
  // false), marks the document and saves it. A JSON value is compared by
  // its text: `set` makes a new Map each time.
  const history: DocumentHistory = createHistory<JsonValue>({
    snapshot: () => doc.value,
    restore: (next) => {
      replaceDocumentValue(doc, next);
      const win = windowOf();
      if (win) deps.markEdited(win);
      scheduleSave();
    },
    equals: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
    coalesceMs: DOCUMENT_STEP_MS,
  });
  history.sync();

  const revert: DocumentRevert = {
    enabled: () => deps.isWritable(path),
    flush: () => write(),
    // The chrome restored the file and recorded the step: read it back
    // without saving it again, and keep the history (sync, never clear).
    async apply() {
      if (pending !== null) deps.clearTimeout(pending);
      pending = null;
      dirty = false;
      const rec = await deps.readById(id);
      const body = typeof rec?.body === "string" ? rec.body : "";
      replaceDocumentValue(doc, decodeDocument(spec.content, body));
      history.sync();
    },
  };

  const stop = deps.follow(id, {
    onPath(next) {
      path = next;
      events.onPath?.(next);
      documentMoved(doc, next);
    },
    onGone: () => events.onGone(),
  });

  return {
    document: doc,
    history,
    revert,
    flush: write,
    async close() {
      await write();
      stop();
    },
  };
}

/** What a made document app's Export needs from its run. */
export interface DocumentExportDeps {
  /** The static methods of the program's `Exports` class. */
  readonly answered: ReadonlySet<string>;
  /** Run `Exports.<format>(value)` in the program; its answer. */
  call(format: string, value: JsonValue): Promise<unknown>;
  /** A PDF of plain text (the vendored PDF engine, loaded on use). */
  pdf(text: string): Promise<unknown>;
}

/**
 * The payload of exporting the document's `value` as `format` (the
 * document menu's Export ▸ row): the program's `Exports.<format>(value)`,
 * which answers text. A text document is its own plain text and Markdown;
 * a PDF lays out `Exports.pdf`'s text, else `Exports.txt`'s, else a text
 * document's own (`exportNeedsMethod` in project-model.ts is the same rule,
 * for Wrench's problem list).
 */
export async function buildDocumentExport(
  content: DocumentContent,
  value: JsonValue,
  format: string,
  deps: DocumentExportDeps,
): Promise<unknown> {
  const answer = async (name: string): Promise<string> => {
    const text = await deps.call(name, value);
    if (typeof text !== "string")
      throw new Error(`Exports.${name}(value) must answer a String, not ${JSON.stringify(text)}.`);
    return text;
  };
  const own = content === "text" ? encodeDocument("text", value) : null;
  if (format === "pdf") {
    const text = deps.answered.has("pdf")
      ? await answer("pdf")
      : deps.answered.has("txt")
        ? await answer("txt")
        : own;
    if (text === null) throw new Error("Nothing answers Exports.pdf(value) or Exports.txt(value).");
    return deps.pdf(text);
  }
  if (deps.answered.has(format)) return answer(format);
  if (own !== null && (format === "txt" || format === "md")) return own;
  throw new Error(`Nothing answers Exports.${format}(value).`);
}
