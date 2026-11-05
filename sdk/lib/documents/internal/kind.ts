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
import {
  claimIntents,
  programSpec,
  type Program,
  type ProgramIntent,
} from "../../../system/program/internal/program.ts";
import {
  buildDocumentExport,
  openDocumentFile,
  openSharedDocument,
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

/**
 * A kind of document, as a program declares it (`Documents.kind`).
 *
 * `label` names its folders: drafts are kept in `/Home/Library/<label>/Drafts`
 * and saved documents in `/Home/Documents/<label>`.
 */
export interface DocumentKindSpec {
  /** The file type its documents are written with (a `.notes` file: `"notes"`). */
  readonly type: string;
  /** Its folders' name ("Notes"): no slashes. */
  readonly label: string;
  /** The glyph its files and windows show (`"book"`, without `px-`), or null. */
  readonly icon?: string | null;
  /** How a file holds the document's value: `"text"` (a String, the default) or `"json"` (a Map or List). */
  readonly content?: DocumentContent | null;
  /** Export ▸ formats (`"txt"`, `"md"`, `"html"`, `"pdf"`): each is `Program.onExport`'s, a text document's own text, or a PDF of either. */
  readonly exports?: readonly string[] | null;
  /** Whether its windows offer YoreLink…: share the document live. Needs `scheme`. */
  readonly share?: boolean | null;
  /** The URL scheme its invites open with (the program's app's). */
  readonly scheme?: string | null;
}

/** How the launch opens documents (`DocumentKind.start`). */
export interface DocumentStartOptions {
  /** With no file to open, reopen the drafts it left, else make a new one (true, the default). False: only the files it was launched with. */
  readonly drafts?: boolean | null;
}

/** The kind wants a window for a document (`DocumentKind.onOpen`). */
export interface DocumentOpen {
  /** The document to show: make a window with `{"document": e.document}` and show it. */
  readonly document: WindowDocument;
}

/** What a document kind uses of the desktop (documents.ts binds them). */
export interface KindDeps extends Omit<DocumentFileDeps, "isDraftPath"> {
  /** The inode of the file at `path`, or null. */
  inodeOf(path: string): Promise<string | null>;
  createDraft(cfg: DocumentCfg): Promise<string>;
  restoreDrafts(cfg: DocumentCfg): Promise<number>;
  isDraftPath(cfg: DocumentCfg, path: string): boolean;
  /** Remove a draft the user closed: an edited one to the Trash. */
  removeDraft(path: string, edited: boolean): Promise<void>;
  /** Give `win` the document chrome for the file `inode`, its history and revert. */
  install(
    win: Window,
    doc: { cfg: DocumentCfg; inode: string; history: DocumentHistory; revert: DocumentRevert },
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
  noteParticipants(win: Window, people: SessionParticipant[]): void;
  /** Whether the program answers exports as `format` now, and asking it. */
  answersExport(format: string): boolean;
  askExport(format: string, value: JsonValue): Promise<JsonValue>;
  pdf(text: string): Promise<unknown>;
  /** Tell the user something went wrong (`win`: where it happened). */
  report(message: string, win: Window | null): void;
}

/** A window's title for a document: its file's name, without the extension. */
export function documentTitle(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
  return make(program, spec, signal, deps);
}

/** One open document and the window showing it. */
interface Shown {
  readonly open: OpenDocument;
  /** The file's inode (null: a peer's copy of a shared document). */
  readonly inode: string | null;
  win: Window | null;
  /** The user closed the window and the chrome accepted: its draft goes. */
  userClose: boolean;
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
  #onOpen: ((e: DocumentOpen) => void | Promise<void>) | null = null;
  readonly #shown = new Set<Shown>();
  /** Opens of one file under way, by inode: a second ask shares the first. */
  readonly #opening = new Map<string, Promise<boolean>>();
  /** What the launch asked to open, until `start` opens it; null after. */
  #launched: { paths: string[]; joins: string[] } | null = { paths: [], joins: [] };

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
    const formats = [...(spec.exports ?? [])];
    this.#cfg = {
      type: spec.type,
      appLabel: spec.label,
      ...(icon ? { fileIcon: icon } : {}),
      draftBody: { type: spec.type, creator: this.#creator(), body: "" },
      open: (path) => this.#openFile(path),
      ...(formats.length
        ? { exporter: { formats, build: (win, format) => this.#export(win, format) } }
        : {}),
      // The chrome accepted a close of the window (its close box, the draft
      // question answered): its draft goes once the window has gone, as the
      // chrome decided. A close the program makes keeps the draft.
      beforeClose: (win) => {
        const shown = this.#byWindow(win);
        if (shown) shown.userClose = true;
      },
    };
    claimIntents(program, (intent) => this.#claim(intent), signal);
  }

  /** The type its files are written with. */
  get type(): string {
    return this.#spec.type;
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
   * The latest handler is the one asked.
   */
  onOpen(handler: (e: DocumentOpen) => void | Promise<void>): void {
    this.#onOpen = handler;
  }

  /**
   * Shows the file at `path`: raises the window that shows it already, else
   * opens it and asks `onOpen` for a window. False when it could not.
   */
  open(path: string): Promise<boolean> {
    return this.#openFile(path);
  }

  /** Opens an invite someone sent (`<scheme>:join?…`) in a window of its own: a peer's copy, with no file, read only until the host is there. False when it could not. */
  join(invite: string): Promise<boolean> {
    return this.#join(invite);
  }

  /**
   * The launch: opens the files the program was launched with (and the
   * invites), else — unless `options.drafts` is false — the drafts it left,
   * else a new draft. Files asked for after this open at once.
   */
  async start(options: DocumentStartOptions = {}): Promise<void> {
    const launched = this.#launched ?? { paths: [], joins: [] };
    this.#launched = null;
    for (const path of launched.paths) await this.#openFile(path);
    for (const invite of launched.joins) await this.#join(invite);
    if (launched.paths.length + launched.joins.length > 0 || options.drafts === false) return;
    if ((await this.#deps.restoreDrafts(this.#cfg)) > 0) return;
    await this.#openFile(await this.#deps.createDraft(this.#cfg));
  }

  // ── Launch intents: files to open, and invites, are the kind's ─────────

  #claim(intent: ProgramIntent): boolean {
    if (intent.kind === "open") {
      if (this.#launched) this.#launched.paths.push(...intent.paths);
      else for (const path of intent.paths) void this.#openFile(path);
      return true;
    }
    if (intent.kind === "url" && this.#spec.share && intent.rest.startsWith("join?")) {
      if (this.#launched) this.#launched.joins.push(intent.url);
      else void this.#join(intent.url);
      return true;
    }
    return false;
  }

  #creator(): string {
    return programSpec(this.#program).app || programSpec(this.#program).title;
  }

  #byWindow(win: Window): Shown | null {
    for (const shown of this.#shown) if (shown.win === win) return shown;
    return null;
  }

  // ── Opening ──────────────────────────────────────────────────────────────

  async #openFile(path: string): Promise<boolean> {
    if (this.#signal.aborted) return false;
    const inode = await this.#deps.inodeOf(path).catch(() => null);
    if (!inode) return false;
    const showing = [...this.#shown].find((s) => s.inode === inode && s.win && !s.win.isClosed());
    if (showing?.win) {
      this.#deps.reshow(showing.win);
      return true;
    }
    const under = this.#opening.get(inode);
    if (under) return under;
    const opened = this.#openNow(path, inode).finally(() => this.#opening.delete(inode));
    this.#opening.set(inode, opened);
    return opened;
  }

  async #openNow(path: string, inode: string): Promise<boolean> {
    let shown: Shown | null = null;
    let open: OpenDocument;
    try {
      open = await openDocumentFile(
        {
          ...this.#deps,
          isDraftPath: (p) => this.#deps.isDraftPath(this.#cfg, p),
          // Only once its window is on the desktop: what a window's Load
          // sets (an empty draft filled in) is the document's first value,
          // not the user's edit. Marked then, an untouched draft asked
          // "Delete this draft?".
          markEdited: (win) => {
            if (this.#deps.onDesktop(win)) this.#deps.markEdited(win);
          },
        },
        { type: this.#spec.type, content: this.#content() },
        this.#creator(),
        inode,
        () => (shown?.win && !shown.win.isClosed() ? shown.win : null),
        {
          onGone: () => {
            if (shown?.win && !shown.win.isClosed()) this.#deps.pressCloseBox(shown.win);
          },
          onPath: (next) => {
            if (shown?.win && !shown.win.isClosed()) shown.win.title(documentTitle(next));
          },
          share: this.#shareHooks(),
          window: {
            frame: () => ({
              label: documentTitle(open.document.path),
              document: true,
              documentIcon: this.#spec.icon ? `px-${this.#spec.icon}` : null,
            }),
            attached: (win) => shown && this.#attach(shown, win),
          },
        },
      );
    } catch (error) {
      this.#deps.report(`${path} could not be opened: ${errorText(error)}`, null);
      return false;
    }
    shown = { open, inode, win: null, userClose: false };
    return this.#show(shown);
  }

  async #join(invite: string): Promise<boolean> {
    if (!this.#spec.share || this.#signal.aborted) return false;
    let session: Session;
    try {
      session = await this.#deps.join(invite, this.#sessionOptions());
    } catch (error) {
      this.#deps.report(`The invite could not be opened: ${errorText(error)}`, null);
      return false;
    }
    let shown: Shown | null = null;
    const open = openSharedDocument({ type: this.#spec.type, content: this.#content() }, session, {
      share: this.#shareHooks(),
      window: {
        // A peer's copy has no file: no document chrome.
        frame: () => ({
          label: documentTitle(open.document.path) || "Connecting…",
          document: false,
          documentIcon: null,
        }),
        attached: (win) => shown && this.#attach(shown, win),
      },
    });
    this.#detachWhenLeft(open, session);
    shown = { open, inode: null, win: null, userClose: false };
    // Its title is the host's document, once the host has said it.
    open.document.onShareChange(() => {
      const win = shown?.win;
      if (win && !win.isClosed()) win.title(documentTitle(open.document.path) || "Connecting…");
    });
    return this.#show(shown);
  }

  /** Ask the program for a window for `shown`'s document: whether one
   *  showed it. A handler that failed or made none leaves nothing open. */
  async #show(shown: Shown): Promise<boolean> {
    this.#shown.add(shown);
    const handler = this.#onOpen;
    try {
      if (!handler) throw new Error("Nothing answers onOpen.");
      await handler({ document: shown.open.document });
    } catch {
      // The program reports its own handler's failure.
    }
    const win = shown.win;
    if (win && !win.isClosed()) return true;
    if (!win) {
      this.#shown.delete(shown);
      await shown.open.close();
    }
    return false;
  }

  // ── A window shows a document ────────────────────────────────────────────

  #attach(shown: Shown, win: Window): void {
    // A later window made with the document speaks for it from now on.
    shown.win = win;
    const { open, inode } = shown;
    win.title(documentTitle(open.document.path) || "Connecting…");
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
    this.#deps.onLeave(win, () => this.#teardown(shown, win));
    win.own(() => this.#teardown(shown, win));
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
      await shown.open.close();
      if (key === null) return;
      const path = await this.#deps.pathFor(key).catch(() => null);
      if (!path || !this.#deps.isDraftPath(this.#cfg, path)) return;
      try {
        await this.#deps.removeDraft(path, edited);
      } catch (error) {
        this.#deps.report(`The draft could not be removed: ${errorText(error)}`, null);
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
        if (open.session()) return hooks.showShareInfo(open);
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
        await session.showInvite(this.#windowOf(open));
      },
      // Leaving the session takes its invite window with it.
      stopSharing: (open) => open.detachSession(),
      showShareInfo: (open) => {
        const session = open.session();
        if (!session) return;
        if (session.inviteShowing) void session.hideInvite();
        else void session.showInvite(this.#windowOf(open));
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
          (error: unknown) => this.#deps.report(`YoreLink: ${errorText(error)}`, win),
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
