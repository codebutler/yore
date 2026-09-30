// A made app's documents (G7.1) — headless; the file system and the window
// chrome are injected, so this is bun-tested and runtime.ts only wires it.
//
// A made app with a document form (the project's `app.document` block) opens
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
import { documentMoved, makeDocument, type WindowDocument } from "../../gui/internal/document.ts";

/** How a document's file holds its content. */
export type DocumentContent = "text" | "json";

/** The project's `app.document` block (Project Properties ▸ App ▸ Document). */
export interface DocumentSpec {
  /** The form whose copies are the document windows (by its class name). */
  readonly form: string;
  /** Names the folders (`/Home/Library/<label>/Drafts`,
   *  `/Home/Documents/<label>`) and the recent-files list. */
  readonly label: string;
  /** The VFS record type of the files it makes. */
  readonly type: string;
  /** The files' icon (a glyph name, no `px-`); "" for the app's. */
  readonly icon: string;
  readonly content: DocumentContent;
  /** The document menu's YoreLink… row (G7.3). */
  readonly share: boolean;
  /** The document menu's Export ▸ rows (G7.2): format ids, `md`, `html`… */
  readonly exports: readonly string[];
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TYPE = /^[a-z][a-z0-9-]*$/;

/** The block as stored, checked: the spec, or why not. */
export function parseDocumentSpec(raw: unknown): { spec: DocumentSpec | null; problems: string[] } {
  if (raw == null) return { spec: null, problems: [] };
  if (typeof raw !== "object" || Array.isArray(raw))
    return { spec: null, problems: ["document: must be a map"] };
  const r = raw as Record<string, unknown>;
  const problems: string[] = [];
  const str = (key: string, fallback = "") => {
    const v = r[key];
    if (v == null) return fallback;
    if (typeof v !== "string") {
      problems.push(`document.${key}: must be text`);
      return fallback;
    }
    return v.trim();
  };
  const form = str("form");
  if (!NAME.test(form)) problems.push("document.form: the name of a form of the project");
  const label = str("label");
  if (!label || /[/\\]/.test(label)) problems.push("document.label: a name, with no slashes");
  const type = str("type");
  if (!TYPE.test(type)) problems.push("document.type: lowercase letters, digits and dashes");
  const content = str("content", "text");
  if (content !== "text" && content !== "json") problems.push('document.content: "text" or "json"');
  const exports = r["exports"] ?? [];
  if (!Array.isArray(exports) || exports.some((e) => typeof e !== "string" || !TYPE.test(e)))
    problems.push("document.exports: a list of formats (md, html…)");
  const share = r["share"] ?? false;
  if (typeof share !== "boolean") problems.push("document.share: true or false");
  if (problems.length) return { spec: null, problems };
  return {
    spec: {
      form,
      label,
      type,
      icon: str("icon"),
      content: content as DocumentContent,
      share: share as boolean,
      exports: [...new Set(exports as string[])],
    },
    problems: [],
  };
}

/** The block as the project file stores it (only what is not a default). */
export function documentSpecRecord(spec: DocumentSpec): Record<string, unknown> {
  return {
    form: spec.form,
    label: spec.label,
    type: spec.type,
    ...(spec.icon ? { icon: spec.icon } : {}),
    ...(spec.content !== "text" ? { content: spec.content } : {}),
    ...(spec.share ? { share: true } : {}),
    ...(spec.exports.length ? { exports: [...spec.exports] } : {}),
  };
}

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
  };
}

/** The file system and window chrome one document uses (injected). */
export interface DocumentFileDeps {
  readById(id: string): Promise<{ readonly body?: unknown } | null>;
  writeById(
    id: string,
    record: Record<string, unknown>,
    opts: { window: Window },
  ): Promise<unknown>;
  pathFor(id: string): Promise<string | null>;
  /** Follow the file by inode: a new path, or gone; returns the stop. */
  follow(id: string, on: { onPath(path: string): void; onGone(): void }): () => void;
  isDraftPath(path: string): boolean;
  markEdited(win: Window): void;
  isEdited(win: Window): boolean;
  /** Timers (a test drives them). */
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** How long typing must pause before the file is written. */
export const DOCUMENT_SAVE_DELAY_MS = 600;

/** One open document: its handle, and the embedder's controls. */
export interface OpenDocument {
  readonly document: WindowDocument;
  /** Write any pending change now (close, page hide, `save()`). */
  flush(): Promise<void>;
  /** Stop following the file (the window went away); flushes first. */
  close(): Promise<void>;
}

/**
 * Open the file with inode `id` for `win`: read and decode it, and make the
 * Document the program sees. The window's title and the program follow the
 * file when it moves; `onGone` runs when it is deleted.
 */
export async function openDocumentFile(
  deps: DocumentFileDeps,
  spec: DocumentSpec,
  creator: string,
  id: string,
  win: Window,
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

  async function write(): Promise<void> {
    if (pending !== null) deps.clearTimeout(pending);
    pending = null;
    if (!dirty) return;
    dirty = false;
    await deps.writeById(
      id,
      { type: spec.type, creator, body: encodeDocument(spec.content, doc.value) },
      { window: win },
    );
  }

  const doc = makeDocument(
    {
      path: () => path,
      isDraft: () => deps.isDraftPath(path),
      edited: () => deps.isEdited(win),
      changed(_next, label) {
        dirty = true;
        events.step?.(label);
        deps.markEdited(win);
        if (pending !== null) deps.clearTimeout(pending);
        pending = deps.setTimeout(() => void write(), DOCUMENT_SAVE_DELAY_MS);
      },
      markEdited: () => deps.markEdited(win),
      save: () => write(),
    },
    value,
  );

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
    flush: write,
    async close() {
      await write();
      stop();
    },
  };
}
