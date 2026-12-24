// One open document as a value (G7, R8): the content of one file — text,
// or a JSON Map/List — that a program reads and replaces as a whole. Headless;
// the file system and the window chrome are injected, so this is bun-tested
// and the document kind (kind.ts) only wires it.
//
// Why a value: the document chrome's hooks (DocumentCfg, the window's
// history and revert) are synchronous, and a program's VM runs in a worker
// that cannot answer them in time. So this module holds the content: it
// decodes the file into it, writes it back (debounced, through
// `writeById(…, { window })` so the saves join the window's file session),
// keeps its Undo history, restores a version, follows the file when it
// moves and shares it in a YoreLink session.

import type { FileBase } from "../../../system/files.ts";
import {
  saveQueue,
  type ChangedFile,
  type DocumentSaves,
} from "../../../system/documents/internal/save-queue.ts";
import type { WindowRevertOptions } from "../../../system/windows/state.ts";
import { answered } from "../../../system/files/internal/answered-save.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { valueText } from "../../../std/value-text.ts";
import type { Window } from "../../../gui/internal/widgets/window.ts";
import {
  documentMoved,
  documentShareChanged,
  makeDocument,
  replaceDocumentValue,
  type DocumentShare,
  type WindowDocument,
} from "../../../gui/internal/document.ts";
import { createHistory } from "../../history.ts";
import type { Session } from "../../../net/yorelink.ts";
import { diffSnapshots, snapshotUnits } from "../../../net/yorelink/internal/model-diff.ts";

/** How a document's file holds its content: text, or JSON. */
export type DocumentContent = "text" | "json";

/** What a value document needs to know of its kind. */
export interface ValueDocumentSpec {
  /** The file type its records are written with. */
  readonly type: string;
  readonly content: DocumentContent;
  /** Whether quick sets with one label merge into one Undo step (true when absent). */
  readonly coalesce?: boolean;
}

/** What a window made to show a document needs of it, and hears. */
export interface DocumentWindowHooks {
  /** Its window's label and document icon (null: no document chrome). */
  frame(): {
    readonly label: string;
    readonly document: boolean;
    readonly documentIcon: string | null;
  };
  /** A window was made to show it. */
  attached(win: Window): void;
}

/** A file's body as the document's value. A JSON file that does not parse
 *  is an error (opening it must not become an empty document that saves
 *  over it). */
export function decodeDocument(content: DocumentContent, body: string): JsonValue {
  if (content === "text") return body;
  if (body.trim() === "") return {};
  return JSON.parse(body) as JsonValue;
}

/** The file's text. One that holds something else (its bytes are not UTF-8)
 *  is an error, not an empty document that saves over it. */
function bodyText(rec: { readonly body?: unknown; readonly size?: unknown }): string {
  if (typeof rec.body === "string") return rec.body;
  if (typeof rec.size === "number" && rec.size > 0) throw new Error("This file is not text.");
  return "";
}

/** The value as the file's body. */
export function encodeDocument(content: DocumentContent, value: JsonValue): string {
  if (content === "text") return typeof value === "string" ? value : valueText(value);
  return JSON.stringify(value);
}

