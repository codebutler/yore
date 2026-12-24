import { templateText } from "../../../std/value-text.ts";
// A program's kind of document (G7, R8): the files of one type it shows, one
// window per file, each the program's own window made with the document
// (`WindowOptions.document`). The kind does everything the shared document
// chrome (sdk/system/documents.ts) asks of an app: its DocumentCfg (drafts,
// recents, the Open dialog, Export ▸), opening a file as a value document
// (value-document.ts), the one window per file (a second open raises it),
// the launch (the files it was launched with, else its drafts, else a new
// one), a window's chrome, history, revert and YoreLink…, the dirty mark,
// and the draft a user closed. The program only makes the window, when
// `onOpen` asks.
//
// Headless: everything that touches the desktop is injected (KindDeps), so
// this is bun-tested; documents.ts binds the real ones.

import type { JsonValue } from "../../../std/json-value.ts";
import type { WindowDocument } from "../../../gui/internal/document.ts";
import type { Window } from "../../../gui/internal/widgets/window.ts";
import { Command } from "../../../gui/commands.ts";
import type { DocumentCfg } from "../../../system/documents/model.ts";
import type { SessionParticipant } from "../../../system/files.ts";
import type { Session } from "../../../net/yorelink.ts";
import { parseJoinParams } from "../../../net/yorelink/invite.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  claimIntents,
  deliverIntent,
  programSpec,
  type Program,
  type ProgramIntent,
} from "../../../system/program/internal/program.ts";
import {
  buildDocumentExport,
  openDocumentFile,
  openSharedDocument,
  openViewedDocument,
  type DocumentContent,
  type DocumentFileDeps,
  type DocumentHistory,
  type DocumentRevert,
  type DocumentShareHooks,
  type OpenDocument,
} from "./value-document.ts";

/** The command id of a shared document window's YoreLink… (its title list
 *  names it). */
export const DOCUMENT_SHARE_COMMAND = "document.share";

/** What a kind's documents are to the program: a value (text, or a JSON Map
 *  or List), or a file it only views. */
export type DocumentKindContent = DocumentContent | "view";

/**
 * A kind of document, as a program declares it (`Documents.kind`).
 *
 * Drafts are kept in the program's app data folder (`Files.appDataFolder`,
 * in `Drafts/<label>`, so each kind restores only its own; a program that is
 * no installed app keeps them in `Files.appDataFolder("scripts")`, in
 * `Drafts/<label>`) and saved documents in `label`'s folder in Documents.
 */
export interface DocumentKindSpec {
  /** The file type its documents are written with (a `.notes` file: `"notes"`). A kind that only views files has none. */
  readonly type?: string | null;
  /** Its folders' name ("Notes"): one folder name — no slashes, not "." or "..". */
  readonly label: string;
  /** The glyph its files and windows show (`"book"`, without `px-`), or null. */
  readonly icon?: string | null;
  /** How a file holds the document's value: `"text"` (a String, the default) or `"json"` (a Map or List). `"view"`: the program only shows its files and reads them itself, by `document.path`. */
  readonly content?: DocumentKindContent | null;
  /** The file-name extensions, no dot, of the files a `"view"` kind shows (`["zip", "tar"]`): what the Open dialog offers, and which files it takes when the desktop asks the program to open some. */
  readonly exts?: readonly string[] | null;
  /** Export ▸ formats (`"txt"`, `"md"`, `"html"`, `"pdf"`): each is `Program.onExport`'s, a text document's own text, or a PDF of either. */
  readonly exports?: readonly string[] | null;
  /** Whether its windows offer YoreLink…: share the document live. Needs `scheme`. */
  readonly share?: boolean | null;
  /** The URL scheme its invites open with (the program's app's). */
  readonly scheme?: string | null;
  /** Whether quick `set`s with one label merge into one Undo step, as typing does (true, the default). False: every `set` is its own step. */
  readonly coalesce?: boolean | null;
}

/** How the launch opens documents (`DocumentKind.start`). */
export interface DocumentStartOptions {
  /** With no file to open, reopen the drafts it left, else make a new one (true, the default); a `"view"` kind shows the Open dialog. False: only the files it was launched with. */
  readonly drafts?: boolean | null;
}

/** The kind wants a window for a document (`DocumentKind.onOpen`). */
export interface DocumentOpen {
  /** The document to show: make a window with `{"document": e.document}` and show it. */
  readonly document: WindowDocument;
}

