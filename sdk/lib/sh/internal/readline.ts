// sdk/lib/sh/internal/readline.js — the shell's interactive line editor (§10.7 of
// docs/terminal.md). At the prompt the shell puts the tty in RAW mode and runs
// this: it's what makes the prompt "interactive" (the cooked line-discipline,
// sdk/system/kernel/internal/tty/line-discipline.js, is for *programs* that read lines, not the
// prompt). A pure, DOM-free byte→line state machine: feed it raw input bytes,
// it emits echo/redraw bytes via the injected `write`, and resolves `read()`
// with the finished command (or null on EOF). Editing logic is unit-testable
// headless by feeding bytes and asserting the returned line.
//
// v1 features: insert + backspace + delete, cursor motion (←/→, ^A/^B home,
// ^E/^F end), history (↑/↓, persisted by the caller's array), kill/yank
// (^K/^U/^W/^Y), ^L clear, ^R reverse-search, Tab completion (injected
// candidate provider), multi-line continuation (Enter on an incomplete command
// → PS2, via the injected `accept` predicate), ^C (discard line), ^D (EOF on
// empty / delete-forward otherwise).
//
// Multi-line is accumulated a physical line at a time (prior lines aren't
// re-edited in v1), so the editor only ever repaints ONE visual line — keeping
// the redraw simple.

const enc = new TextEncoder();
const dec = new TextDecoder();

const isWordChar = (ch: string) => /[A-Za-z0-9_]/.test(ch);
const commonPrefix = (strs: string[]) => {
  if (strs.length === 0) return "";
  let p = strs[0];
  for (const s of strs) {
    while (!s.startsWith(p)) p = p.slice(0, -1);
    if (p === "") break;
  }
  return p;
};

type CompletionResult = { start: number; end: number; candidates: string[] };

/** Duck-types a thenable the same way the pre-typing code did (`typeof
 * res.then === "function"`) rather than `instanceof Promise`, so an async
 * `complete` callback that resolves to a non-native promise still routes
 * through the async path. */
function isThenable(
  v: CompletionResult | Promise<CompletionResult>,
): v is Promise<CompletionResult> {
  return (
    typeof v === "object" && v !== null && typeof (v as { then?: unknown }).then === "function"
  );
}

export class Readline {
  readonly #inputDecoder = new TextDecoder();
  _write: (bytes: Uint8Array) => void;
  _prompt: string | (() => string);
  _ps2: string;
  _history: string[];
  _accept: (text: string) => boolean;
  _complete: (text: string, cursor: number) => CompletionResult | Promise<CompletionResult>;
  _line: string;
  _cursor: number;
  _acc: string[];
  _kill: string;
  _histIdx: number;
  _draft: string;
  _resolver: ((v: string | null) => void) | null;
  _queue: (string | null)[];
  _esc: string;
  _search: { query: string; idx: number } | null;
  _promptPending: boolean;

  /**
   * @param {{
   *   write: (bytes: Uint8Array) => void,
   *   prompt?: string | (() => string),
   *   ps2?: string,
   *   history?: string[],
   *   accept?: (text: string) => boolean,   // is the buffer a complete command?
   *   complete?: (text: string, cursor: number) =>
   *     ({ start: number, end: number, candidates: string[] }
   *      | Promise<{ start: number, end: number, candidates: string[] }>),
   * }} opts
   */
  constructor(opts: {
    write: (bytes: Uint8Array) => void;
    prompt?: string | (() => string);
    ps2?: string;
    history?: string[];
    accept?: (text: string) => boolean; // is the buffer a complete command?
    complete?: (
      text: string,
      cursor: number,
    ) =>
      | { start: number; end: number; candidates: string[] }
      | Promise<{ start: number; end: number; candidates: string[] }>;
  }) {
    this._write = opts.write;
    this._prompt = opts.prompt ?? "$ ";
    this._ps2 = opts.ps2 ?? "> ";
    this._history = opts.history ?? [];
    this._accept = opts.accept ?? (() => true);
    this._complete = opts.complete ?? (() => ({ start: 0, end: 0, candidates: [] }));

    this._line = "";
    this._cursor = 0;
    this._acc = []; // accepted-but-incomplete prior physical lines
    this._kill = "";
    this._histIdx = this._history.length;
    this._draft = "";

    // pending read() resolution + completed-line queue (tty-style)
    /** @type {((v: string|null) => void)|null} */
    this._resolver = null;
    /** @type {(string|null)[]} */
    this._queue = [];

    // escape-sequence decoder state
    this._esc = ""; // accumulated bytes after ESC

    // reverse-search state
    this._search = null; // { query, idx } when in ^R mode

    // The next interactive read() must paint a prompt (true at startup and
    // after each submitted line). Deferring the paint to read() — i.e. until
    // the shell is actually back at the prompt — keeps the prompt AFTER the
    // submitted command's output, and lets a live prompt() (cwd) reflect
    // changes the command made (cd).
    this._promptPending = true;
  }

