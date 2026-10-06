import type { TerminalIO } from "../../../system/kernel/futex.ts";
// sdk/lib/sh/internal/exec.js — the executor (§10.5–10.6 of docs/terminal.md). Walks the
// tree-sitter CST and runs it against the kernel + Streams (steps 2–3):
// pipelines, redirection + fd-dup, `;`/`&&`/`||`, subshells, command
// substitution, and control flow (if/for/while). Word expansion is delegated
// to expand.js, whose async hooks (runSubst, listDir) are wired here to the
// real kernel + VFS.
//
// Dispatch: a command's argv[0] is looked up in the shell INTRINSICS map
// (ctx.builtins — cd/export/… that mutate shell scope, run in-process); on a
// miss it goes to kernel.spawn (other JS builtins like `open`, or WASI
// programs). The shell never branches further — pipes and redirection operate
// purely on Streams.
//
// Stream lifecycle convention: a command NEVER ends its own stdout/stderr (a
// process exiting closes its private fds, not the shared tty). The executor
// owns and ends the pipes / redirect sinks / capture buffers IT creates, which
// is what delivers EOF to the next pipeline stage or flushes a `>` file.
//
// Pure-ish: no DOM. Fully `bun test`-able against the real (in-memory) kernel
// + a MemVfs-backed vfs hook + fake intrinsics.
//
// Deferred (later steps): background `&` (run foreground), here-docs, `case`,
// functions, break/continue, set -e / pipefail, full job control.

import { expandWord } from "./expand.ts";
import type { CstNode, ExpandCtx } from "./expand.ts";

const dec = new TextDecoder();
const DEFAULT_IFS = " \t\n";
const FD_NAME: Record<string, string> = { 0: "stdin", 1: "stdout", 2: "stderr" };

// ── scope ────────────────────────────────────────────────────────────────

export type Scope = {
  cwd: string;
  vars: Record<string, string>;
  exported: Set<string>;
  positional: string[];
  status: number;
  name0: string;
  // Set by the `exit` intrinsic (sdk/lib/sh/internal/intrinsics.ts) to unwind the REPL
  // loop; read by createShell's interactive loop.
  exitRequested?: { code: number } | null;
  // Per-scope alias table, lazily created by the `alias`/`unalias`
  // intrinsics (sdk/lib/sh/internal/intrinsics.ts).
  aliases?: Record<string, string>;
};

export type Stream = {
  isTerminal?: boolean;
  read?: () => Promise<Uint8Array | null>;
  end: () => void;
  write: (bytes: Uint8Array) => void;
  readAll: () => Promise<Uint8Array>;
};

export type IoMap = { stdin: Stream; stdout: Stream; stderr: Stream; [fd: string]: Stream };

export type Kernel = {
  pipe: () => Stream;
  spawn: (opts: {
    argv: string[];
    env: Record<string, string>;
    cwd: string;
    stdin: Stream;
    stdout: Stream;
    stderr: Stream;
    winsize?: () => { cols: number; rows: number };
    stdinIsTty?: boolean;
    terminal?: TerminalIO;
  }) => { wait: () => Promise<number> };
  openDev: (name: string) => Stream;
};

export type ShellVfs = {
  read: (path: string) => Promise<Uint8Array>;
  write: (path: string, bytes: Uint8Array) => Promise<void>;
  append: (path: string, bytes: Uint8Array) => Promise<void>;
  list: (path: string) => Promise<Array<string | { name: string }>>;
  // Consulted by the `cd` intrinsic (sdk/lib/sh/internal/intrinsics.ts) to validate the
  // target exists and is a directory before switching cwd.
  stat?: (path: string) => Promise<{ type: string } | null>;
};

export type Tty = {
  terminal?: () => TerminalIO | undefined;
  isInput?: (stream: Stream) => boolean;
  isFullscreen?: (argv: string[]) => boolean;
  enterForeground?: (argv: string[]) => (() => void) | undefined;
};

export type BuiltinArgs = {
  scope: Scope;
  argv: string[];
  io: IoMap;
  kernel: Kernel;
  env: Record<string, string>;
  ctx: ExecCtx;
};

export type Builtins = {
  get: (name: string) => ((args: BuiltinArgs) => Promise<number> | number) | undefined;
};