/** The file system and window chrome one document uses (injected). */
export interface DocumentFileDeps {
  readById(id: string): Promise<(FileBase & { readonly body?: unknown }) | null>;
  writeById(
    id: string,
    record: Record<string, unknown>,
    opts: { window?: Window; base?: FileBase },
  ): Promise<FileBase>;
  /** A save of the window begins; `saved` gets the number. */
  saving?(win: Window): number;
  /** The window's last save worked, or failed: its edits are only there. */
  saved?(win: Window, changes?: number): void;
  saveFailed?(win: Window, error: unknown): void;
  /** What the window does when another program has changed the file. */
  changedFile?(win: Window): ChangedFile;
  /** Calls `changed` when the file may be another than `win` knows it. */
  watch?(win: Window, id: string, changed: DocumentSaves["fileChanged"]): void;
  pathFor(id: string): Promise<string | null>;
  /** Follow the file by inode: a new path, or gone; returns the stop. */
  follow(id: string, on: { onPath(path: string): void; onGone(this: void): void }): () => void;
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

/** The Revert to ▸ (doc.revert) policy for one document (the shape
 *  `setWindowRevert` takes). */
export interface DocumentRevert {
  enabled(): boolean;
  flush(): Promise<void>;
  apply(options?: WindowRevertOptions): Promise<void>;
}

/** What the embedder does when the program (or YoreLink…) asks to
 *  share, stop sharing, or show the share sheet: host the session and show
 *  its invite. It calls `attachSession` with the session it made. */
export interface DocumentShareHooks {
  share(open: OpenDocument): Promise<void>;
  stopSharing(open: OpenDocument): Promise<void>;
  showShareInfo(open: OpenDocument): void;
}

/** One open document: its handle, and the embedder's controls. */
export interface OpenDocument {
  readonly document: WindowDocument;
  /** The YoreLink session it is shared in, or null. */
  session(): Session | null;
  /** Share it in `session` (the host's, or the one a peer joined): its value
   *  follows the session's, both ways, and Undo is off while it lasts. */
  attachSession(session: Session): void;
  /** Leave the session and keep the value as it is now. */
  detachSession(): Promise<void>;
  /** Its Undo history, for the window (`setWindowHistory`); null when it
   *  has none (a viewed file). */
  readonly history: DocumentHistory | null;
  /** Its Revert to ▸, for the window (`setWindowRevert`); null as above. */
  readonly revert: DocumentRevert | null;
  /** Write any pending change now (close, page hide, `save()`). */
  flush(): Promise<void>;
  /** Stop following the file (the window went away); flushes first. */
  close(): Promise<void>;
}

/** An open document whose content is a value: it has a history. */
export interface OpenValueDocument extends OpenDocument {
  readonly history: DocumentHistory;
  readonly revert: DocumentRevert;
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
  spec: ValueDocumentSpec,
  creator: string,
  id: string,
  windowOf: () => Window | null,
  events: {
    onGone(): void;
    onPath?(path: string): void;
    step?(label: string): void;
    share?: DocumentShareHooks;
    window?: DocumentWindowHooks;
  } = {
    onGone: () => {},
  },
): Promise<OpenValueDocument> {
  const rec = await deps.readById(id);
  if (!rec) throw new Error("The file is gone.");
  const value = decodeDocument(spec.content, bodyText(rec));
  /** The window that shows it, or did last. The last save is made as that goes,
   *  and is its save still: when another program has changed the file, what it
   *  held is kept. */
  let shownIn: Window | null = null;
  const writer = () => (shownIn = windowOf() ?? shownIn);
  // One write at a time: the next one starts from the file the last one made,
  // so it never takes that for another program's change.
  const saves = saveQueue(
    (encoded, base, answer) => {
      const win = writer();
      const options = { ...(base ? { base } : {}), ...(win ? { window: win } : {}) };
      return deps.writeById(
        id,
        { type: spec.type, creator, body: encoded },
        answer ? answered(options, answer) : options,
      );
    },
    {
      saving: () => {
        const win = windowOf();
        return win ? deps.saving?.(win) : undefined;
      },
      saved: (changes) => {
        const win = windowOf();
        if (win) deps.saved?.(win, changes);
      },
      failed: (error) => {
        const win = windowOf();
        if (win) deps.saveFailed?.(win, error);
      },
    },
    () => {
      const win = writer();
      return win ? deps.changedFile?.(win) : null;
    },
  );
  saves.loaded(rec, encodeDocument(spec.content, value));
  let path = (await deps.pathFor(id)) ?? "";
  let pending: unknown = null;
  const sharing = documentSharing(spec.content, "host", {
    // Someone else's edit: the host keeps the file, so it saves it — but
    // it is not the user's edit, so the close prompt does not ask.
    onRemote: (next) => {
      replaceDocumentValue(doc, next);
      scheduleSave();
    },
    changed: () => {
      documentShareChanged(doc);
    },
  });

  function scheduleSave(): void {
    if (pending !== null) deps.clearTimeout(pending);
    pending = deps.setTimeout(() => {
      write().catch((error: unknown) => {
        console.warn("[documents] save failed:", error);
      });
    }, DOCUMENT_SAVE_DELAY_MS);
  }

  /** Resolves once the file holds the value as it is now: after a write that
   *  is under way too. */
  async function write(): Promise<void> {
    if (pending !== null) deps.clearTimeout(pending);
    pending = null;
    await saves.save(encodeDocument(spec.content, doc.value));
  }

  const doc = makeDocument(
    {
      path: () => path,
      isDraft: () => deps.isDraftPath(path),
      edited: () => {
        const win = windowOf();
        return win ? deps.isEdited(win) : false;
      },
      changed(next, label) {
        history.commit(label);
        events.step?.(label);
        const win = windowOf();
        if (win) deps.markEdited(win);
        sharing.push(next);
        scheduleSave();
      },
      markEdited: () => {
        const win = windowOf();
        if (win) deps.markEdited(win);
      },
      save: () => write(),
      shareState: () => sharing.state(),
      share: () => events.share?.share(open) ?? noSharing(),
      stopSharing: () => events.share?.stopSharing(open) ?? Promise.resolve(),
      showShareInfo: () => events.share?.showShareInfo(open),
      windowFrame: () =>
        events.window?.frame() ?? { label: path, document: false, documentIcon: null },
      attached: (win) => {
        shownIn = win;
        events.window?.attached(win);
        deps.watch?.(win, id, (look) => saves.fileChanged(look));
      },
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
    coalesceMs: spec.coalesce === false ? 0 : DOCUMENT_STEP_MS,
    // Off while shared: restoring a whole value would undo the others' work.
    enabled: () => !sharing.session(),
  });
  history.sync();

  const revert: DocumentRevert = {
    enabled: () => deps.isWritable(path) && !sharing.session(),
    flush: () => write(),
    // The chrome restored the file and recorded the step: read it back
    // without saving it again, and keep the history (sync, never clear).
    async apply({ ifUnedited, replacing } = {}) {
      const drop = () => {
        if (pending !== null) deps.clearTimeout(pending);
        pending = null;
      };
      if (!ifUnedited) drop();
      const shown = encodeDocument(spec.content, doc.value);
      const rec = await deps.readById(id);
      const body = rec ? bodyText(rec) : "";
      const restored = decodeDocument(spec.content, body);
      const encoded = encodeDocument(spec.content, restored);
      if (ifUnedited) {
        // (What was edited is saved in a moment, and that asks whose stays.)
        if (!rec || pending !== null || encodeDocument(spec.content, doc.value) !== shown) return;
        // (An app's own format is never nothing: it is being written.)
        if (spec.content === "json" && !body.trim()) return;
        if (encoded === shown) {
          saves.loaded(rec, encoded);
          return;
        }
      }
      if (replacing?.() === false) return;
      drop();
      saves.loaded(rec, encoded);
      replaceDocumentValue(doc, restored);
      history.sync();
    },
  };

  const stop = deps.follow(id, {
    onPath(next) {
      path = next;
      events.onPath?.(next);
      documentMoved(doc, next);
    },
    onGone: () => {
      events.onGone();
    },
  });

  const open: OpenValueDocument = {
    document: doc,
    session: () => sharing.session(),
    attachSession: (session) => {
      sharing.attach(session, doc.value);
    },
    async detachSession() {
      try {
        await sharing.detach();
      } finally {
        history.sync();
      }
    },
    history,
    revert,
    flush: write,
    async close() {
      try {
        if (sharing.session()) {
          // Written at once, since a program that quits may not wait for the
          // session to end; what the others change meanwhile is written below.
          await write().catch((error: unknown) => {
            console.warn("[documents] save failed:", error);
          });
          await sharing.detach();
        }
      } finally {
        try {
          await write();
        } finally {
          stop();
        }
      }
    },
  };
  return open;
}

function noSharing(): Promise<void> {
  return Promise.reject(new Error("This app's documents are not shared."));
}

/**
 * A document someone shared with this user (a peer), in the YoreLink
 * `session` they joined: no file, named after the host's, read only until
 * the host is there. Every `set` goes to the session; its value is the
 * session's.
 */
export function openSharedDocument(
  spec: ValueDocumentSpec,
  session: Session,
  events: { share?: DocumentShareHooks; window?: DocumentWindowHooks } = {},
): OpenValueDocument {
  const sharing = documentSharing(spec.content, "peer", {
    onRemote: (next) => {
      replaceDocumentValue(doc, next);
    },
    changed: () => {
      documentShareChanged(doc);
    },
  });
  const empty = spec.content === "text" ? "" : {};
  // The host's document name: kept once known, for after the host leaves.
  let name = "";
  const doc = makeDocument(
    {
      path: () => (name = session.name || name),
      isDraft: () => false,
      edited: () => false,
      changed: (next) => {
        sharing.push(next);
      },
      markEdited: () => {},
      save: () => Promise.resolve(),
      shareState: () => sharing.state(),
      share: () => Promise.resolve(),
      stopSharing: () => events.share?.stopSharing(open) ?? sharing.detach(),
      showShareInfo: () => events.share?.showShareInfo(open),
      windowFrame: () =>
        events.window?.frame() ?? { label: name, document: false, documentIcon: null },
      attached: (win) => events.window?.attached(win),
    },
    empty,
  );
  const history: DocumentHistory = createHistory<JsonValue>({
    snapshot: () => doc.value,
    restore: () => {},
    enabled: () => false,
  });
  const open: OpenValueDocument = {
    document: doc,
    session: () => sharing.session(),
    attachSession: (s) => {
      sharing.attach(s, doc.value);
    },
    detachSession: () => sharing.detach(),
    history,
    revert: { enabled: () => false, flush: async () => {}, apply: async () => {} },
    flush: async () => {},
    close: () => sharing.detach(),
  };
  sharing.attach(session, empty);
  return open;
}

/**
 * A file the program only views: its path is the document, its content the
 * program's to read. Nothing is read or written here (the file may be any
 * size, and on a volume that cannot be written), so it has no value, no Undo
 * and nothing to revert to; it follows the file when it moves. `path` is
 * where it was opened from, for a file the file system cannot name by inode.
 */
export async function openViewedDocument(
  deps: Pick<DocumentFileDeps, "pathFor" | "follow">,
  id: string,
  openedAt: string,
  events: {
    onGone(): void;
    onPath(path: string): void;
    window: DocumentWindowHooks;
  },
): Promise<OpenDocument> {
  let path = (await deps.pathFor(id)) ?? openedAt;
  const doc = makeDocument(
    {
      path: () => path,
      isDraft: () => false,
      edited: () => false,
      viewOnly: true,
      changed: () => {},
      markEdited: () => {},
      save: () => Promise.resolve(),
      shareState: () => ({
        sharing: false,
        role: "",
        state: "",
        editable: false,
        hostName: "",
        memberCount: 0,
      }),
      share: noSharing,
      stopSharing: () => Promise.resolve(),
      showShareInfo: () => {},
      windowFrame: () => events.window.frame(),
      attached: (win) => {
        events.window.attached(win);
      },
    },
    null,
  );
  const stop = deps.follow(id, {
    onPath(next) {
      path = next;
      events.onPath(next);
      documentMoved(doc, next);
    },
    onGone: () => {
      events.onGone();
    },
  });
  return {
    document: doc,
    session: () => null,
    attachSession: () => {},
    detachSession: () => Promise.resolve(),
    history: null,
    revert: null,
    flush: () => Promise.resolve(),
    close() {
      stop();
      return Promise.resolve();
    },
  };
}

/** The session's shared value for a document: one text, or a map of the
 *  document Map's keys (a document that is not a Map is one key, `$`). */
const SHARED_NAME = "document";
const WHOLE_KEY = "$";

function isMap(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function unitsOf(value: JsonValue): { [key: string]: JsonValue } {
  return isMap(value) && !(WHOLE_KEY in value) ? value : { [WHOLE_KEY]: value };
}
function valueOf(units: { [key: string]: JsonValue }): JsonValue {
  const keys = Object.keys(units);
  if (keys.length !== 1 || keys[0] !== WHOLE_KEY) return units;
  const whole = units[WHOLE_KEY];
  if (whole === undefined) throw new Error("Missing whole-document unit.");
  return whole;
}

/** One document's binding to a YoreLink session: the value both ways (only
 *  what changed crosses; the session's own echo of a local write is
 *  ignored), and where the sharing is. */
function documentSharing(
  content: DocumentContent,
  role: "host" | "peer",
  on: { onRemote(value: JsonValue): void; changed(): void },
) {
  let session: Session | null = null;
  let snapshot: Record<string, string> = {};
  let pendingRead = false;

  function read(s: Session): JsonValue {
    if (content === "text") return s.text(SHARED_NAME).value;
    const map = s.map(SHARED_NAME);
    const units: { [key: string]: JsonValue } = {};
    for (const key of map.keys()) units[key] = map.get(key);
    snapshot = snapshotUnits(units);
    return valueOf(units);
  }

  function write(s: Session, value: JsonValue): void {
    if (content === "text") {
      s.text(SHARED_NAME).value = encodeDocument("text", value);
      return;
    }
    const units = unitsOf(value);
    const next = snapshotUnits(units);
    const { set, del } = diffSnapshots(snapshot, next);
    const map = s.map(SHARED_NAME);
    for (const key of set) {
      const value = units[key];
      if (value === undefined) throw new Error(`Missing document unit: ${key}`);
      map.set(key, value);
    }
    for (const key of del) map.delete(key);
    snapshot = next;
  }

  // A remote change to a map arrives key by key: read it once they are in.
  function remote(s: Session): void {
    if (pendingRead) return;
    pendingRead = true;
    queueMicrotask(() => {
      pendingRead = false;
      if (session === s) on.onRemote(read(s));
    });
  }

  return {
    session: () => session,
    state(): DocumentShare {
      if (!session || session.state === "left")
        return {
          sharing: false,
          role: "",
          state: "",
          editable: true,
          hostName: "",
          memberCount: 0,
        };
      return {
        sharing: true,
        role: session.role,
        state: session.state,
        editable: session.role === "host" || session.canEdit,
        hostName: session.hostName,
        memberCount: session.members().length,
      };
    },
    attach(s: Session, value: JsonValue): void {
      session = s;
      if (role === "host") write(s, value);
      else if (content === "text" ? s.text(SHARED_NAME).value : s.map(SHARED_NAME).count)
        on.onRemote(read(s));
      if (content === "text")
        s.text(SHARED_NAME).onChange((e) => {
          if (!e.local) remote(s);
        });
      else
        s.map(SHARED_NAME).onChange((e) => {
          if (!e.local) remote(s);
        });
      s.onStatusChange(() => {
        if (session === s) on.changed();
      });
      s.onMembersChange(() => {
        if (session === s) on.changed();
      });
      on.changed();
    },
    push(value: JsonValue): void {
      if (session && session.state !== "left" && (role === "host" || session.canEdit))
        write(session, value);
    },
    async detach(): Promise<void> {
      const s = session;
      if (!s) return;
      session = null;
      snapshot = {};
      await s.leave();
      on.changed();
    },
  };
}

/** What a document's Export needs from its program. */
export interface DocumentExportDeps {
  /** Whether the program answers exports as `format` now (its
   *  Program.onExport handlers; a Wrench project's Exports statics). */
  answers(format: string): boolean;
  /** Ask the program for the export as `format`; its answer. */
  call(format: string, value: JsonValue): Promise<unknown>;
  /** A PDF of plain text (the vendored PDF engine, loaded on use). */
  pdf(text: string): Promise<unknown>;
}

/**
 * The payload of exporting the document's `value` as `format` (the
 * Export ▸ command's rows): the program's `Exports.<format>(value)`,
 * which answers text. A text document is its own plain text and Markdown;
 * a PDF lays out `Exports.pdf`'s text, else `Exports.txt`'s, else a text
 * document's own (Wrench's problem list applies the same rule).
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
    const text = deps.answers("pdf")
      ? await answer("pdf")
      : deps.answers("txt")
        ? await answer("txt")
        : own;
    if (text === null) throw new Error("Nothing answers Exports.pdf(value) or Exports.txt(value).");
    return deps.pdf(text);
  }
  if (deps.answers(format)) return answer(format);
  if (own !== null && (format === "txt" || format === "md")) return own;
  throw new Error(`Nothing answers Exports.${format}(value).`);
}