  /** Read the next command. The editor maintains its line buffer continuously
   * (so a whole pasted/queued chunk edits correctly across submits); read()
   * just hands back the next finished line, painting the prompt only when it
   * actually begins an interactive wait. */
  read() {
    if (this._queue.length > 0) return Promise.resolve(this._queue.shift() ?? null);
    if (this._promptPending) {
      this._promptPending = false;
      // Type-ahead may already have edited the next line (echoed via
      // _repaint, which paints its own prompt) — repaint in full then;
      // otherwise just paint the fresh prompt.
      if (this._line) this._repaint();
      else this._paintPrompt();
    }
    return new Promise<string | null>((resolve) => {
      this._resolver = resolve;
    });
  }

  /** Feed raw input bytes from the terminal. */
  feed(bytes: Uint8Array<ArrayBufferLike>) {
    // Terminal input is UTF-8, and a write can end inside a code point.
    // Decode before editing; treating each byte as a character corrupts IME
    // commits and paste before the command ever reaches the shell.
    for (const char of this.#inputDecoder.decode(bytes, { stream: true }))
      this._input(char.codePointAt(0)!);
  }

  // ── internals ──────────────────────────────────────────────────────────

  _reset() {
    this._line = "";
    this._cursor = 0;
    this._acc = [];
    this._histIdx = this._history.length;
    this._draft = "";
    this._search = null;
  }

  _emit(str: string) {
    this._write(enc.encode(str));
  }

  _promptStr() {
    if (this._acc.length > 0) return this._ps2;
    return typeof this._prompt === "function" ? this._prompt() : this._prompt;
  }

  _paintPrompt() {
    this._emit(this._promptStr());
  }

  /** Repaint the current visual line: CR, clear-to-end, prompt+line, then
   * position the cursor. */
  _repaint() {
    if (this._search) return this._repaintSearch();
    this._emit("\r\x1b[K" + this._promptStr() + this._line);
    const back = this._line.length - this._cursor;
    if (back > 0) this._emit(`\x1b[${back}D`);
  }

  _deliver(value: string | null) {
    if (this._resolver) {
      const r = this._resolver;
      this._resolver = null;
      r(value);
    } else {
      this._queue.push(value);
    }
  }

  _input(b: number) {
    if (this._esc !== "") return this._escByte(b); // mid escape-sequence
    // In reverse-search, route everything (incl. ESC, which cancels) to the
    // search handler before the escape decoder can swallow it.
    if (this._search) return this._searchByte(b);
    if (b === 0x1b) return this._escByte(b); // start of an escape sequence
    switch (b) {
      case 0x0d: // CR
      case 0x0a: // LF
        return this._enter();
      case 0x7f: // DEL
      case 0x08: // ^H
        return this._backspace();
      case 0x03: // ^C
        return this._interrupt();
      case 0x04: // ^D
        return this._eofOrDelete();
      case 0x01: // ^A
        return this._moveTo(0);
      case 0x05: // ^E
        return this._moveTo(this._line.length);
      case 0x02: // ^B
        return this._moveTo(this._cursor - 1);
      case 0x06: // ^F
        return this._moveTo(this._cursor + 1);
      case 0x0b: // ^K kill to end
        this._kill = this._line.slice(this._cursor);
        this._line = this._line.slice(0, this._cursor);
        return this._repaint();
      case 0x15: // ^U kill to start
        this._kill = this._line.slice(0, this._cursor);
        this._line = this._line.slice(this._cursor);
        this._cursor = 0;
        return this._repaint();
      case 0x17: // ^W kill word back
        return this._killWord();
      case 0x19: // ^Y yank
        return this._insert(this._kill);
      case 0x0c: // ^L clear screen
        this._emit("\x1b[2J\x1b[H");
        return this._repaint();
      case 0x12: // ^R reverse search
        return this._startSearch();
      case 0x09: // Tab
        return this._tab();
      default:
        if (b >= 0x20) return this._insert(String.fromCodePoint(b));
    }
  }

  _escByte(b: number) {
    if (b === 0x1b) {
      this._esc = "\x1b";
      return;
    }
    this._esc += String.fromCharCode(b);
    // Wait for an introducer then a final byte.
    if (this._esc === "\x1b[" || this._esc === "\x1bO") return;
    const seq = this._esc;
    const final = String.fromCharCode(b);
    if (/[A-Za-z~]/.test(final)) {
      this._esc = "";
      this._escSeq(seq);
    } else if (this._esc.length > 6) {
      this._esc = ""; // give up on a runaway sequence
    }
  }

  _escSeq(seq: string) {
    switch (seq) {
      case "\x1b[A":
      case "\x1bOA":
        return this._history0(-1); // up
      case "\x1b[B":
      case "\x1bOB":
        return this._history0(1); // down
      case "\x1b[C":
      case "\x1bOC":
        return this._moveTo(this._cursor + 1); // right
      case "\x1b[D":
      case "\x1bOD":
        return this._moveTo(this._cursor - 1); // left
      case "\x1b[H":
      case "\x1bOH":
        return this._moveTo(0);
      case "\x1b[F":
      case "\x1bOF":
        return this._moveTo(this._line.length);
      case "\x1b[3~":
        return this._deleteForward();
    }
  }

  _moveTo(pos: number) {
    this._cursor = Math.max(0, Math.min(this._line.length, pos));
    this._repaint();
  }

  _insert(str: string) {
    if (!str) return;
    this._line = this._line.slice(0, this._cursor) + str + this._line.slice(this._cursor);
    this._cursor += str.length;
    this._repaint();
  }

  _backspace() {
    if (this._cursor === 0) return;
    this._line = this._line.slice(0, this._cursor - 1) + this._line.slice(this._cursor);
    this._cursor--;
    this._repaint();
  }

  _deleteForward() {
    if (this._cursor >= this._line.length) return;
    this._line = this._line.slice(0, this._cursor) + this._line.slice(this._cursor + 1);
    this._repaint();
  }

  _killWord() {
    let i = this._cursor;
    while (i > 0 && !isWordChar(this._line[i - 1])) i--;
    while (i > 0 && isWordChar(this._line[i - 1])) i--;
    this._kill = this._line.slice(i, this._cursor);
    this._line = this._line.slice(0, i) + this._line.slice(this._cursor);
    this._cursor = i;
    this._repaint();
  }

  _enter() {
    const full = [...this._acc, this._line].join("\n");
    if (this._accept(full)) {
      this._emit("\r\n");
      if (full.trim() !== "") this._history.push(full);
      // Reset to a fresh line so any further bytes in the same feed edit the
      // next command rather than this one — but do NOT paint the next prompt
      // here: the delivered command hasn't produced its output yet, so an
      // eager prompt would land BEFORE the command's output ("/Home $ ls" →
      // "/Home $ Apps Home …"). The next read() paints it instead.
      this._reset();
      this._promptPending = true;
      this._deliver(full);
      return;
    }
    // Incomplete → continuation line.
    this._acc.push(this._line);
    this._line = "";
    this._cursor = 0;
    this._emit("\r\n");
    this._paintPrompt();
  }

  _interrupt() {
    this._emit("^C\r\n");
    this._line = "";
    this._cursor = 0;
    this._acc = [];
    this._histIdx = this._history.length;
    this._paintPrompt();
  }

  _eofOrDelete() {
    if (this._line.length === 0 && this._acc.length === 0) {
      this._emit("\r\n");
      this._deliver(null); // EOF
      return;
    }
    this._deleteForward();
  }

  _history0(dir: number) {
    if (this._history.length === 0) return;
    if (this._histIdx === this._history.length) this._draft = this._line;
    const next = this._histIdx + dir;
    if (next < 0 || next > this._history.length) return;
    this._histIdx = next;
    this._line = next === this._history.length ? this._draft : this._history[next];
    this._cursor = this._line.length;
    this._repaint();
  }

  _tab() {
    // `complete` may be sync (command names) or async (path completion lists
    // the VFS). Keep the sync path fully synchronous; for the async one, snapshot
    // the line and bail if it moved underneath us before the promise resolved.
    const res = this._complete(this._line, this._cursor);
    if (isThenable(res)) {
      const lineAtCall = this._line;
      const cursorAtCall = this._cursor;
      void res.then((r) => {
        if (this._line !== lineAtCall || this._cursor !== cursorAtCall) return;
        this._applyCompletion(r);
      });
      return;
    }
    this._applyCompletion(res);
  }

  /** @param {{ start: number, end: number, candidates: string[] }} res */
  _applyCompletion(res: { start: number; end: number; candidates: string[] }) {
    if (!res) return;
    const { start, end, candidates } = res;
    if (!candidates || candidates.length === 0) return;
    const fragment = this._line.slice(start, end);
    if (candidates.length === 1) {
      // A directory candidate ends in `/` — no trailing space, so the next Tab
      // can descend into it; everything else gets the usual word-ending space.
      const suffix = candidates[0].endsWith("/") ? "" : " ";
      this._replaceRange(start, end, candidates[0] + suffix);
      return;
    }
    const lcp = commonPrefix(candidates);
    if (lcp.length > fragment.length) {
      this._replaceRange(start, end, lcp);
    } else {
      this._emit("\r\n" + candidates.join("  ") + "\r\n");
      this._repaint();
    }
  }

  _replaceRange(start: number, end: number, text: string) {
    this._line = this._line.slice(0, start) + text + this._line.slice(end);
    this._cursor = start + text.length;
    this._repaint();
  }

  // ── reverse search (^R) ────────────────────────────────────────────────

  _startSearch() {
    this._search = { query: "", idx: this._history.length - 1 };
    this._searchFind(this._history.length - 1);
    this._repaintSearch();
  }

  _searchFind(from: number) {
    const search = this._search;
    if (!search) return false;
    const q = search.query;
    for (let i = from; i >= 0; i--) {
      if (this._history[i].includes(q)) {
        search.idx = i;
        this._line = this._history[i];
        this._cursor = this._line.length;
        return true;
      }
    }
    return false;
  }

  _repaintSearch() {
    const search = this._search;
    if (!search) return;
    const match = search.idx >= 0 ? this._line : "";
    this._emit(`\r\x1b[K(reverse-i-search)\`${search.query}': ${match}`);
  }

  _searchByte(b: number) {
    const search = this._search;
    if (!search) return;
    if (b === 0x12) {
      // ^R again → next older match
      this._searchFind(search.idx - 1);
      return this._repaintSearch();
    }
    if (b === 0x0d || b === 0x0a) {
      // accept the match into the editor
      this._search = null;
      return this._enter();
    }
    if (b === 0x07 || b === 0x1b || b === 0x03) {
      // ^G / ESC / ^C → cancel
      this._search = null;
      this._line = "";
      this._cursor = 0;
      return this._repaint();
    }
    if (b === 0x7f || b === 0x08) {
      search.query = search.query.slice(0, -1);
      this._searchFind(this._history.length - 1);
      return this._repaintSearch();
    }
    if (b >= 0x20) {
      search.query += String.fromCodePoint(b);
      this._searchFind(this._history.length - 1);
      return this._repaintSearch();
    }
  }
}

/** Convenience factory. */
export function createReadline(opts: ConstructorParameters<typeof Readline>[0]) {
  return new Readline(opts);
}

/** Decode a Uint8Array of editor output (handy for tests). */
export function decodeEcho(bytes: AllowSharedBufferSource) {
  return dec.decode(bytes);
}