export type ExecCtx = {
  scope: Scope;
  kernel: Kernel;
  vfs: ShellVfs;
  builtins?: Builtins;
  home?: (user?: string) => string | undefined;
  io: IoMap;
  tty?: Tty;
  winsize?: () => { cols: number; rows: number };
};

/** A shell execution scope: cwd + variables (with an exported subset) +
 * positionals + last status. Subshells get a clone; `cd`/`export` mutate the
 * current one. */
export function makeScope(init: Partial<Scope> = {}): Scope {
  return {
    cwd: init.cwd ?? "/",
    vars: { ...init.vars },
    exported: new Set(init.exported ?? []),
    positional: init.positional ?? [],
    status: init.status ?? 0,
    name0: init.name0 ?? "sh",
  };
}

function cloneScope(scope: Scope): Scope {
  return {
    cwd: scope.cwd,
    vars: { ...scope.vars },
    exported: new Set(scope.exported),
    positional: [...scope.positional],
    status: scope.status,
    name0: scope.name0,
  };
}

/** The environment a child process inherits: exported vars + per-command
 * assignment prefixes. */
function childEnv(scope: Scope, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const name of scope.exported) if (name in scope.vars) env[name] = scope.vars[name];
  return { ...env, ...extra };
}

// ── helpers ────────────────────────────────────────────────────────────────