/** What a document kind uses of the desktop (documents.ts binds them). */
export interface KindDeps extends Omit<DocumentFileDeps, "isDraftPath"> {
  /** Observe already-started work from a claimed intent. The kind retains
   *  execution, error handling and lifetime; observers cannot replace it. */
  taskStarted?(work: Promise<unknown>): void;
  /** The inode of the file at `path`, or null. */
  inodeOf(path: string): Promise<string | null>;
  createDraft(cfg: DocumentCfg): Promise<string>;
  /** The desktop's document dialog: opens what the user picks through
   *  `cfg.open`. False when they picked nothing. */
  chooseDocument(cfg: DocumentCfg): Promise<boolean>;
  restoreDrafts(cfg: DocumentCfg): Promise<number>;
  isDraftPath(cfg: DocumentCfg, path: string): boolean;
  /** The Documents folder (`folder("documents")`): saved documents are kept
   *  in its folder named the kind's label. */
  documentsFolder(): string;
  /** Remove the draft `id` at `path` that the user closed: an edited one to the
   *  Trash. */
  removeDraft(path: string, id: string, edited: boolean): Promise<void>;
  /** Give `win` the document chrome for the file `inode`, its history and revert. */
  install(
    win: Window,
    doc: {
      cfg: DocumentCfg;
      inode: string;
      history: DocumentHistory | null;
      revert: DocumentRevert | null;
    },
  ): void;
  /** Its window system's half (sdk/gui/internal/widgets/window.ts). */
  instanceKey(win: Window): string | null;
  onDesktop(win: Window): boolean;
  onLeave(win: Window, fn: () => void): void;
  pressCloseBox(win: Window): void;
  /** Show a window already on the desktop again (restored, in front). */
  reshow(win: Window): void;
  /** YoreLink (sdk/net/yorelink.ts). */
  host(options: {
    name: string;
    scheme?: string;
    signal: AbortSignal;
    program: Program;
  }): Promise<Session>;
  join(
    invite: string,
    options: { scheme?: string; signal: AbortSignal; program: Program },
  ): Promise<Session>;
  /** Ask whether to join the document a link shares (sdk/net/yorelink/accept.ts). */
  confirmJoin(): Promise<boolean>;
  noteParticipants(win: Window, people: SessionParticipant[]): void;
  /** Invite presentation belongs to the host, as the session's transport does. */
  showInvite(session: Session, win: Window | null): Promise<void>;
  toggleInvite(session: Session, win: Window | null): void;
  /** Whether the program answers exports as `format` now, and asking it. */
  answersExport(format: string): boolean;
  askExport(format: string, value: JsonValue): Promise<JsonValue>;
  pdf(text: string): Promise<unknown>;
  /** Tell the user something went wrong (`win`: where it happened). The
   *  message is for people; the error behind it goes to the console. */
  report(message: string, win: Window | null, title?: string): void;
}

