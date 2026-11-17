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
  _onEcho: (b: Uint8Array) => void;
  _onLine: (b: Uint8Array) => void;
  _onRaw: (b: Uint8Array) => void;
  _onSignal: (sig: string) => void;
  _onEof: () => void;
  _line: number[];
  canonical: boolean;
  echo: boolean;
  isig: boolean;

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
  constructor(
    opts: {
      onEcho?: (b: Uint8Array) => void; // bytes to draw back on the terminal
      onLine?: (b: Uint8Array) => void; // a cooked line (incl. trailing \n)
      onRaw?: (b: Uint8Array) => void; // raw-mode passthrough to the process
      onSignal?: (sig: string) => void; // 'SIGINT' | 'SIGTSTP' | 'SIGQUIT'
      onEof?: () => void; // ^D on an empty line
      mode?: "canonical" | "raw";
    } = {},
  ) {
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
  setMode(mode: string) {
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

  /** Apply the local modes a process set with tcsetattr (termios c_lflag:
   * ISIG 0o1, ICANON 0o2, ECHO 0o10). Leaving canonical mode hands any
   * typed-ahead partial line to the program, as a real tty does. */
  setLocalModes(lflag: number) {
    const canonical = (lflag & 0o2) !== 0;
    if (this.canonical && !canonical && this._line.length) {
      const pending = Uint8Array.from(this._line);
      this._line = [];
      this._onRaw(pending);
    }
    this.canonical = canonical;
    this.echo = (lflag & 0o10) !== 0;
    this.isig = (lflag & 0o1) !== 0;
  }

  /** Feed input bytes (keystrokes / paste) from the terminal side. */
  write(bytes: string | number[] | Uint8Array<ArrayBuffer>) {
    // Raw mode delivers a whole write() as ONE chunk to onRaw rather than
    // byte-by-byte. A multi-byte escape sequence (an arrow key is ESC [ A)
    // arrives from the terminal in a single event; keeping it intact means the
    // program's first read() sees the whole sequence and can tell an arrow from
    // a lone ESC — the chunk boundary IS the lookahead window the WASI poll()
    // shim can't provide. Splitting raw input per byte is exactly what degraded
    // arrows to their component keys (#112). Canonical mode stays per-byte (it
    // cooks the line, handling Backspace/^U/^W as it goes).
    if (!this.canonical) {
      this._raw(bytes);
      return;
    }
    for (let i = 0; i < bytes.length; i++) {
      const value = typeof bytes === "string" ? bytes.charCodeAt(i) : bytes[i];
      if (value === undefined) throw new RangeError(`Terminal input byte ${String(i)} is missing`);
      this._byte(value);
    }
  }

  /** Raw passthrough. With ISIG off (the vi default) the whole buffer goes to
   * onRaw in one chunk; with ISIG on, control-char signals are split out and
   * the byte runs between them are still delivered whole. */
  _raw(bytes: string | number[] | Uint8Array<ArrayBuffer>) {
    const buf = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes as Iterable<number>);
    if (!this.isig) {
      if (buf.length) this._onRaw(buf);
      return;
    }
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b !== CC.INTR && b !== CC.SUSP && b !== CC.QUIT) continue;
      if (i > start) this._onRaw(buf.slice(start, i));
      if (b === CC.INTR) this._signal("SIGINT", "^C");
      else if (b === CC.SUSP) this._signal("SIGTSTP", "^Z");
      else this._signal("SIGQUIT", "^\\");
      start = i + 1;
    }
    if (buf.length > start) this._onRaw(start === 0 ? buf : buf.slice(start));
  }

  // Canonical-mode byte handler (raw mode is handled whole-buffer in _raw).
  _byte(b: number) {
    // Signals fire when ISIG is set (on by default in canonical mode).
    if (this.isig) {
      if (b === CC.INTR) {
        this._signal("SIGINT", "^C");
        return;
      }
      if (b === CC.SUSP) {
        this._signal("SIGTSTP", "^Z");
        return;
      }
      if (b === CC.QUIT) {
        this._signal("SIGQUIT", "^\\");
        return;
      }
    }

    switch (b) {
      case CC.CR:
      case CC.LF: {
        this._endLine();
        return;
      }
      case CC.EOF: {
        this._eof();
        return;
      }
      case CC.ERASE:
      case CC.ERASE_BS: {
        this._erase();
        return;
      }
      case CC.KILL: {
        this._kill();
        return;
      }
      case CC.WERASE: {
        this._werase();
        return;
      }
      default:
        this._line.push(b);
        if (this.echo) this._onEcho(Uint8Array.of(b));
    }
  }

  _signal(sig: string, label: string) {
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
  _eraseEcho(n: number) {
    const seq = enc.encode("\b \b");
    const out = new Uint8Array(seq.length * n);
    for (let i = 0; i < n; i++) out.set(seq, i * seq.length);
    this._onEcho(out);
  }
}
