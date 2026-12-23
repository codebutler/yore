// The document handle (G7; Wren's `Document`): one open document, as the program whose window
// shows it sees it — its path and its content as one value. A program's
// document kind (sdk/lib/documents.ts) makes it with `makeDocument`, owns
// everything the shared document chrome needs (sdk/system/documents.ts:
// drafts, recents, rename-follow, the close prompt, the save funnel) and
// hears the program's edits through the host. A program never makes one: its
// kind's onOpen hands it over, the program makes a window with it in its
// options (`WindowOptions.document`), and reads it as `window.document` (a
// form's `this.document`).
//
// Why a value: the document chrome's hooks (DocumentCfg, the window's history
// and revert) are synchronous callbacks, and a program's VM runs in a worker
// that cannot answer them in time. So the embedder holds the content — a
// string, or a JSON Map/List — and can snapshot, restore, save and share it
// without asking the program; the program reads it and replaces it.

import type { JsonValue } from "../../std/json-value.ts";
import type { Window } from "./widgets/window.ts";
import { Listeners } from "./listeners.ts";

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
  /** True for a file the program only views (the kind's content is `"view"`):
   *  `set` is refused, whoever is connected. */
  readonly viewOnly?: boolean;
  /** Write it now. */
  save(): Promise<void>;
  /** Where its YoreLink sharing is. */
  shareState(): DocumentShare;
  /** Host a YoreLink session for it and show the invite. */
  share(): Promise<void>;
  /** End the session (a host) or leave it (a peer). */
  stopSharing(): Promise<void>;
  /** Show who is here and the invite. */
  showShareInfo(): void;
  /** What a window made to show it puts in its frame: its label, whether
   *  it is a document window (a file: the document chrome; a peer's copy of
   *  a shared document is not) and its document icon. */
  windowFrame(): {
    readonly label: string;
    readonly document: boolean;
    readonly documentIcon: string | null;
  };
  /** A window was made to show it (`WindowOptions.document`), before it is
   *  shown: the embedder gives it what a document window has. */
  attached(window: Window): void;
}

/** Where a document's YoreLink sharing is. */
export interface DocumentShare {
  /** Whether it is in a YoreLink session. */
  readonly sharing: boolean;
  /** "host" (this user shares it), "peer" (someone shared it with them) or "" (not shared). */
  readonly role: string;
  /** "connecting" (a peer waiting for the host), "connected", "disconnected" (the host left) or "". */
  readonly state: string;
  /** Whether `set` may change it now: false for a peer until the host is there, and for a file the program only views. */
  readonly editable: boolean;
  /** The host's screen name, once they have proved who they are ("" before). */
  readonly hostName: string;
  /** How many people are in the session, the user included (0 when not shared). */
  readonly memberCount: number;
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
let shareChanged: (doc: WindowDocument) => void;
let hostOf: (doc: WindowDocument) => DocumentHost;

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
export function documentShareChanged(doc: WindowDocument): void {
  shareChanged(doc);
}

// Which window shows which document (a window made with it attaches it).
const windows = new WeakMap<Window, WindowDocument>();
export function attachDocument(window: Window, doc: WindowDocument): void {
  windows.set(window, doc);
}
/** The frame options a window made to show `doc` takes from it. */
export function documentFrame(doc: WindowDocument): {
  readonly label: string;
  readonly document?: true;
  readonly documentIcon?: string;
} {
  const { label, document, documentIcon } = hostOf(doc).windowFrame();
  if (!document) return { label };
  return documentIcon ? { label, document: true, documentIcon } : { label, document: true };
}
/** A window was made to show `doc`: its host hears it. */
export function documentAttached(doc: WindowDocument, window: Window): void {
  hostOf(doc).attached(window);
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
 * prompt are the desktop's own. An app that only views files (its content is
 * `view`) has no `value`: the form reads the file itself, by `document.path`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Window
 * class Jot is Window {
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
  readonly #changes = new Listeners<(e: DocumentChange) => void>();
  readonly #moves = new Listeners<(e: DocumentPathChange) => void>();
  readonly #shares = new Listeners<(e: DocumentShare) => void>();

  static {
    make = (host, value) => new WindowDocument(host, value);
    replace = (doc, value, local) => {
      doc.#replace(value, local);
    };
    moved = (doc, path) => {
      for (const fn of doc.#moves.values()) fn({ path });
    };
    hostOf = (doc) => doc.#host;
    shareChanged = (doc) => {
      const state = doc.#host.shareState();
      for (const fn of doc.#shares.values()) fn(state);
    };
  }

  private constructor(host: DocumentHost, value: JsonValue) {
    this.#host = host;
    this.#value = value;
  }

  #replace(value: JsonValue, local: boolean): void {
    this.#value = value;
    for (const fn of this.#changes.values()) fn({ value, local });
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

  /** The content: text, or a Map/List for a JSON document. Null for a file
   *  the program only views: it reads the file itself, by `path`. */
  get value(): JsonValue {
    return this.#value;
  }

  /**
   * Replaces the content, as one step of Undo named `label`; marks the
   * document edited and saves it.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * class Jot is Window {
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
    if (this.#host.viewOnly)
      throw new Error("This document is only viewed: the app never writes its file.");
    if (!this.#host.shareState().editable)
      throw new Error("This document is read only until its host is connected.");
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
    this.#changes.add(handler);
  }

  /** The file was renamed or moved. */
  onPathChange(handler: (e: DocumentPathChange) => void): void {
    this.#moves.add(handler);
  }

  /** Where its YoreLink sharing is: whether it is shared, who hosts it, how many are here. */
  get shareState(): DocumentShare {
    return this.#host.shareState();
  }

  /** Whether it is shared in a YoreLink session (the title palette's YoreLink…, or `share`). */
  get sharing(): boolean {
    return this.#host.shareState().sharing;
  }

  /** Whether `set` may change it now: false for a peer until the host is there, and after they leave; always false for a file the program only views. */
  get editable(): boolean {
    return this.#host.shareState().editable;
  }

  /**
   * Shares it: hosts a YoreLink session and shows the invite, as the title
   * palette's YoreLink… does.
   *
   * Everyone who opens the invite gets a window of the document form showing
   * it, and every `set` reaches them all. Only a document app whose Project
   * Properties ▸ Document allows sharing can.
   */
  share(): Promise<void> {
    return this.#host.share();
  }

  /** Ends its YoreLink session (the host), or leaves it (someone it was shared with). */
  stopSharing(): Promise<void> {
    return this.#host.stopSharing();
  }

  /** Shows who is here and the invite (a ShareStatus chip's click). */
  showShareInfo(): void {
    this.#host.showShareInfo();
  }

  /**
   * Its sharing changed: it was shared or stopped, someone came or went, or
   * the host connected or left — when a form should enable or disable its
   * editing (`e.editable`).
   */
  onShareChange(handler: (e: DocumentShare) => void): void {
    this.#shares.add(handler);
  }
}
