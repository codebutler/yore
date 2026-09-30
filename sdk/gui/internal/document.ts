// The document handle (G7; Wren's `Document`): one open document, as the program whose window
// shows it sees it — its path and its content as one value. The embedder
// that opened the window (a Wrench made app's runtime) makes it with
// `makeDocument`, attaches it to the window, owns everything the shared
// document chrome needs (sdk/system/documents.ts: drafts, recents,
// rename-follow, the close prompt, the save funnel) and hears the program's
// edits through the host. A script never makes one: it reads
// `window.document` (a form's `this.document`).
//
// Why a value: the document chrome's hooks (DocumentCfg, the window's history
// and revert) are synchronous callbacks, and a program's VM runs in a worker
// that cannot answer them in time. So the embedder holds the content — a
// string, or a JSON Map/List — and can snapshot, restore, save and share it
// without asking the program; the program reads it and replaces it.

import type { JsonValue } from "../../std/json-value.ts";
import type { Window } from "./widgets/window.ts";

/** What the embedder does for a document (the program never sees it). */
export interface DocumentHost {
  /** The file's path now (it follows renames and moves). */
  path(): string;
  /** Whether the file is still an unsaved draft. */
  isDraft(): boolean;
  /** Whether the user has changed it since it opened. */
  edited(): boolean;
  /** The program changed the value: record `label` as one step, mark the
   *  document edited and save it (debounced). */
  changed(value: JsonValue, label: string): void;
  /** Mark it edited with no change to the value. */
  markEdited(): void;
  /** Write it now. */
  save(): Promise<void>;
}

/** The value changed, and whether this program changed it. */
export interface DocumentChange {
  /** The document's content now. */
  readonly value: JsonValue;
  /** True for the program's own `set`; false when the value came from
   *  elsewhere (Undo, a restored version, a collaborator). */
  readonly local: boolean;
}

/** The document's file moved or was renamed. */
export interface DocumentPathChange {
  /** Its path now. */
  readonly path: string;
}

let make: (host: DocumentHost, value: JsonValue) => WindowDocument;
let replace: (doc: WindowDocument, value: JsonValue, local: boolean) => void;
let moved: (doc: WindowDocument, path: string) => void;

/** The embedder's side: make a document, push a value from elsewhere (it
 *  fires onChange with local false), report a new path. */
export function makeDocument(host: DocumentHost, value: JsonValue): WindowDocument {
  return make(host, value);
}
export function replaceDocumentValue(doc: WindowDocument, value: JsonValue): void {
  replace(doc, value, false);
}
export function documentMoved(doc: WindowDocument, path: string): void {
  moved(doc, path);
}

// Which window shows which document (the embedder attaches them).
const windows = new WeakMap<Window, WindowDocument>();
export function attachDocument(window: Window, doc: WindowDocument): void {
  windows.set(window, doc);
}
export function documentOf(window: Window): WindowDocument | null {
  return windows.get(window) ?? null;
}

/**
 * One open document: its file and its content.
 *
 * A document form (Project Properties ▸ App ▸ WindowDocument) shows one file per
 * window; the form's `document` is that window's document. Its `value` is the
 * file's content — text, or a Map/List for a JSON document — and `set`
 * replaces it as one step of the window's Undo history, marks it edited and
 * saves it. Drafts, Save…, rename, the recent-files list and the close
 * prompt are the desktop's own.
 *
 * @example
 * ```wren
 * import "gui/form" for Form
 * class Jot is Form {
 *   // The file's content as the window opens, and content from elsewhere.
 *   showFile() {
 *     System.print(document.value)
 *     document.onChange {|e|
 *       if (!e.local) System.print(e.value)
 *     }
 *   }
 *   // An edit: one Undo step, then saved.
 *   typed(text) { document.set(text, "Typing") }
 * }
 * System.print(Jot is Class) //> true
 * ```
 *
 * @wren-name Document
 */
export class WindowDocument {
  readonly #host: DocumentHost;
  #value: JsonValue;
  readonly #changes: ((e: DocumentChange) => void)[] = [];
  readonly #moves: ((e: DocumentPathChange) => void)[] = [];

  static {
    make = (host, value) => new WindowDocument(host, value);
    replace = (doc, value, local) => doc.#replace(value, local);
    moved = (doc, path) => {
      for (const fn of doc.#moves) fn({ path });
    };
  }

  private constructor(host: DocumentHost, value: JsonValue) {
    this.#host = host;
    this.#value = value;
  }

  #replace(value: JsonValue, local: boolean): void {
    this.#value = value;
    for (const fn of this.#changes) fn({ value, local });
  }

  /** The file's path (it follows the file when it is renamed or moved). */
  get path(): string {
    return this.#host.path();
  }

  /** The file's name, without its folder. */
  get name(): string {
    const path = this.#host.path();
    return path.slice(path.lastIndexOf("/") + 1);
  }

  /** Whether it is still an unsaved draft (Save… or a rename keeps it). */
  get isDraft(): boolean {
    return this.#host.isDraft();
  }

  /** Whether it has been changed since it opened. */
  get edited(): boolean {
    return this.#host.edited();
  }

  /** The content: text, or a Map/List for a JSON document. */
  get value(): JsonValue {
    return this.#value;
  }

  /**
   * Replaces the content, as one step of Undo named `label`; marks the
   * document edited and saves it.
   *
   * @example
   * ```wren
   * import "gui/form" for Form
   * class Jot is Form {
   *   // The file's content as the window opens, and content from elsewhere.
   *   showFile() {
   *     System.print(document.value)
   *     document.onChange {|e|
   *       if (!e.local) System.print(e.value)
   *     }
   *   }
   *   // An edit: one Undo step, then saved.
   *   typed(text) { document.set(text, "Typing") }
   * }
   * System.print(Jot is Class) //> true
   * ```
   */
  set(value: JsonValue, label = "Edit"): void {
    this.#replace(value, true);
    this.#host.changed(value, label);
  }

  /** Marks it edited without changing the content (the close prompt then asks). */
  markEdited(): void {
    this.#host.markEdited();
  }

  /** Writes it now, rather than when editing pauses. */
  save(): Promise<void> {
    return this.#host.save();
  }

  /**
   * The content changed: by `set` (local), or from elsewhere — Undo, a
   * restored version, a collaborator — when the form should show it.
   */
  onChange(handler: (e: DocumentChange) => void): void {
    this.#changes.push(handler);
  }

  /** The file was renamed or moved. */
  onPathChange(handler: (e: DocumentPathChange) => void): void {
    this.#moves.push(handler);
  }
}
