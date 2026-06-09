// LineDiscipline — the cooked/raw editing layer of a tty (§7.2 of
// docs/terminal.md). A pure, DOM-free, timer-free state machine: feed it the
// bytes a user types at the terminal (`write`), and it emits — via the
// callbacks you supply — echo bytes (drawn back on the terminal), completed
// input lines (handed to the process's stdin), signals (^C/^Z/^\), and EOF
// (^D). Prime `bun test` material; the Pty (pty.js) wires it to Streams.
//
// Two modes (termios-style flags, individually overridable):
//   canonical (ICANON) — buffer a line, handle Backspace/^U/^W, echo edits,
//                        deliver the whole line on Enter. The shell reads
//                        cooked lines this way; a `read` builtin too.
//   raw                — byte-for-byte passthrough, no echo, no line buffer.
//                        A full-screen program (vi) or the shell's own
//                        readline takes over editing and reads bytes live.
//   echo (ECHO)         — echo typed bytes back (off for password reads).
//   isig (ISIG)         — turn control chars into signals (on in canonical,
//                        off in raw by default).
//
// Control characters (the termios c_cc subset we honor; configurable):
//   ^C 0x03  INTR   -> SIGINT      ^D 0x04  EOF   -> deliver line / EOF
//   ^Z 0x1a  SUSP   -> SIGTSTP     ^\ 0x1c  QUIT  -> SIGQUIT
//   0x7f/0x08 ERASE -> erase char  ^U 0x15  KILL  -> erase line
//   ^W 0x17  WERASE -> erase word  \r/\n          -> deliver line

const CC = {
  INTR: 0x03, // ^C
  EOF: 0x04, // ^D
  ERASE: 0x7f, // DEL
  ERASE_BS: 0x08, // ^H (also backspace)
  KILL: 0x15, // ^U
  WERASE: 0x17, // ^W
  SUSP: 0x1a, // ^Z
  QUIT: 0x1c, // ^\
  CR: 0x0d, // \r
  LF: 0x0a, // \n
};

const SPACE = 0x20;
const enc = new TextEncoder();

/** @typedef {{ canonical?: boolean, echo?: boolean, isig?: boolean }} Termios */

export class LineDiscipline {
  /**
   * @param {{
   *   onEcho?: (b: Uint8Array) => void,   // bytes to draw back on the terminal
   *   onLine?: (b: Uint8Array) => void,   // a cooked line (incl. trailing \n)
   *   onRaw?:  (b: Uint8Array) => void,   // raw-mode passthrough to the process
   *   onSignal?: (sig: string) => void,   // 'SIGINT' | 'SIGTSTP' | 'SIGQUIT'
   *   onEof?: () => void,                 // ^D on an empty line
   *   mode?: 'canonical' | 'raw',
   * }} [opts]
   */
  constructor(opts = {}) {
    this._onEcho = opts.onEcho ?? (() => {});
    this._onLine = opts.onLine ?? (() => {});
    this._onRaw = opts.onRaw ?? (() => {});
    this._onSignal = opts.onSignal ?? (() => {});
    this._onEof = opts.onEof ?? (() => {});

    /** @type {number[]} the in-progress cooked line (canonical mode) */
    this._line = [];

    this.canonical = true;
    this.echo = true;
    this.isig = true;
    if (opts.mode) this.setMode(opts.mode);
  }

  /** Switch between the two standard presets. Individual flags can then be
   * tweaked (e.g. canonical mode with echo off for a password prompt). */
  setMode(mode) {
    if (mode === "raw") {
      this.canonical = false;
      this.echo = false;
      this.isig = false;
    } else if (mode === "canonical") {
      this.canonical = true;
      this.echo = true;
      this.isig = true;
    } else {
      throw new Error(`unknown tty mode: ${mode}`);
    }
  }

  /** Feed input bytes (keystrokes / paste) from the terminal side. */
  write(bytes) {
    for (let i = 0; i < bytes.length; i++) this._byte(bytes[i]);
  }

  _byte(b) {
    // Signals fire in either mode when ISIG is set.
    if (this.isig) {
      if (b === CC.INTR) return this._signal("SIGINT", "^C");
      if (b === CC.SUSP) return this._signal("SIGTSTP", "^Z");
      if (b === CC.QUIT) return this._signal("SIGQUIT", "^\\");
    }

    if (!this.canonical) {
      // Raw: byte-for-byte to the process, no echo, no buffering.
      this._onRaw(Uint8Array.of(b));
      return;
    }

    switch (b) {
      case CC.CR:
      case CC.LF:
        return this._endLine();
      case CC.EOF:
        return this._eof();
      case CC.ERASE:
      case CC.ERASE_BS:
        return this._erase();
      case CC.KILL:
        return this._kill();
      case CC.WERASE:
        return this._werase();
      default:
        this._line.push(b);
        if (this.echo) this._onEcho(Uint8Array.of(b));
    }
  }

  _signal(sig, label) {
    // Abandon the partial line and visibly acknowledge, like a real tty.
    this._line = [];
    if (this.echo) this._onEcho(enc.encode(`${label}\r\n`));
    this._onSignal(sig);
  }

  _endLine() {
    this._line.push(CC.LF);
    if (this.echo) this._onEcho(enc.encode("\r\n"));
    const line = Uint8Array.from(this._line);
    this._line = [];
    this._onLine(line);
  }

  _eof() {
    if (this._line.length === 0) {
      this._onEof();
      return;
    }
    // ^D with pending input flushes the line as-is (no newline appended),
    // matching a terminal `read` that returns the partial line.
    const line = Uint8Array.from(this._line);
    this._line = [];
    this._onLine(line);
  }

  _erase() {
    if (this._line.length === 0) return;
    this._line.pop();
    if (this.echo) this._onEcho(enc.encode("\b \b"));
  }

  _kill() {
    if (this._line.length === 0) return;
    const n = this._line.length;
    this._line = [];
    if (this.echo) this._eraseEcho(n);
  }

  _werase() {
    if (this._line.length === 0) return;
    let n = 0;
    // Strip trailing spaces, then the word before them.
    while (this._line.length > 0 && this._line[this._line.length - 1] === SPACE) {
      this._line.pop();
      n++;
    }
    while (this._line.length > 0 && this._line[this._line.length - 1] !== SPACE) {
      this._line.pop();
      n++;
    }
    if (this.echo) this._eraseEcho(n);
  }

  /** Echo `n` destructive backspaces ("\b \b") to wipe n cells. */
  _eraseEcho(n) {
    const seq = enc.encode("\b \b");
    const out = new Uint8Array(seq.length * n);
    for (let i = 0; i < n; i++) out.set(seq, i * seq.length);
    this._onEcho(out);
  }
}
