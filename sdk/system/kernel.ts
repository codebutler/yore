import type { TerminalIO } from "./kernel/futex.ts";
// Kernel — the process service (§8 of docs/terminal.md). Owns the process
// table and turns the universal command contract (§9) into running work:
// spawn(spec) → a Process that runs EITHER a registered JS builtin (shell
// intrinsic) OR a wasm32-wasi program (via an injected wasiRunner — the WASI
// host arrives in step 4). The shell, pipes, and redirection are written once
// against this; they never branch on builtin-vs-wasi beyond resolution.
//
// Pure, browser-free — no DOM, no registry import — so the whole kernel runs
// headless under `bun test`. Since the JS shell was removed, nothing on the
// desktop creates one: the WASI tests use it as their spawn harness.

import { Stream } from "./kernel/internal/stream.ts";
import { Process } from "./kernel/internal/process.ts";
import { openDev as openDevImpl } from "./kernel/internal/devfs.ts";

const enc = new TextEncoder();

/** An already-ended stream — the default stdin for a process given none, so a
 * builtin that reads stdin sees EOF rather than hanging. */
function endedStream() {
  const s = new Stream();
  s.end();
  return s;
}

/**
 * @param {{
 *   wasiRunner?: (ctx: object) => Promise<number>,  // step-4 WASI host
 *   onChange?: () => void,                          // notify (service/UI)
 * }} [opts]
 */
export function createKernel(
  opts: {
    wasiRunner?: (ctx: object) => Promise<number>; // step-4 WASI host
    onChange?: () => void; // notify (service/UI)
  } = {},
) {
  /** @type {Map<number, Process>} live + stopped + (un-reaped) exited */
  const procs: Map<number, Process> = new Map();
  /** @type {Map<string, (ctx: object) => Promise<number>|number>} intrinsics */
  const builtins: Map<string, (ctx: object) => Promise<number> | number> = new Map();
  let wasiRunner = opts.wasiRunner ?? null;
  const onChange = opts.onChange ?? (() => {});

  /** Install/replace the WASI runner (the terminal sets this once the
   * coreutils module + VFS bridge are ready). */
  function setWasiRunner(fn: (ctx: object) => Promise<number>) {
    wasiRunner = fn;
  }

  let nextPid = 1;
  let nextPgid = 1;

  /** Register a JS shell intrinsic (cd, export, open, …). Last write wins. */
  function register(name: string, fn: (ctx: object) => Promise<number> | number) {
    builtins.set(name, fn);
  }
  function hasBuiltin(name: string) {
    return builtins.has(name);
  }

  /**
   * Launch a command. argv[0] resolves to a builtin (fast JS path) or — if no
   * builtin matches — the WASI host. Returns the Process immediately; the work
   * runs on a microtask so callers can wire pipelines before it produces.
   * @param {{
   *   argv: string[],
   *   env?: Record<string,string>, cwd?: string,
   *   stdin?: object, stdout?: object, stderr?: object,
   *   pgid?: number,
   *   winsize?: () => { cols: number, rows: number },
   * }} spec
   * @returns {Process}
   */
  function spawn(spec: {
    argv: string[];
    env?: Record<string, string>;
    cwd?: string;
    stdin?: Stream;
    stdout?: Stream;
    stderr?: Stream;
    pgid?: number;
    winsize?: () => { cols: number; rows: number };
    stdinIsTty?: boolean;
    terminal?: TerminalIO;
  }): Process {
    if (!spec || !Array.isArray(spec.argv) || spec.argv.length === 0) {
      throw new Error("spawn: argv must be a non-empty array");
    }
    const argv = spec.argv;
    const name = argv[0];
    const pid = nextPid++;
    const pgid = spec.pgid ?? nextPgid++;
    const env = { ...spec.env };
    const cwd = spec.cwd ?? "/";
    const stdin = spec.stdin ?? endedStream();
    const stdout = spec.stdout ?? new Stream();
    const stderr = spec.stderr ?? new Stream();

    const builtin = builtins.get(name);
    const kind = builtin ? "builtin" : "wasi";

    const proc = new Process({ pid, pgid, argv, env, cwd, kind, fds: [stdin, stdout, stderr] });
    procs.set(pid, proc);
    onChange();

    const ctx = {
      argv,
      env,
      cwd,
      stdin,
      stdout,
      stderr,
      signal: proc.abortSignal,
      kernel: api,
      proc,
      // Live tty winsize getter (optional) — the WASI runner feeds it to vi's
      // TIOCGWINSZ shim so resize-mid-edit reflows (#119).
      winsize: spec.winsize,
      stdinIsTty: spec.stdinIsTty,
      terminal: spec.terminal,
    };

    const activeWasiRunner = wasiRunner;
    const run = builtin
      ? () => builtin(ctx)
      : activeWasiRunner
        ? () => activeWasiRunner(ctx)
        : () => {
            stderr.write(enc.encode(`${name}: command not found\n`));
            return 127;
          };

    Promise.resolve()
      .then(run)
      .then(
        (code) => proc._finish({ state: "exited", code: code | 0 || 0 }),
        (err) => {
          // A builtin/runner that threw: report to stderr, exit non-zero.
          try {
            stderr.write(enc.encode(`${name}: ${err?.message ?? err}\n`));
          } catch {
            /* stderr may be closed */
          }
          proc._finish({ state: "exited", code: 1 });
        },
      )
      .finally(onChange);

    return proc;
  }

  function get(pid: number) {
    return procs.get(pid) ?? null;
  }

  /** Await a live pid's exit code. Resolves null for an unknown/reaped pid. */
  function wait(pid: number) {
    const p = procs.get(pid);
    return p ? p.wait() : Promise.resolve(null);
  }

  function kill(pid: number, sig: string) {
    procs.get(pid)?.signal(sig);
  }

  function killpg(pgid: number, sig: string) {
    for (const p of procs.values()) {
      if (p.pgid === pgid) p.signal(sig);
    }
  }

  /** Drop a settled process from the table (the shell reaps after wait()). */
  function reap(pid: number) {
    const p = procs.get(pid);
    if (p && p.settled) {
      procs.delete(pid);
      onChange();
      return true;
    }
    return false;
  }

  /** Live processes (running or stopped) — what Internals would render. */
  function list() {
    return [...procs.values()].filter(
      (p) => p.status.state === "running" || p.status.state === "stopped",
    );
  }

  /** A fresh pipe conduit: hand the one Stream to a writer's stdout and a
   * reader's stdin (§9.1 — "one Stream handed to both"). */
  function pipe() {
    return new Stream();
  }

  /** Open a context-free device (/dev/null|zero|full) as a Stream-like fd. */
  function openDev(name: string) {
    return openDevImpl(name);
  }

  /** Service predicate: is anything actually running? */
  function isActive() {
    return [...procs.values()].some((p) => p.status.state === "running");
  }

  /** Tear the kernel down: SIGKILL every process. */
  function quit() {
    for (const p of procs.values()) p.signal("SIGKILL");
    onChange();
  }

  const api = {
    spawn,
    register,
    setWasiRunner,
    hasBuiltin,
    get,
    wait,
    kill,
    killpg,
    reap,
    list,
    pipe,
    openDev,
    isActive,
    quit,
  };
  return api;
}
