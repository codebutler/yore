// sdk/lib/sh.js — createShell: the REPL (§10 of docs/terminal.md). Ties
// the parser (tryParse → readline's `accept`), the word-expansion + executor,
// the interactive line editor, and the JS intrinsics together over a byte
// duplex (input/output) + the kernel. The terminal app wires `input`/`output`
// to a pty's slave; here they're plain Streams so the whole REPL is headless-
// testable.
//
// The shell IS a process (session leader). It runs the prompt in raw mode via
// readline; input is routed to the line editor at the prompt and to the
// foreground command's stdin while one runs (with ^C → SIGINT to the fg group,
// ^D → EOF on its stdin).

import { initParser, tryParse } from "./sh/internal/parser.ts";
import {
  exec,
  makeScope,
  type Kernel as ExecKernel,
  type ShellVfs,
  type Stream,
} from "./sh/internal/exec.ts";
import { createReadline } from "./sh/internal/readline.ts";
import { createIntrinsics } from "./sh/internal/intrinsics.ts";

// The shell's own view of the kernel: exec's ExecCtx contract (pipe/spawn/
// openDev), plus the extra optional bits createShell itself reads directly
// (hasBuiltin for the completer/isExternal default, list for ^C fan-out).
type Kernel = ExecKernel & {
  hasBuiltin?: (name: string) => boolean;
  list?: () => { signal: (sig: string) => void }[];
};

const enc = new TextEncoder();

// Applets that take over the whole terminal (raw mode + alt-screen). For these
// the shell switches its foreground input to byte-for-byte passthrough so
// keystrokes — arrows (ESC [ A), ESC, `:`, ^C — reach the program intact (#112),
// and hands them the LIVE window size via ctx.winsize (ioctl TIOCGWINSZ, #119)
// instead of the COLUMNS/LINES env. Mirrors the ash backend's FULLSCREEN set in
// sh-session.js.
const FULLSCREEN = new Set(["vi", "vim", "less", "more", "hexedit", "ed", "bc", "dc"]);

/** Adapt a VFS to exec's hook (read whole-file / write+truncate / append /
 * list). The terminal app passes the real js/vfs; tests pass a MemVfs adapter. */
function defaultVfsHook(vfs: ShellVfs) {
  return vfs;
}

/** First-word command-name completion (intrinsics + a provided command list).
 * Path completion against the async VFS is deferred (readline's `complete` is
 * synchronous). */
function makeCompleter(intrinsics: Map<string, unknown>, commandNames: string[]) {
  const names = [...new Set([...intrinsics.keys(), ...commandNames])].sort();
  return (line: string, cursor: number) => {
    const left = line.slice(0, cursor);
    const frag = /(\S*)$/.exec(left)?.[1] ?? "";
    const start = cursor - frag.length;
    const isFirstWord = left.slice(0, start).trim() === "";
    if (!isFirstWord || frag.includes("/")) return { start, end: cursor, candidates: [] };
    return { start, end: cursor, candidates: names.filter((n) => n.startsWith(frag)) };
  };
}

/**
 * Create a shell over a byte duplex.
 * @param {{
 *   input: { onData: (cb: (b: Uint8Array) => void) => () => void },
 *   output: { write: (b: Uint8Array) => void },
 *   kernel: object,
 *   vfs?: object,             // exec's vfs hook (read/write/append/list, async)
 *   env?: Record<string,string>,
 *   cwd?: string,
 *   winsize?: { cols: number, rows: number },
 *   isExternal?: (name: string) => boolean,
 *   commandNames?: string[],  // for tab-completion
 *   history?: string[],
 * }} opts
 */