/** A window's title for a document: its file's name, without the extension. */
export function documentTitle(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** The name of a file, for a message. */
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;

/** What went wrong behind a message the user sees, for whoever debugs it. */
function logFailure(what: string, error: unknown): void {
  console.warn(`[documents] ${what}:`, error);
}

let make: (
  program: Program,
  spec: DocumentKindSpec,
  signal: AbortSignal,
  deps: KindDeps,
) => DocumentKind;

/** Make a kind over injected deps (documents.ts, tests). */
export function makeDocumentKind(
  program: Program,
  spec: DocumentKindSpec,
  signal: AbortSignal,
  deps: KindDeps,
): DocumentKind {
  const problem = specProblem(spec);
  if (problem) throw new YoreError(problem, "BAD_SPEC");
  return make(program, spec, signal, deps);
}

function specProblem(spec: DocumentKindSpec): string | null {
  const view = spec.content === "view";
  if (view) {
    if (spec.type || spec.exports?.length || spec.share)
      return 'A "view" document kind never writes its files: it has no type, exports or share.';
    if (!spec.exts?.length) return 'A "view" document kind needs exts: the files it shows.';
    const bad = spec.exts.find((ext) => !ext || /[/\s]|^\./.test(ext));
    if (bad !== undefined)
      return `${JSON.stringify(bad)} is not a file extension: write it without its dot.`;
  } else if (spec.exts?.length) return 'exts are the files of a "view" document kind.';
  else if (!spec.type || /[/\s.]/.test(spec.type))
    return "A document kind needs a file type: letters and digits, no dots or slashes.";
  // The label names folders (its Drafts folder, its folder in Documents):
  // one path segment, as an app data id is (vfs-folders.ts checkAppDataId),
  // so ".." or "a/b" never reaches outside them.
  if (!isFolderName(spec.label))
    return `A document kind's label ${JSON.stringify(spec.label)} is not a folder name: give it one name, not "." or "..", with no slashes.`;
  const content: unknown = spec.content;
  if (content && content !== "text" && content !== "json" && content !== "view")
    return `A document's content is "text", "json" or "view", not "${templateText(content)}".`;
  if (spec.share && !spec.scheme)
    return "A shared document kind needs a URL scheme: its invites open with it.";
  return null;
}

/** Whether `name` is exactly one path segment. */
function isFolderName(name: string): boolean {
  return (
    name !== "" &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0")
  );
}

/** Where an app-less program's document kinds keep their drafts: the
 *  scripting service's data folder, `<appDataFolder("scripts")>/Drafts/<label>`
 *  — never a real app's. */
const APPLESS_DRAFTS_APP = "scripts";

/** What asking the program for a window came to. */
interface Opened {
  readonly shown: boolean;
  /** The onOpen handler failed (it may have shown a window first). */
  readonly failure?: { readonly error: unknown };
}

/** An open's answer for its caller: a caller that asked (open(), join())
 *  hears the handler's failure; the system's own opens (intents, the
 *  launch, Recents, the Open dialog) log it and, given `refused`, tell the
 *  user why the file did not open — as the desktop's file opener does for
 *  an `open()` that fails. */
async function settle(
  opened: Promise<Opened | boolean>,
  rethrow: boolean,
  refused?: (error: unknown) => void,
): Promise<boolean> {
  const result = await opened;
  if (typeof result === "boolean") return result;
  if (result.failure) {
    const { error } = result.failure;
    if (rethrow) throw error;
    logFailure("onOpen", error);
    // Told once: not over a window that did open, and not again when a
    // program's block already reported its own error (BLOCK_FAILED).
    if (!result.shown && !(error instanceof YoreError && error.code === "BLOCK_FAILED"))
      refused?.(error);
  }
  return result.shown;
}

/** What the user reads when a file is refused: the file opener's words. */
export function refusalMessage(path: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `Can’t open “${fileName(path)}” — ${reason}`;
}

/** The session an invite (`<scheme>:join?s=…&k=…`) is for: its secret, or
 *  null when it is not one. */
function inviteSecret(invite: string): string | null {
  try {
    return parseJoinParams(new URL(invite))?.secret ?? null;
  } catch {
    return null;
  }
}

/** One open document and the window showing it. */
interface Shown {
  readonly open: OpenDocument;
  /** The file's inode (null: a peer's copy of a shared document). */
  readonly inode: string | null;
  win: Window | null;
  /** The user closed the window and the chrome accepted: its draft goes. */
  userClose: boolean;
  /** The user gave up what the file does not hold: closing without it is no
   *  failure. */
  discards: boolean;
}

/**
 * A kind of document a program shows: one window per file, with drafts,
 * Save…, rename, recents, Undo and History, Revert to ▸, the close prompt,
 * Export ▸ and (when it shares) YoreLink… — the desktop's own document
 * chrome. The program makes each window when `onOpen` asks, with the
 * document in its options; the kind does the rest.
 *
 * @example
 * ```wren
 * import "lib/documents" for Documents, DocumentOpen
 * import "gui/toolkit" for Window, TextArea
 * var notes = Documents.kind({"type": "jot", "label": "Jots", "icon": "note"})
 * notes.onOpen {|e|
 *   var editor = TextArea.new()
 *   editor.value = e.document.value
 *   editor.onInput {|i| e.document.set(editor.value, "Typing") }
 *   Window.new({"frame": {"name": "jot"}, "document": e.document}).child(editor).show()
 * }
 * if (false) notes.start()
 * ```
 */
export class DocumentKind {
  static {
    make = (program, spec, signal, deps) => new DocumentKind(program, spec, signal, deps);
  }

  readonly #program: Program;
  readonly #spec: DocumentKindSpec;
  readonly #signal: AbortSignal;
  readonly #deps: KindDeps;
  readonly #cfg: DocumentCfg;
  #drafting: Promise<void> = Promise.resolve();
  /** The Open dialog while it is up. */
  #choosing: Promise<boolean> | null = null;
  #onOpen: ((e: DocumentOpen) => void | Promise<void>) | null = null;
  readonly #shown = new Set<Shown>();
  /** Opens of one file under way, by inode: a second ask shares the first.
   *  `told`: a system open among them tells the user of a refusal (once). */
  readonly #opening = new Map<string, { work: Promise<Opened>; told: boolean }>();
  /** Joins of one session under way, by its secret: a second ask shares the first. */
  readonly #joining = new Map<string, Promise<Opened>>();
  /** Whether `start` has run: only then does the kind take the program's
   *  intents (the ones that waited for it, then each as it comes). */
  #started = false;
  /** What the launch asked to open, while `start` gathers it. */
  #launched: { paths: string[]; joins: string[] } | null = null;

  private constructor(
    program: Program,
    spec: DocumentKindSpec,
    signal: AbortSignal,
    deps: KindDeps,
  ) {
    this.#program = program;
    this.#spec = spec;
    this.#signal = signal;
    this.#deps = deps;
    const icon = spec.icon ? `px-${spec.icon}` : undefined;
    const type = spec.type ?? "";
    const formats = [...(spec.exports ?? [])];
    const app = programSpec(program).app;
    this.#cfg = {
      ...(this.#views
        ? // A reader, as the desktop's own are: the Open dialog offers its
          // files and nothing to create.
          { canCreate: false, fileAccept: (spec.exts ?? []).map((ext) => `.${ext}`).join(",") }
        : { type, draftBody: { type, creator: this.#creator(), body: "" } }),
      // Drafts are the app's, each kind's in a folder of its own in the
      // app's Drafts, so two kinds of one program restore only their own. A
      // program that runs as no registry app (a script, a run in Wrench or a
      // test) keeps them in the scripting service's Drafts, in its kind's
      // folder there: never a real app's (a kind labelled "text" must not
      // write into Text's drafts), and the same folder from one run (or test
      // host) to the next, so a run's drafts are the next one's to restore.
      app: app || APPLESS_DRAFTS_APP,
      draftsFolder: spec.label,
      appLabel: spec.label,
      ...(icon ? { fileIcon: icon } : {}),
      open: (path) => this.#openFile(path),
      save: (win) => this.#byWindow(win)?.open.flush(),
      isSharing: (win) => !!this.#byWindow(win)?.open.session(),
      stopSharing: (win) => {
        const open = this.#byWindow(win)?.open;
        return open?.session() ? open.detachSession() : undefined;
      },
      ...(formats.length
        ? { exporter: { formats, build: (win, format) => this.#export(win, format) } }
        : {}),
      // The chrome accepted a close of the window (its close box, the draft
      // question answered): its draft goes once the window has gone, as the
      // chrome decided. A close the program makes keeps the draft.
      beforeClose: (win, { discards }) => {
        const shown = this.#byWindow(win);
        if (!shown) return;
        shown.userClose = true;
        shown.discards = discards;
      },
    };
  }

  /** Whether its files are only viewed: never made, read or written here. */
  get #views(): boolean {
    return this.#spec.content === "view";
  }

  /** The type its files are written with ("" for a kind that only views files). */
  get type(): string {
    return this.#spec.type ?? "";
  }

  /** Its folders' name. */
  get label(): string {
    return this.#spec.label;
  }

  /**
   * The kind wants a window for `e.document`: a file to show, or a peer's
   * copy of a shared document. Make a window with the document in its
   * options (`{"document": e.document}`) and show it. The handler may be
   * async; a handler that fails, or shows no window, closes the document.
   * The latest handler is the one asked. A document shows in one window: a
   * second window made with it, or one made once it has closed, is refused.
   */
  onOpen(handler: (e: DocumentOpen) => void | Promise<void>): void {
    this.#onOpen = handler;
  }

  /**
   * Shows the file at `path`: raises the window that shows it already, else
   * opens it and asks `onOpen` for a window. False when it could not open
   * the file or no window showed it; fails with the `onOpen` handler's error
   * when that failed.
   */
  open(path: string): Promise<boolean> {
    return this.#openFile(path, true);
  }

  /**
   * Makes a new draft and asks `onOpen` for a window for it — what the
   * document chrome's New does, for a program's own "new document" action.
   * False when the kind has ended or no window showed the draft; fails with
   * the `onOpen` handler's error when that failed. Needs an `onOpen` handler.
   * `opened`, when given, runs once with the draft's own event after its
   * `onOpen` handler finished and a window showed it (never for another
   * document, so a program can finish setting up the draft it made). Not
   * called when no window showed it. A kind that only views files makes
   * none: it fails with `VIEW_ONLY`.
   * @wren-callback opened once
   */
  async create(opened?: (e: DocumentOpen) => void): Promise<boolean> {
    if (!this.#onOpen)
      throw new YoreError(
        "Give the document kind an onOpen handler before create(): it makes each document's window.",
        "NO_HANDLER",
      );
    if (this.#views)
      throw new YoreError(
        "These documents are only viewed: there is nothing to create.",
        "VIEW_ONLY",
      );
    if (this.#signal.aborted) return false;
    // One draft at a time: two overlapping creates pick the same free name
    // and would show one document twice.
    const turn = this.#drafting;
    let done = (): void => {};
    this.#drafting = new Promise<void>((r) => (done = r));
    let path: string;
    try {
      await turn;
      path = await this.#deps.createDraft(this.#cfg);
    } finally {
      done();
    }
    return this.#openFile(path, true, opened);
  }

  /**
   * Shows the desktop's Open dialog for these documents and opens what the
   * user picks, as the title palette's Open… does. False when they picked
   * nothing. Needs an `onOpen` handler.
   */
  async choose(): Promise<boolean> {
    if (!this.#onOpen)
      throw new YoreError(
        "Give the document kind an onOpen handler before choose(): it makes each document's window.",
        "NO_HANDLER",
      );
    if (this.#signal.aborted) return false;
    // One dialog at a time: asking again while it is up waits for its answer.
    this.#choosing ??= this.#deps.chooseDocument(this.#cfg).finally(() => {
      this.#choosing = null;
    });
    return this.#choosing;
  }

  /** Opens an invite someone sent (`<scheme>:join?…`) in a window of its own: a peer's copy, with no file, read only until the host is there. A session already showing in a window is brought forward instead (one whose session died is joined afresh in a new window). False when it could not; fails with the `onOpen` handler's error when that failed. */
  join(invite: string): Promise<boolean> {
    return this.#join(invite, true);
  }

  /**
   * The launch: opens the files the program was launched with (and the
   * invites), else — unless `options.drafts` is false — the drafts it left,
   * else a new draft; a kind that only views files shows the Open dialog
   * instead (`choose`), and no window when nothing is picked. From then on the kind takes its files and invites the
   * desktop asks the program to open (`Program.openFile` included), and
   * opens them at once; before, they wait. Needs an `onOpen` handler.
   */
  async start(options: DocumentStartOptions = {}): Promise<void> {
    if (!this.#onOpen)
      throw new YoreError(
        "Give the document kind an onOpen handler before start(): it makes each document's window.",
        "NO_HANDLER",
      );
    if (this.#started || this.#signal.aborted) return;
    this.#started = true;
    const launched = { paths: [] as string[], joins: [] as string[] };
    // What waited for the kind is taken now, gathered for the launch.
    this.#launched = launched;
    claimIntents(this.#program, (intent) => this.#claim(intent), this.#signal);
    this.#launched = null;
    for (const path of launched.paths) await this.#openFile(path);
    let joined = 0;
    for (const invite of launched.joins) if (await this.#followInvite(invite)) joined++;
    if (launched.paths.length + joined > 0 || options.drafts === false) return;
    if (this.#views) {
      await this.choose();
      return;
    }
    if ((await this.#deps.restoreDrafts(this.#cfg)) > 0) return;
    await this.#openFile(await this.#deps.createDraft(this.#cfg));
  }

  // ── Launch intents: its files to open, and its invites ─────────────────

  #claim(intent: ProgramIntent): boolean {
    if (intent.kind === "open") {
      const mine = intent.paths.filter((p) => this.#isMine(p));
      if (!mine.length) return false;
      if (this.#launched) this.#launched.paths.push(...mine);
      else
        for (const path of mine) {
          const work = this.#openFile(path);
          this.#deps.taskStarted?.(work);
        }
      // The rest are another kind's, or the program's own (Program.onOpen).
      const rest = intent.paths.filter((p) => !this.#isMine(p));
      if (rest.length) deliverIntent(this.#program, { kind: "open", paths: rest });
      return true;
    }
    if (
      intent.kind === "url" &&
      this.#spec.share &&
      intent.rest.startsWith("join?") &&
      (!this.#spec.scheme || intent.scheme === this.#spec.scheme.toLowerCase())
    ) {
      if (this.#launched) this.#launched.joins.push(intent.url);
      else {
        const work = this.#followInvite(intent.url);
        this.#deps.taskStarted?.(work);
      }
      return true;
    }
    return false;
  }

  /** An invite a link brought: joined once the user agrees. False when not. */
  async #followInvite(invite: string): Promise<boolean> {
    if (!(await this.#deps.confirmJoin())) return false;
    await this.#join(invite);
    return true;
  }

  /** Whether the file at `path` is one of this kind's: its extension is the
   *  kind's type (one of a view kind's `exts`), or (a draft, a file named
   *  with none) it is in the kind's folders. */
  #isMine(path: string): boolean {
    const name = fileName(path);
    if (this.#views) {
      const lower = name.toLowerCase();
      return (this.#spec.exts ?? []).some((ext) => lower.endsWith(`.${ext.toLowerCase()}`));
    }
    const dot = name.lastIndexOf(".");
    if (dot > 0) return name.slice(dot + 1).toLowerCase() === this.type.toLowerCase();
    return (
      this.#deps.isDraftPath(this.#cfg, path) ||
      path.startsWith(`${this.#deps.documentsFolder()}/${this.#spec.label}/`)
    );
  }

  #creator(): string {
    return programSpec(this.#program).app || programSpec(this.#program).title;
  }

  #byWindow(win: Window): Shown | null {
    for (const shown of this.#shown) if (shown.win === win) return shown;
    return null;
  }

  /** A window's title for the file at `path`: a viewed file's whole name
   *  (`Photos.zip` and `Photos.tar` are two files), else without its
   *  extension. */
  #title(path: string): string {
    return this.#views ? fileName(path) : documentTitle(path);
  }

  // ── Opening ──────────────────────────────────────────────────────────────

  /** Show the file at `path`. `rethrow`: the caller (open()) hears the
   *  onOpen handler's failure; the system's own opens log it. */
  async #openFile(
    path: string,
    rethrow = false,
    opened?: (e: DocumentOpen) => void,
  ): Promise<boolean> {
    if (this.#signal.aborted) return false;
    const inode = await this.#deps.inodeOf(path).catch(() => null);
    if (!inode) return false;
    const showing = [...this.#shown].find((s) => s.inode === inode && s.win && !s.win.isClosed());
    if (showing?.win) {
      this.#deps.reshow(showing.win);
      return true;
    }
    const refused = (error: unknown) => {
      this.#deps.report(refusalMessage(path, error), null, "Can’t open");
    };
    // A refusal is told once however many system opens share it: the first
    // that may tell does, the rest only wait (a program's open() hears it
    // as its error instead).
    const tells = (entry: { told: boolean }) => {
      if (rethrow || entry.told) return undefined;
      entry.told = true;
      return refused;
    };
    const under = this.#opening.get(inode);
    if (under) return settle(under.work, rethrow, tells(under));
    const entry = {
      work: this.#openNow(path, inode, opened).finally(() => this.#opening.delete(inode)),
      told: false,
    };
    this.#opening.set(inode, entry);
    return settle(entry.work, rethrow, tells(entry));
  }

  async #openNow(path: string, inode: string, after?: (e: DocumentOpen) => void): Promise<Opened> {
    let shown: Shown | null = null;
    let open: OpenDocument;
    // What the open file tells its window, and the window it is given.
    const events = {
      onGone: () => {
        if (shown?.win && !shown.win.isClosed()) this.#deps.pressCloseBox(shown.win);
      },
      onPath: (next: string) => {
        if (shown?.win && !shown.win.isClosed()) shown.win.title(this.#title(next));
      },
      window: {
        frame: () => {
          this.#checkAttachable(shown);
          return {
            label: this.#title(open.document.path),
            document: true,
            documentIcon: this.#spec.icon ? `px-${this.#spec.icon}` : null,
          };
        },
        attached: (win: Window) => {
          this.#attach(this.#checkAttachable(shown), win);
        },
      },
    };
    try {
      if (this.#views) open = await openViewedDocument(this.#deps, inode, path, events);
      else
        open = await openDocumentFile(
          {
            ...this.#deps,
            isDraftPath: (p) => this.#deps.isDraftPath(this.#cfg, p),
            // Only once its window is on the desktop: what a window's Load
            // sets (an empty draft filled in) is the document's first value,
            // not the user's edit. Marked then, an untouched draft asked
            // "Save this draft?".
            markEdited: (win) => {
              if (this.#deps.onDesktop(win)) this.#deps.markEdited(win);
            },
          },
          {
            type: this.type,
            content: this.#content(),
            coalesce: this.#spec.coalesce !== false,
          },
          this.#creator(),
          inode,
          () => (shown?.win && !shown.win.isClosed() ? shown.win : null),
          { ...events, share: this.#shareHooks() },
        );
    } catch (error) {
      logFailure(`opening ${path}`, error);
      this.#deps.report(`“${fileName(path)}” could not be opened.`, null);
      return { shown: false };
    }
    shown = { open, inode, win: null, userClose: false, discards: false };
    return this.#show(shown, after);
  }

  /** Open `invite` in a window, or bring forward the window already in its
   *  session. One session, one window: a second Session on the same room in
   *  one page shares the transport's room (Trystero hands back the joined
   *  room), and its handlers replace the first's, so the first window stops
   *  hearing the session. */
  async #join(invite: string, rethrow = false): Promise<boolean> {
    if (!this.#spec.share || this.#signal.aborted) return false;
    const key = inviteSecret(invite);
    if (key !== null) {
      const showing = [...this.#shown].find(
        (s) =>
          s.win &&
          !s.win.isClosed() &&
          s.open.session()?.state !== "left" &&
          inviteSecret(s.open.session()?.invite ?? "") === key,
      );
      if (showing?.win) {
        const state = showing.open.session()?.state;
        if (showing.inode !== null || state === "connected" || state === "connecting") {
          this.#deps.reshow(showing.win);
          return true;
        }
        // A peer's copy whose session died (the host gone, the link lost):
        // the invite joins afresh. The old session is left first, so the
        // new one gets a room of its own, and its window closes.
        await showing.open.detachSession();
        this.#deps.pressCloseBox(showing.win);
      }
      const under = this.#joining.get(key);
      if (under) return settle(under, rethrow);
      const joined = this.#joinNow(invite).finally(() => this.#joining.delete(key));
      this.#joining.set(key, joined);
      return settle(joined, rethrow);
    }
    return settle(this.#joinNow(invite), rethrow);
  }

  async #joinNow(invite: string): Promise<Opened> {
    let session: Session;
    try {
      session = await this.#deps.join(invite, this.#sessionOptions());
    } catch (error) {
      logFailure(`joining ${invite}`, error);
      this.#deps.report("The invite could not be opened.", null);
      return { shown: false };
    }
    let shown: Shown | null = null;
    const open = openSharedDocument({ type: this.type, content: this.#content() }, session, {
      share: this.#shareHooks(),
      window: {
        // A peer's copy has no file: no document chrome.
        frame: () => {
          this.#checkAttachable(shown);
          return {
            label: documentTitle(open.document.path) || "Connecting…",
            document: false,
            documentIcon: null,
          };
        },
        attached: (win) => {
          this.#attach(this.#checkAttachable(shown), win);
        },
      },
    });
    this.#detachWhenLeft(open, session);
    shown = { open, inode: null, win: null, userClose: false, discards: false };
    // Its title is the host's document, once the host has said it.
    open.document.onShareChange(() => {
      const win = shown.win;
      if (win && !win.isClosed()) win.title(documentTitle(open.document.path) || "Connecting…");
    });
    return this.#show(shown);
  }

  /** Ask the program for a window for `shown`'s document: whether one
   *  showed it. A handler that failed or made none leaves nothing open; a
   *  failure is the result's (`settle` decides who hears it). */
  async #show(shown: Shown, after?: (e: DocumentOpen) => void): Promise<Opened> {
    this.#shown.add(shown);
    const handler = this.#onOpen;
    let failure: { error: unknown } | null = null;
    try {
      if (!handler)
        throw new YoreError("Nothing answers the document kind's onOpen.", "NO_HANDLER");
      await handler({ document: shown.open.document });
    } catch (error) {
      failure = { error };
    }
    // The window is already shown: a callback that throws is logged, and
    // does not turn a shown document into a failed create().
    if (!failure && after && shown.win && !shown.win.isClosed()) {
      try {
        after({ document: shown.open.document });
      } catch (error) {
        logFailure("create callback", error);
      }
    }
    const win = shown.win;
    if (win && !win.isClosed()) return failure ? { shown: true, failure } : { shown: true };
    if (!win) {
      this.#shown.delete(shown);
      await shown.open.close();
    }
    return failure ? { shown: false, failure } : { shown: false };
  }

  /** `shown`, when a window may be made with its document now: it is open
   *  and no window that has not closed shows it. Refused otherwise — before
   *  the window is built (its frame asks first). */
  #checkAttachable(shown: Shown | null): Shown {
    if (!shown || !this.#shown.has(shown))
      throw new YoreError(
        "This document was closed: a window can no longer show it.",
        "DOCUMENT_CLOSED",
      );
    if (shown.win && !shown.win.isClosed())
      throw new YoreError(
        "This document is already shown in a window: a document shows in one window.",
        "DOCUMENT_SHOWN",
      );
    return shown;
  }

  // ── A window shows a document ────────────────────────────────────────────

  #attach(shown: Shown, win: Window): void {
    shown.win = win;
    const { open, inode } = shown;
    win.title(this.#title(open.document.path) || "Connecting…");
    if (inode) {
      // A file's window carries the document chrome (its doc.* commands),
      // its Undo/Redo, History and Revert to ▸: the document's own history,
      // over its value.
      this.#deps.install(win, {
        cfg: this.#cfg,
        inode,
        history: open.history,
        revert: open.revert,
      });
      if (this.#spec.share) this.#addShareCommand(win, open);
    }
    // It goes as its window starts to leave (still on its desktop, so a
    // draft the user closed goes by the chrome's rule), or when the window
    // is disposed without leaving.
    this.#deps.onLeave(win, () => {
      this.#teardown(shown, win);
    });
    win.own(() => {
      this.#teardown(shown, win);
    });
  }

  /** `win` leaves: what is pending is written, the file is let go, then a
   *  draft the user closed goes as the chrome decided (untouched, deleted;
   *  edited, to the Trash after the chrome asked) — read from the window
   *  now, while it is still mounted. */
  #teardown(shown: Shown, win: Window): void {
    if (shown.win !== win || !this.#shown.has(shown)) return;
    this.#shown.delete(shown);
    const key = shown.userClose && win.lifecycle === "mounted" ? this.#deps.instanceKey(win) : null;
    const edited = key !== null && this.#deps.isEdited(win);
    void (async () => {
      try {
        await shown.open.close();
      } catch (error) {
        logFailure(`saving ${shown.open.document.path}`, error);
        if (!shown.discards) {
          this.#deps.report(`“${shown.open.document.name}” could not be saved.`, null);
          return;
        }
      }
      if (key === null) return;
      const path = await this.#deps.pathFor(key).catch(() => null);
      if (!path || !this.#deps.isDraftPath(this.#cfg, path)) return;
      try {
        await this.#deps.removeDraft(path, key, edited);
      } catch (error) {
        logFailure(`removing ${path}`, error);
        this.#deps.report(`The draft “${fileName(path)}” could not be removed.`, null);
      }
    })();
  }

  #content(): DocumentContent {
    return this.#spec.content === "json" ? "json" : "text";
  }

  // ── Export ▸ ─────────────────────────────────────────────────────────────

  #export(win: Window, format: string): Promise<unknown> {
    const shown = this.#byWindow(win);
    if (!shown) return Promise.reject(new Error("The window has no document."));
    return buildDocumentExport(this.#content(), shown.open.document.value, format, {
      answers: (f) => this.#deps.answersExport(f),
      call: (name, value) => this.#deps.askExport(name, value),
      pdf: (text) => this.#deps.pdf(text),
    });
  }

  // ── YoreLink (G7.3): the host's window keeps its file; everyone who opens
  // the invite gets a peer's copy, read only until the host is there ─────

  #sessionOptions() {
    const scheme = this.#spec.scheme || undefined;
    return { ...(scheme ? { scheme } : {}), signal: this.#signal, program: this.#program };
  }

  #windowOf(open: OpenDocument): Window | null {
    for (const s of this.#shown) if (s.open === open && s.win && !s.win.isClosed()) return s.win;
    return null;
  }

  /** The document stops being shared once its session is left (Stop or
   *  Leave in the invite window). */
  #detachWhenLeft(open: OpenDocument, session: Session): void {
    session.onStatusChange((status) => {
      if (status.state === "left" && open.session() === session) void open.detachSession();
    });
  }

  #shareHooks(): DocumentShareHooks {
    const hooks: DocumentShareHooks = {
      share: async (open) => {
        if (!this.#spec.share) throw new Error("These documents are not shared.");
        if (open.session()) {
          hooks.showShareInfo(open);
          return;
        }
        const session = await this.#deps.host({
          name: open.document.name,
          ...this.#sessionOptions(),
        });
        if (this.#signal.aborted) return void session.leave();
        open.attachSession(session);
        this.#detachWhenLeft(open, session);
        // The file's history names everyone who took part.
        session.onMembersChange(() => {
          const win = this.#windowOf(open);
          if (win && open.session() === session)
            this.#deps.noteParticipants(
              win,
              session.members().map((m) => ({ name: m.name, pubkey: m.pubkey ?? undefined })),
            );
        });
        await this.#deps.showInvite(session, this.#windowOf(open));
      },
      // Leaving the session takes its invite window with it.
      stopSharing: (open) => open.detachSession(),
      showShareInfo: (open) => {
        const session = open.session();
        if (!session) return;
        this.#deps.toggleInvite(session, this.#windowOf(open));
      },
    };
    return hooks;
  }

  /** YoreLink… / Stop YoreLink on a file's window; a peer leaves a session
   *  by closing its window. */
  #addShareCommand(win: Window, open: OpenDocument): void {
    const hooks = this.#shareHooks();
    const share = new Command(DOCUMENT_SHARE_COMMAND, "YoreLink…")
      .icon("handshake")
      .group("Share")
      .onRun(() => {
        void (open.session() ? hooks.stopSharing(open) : hooks.share(open)).catch(
          (error: unknown) => {
            logFailure("YoreLink", error);
            this.#deps.report(`“${open.document.name}” could not be shared.`, win);
          },
        );
      });
    const relabel = () => share.label(open.session() ? "Stop YoreLink" : "YoreLink…");
    open.document.onShareChange(() => {
      if (!win.isClosed()) relabel();
    });
    relabel();
    win.addCommand(share);
  }
}