function resolvePath(cwd: string, p: string) {
  const abs = p.startsWith("/") ? p : (cwd === "/" ? "" : cwd) + "/" + p;
  const out = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

const firstUnnamed = (node: CstNode) => {
  for (let i = 0; i < node.childCount; i++) if (!node.child(i).isNamed) return node.child(i);
  return null;
};

function fieldChildren(node: CstNode, field: string): CstNode[] {
  if (typeof node.childrenForFieldName === "function") {
    return node.childrenForFieldName(field).filter((n: CstNode) => n && n.isNamed);
  }
  const out: CstNode[] = [];
  for (let i = 0; i < node.childCount; i++) {
    if (node.fieldNameForChild?.(i) === field) out.push(node.child(i));
  }
  return out;
}

/** Adapt the executor ctx to expand.js's expansion context. */
function expandCtx(ctx: ExecCtx): ExpandCtx {
  const scope = ctx.scope;
  return {
    cwd: scope.cwd,
    ifs: scope.vars.IFS ?? DEFAULT_IFS,
    status: scope.status,
    positional: scope.positional,
    name0: scope.name0,
    getVar: (n: string) => scope.vars[n],
    setVar: (n: string, v: string) => {
      scope.vars[n] = v;
    },
    home: ctx.home,
    runSubst: (node: CstNode) => captureStdout(node, ctx),
    listDir: async (absPath: string) => {
      try {
        return (await ctx.vfs.list(absPath)).map((e) => (typeof e === "string" ? e : e.name));
      } catch {
        return null;
      }
    },
  };
}

async function expandOne(node: CstNode, ctx: ExecCtx) {
  return expandWord(node, expandCtx(ctx));
}

// ── command substitution ─────────────────────────────────────────────────

/** Run a `$(…)`/backtick node's inner commands, capturing stdout to a string
 * (trailing newline trimming is done by expand.js). */
async function captureStdout(substNode: CstNode, ctx: ExecCtx) {
  const out = ctx.kernel.pipe();
  const childCtx = { ...ctx, io: { ...ctx.io, stdout: out } };
  const collected = out.readAll();
  for (const stmt of substNode.namedChildren) {
    if (stmt.isNamed) await exec(stmt, childCtx);
  }
  out.end();
  return dec.decode(await collected);
}

// ── redirection ────────────────────────────────────────────────────────────

function terminalStream(ctx: ExecCtx): Stream {
  const terminal = ctx.tty?.terminal?.();
  if (!terminal) throw new Error("/dev/tty: no controlling terminal");
  return {
    isTerminal: true,
    end: () => {},
    read: terminal.read,
    write: (b) => {
      void terminal.write(b);
    },
    readAll: async () => {
      const chunks: Uint8Array[] = [];
      let n = 0;
      for (;;) {
        const b = await terminal.read();
        if (b === null) break;
        chunks.push(b);
        n += b.length;
      }
      const out = new Uint8Array(n);
      let offset = 0;
      for (const b of chunks) {
        out.set(b, offset);
        offset += b.length;
      }
      return out;
    },
  };
}

function makeSink(ctx: ExecCtx, path: string, append: boolean) {
  if (path === "/dev/tty") return { stream: terminalStream(ctx), done: Promise.resolve() };
  const stream = ctx.kernel.pipe();
  const done = (async () => {
    const bytes = await stream.readAll();
    if (append) await ctx.vfs.append(path, bytes);
    else await ctx.vfs.write(path, bytes);
  })();
  return { stream, done };
}

async function makeSource(ctx: ExecCtx, path: string) {
  if (path === "/dev/tty") return terminalStream(ctx);
  const bytes = await ctx.vfs.read(path);
  const s = ctx.kernel.pipe();
  if (bytes.length) s.write(bytes);
  s.end();
  return s;
}

/** Apply one file_redirect to the io map; record owned sinks to flush after. */
async function applyRedirect(
  r: CstNode,
  io: IoMap,
  ctx: ExecCtx,
  owned: { stream: Stream; done: Promise<void> }[],
) {
  const op = firstUnnamed(r)?.type;
  const desc = r.childForFieldName("descriptor")?.text;
  const dest = r.childForFieldName("destination");
  const target = async () =>
    resolvePath(ctx.scope.cwd, (await expandOne(dest as CstNode, ctx)).join(""));

  if (op === ">" || op === ">>") {
    const { stream, done } = makeSink(ctx, await target(), op === ">>");
    io[FD_NAME[desc ?? "1"]] = stream;
    owned.push({ stream, done });
  } else if (op === "<") {
    io[FD_NAME[desc ?? "0"]] = await makeSource(ctx, await target());
  } else if (op === "&>" || op === "&>>") {
    const { stream, done } = makeSink(ctx, await target(), op === "&>>");
    io.stdout = stream;
    io.stderr = stream;
    owned.push({ stream, done });
  } else if (op === ">&" || op === "<&") {
    // fd duplication: n>&m — point one fd at another's current stream.
    const srcName = FD_NAME[desc ?? (op === ">&" ? "1" : "0")];
    const tgtName = FD_NAME[dest?.text ?? ""];
    if (tgtName && io[tgtName]) io[srcName] = io[tgtName];
  } else if (op === ">&-" || op === "<&-") {
    io[FD_NAME[desc ?? (op === ">&-" ? "1" : "0")]] = ctx.kernel.openDev("null");
  }
}

// ── commands ─────────────────────────────────────────────────────────────

async function readAssign(node: CstNode, ctx: ExecCtx): Promise<[string, string]> {
  const name = node.childForFieldName("name")?.text ?? "";
  const valNode = node.childForFieldName("value");
  const val = valNode ? (await expandOne(valNode, ctx)).join(" ") : "";
  return [name, val];
}

async function execCommand(node: CstNode, ctx: ExecCtx, io: IoMap) {
  const assigns: CstNode[] = [];
  let nameNode: CstNode | null = null;
  const argNodes: CstNode[] = [];
  for (const c of node.namedChildren) {
    if (c.type === "variable_assignment") assigns.push(c);
    else if (c.type === "command_name") nameNode = c;
    else if (c.type !== "file_redirect" && c.type !== "herestring_redirect") argNodes.push(c);
  }

  const argv = [];
  if (nameNode) argv.push(...(await expandOne(nameNode, ctx)));
  for (const a of argNodes) argv.push(...(await expandOne(a, ctx)));

  const assignKV = [];
  for (const a of assigns) assignKV.push(await readAssign(a, ctx));

  // No command word → the assignments mutate the shell scope.
  if (argv.length === 0) {
    for (const [k, v] of assignKV) ctx.scope.vars[k] = v;
    ctx.scope.status = 0;
    return 0;
  }

  const builtin = ctx.builtins?.get(argv[0]);
  if (builtin) {
    const code = await builtin({
      scope: ctx.scope,
      argv,
      io,
      kernel: ctx.kernel,
      env: childEnv(ctx.scope, Object.fromEntries(assignKV)),
      ctx,
    });
    ctx.scope.status = code | 0;
    return ctx.scope.status;
  }

  const explicitAssigns = Object.fromEntries(assignKV);
  const env = childEnv(ctx.scope, explicitAssigns) as Record<string, string>;
  // A full-screen TUI (vi) reads its size live via ctx.winsize (#119); strip
  // the auto-exported COLUMNS/LINES from ITS env only — BusyBox prefers the
  // env over a successful ioctl(TIOCGWINSZ), which would pin the launch-time
  // size and break resize-mid-edit reflow. An EXPLICIT command-line assignment
  // (`COLUMNS=40 vi f`) survives: that override semantic is exactly why
  // BusyBox's wh_helper prefers env, so honor it. Ordinary commands (ls) keep
  // the env — it's their only width source under WASI.
  if (ctx.tty?.isFullscreen?.(argv)) {
    if (!("COLUMNS" in explicitAssigns)) delete env.COLUMNS;
    if (!("LINES" in explicitAssigns)) delete env.LINES;
  }
  const proc = ctx.kernel.spawn({
    argv,
    env,
    cwd: ctx.scope.cwd,
    stdin: io.stdin,
    stdinIsTty: io.stdin.isTerminal || (ctx.tty?.isInput?.(io.stdin) ?? false),
    terminal: ctx.tty?.terminal?.(),
    stdout: io.stdout,
    stderr: io.stderr,
    winsize: ctx.winsize, // live tty size getter for full-screen TUIs (#119)
  });
  // A full-screen TUI (vi) takes over the terminal: ask the tty to switch the
  // shell's foreground input to raw passthrough (byte-for-byte, no ^C/^D
  // interception) for the lifetime of the process. `enterForeground` returns a
  // restore fn when it acted, else undefined; the shell owns the policy of
  // which argv[0]s are full-screen (exec stays generic). No-op outside the
  // interactive shell (tests, scripts).
  const restoreTty = ctx.tty?.enterForeground?.(argv);
  let code;
  try {
    code = await proc.wait();
  } finally {
    restoreTty?.();
  }
  ctx.scope.status = code;
  return code;
}

// ── pipelines, lists, control flow ─────────────────────────────────────────

async function execPipeline(node: CstNode, ctx: ExecCtx) {
  const stages = node.namedChildren.filter((n: CstNode) => n.isNamed);
  if (stages.length === 1) return exec(stages[0], ctx);

  const pipes: Stream[] = [];
  for (let i = 0; i < stages.length - 1; i++) pipes.push(ctx.kernel.pipe());

  const run = stages.map(async (stage: CstNode, i: number) => {
    const io: IoMap = {
      stdin: i === 0 ? ctx.io.stdin : pipes[i - 1],
      stdout: i === stages.length - 1 ? ctx.io.stdout : pipes[i],
      stderr: ctx.io.stderr,
    };
    const status = await exec(stage, { ...ctx, io });
    if (i < stages.length - 1) pipes[i].end(); // EOF for the next stage
    return status;
  });
  const statuses = await Promise.all(run);
  ctx.scope.status = statuses[statuses.length - 1];
  return ctx.scope.status;
}

async function execList(node: CstNode, ctx: ExecCtx) {
  let status = ctx.scope.status;
  let run = true;
  for (const c of node.children) {
    if (!c.isNamed) {
      if (c.type === "&&") run = status === 0;
      else if (c.type === "||") run = status !== 0;
      else run = true; // ; or & (background → foreground in v1)
      continue;
    }
    if (run) status = await exec(c, ctx);
  }
  ctx.scope.status = status;
  return status;
}

async function execSequence(nodes: CstNode[], ctx: ExecCtx) {
  let status = 0;
  for (const n of nodes) {
    if (n.isNamed && n.type !== "comment") status = await exec(n, ctx);
  }
  ctx.scope.status = status;
  return status;
}

async function execIf(node: CstNode, ctx: ExecCtx) {
  const cond = node.childForFieldName("condition") as CstNode;
  const thenStmts = node.namedChildren.filter(
    (n: CstNode) => n !== cond && n.type !== "else_clause" && n.type !== "elif_clause",
  );
  if ((await exec(cond, ctx)) === 0) return execSequence(thenStmts, ctx);

  for (const clause of node.namedChildren.filter((n: CstNode) => n.type === "elif_clause")) {
    const c = clause.childForFieldName("condition") ?? clause.namedChildren[0];
    if ((await exec(c, ctx)) === 0) {
      return execSequence(
        clause.namedChildren.filter((n: CstNode) => n !== c),
        ctx,
      );
    }
  }
  const elseClause = node.namedChildren.find((n: CstNode) => n.type === "else_clause");
  if (elseClause) return execSequence(elseClause.namedChildren, ctx);
  ctx.scope.status = 0;
  return 0;
}

async function execFor(node: CstNode, ctx: ExecCtx) {
  const varName = node.childForFieldName("variable")?.text ?? "";
  const valueNodes = fieldChildren(node, "value");
  const body = node.childForFieldName("body") as CstNode;
  let values;
  if (valueNodes.length > 0) {
    values = [];
    for (const v of valueNodes) values.push(...(await expandOne(v, ctx)));
  } else {
    values = [...ctx.scope.positional]; // `for x; do …` iterates "$@"
  }
  let status = 0;
  for (const val of values) {
    ctx.scope.vars[varName] = val;
    status = await execSequence(body.namedChildren, ctx);
  }
  ctx.scope.status = status;
  return status;
}

const LOOP_CAP = 1_000_000; // defensive: a runaway loop shouldn't hang CI

async function execWhile(node: CstNode, ctx: ExecCtx, until = false) {
  const cond = node.childForFieldName("condition") as CstNode;
  const body = node.childForFieldName("body") as CstNode;
  let status = 0;
  let n = 0;
  for (;;) {
    const ok = (await exec(cond, ctx)) === 0;
    if (until ? ok : !ok) break;
    status = await execSequence(body.namedChildren, ctx);
    if (++n > LOOP_CAP) throw new Error("shell: loop iteration cap exceeded");
  }
  ctx.scope.status = status;
  return status;
}

// ── the dispatcher ─────────────────────────────────────────────────────────

/**
 * Execute one CST node, returning its exit status (also stored on
 * ctx.scope.status). ctx = { scope, io:{stdin,stdout,stderr}, kernel, builtins,
 * vfs:{read,write,append,list}, home }.
 * @returns {Promise<number>}
 */
export async function exec(node: CstNode, ctx: ExecCtx): Promise<number> {
  switch (node.type) {
    case "program":
    case "compound_statement":
    case "do_group":
      return execSequence(node.namedChildren, ctx);

    case "list":
      return execList(node, ctx);

    case "pipeline":
      return execPipeline(node, ctx);

    case "command":
      return execCommand(node, ctx, ctx.io);

    case "redirected_statement": {
      const body = node.childForFieldName("body") as CstNode;
      const io = { ...ctx.io };
      const owned: { stream: Stream; done: Promise<void> }[] = [];
      for (const r of node.namedChildren) {
        if (r.type === "file_redirect") await applyRedirect(r, io, ctx, owned);
      }
      const status = await exec(body, { ...ctx, io });
      for (const o of owned) o.stream.end();
      await Promise.all(owned.map((o) => o.done));
      ctx.scope.status = status;
      return status;
    }

    case "subshell":
      return execSequence(node.namedChildren, { ...ctx, scope: cloneScope(ctx.scope) });

    case "negated_command": {
      const inner = node.namedChildren.find((n: CstNode) => n.isNamed) as CstNode;
      const s = await exec(inner, ctx);
      ctx.scope.status = s === 0 ? 1 : 0;
      return ctx.scope.status;
    }

    case "variable_assignment": {
      const [k, v] = await readAssign(node, ctx);
      ctx.scope.vars[k] = v;
      ctx.scope.status = 0;
      return 0;
    }

    case "if_statement":
      return execIf(node, ctx);
    case "for_statement":
      return execFor(node, ctx);
    case "while_statement":
      return execWhile(node, ctx, false);
    case "until_statement":
      return execWhile(node, ctx, true);

    case "comment":
      return ctx.scope.status;

    default:
      // Unknown construct — run any executable children (best effort).
      return execSequence(node.namedChildren, ctx);
  }
}