export async function createShell(opts: {
  input: { onData: (cb: (b: Uint8Array) => void) => () => void };
  output: Stream;
  kernel: Kernel;
  vfs: ShellVfs; // exec's vfs hook (read/write/append/list, async)
  env?: Record<string, string>;
  cwd?: string;
  winsize?: { cols: number; rows: number };
  isExternal?: (name: string) => boolean;
  commandNames?: string[]; // for tab-completion
  history?: string[];
}) {
  await initParser();
  const { input, output, kernel, vfs } = opts;
  const env = opts.env ?? {};
  const home = env.HOME ?? "/Home";
  const cwd = opts.cwd ?? home;
  const winsize = opts.winsize ?? { cols: 80, rows: 24 };

  const scope = makeScope({
    cwd,
    vars: {
      HOME: home,
      PATH: "/bin",
      PWD: cwd,
      USER: env.USER ?? "user",
      TERM: "xterm-256color",
      COLUMNS: String(winsize.cols),
      LINES: String(winsize.rows),
      ...env,
    },
    exported: new Set([
      "HOME",
      "PATH",
      "PWD",
      "USER",
      "TERM",
      "COLUMNS",
      "LINES",
      ...Object.keys(env),
    ]),
  });

  const isExternal = opts.isExternal ?? ((n) => Boolean(kernel.hasBuiltin?.(n)));
  const intrinsics = createIntrinsics({ vfs, isExternal });
  const homeFn = (user?: string) => (user ? undefined : scope.vars.HOME);
  const vfsHook = defaultVfsHook(vfs);

  // Terminal title (OSC 0): the shell sets it the way bash's PS1 does — to the
  // cwd at the prompt (HOME collapsed to ~) and to the running command's name
  // while one is foreground. The renderer surfaces it as the tab label. Emitted
  // only in the interactive loop, so headless runLine() output stays clean.
  const titleForCwd = (c: string) =>
    c === home ? "~" : c.startsWith(home + "/") ? "~" + c.slice(home.length) : c;
  const setTitle = (t: string) => output.write(enc.encode(`\x1b]0;${t}\x07`));
  // OSC 7 reports the cwd as a file URL so the terminal can open a new tab in
  // the same directory. Emitted with the prompt-title, whenever the cwd changes.
  let lastCwd: string | null = null;
  const reportCwd = (c: string) => {
    if (c === lastCwd) return;
    lastCwd = c;
    output.write(enc.encode(`\x1b]7;file://${c.split("/").map(encodeURIComponent).join("/")}\x07`));
  };
  // OSC 133 shell-integration marks (FinalTerm/iTerm2): A = a prompt is about
  // to be drawn, C = the command's output starts, D;<status> = it finished.
  // The terminal renders them as a prompt-mark gutter (exit status at a
  // glance) and uses them for jump-to-prompt navigation. Interactive loop
  // only — headless runLine() output stays clean.
  const mark = (m: string) => output.write(enc.encode(`\x1b]133;${m}\x07`));

  // Live winsize getter handed to spawned externals via ctx (#119): reads the
  // scope vars (kept current by resize() below) so a full-screen TUI's
  // TIOCGWINSZ shim sees the size NOW, not the launch-time env snapshot.
  const winsizeNow = () => ({
    cols: Number(scope.vars.COLUMNS) || 80,
    rows: Number(scope.vars.LINES) || 24,
  });

  const history = opts.history ?? [];
  const rl = createReadline({
    write: (b: Uint8Array<ArrayBufferLike>) => output.write(b),
    prompt: () => `${scope.cwd} $ `,
    ps2: "> ",
    history,
    accept: (text: string) => tryParse(text).status !== "incomplete",
    complete: makeCompleter(intrinsics, opts.commandNames ?? []),
  });

  // Run a single command line through parse → exec with the given stdin.
  async function execLine(text: string, stdin: Stream) {
    const parsed = tryParse(text);
    if (parsed.status === "error") {
      output.write(enc.encode("sh: syntax error\n"));
      scope.status = 2;
      return 2;
    }
    if (parsed.status !== "ok" || !parsed.tree) return scope.status;
    const tree = parsed.tree;
    const ctx = {
      scope,
      kernel,
      builtins: intrinsics,
      vfs: vfsHook,
      home: homeFn,
      io: { stdin, stdout: output, stderr: output },
      tty,
      winsize: winsizeNow,
    };
    let status;
    try {
      status = await exec(tree.rootNode, ctx);
    } catch (e) {
      output.write(enc.encode(`sh: ${e instanceof Error ? e.message : e}\n`));
      status = 1;
    } finally {
      tree.delete();
    }
    return status;
  }

  const endedStream = () => {
    const s = kernel.pipe();
    s.end();
    return s;
  };

  /** Run one command line directly (no tty); resolves with its exit status.
   * Handy for scripts/tests and `source`-style use. */
  function runLine(text: string) {
    return execLine(text, endedStream());
  }

  // ── interactive REPL ──────────────────────────────────────────────────
  let running = true;
  let atPrompt = true;
  let cmdStdin: Stream | null = null;
  let rawForeground = false; // a full-screen TUI (vi) owns the input right now

  // tty controller handed to exec via ctx: exec calls enterForeground(argv)
  // when it foregrounds an external command; the shell decides (FULLSCREEN)
  // whether to flip the input router to raw and returns a restore fn.
  const tty = {
    terminal() {
      const source = cmdStdin;
      const read = source?.read?.bind(source);
      return read
        ? {
            read,
            write: (b: Uint8Array) => {
              output.write(b);
            },
          }
        : undefined;
    },
    isInput(stream: Stream) {
      return stream === cmdStdin;
    },
    // Full-screen TUIs read their size live via ioctl(TIOCGWINSZ) → the
    // ctx.winsize getter (#119); exec drops COLUMNS/LINES from their env
    // (BusyBox prefers the env over a successful ioctl, which would pin the
    // launch-time size and break resize-mid-edit reflow).
    isFullscreen(argv: string[]) {
      return FULLSCREEN.has(argv[0]);
    },
    enterForeground(argv: string[]) {
      if (!FULLSCREEN.has(argv[0])) return undefined;
      rawForeground = true;
      return () => {
        rawForeground = false;
      };
    },
  };

  const offInput = input.onData((bytes) => {
    if (atPrompt) {
      rl.feed(bytes);
      return;
    }
    // A full-screen TUI (vi) is foreground: pass the keystrokes through
    // byte-for-byte in ONE chunk so multi-byte escape sequences (arrow keys)
    // stay intact, and don't steal ^C/^D — vi handles those itself.
    if (rawForeground) {
      cmdStdin?.write(bytes);
      return;
    }
    // A normal foreground command is running: route bytes to its stdin,
    // intercept ^C (interrupt every running process — v1 is foreground-only, no
    // jobs) and ^D (EOF on the command's stdin).
    for (const b of bytes) {
      if (b === 0x03) for (const p of kernel.list?.() ?? []) p.signal("SIGINT");
      else if (b === 0x04) cmdStdin?.end();
      else cmdStdin?.write(Uint8Array.of(b));
    }
  });

  const loop = (async () => {
    for (;;) {
      atPrompt = true;
      setTitle(titleForCwd(scope.cwd)); // cwd may have changed via cd last round
      reportCwd(scope.cwd);
      mark("A"); // prompt mark — emitted just before rl.read() draws the prompt
      const line = await rl.read();
      if (line === null || !running) break; // ^D / stop()
      atPrompt = false;
      const name = line.trim().split(/\s+/)[0]; // leading word → title while it runs
      if (name) setTitle(name);
      cmdStdin = kernel.pipe();
      mark("C"); // command output starts
      const status = await execLine(line, cmdStdin);
      mark(`D;${status ?? scope.status ?? 0}`); // command finished + exit status
      cmdStdin = null;
      if (scope.exitRequested) break;
    }
    offInput();
  })();

  return {
    scope,
    history,
    runLine,
    done: loop,
    stop() {
      running = false;
    },
    /** Terminal resized: refresh the exported COLUMNS/LINES, and if a
     * full-screen TUI (vi) is foreground, wake it with a NUL byte — a no-op
     * key in every vi mode — so its next refresh() re-queries the size via
     * the TIOCGWINSZ shim and reflows immediately (#119). */
    resize(cols: number, rows: number) {
      scope.vars.COLUMNS = String(cols);
      scope.vars.LINES = String(rows);
      if (rawForeground) cmdStdin?.write(Uint8Array.of(0));
    },
  };
}
