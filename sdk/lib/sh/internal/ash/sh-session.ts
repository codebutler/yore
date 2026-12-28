import { templateText } from "../../../../std/value-text.ts";
import type { TerminalIO } from "../../../../system/kernel/futex.ts";
// sdk/lib/sh/internal/ash/sh-session.js — the ash (sh.wasm) session backend (M2/M2b/M2c).
// Runs BusyBox ash as a real WASI process in a dedicated worker, backed by the
// desktop VFS via the futex bridge. External commands (ls, grep, …) are routed
// through the yore.spawn import → OP.SPAWN servicer → makeWorkerBinRunner.
// Pipelines of external commands are
// routed through yore.spawn_pipeline → OP.SPAWN_PIPELINE → spawnPipeline, which
// runs stages concurrently joined by async pipe queues (M5, was serial in
// M2b). M2c: terminal input is
// routed to the foreground applet's stdin while a spawn is in flight; ^D / ^C
// EOF the applet only (ash resumes after the applet exits). Shape: same
// { write, onData, resize, kill } duplex as openSession() so the terminal
// renderer is backend-agnostic.

import {
  loadCoreutils,
  loadBusybox,
  loadFile,
  loadCurl,
  loadVim,
  loadViu,
  loadCaBundle,
  makeWorkerBinRunner,
} from "../../../../system/kernel/internal/wasi/coreutils.ts";
import { getSharedNetProvider } from "../../../../system/kernel/internal/wasi/net-backend.ts";
import { createSab, createServicer, raiseSignal } from "../../../../system/kernel/futex.ts";
import { createHostCommands } from "../../../../system/commands.ts";
import { runSsh } from "../../../../net/ssh.ts";
import { runPing } from "../commands/ping-command.ts";
import { runIfconfig } from "../commands/ifconfig-command.ts";
import { runAft } from "../commands/aft-command.ts";
import { createModuleWorker, type ModuleWorker } from "../../../../platform/make-worker.ts";
import { LineDiscipline } from "../../../../system/kernel/internal/tty/line-discipline.ts";
import * as vfs from "../../../../system/files.ts";
import { desktop } from "./desktop.ts";
import { createVfsAdapter } from "./vfs-adapter.ts";

const enc = new TextEncoder();

// ── Shared domain types ──────────────────────────────────────────────────
// One shape for the applet-runner context (used by every spawn* helper +
// the jobCommands/host-command dispatch in `runner`), instead of a
// per-call-site structural fragment — see the CLAUDE.md playbook on
// "shared interfaces over per-function fragments".
type StdinRead = () => Promise<Uint8Array | null>;

interface ShWriteStream {
  write: (b: Uint8Array) => void;
}

interface ShCtx {
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  stdin: { read: StdinRead; readAll: () => Promise<Uint8Array> };
  stdout: ShWriteStream;
  stderr: ShWriteStream;
  tty?: boolean;
  stdinIsTty?: boolean;
  terminal?: TerminalIO;
  winsize?: () => { cols: number; rows: number };
  signal?: AbortSignal;
}

// makeWorkerBinRunner's WasiCtx requires stdin.readAll (used by the sync
// test-only runner, never by the worker one this file actually drives) —
// wrap every hand-built `read()` stdin with a real (if unused) readAll so
// the ctx object structurally satisfies it without inventing new behavior.
function withReadAll(read: StdinRead): { read: StdinRead; readAll: () => Promise<Uint8Array> } {
  return {
    read,
    readAll: async () => {
      const parts: Uint8Array[] = [];
      let chunk: Uint8Array | null;
      while ((chunk = await read()) != null) parts.push(chunk);
      let total = 0;
      for (const p of parts) total += p.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.length;
      }
      return out;
    },
  };
}

/** Unwrap an error's message for display, tolerating a non-Error throw. */
function errMsg(err: unknown): string {
  return templateText(err instanceof Error ? err.message : err);
}

/** Keep detached host completions on the terminal's existing error channel.
 * Callers start the operation first, preserving synchronous throws and dispatch order. */
function observeHostCompletion(completion: void | Promise<void>): void {
  if (completion) {
    void completion.catch((error: unknown) => {
      console.error("[sh-session] asynchronous host operation failed:", error);
    });
  }
}

interface SinkQueue {
  push: (bytes: Uint8Array) => void;
  eof: () => void;
  read: () => Promise<Uint8Array | null>;
  waitReadable: (ms: number) => Promise<boolean>;
}

/** The read-only subset of SinkQueue forkPipeline's `exec` actually consumes
 * — a real SinkQueue satisfies it structurally, and so does the ad-hoc
 * stdin-only wrapper built for a non-interactive (fork-of-a-non-terminal)
 * caller, with no need to fake `push`/`eof`. */
interface ReadableQueue {
  read: () => Promise<Uint8Array | null>;
  waitReadable: (ms: number) => Promise<boolean>;
}

interface JobControl {
  kill: (code: number) => void;
  signal?: (signo: number) => void;
}

interface Job {
  pid: number;
  jobNo: number;
  label: string;
  state: "running" | "stopped" | "done";
  exitCode: number | null;
  controls: JobControl[];
  pendingGos: (() => void)[];
  stdinQueue: SinkQueue | null;
  exitPromise: Promise<number>;
  exitResolve: (code: number) => void;
  stopResolve: ((v: "stopped") => void) | null;
}

/** Resolve a possibly-relative path against `cwd`, collapsing `.`/`..`. Redirect targets
 * arrive relative to ash's cwd, but the host opens them by absolute VFS path. */
function resolveAgainstCwd(cwd: string, p: string) {
  const abs = p.startsWith("/") ? p : (cwd === "/" ? "" : cwd) + "/" + p;
  const out = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

// Applets that take over the screen (raw mode + alt-screen). For these the
// terminal switches the line discipline to RAW so keystrokes reach the program
// byte-for-byte, and passes the window size in COLUMNS/LINES (#91 item 3).
const FULLSCREEN = new Set(["vi", "vim", "less", "more", "hexedit", "ed", "bc", "dc"]);

const SH_WASM_URL = new URL("../../../../../vendor/busybox/sh.wasm", import.meta.url);
const SH_WORKER_URL = new URL("./sh-worker.ts", import.meta.url);

let shModulePromise: Promise<WebAssembly.Module> | null = null;

/** Compile sh.wasm once; subsequent calls return the cached Module. */
function loadSh() {
  return (shModulePromise ??= (async () => {
    const bytes = await (await fetch(SH_WASM_URL)).arrayBuffer();
    return WebAssembly.compile(bytes);
  })());
}

/** Load coreutils+busybox+file+curl+vim packages once; used by the spawn callback. */
let packagesPromise: Promise<Awaited<ReturnType<typeof loadCoreutils>>[]> | null = null;

function loadPackages() {
  return (packagesPromise ??= Promise.all([
    loadCoreutils(),
    loadBusybox(),
    loadFile(),
    loadCurl(),
    loadVim(),
    loadViu(),
  ]));
}

/**
 * Open an ash (sh.wasm) session. Returns the byte-duplex the renderer wires to.
 * The session duplex is identical to openSession()'s so the terminal app is
 * backend-agnostic — same { write, onData, resize, kill } shape.
 * @param {{ winsize?: { cols: number, rows: number }, cwd?: string }} [_opts]
 */
export async function openShSession(
  _opts: {
    winsize?: { cols: number; rows: number };
    cwd?: string;
    env?: Record<string, string>;
  } = {},
) {
  const adapter = createVfsAdapter(vfs);
  // The session's HOME, and its cwd when the spawn bridge reports none (older
  // sh.wasm, or a getcwd failure in the guest). The bridge normally carries
  // ash's live cwd (#143).
  const home = vfs.folder("home");

  // Window size for full-screen TUIs (vi reads COLUMNS/LINES — WASI has no
  // winsize ioctl); updated by resize() below.
  let winCols = _opts.winsize?.cols ?? 80;
  let winRows = _opts.winsize?.rows ?? 24;

  // ash's last-known working directory, carried by the yore_spawn bridge (#143)
  // on every external command. Seeded with the launch cwd; refreshed whenever a
  // spawn op reports ash's live cwd.
  let lastCwd = _opts.cwd || home;

  // Load applet packages, the curl CA bundle and sh.wasm in parallel — all
  // cached after first launch.
  const [packages, caBundle, shModule] = await Promise.all([
    loadPackages(),
    loadCaBundle(),
    loadSh(),
  ]);

  // Build the runner used by spawnApplet. Each ash tab gets its own runner
  // instance pointing at the same packages + async VFS. Desktop host commands
  // (`open`, `quit` — sdk/system/commands.js, #106 item 5) resolve FIRST: ash
  // routes every non-builtin through yore_spawn, so a JS-implemented command in
  // the spawn path gives the sandboxed shell desktop reach with no new bridge
  // ops — and it works inside pipelines and `$()`, which a builtin can't.
  const hostCommands = createHostCommands(desktop);
  const wasmRunner = makeWorkerBinRunner({
    packages,
    asyncVfs: adapter.sync,
    net: getSharedNetProvider("terminal").backend,
    caBundle,
  });
  let rawTerminalUsers = 0;
  const runner = (rawCtx: ShCtx) => {
    const command = rawCtx.argv[0];
    if (command === undefined) return Promise.resolve(0);
    // Terminal identity and current dimensions are process environment, shared
    // by all commands and all ash spawn paths (including pipes/redirection).
    const dimensions: Record<string, string> = FULLSCREEN.has(command)
      ? {}
      : {
          COLUMNS: String(winCols),
          LINES: String(winRows),
        };
    const ctx = {
      ...rawCtx,
      terminal: controllingTerminal,
      env: { ..._opts.env, ...dimensions, ...rawCtx.env },
    };
    // Job-control commands (#180) are session-scoped (they act on THIS tab's
    // job table), so they resolve before the desktop registry and the wasm
    // applet map. Declared below (executed lazily, after init).
    const jobCmd = jobCommands.get(command);
    if (jobCmd) return Promise.resolve(jobCmd(ctx));
    const host = hostCommands.get(command);
    if (host) return Promise.resolve(host(ctx));
    // Interactive SSH client (Go x/crypto/ssh wasm) — not a WASI applet; needs
    // the terminal stdin + vnet hostConnect. Same resolve-first seam as host
    // commands so `ssh user@host` works in ash (and inside pipelines/`$()`).
    // `ping` — vnet ICMP / p2p peer echo (sdk/lib/sh/internal/commands/ping-command.ts). Same
    // resolve-first seam as host commands; honors ctx.signal (pipelines) for
    // early stop, and a finite default count keeps the plain-spawn path
    // (which carries no signal) bounded.
    if (command === "ping") {
      return runPing({
        argv: ctx.argv,
        stdout: ctx.stdout,
        stderr: ctx.stderr,
        signal: ctx.signal,
      });
    }
    // `ifconfig` — read-only interface report (sdk/lib/sh/internal/commands/ifconfig-command.ts). Same
    // resolve-first seam; one-shot, so no signal plumbing needed.
    if (command === "ifconfig") {
      return runIfconfig({ argv: ctx.argv, stdout: ctx.stdout, stderr: ctx.stderr });
    }
    // `aft` — AfterTalk AppleTalk & AFP client (sdk/lib/sh/internal/commands/aft-command.ts).
    if (command === "aft") {
      return runAft({
        argv: ctx.argv,
        cwd: ctx.cwd,
        stdout: ctx.stdout,
        stderr: ctx.stderr,
        tty: ctx.tty,
        signal: ctx.signal,
      });
    }
    if (command === "ssh") {
      return withForeground(async (stdin) =>
        runSsh({
          argv: ctx.argv,
          env: ctx.env,
          stdin,
          stdout: ctx.stdout,
          stderr: ctx.stderr,
          winsize: ctx.winsize,
        }),
      );
    }
    if (FULLSCREEN.has(command)) {
      rawTerminalUsers++;
      ld.setMode("raw");
      fullscreenForeground = true;
      return wasmRunner(ctx).finally(() => {
        rawTerminalUsers--;
        if (rawTerminalUsers === 0) {
          fullscreenForeground = false;
          ld.setMode("canonical");
        }
      });
    }
    return wasmRunner(ctx);
  };

  // Output pipe: bytes from ash's stdout/stderr (or from spawned applets whose
  // output is forwarded by the spawn servicer) flow here to the renderer.
  const listeners: ((bytes: Uint8Array) => void)[] = [];
  function onData(cb: (bytes: Uint8Array) => void) {
    listeners.push(cb);
  }
  function emitData(bytes: Uint8Array) {
    if (bytes.length === 0) return; // ash flushes empty writes — drop them
    for (const cb of listeners) cb(bytes);
  }

  // SAB + servicer for the sh worker. The servicer handles:
  //   • VFS ops (the usual futex path)
  //   • OP.READ_STDIN (blocking stdin for ash's read builtin)
  //   • OP.SPAWN (external command dispatch — the M2 hook)
  const sab = createSab();

  // ── Stdin queues ──────────────────────────────────────────────────────────
  // We maintain a stack-style "current stdin sink".  The default sink is ash's
  // own queue (OP.READ_STDIN for ash's `read` builtin / prompt input).  While
  // a foreground applet is running, `currentSink` points at that applet's
  // queue, and the LD's onLine routes there instead of ash's queue.
  // When the applet finishes, we pop back to ash's queue.
  //
  // makeSinQueue() returns { push(bytes), eof(), read() } — a simple async
  // FIFO with a single waiter slot (same pattern as ash's original queue).

  function makeSinkQueue(): SinkQueue {
    const chunks: Uint8Array[] = [];
    let isEof = false;
    let waiter: ((v: Uint8Array | null) => void) | null = null;
    /** Non-consuming readability waiters (read -t, #182). */
    const peekWaiters: (() => void)[] = [];

    function notifyPeek() {
      for (const w of peekWaiters.splice(0)) w();
    }
    function push(bytes: Uint8Array) {
      if (isEof) return;
      notifyPeek();
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve(bytes);
      } else {
        chunks.push(bytes);
      }
    }
    function eof() {
      if (isEof) return;
      isEof = true;
      notifyPeek();
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve(null);
      }
    }
    function read(): Promise<Uint8Array | null> {
      if (chunks.length) return Promise.resolve(chunks.shift() ?? null);
      if (isEof) return Promise.resolve(null);
      return new Promise((resolve) => {
        waiter = resolve;
      });
    }
    /** Wait up to `ms` for data/EOF WITHOUT consuming. true = readable. */
    function waitReadable(ms: number): Promise<boolean> {
      if (chunks.length || isEof) return Promise.resolve(true);
      if (ms <= 0) return Promise.resolve(false);
      return new Promise((resolve) => {
        const t = setTimeout(() => {
          resolve(false);
        }, ms);
        peekWaiters.push(() => {
          clearTimeout(t);
          resolve(true);
        });
      });
    }
    return { push, eof, read, waitReadable };
  }

  // Ash's stdin queue — receives terminal input when no applet is running.
  const ashQueue = makeSinkQueue();

  // Current foreground sink: starts as ash's queue; swapped to an applet's
  // queue while a spawn is in flight.
  let currentSink = ashQueue;

  // True while a full-screen TUI (vi) is the foreground applet — resize() then
  // wakes it with a NUL byte so it reflows immediately (#119).
  let fullscreenForeground = false;

  // Called by the LD when the ash process should exit (^D on empty line with
  // no applet running).
  function closeStdin() {
    ashQueue.eof();
  }

  // ── Spawn helpers ──────────────────────────────────────────────────────────
  // withForeground(fn) swaps in a fresh applet queue as the LD sink, calls
  // fn(queue), and restores the PREVIOUS sink when the promise settles (a
  // forkshell child can hold the foreground while its own applet briefly
  // takes it — restoring to ashQueue unconditionally would strand the child).
  // The queue's read() is used as the applet's stdin.

  async function withForeground<T>(fn: (q: SinkQueue) => Promise<T> | T) {
    const q = makeSinkQueue();
    const prev = currentSink;
    currentSink = q;
    try {
      return await fn(q);
    } finally {
      q.eof(); // ensure any pending read() resolves at EOF
      currentSink = prev;
    }
  }

  const controllingTerminal: TerminalIO = {
    read: () => (currentSink === ashQueue ? withForeground((q) => q.read()) : currentSink.read()),
    write: emitData,
    readable: (ms) => currentSink.waitReadable(ms),
  };

  // Live child sh.wasm workers (forkshell children, M6) — terminated on kill.
  const childWorkers = new Set<ModuleWorker>();

  /** Immediate-EOF stdin for capture/background children. */
  const eofRead: StdinRead = () => Promise.resolve(null);

  // ── Job control (#180) ──────────────────────────────────────────────────
  // Fork children are real host-side workers, so jobs are host-side objects.
  // Suspension (^Z) is DEFERRED SERVICE: a fork child blocks on Atomics.wait
  // for every syscall (VFS, stdin, blocking stdout), and while a job is
  // stopped we queue its servicer wake-ups instead of running them — the
  // worker parks at its next syscall with zero CPU and full state. fg/bg
  // flush the queue. ^C terminates the job's worker tree (the M5 SIGPIPE
  // teardown). The genuinely-unsuspendable residue: a stage that makes no
  // syscalls and writes nothing.

  // Job — see the module-level `interface Job` near the top of this file.

  const jobs = new Map<number, Job>(); // pid -> Job
  let nextPid = 100;
  let nextJobNo = 1;
  /** The job currently holding the terminal foreground (subshell/pipeline),
   * target of ^C / ^Z. Plain applet spawns keep the old currentSink path. */
  let fgJob: Job | null = null;

  function createJob(label: string): Job {
    let exitResolve!: (code: number) => void;
    const exitPromise = new Promise<number>((resolve) => {
      exitResolve = resolve;
    });
    const job: Job = {
      pid: nextPid++,
      jobNo: nextJobNo++,
      label,
      state: "running",
      exitCode: null,
      controls: [],
      pendingGos: [],
      stdinQueue: null,
      exitResolve,
      exitPromise,
      stopResolve: null,
    };
    jobs.set(job.pid, job);
    return job;
  }

  function jobDone(job: Job, code: number) {
    if (job.state === "done") return;
    job.state = "done";
    job.exitCode = code;
    job.exitResolve(code);
  }

  function stopJob(job: Job) {
    if (job.state !== "running") return;
    job.state = "stopped";
    job.stopResolve?.("stopped");
  }

  function resumeJob(job: Job) {
    if (job.state !== "stopped") return;
    job.state = "running";
    for (const go of job.pendingGos.splice(0)) go();
  }

  function killJob(job: Job, code: number) {
    if (job.state === "done") return;
    for (const c of job.controls) c.kill(code);
    jobDone(job, code);
  }

  /** Deliver a (non-fatal) signal to a job's shells — trap delivery (#180).
   * The job keeps running; its shells pick the signal up at their next
   * evaltree/cmdloop poll and run their trap handlers (or abort the current
   * command for untrapped SIGINT). */
  function signalJob(job: Job, signo: number) {
    if (job.state === "done") return;
    for (const c of job.controls) c.signal?.(signo);
    if (job.state === "stopped") resumeJob(job); // a signal wakes a stopped job
  }

  /** Hold the foreground on `job` until it exits or stops (^Z). Resolves to
   * the exit code, or the string 'stopped'. */
  function foregroundWait(job: Job) {
    fgJob = job;
    const stopP = new Promise<"stopped">((res) => {
      job.stopResolve = res;
    });
    return Promise.race([job.exitPromise, stopP]).finally(() => {
      if (fgJob === job) fgJob = null;
      job.stopResolve = null;
    });
  }

  /** %n (job number) or pid; null/undefined → most recent stopped, else most
   * recent job. */
  function findJob(spec: string): Job | null {
    const all = [...jobs.values()].filter((j) => j.state !== "done");
    if (!spec) {
      return (
        all
          .slice()
          .reverse()
          .find((j) => j.state === "stopped") ??
        all.at(-1) ??
        null
      );
    }
    if (spec.startsWith("%")) {
      const n = parseInt(spec.slice(1), 10);
      return all.find((j) => j.jobNo === n) ?? null;
    }
    return jobs.get(parseInt(spec, 10)) ?? null;
  }

  function jobLine(job: Job) {
    const st =
      job.state === "done"
        ? `Done(${String(job.exitCode)})`
        : job.state === "stopped"
          ? "Stopped"
          : "Running";
    return `[${String(job.jobNo)}]  ${String(job.pid).padEnd(6)} ${st.padEnd(10)} ${job.label}\n`;
  }

  /** Re-attach the terminal foreground to `job` and wait (shared by the fg
   * launch path and the `fg` command). Returns the exit code, or 148 after a
   * (re-)stop. */
  async function attachForeground(job: Job, write: (t: string) => void) {
    const prevSink = currentSink;
    if (job.stdinQueue) currentSink = job.stdinQueue;
    const r = await foregroundWait(job);
    currentSink = prevSink;
    if (r === "stopped") {
      write(`\n[${String(job.jobNo)}]+  Stopped    ${job.label}\n`);
      return 148; // 128 + SIGTSTP, bash-style
    }
    job.stdinQueue?.eof();
    jobs.delete(job.pid);
    return r;
  }

  // Session job-control commands — resolved by `runner` before the desktop
  // registry, so they work in both fork children and pipelines.
  const jobCommands = new Map<string, (ctx: ShCtx) => number | Promise<number>>();
  {
    const W = (ctx: ShCtx) => (t: string) => {
      ctx.stdout.write(enc.encode(t.replace(/\n/g, "\r\n")));
    };
    const E = (ctx: ShCtx) => (t: string) => {
      ctx.stderr.write(enc.encode(t.replace(/\n/g, "\r\n")));
    };

    jobCommands.set("jobs", (ctx: ShCtx) => {
      const w = W(ctx);
      for (const job of jobs.values()) {
        w(jobLine(job));
        if (job.state === "done") jobs.delete(job.pid); // reap on listing
      }
      return 0;
    });

    jobCommands.set("wait", async (ctx: ShCtx) => {
      const specs = ctx.argv.slice(1);
      if (specs.length === 0) {
        let code = 0;
        for (const job of jobs.values()) {
          if (job.state === "done") {
            code = job.exitCode ?? 0;
          } else {
            code = await job.exitPromise;
          }
          jobs.delete(job.pid);
        }
        return code;
      }
      let code = 0;
      for (const spec of specs) {
        const job = findJob(spec);
        if (!job) {
          E(ctx)(`wait: ${spec}: no such job\n`);
          return 127;
        }
        code = job.state === "done" ? (job.exitCode ?? 0) : await job.exitPromise;
        jobs.delete(job.pid);
      }
      return code;
    });

    jobCommands.set("fg", async (ctx: ShCtx) => {
      const job = findJob(ctx.argv[1] ?? "");
      if (!job || job.state === "done") {
        E(ctx)(`fg: ${ctx.argv[1] ?? "current"}: no such job\n`);
        return 1;
      }
      W(ctx)(`${job.label}\n`);
      resumeJob(job);
      return attachForeground(job, W(ctx));
    });

    jobCommands.set("bg", (ctx: ShCtx) => {
      const job = findJob(ctx.argv[1] ?? "");
      if (!job || job.state !== "stopped") {
        E(ctx)(`bg: ${ctx.argv[1] ?? "current"}: no stopped job\n`);
        return 1;
      }
      resumeJob(job);
      W(ctx)(`[${String(job.jobNo)}]+ ${job.label} &\n`);
      return 0;
    });

    // kill -SIG: deliverable signals go to the job's signal cell (traps run,
    // untrapped SIGINT aborts); KILL/TERM (and bare kill) terminate the
    // worker tree — there's no in-guest default-action machinery to do it.
    const SIGNOS: Record<string, number> = {
      HUP: 1,
      INT: 2,
      QUIT: 3,
      KILL: 9,
      USR1: 10,
      USR2: 12,
      TERM: 15,
      CONT: 18,
    };
    jobCommands.set("kill", (ctx: ShCtx) => {
      let signo = 15;
      const specs = [];
      for (const a of ctx.argv.slice(1)) {
        if (a.startsWith("-")) {
          const name = a.slice(1).replace(/^SIG/, "").toUpperCase();
          signo = /^\d+$/.test(name) ? parseInt(name, 10) : (SIGNOS[name] ?? -1);
          if (signo < 0) {
            E(ctx)(`kill: ${a}: invalid signal\n`);
            return 1;
          }
        } else specs.push(a);
      }
      if (specs.length === 0) {
        E(ctx)("kill: usage: kill [-signal] %job|pid ...\n");
        return 1;
      }
      let rc = 0;
      for (const spec of specs) {
        const job = findJob(spec);
        if (!job) {
          E(ctx)(`kill: ${spec}: no such job\n`);
          rc = 1;
          continue;
        }
        if (signo === 9 || signo === 15) killJob(job, 128 + signo);
        else if (signo === 18)
          resumeJob(job); // SIGCONT = bg-style resume
        else signalJob(job, signo);
      }
      return rc;
    });
  }

  /**
   * Build the servicer spawn/fork callbacks for ONE shell process (the root
   * ash, or a forkshell child). `emit` is where the process's stdout goes —
   * the terminal for the root and for subshell children, a capture sink for
   * $(shell-code) children, a pipe queue for pipeline stages. `stdinRead` is
   * the process's stdin source: null means the process owns the terminal
   * foreground (applets acquire stdin via the LD sink swap); otherwise the
   * process's applets read from the same source the shell itself does (a
   * pipeline stage's `cat` reads the pipe, a capture child's reads EOF).
   * stderr always goes to the terminal (emitData), matching POSIX $(...)
   * semantics.
   * `tty` is whether this process's stdout reaches the terminal (false for
   * capture children and non-last pipeline stages — isatty truthfulness,
   * #182 item 5).
   * @param {(b: Uint8Array) => void} emit
   * @param {(() => Promise<Uint8Array|null>) | null} stdinRead
   * @param {boolean} [tty]
   */
  function makeSpawnEnv(
    emit: (b: Uint8Array) => void,
    stdinRead: StdinRead | null,
    tty: boolean = true,
  ) {
    const interactive = stdinRead === null;
    const withStdin: (fn: (q: { read: StdinRead }) => Promise<number>) => Promise<number> =
      interactive ? withForeground : (fn) => fn({ read: stdinRead });
    // The spawn callback: given argv from ash's yore.spawn, run the applet via the
    // worker-based bin runner. Stdio is wired to the process's `emit` sink.
    // M2c: stdin is routed from the terminal's LD while the applet is running.
    // `cwd` is ash's live working directory (#143) — carried by the yore_spawn
    // bridge so `cd` propagates to spawned externals (relative paths, bare `ls`).
    async function spawnApplet(argv: string[], cwd: string) {
      const command = argv[0];
      if (command === undefined) return 0;
      const pwd = cwd || home;
      if (cwd) lastCwd = cwd;
      // Full-screen TUIs (vi) need the tty in RAW mode — byte-for-byte keystrokes
      // (arrows, ESC, `:`) straight to the program, no echo/line-cooking. Restore
      // cooked mode on exit so the prompt + line editing come back. The window
      // size travels via the live ctx.winsize getter (ioctl TIOCGWINSZ → futex
      // OP.GET_WINSIZE, #119) — deliberately NOT via COLUMNS/LINES env, which
      // BusyBox's get_terminal_width_height prefers OVER a successful ioctl
      // (wh_helper's documented env-override) and which would pin vi to the
      // launch-time size, breaking resize-mid-edit reflow.
      const fullscreen = interactive && FULLSCREEN.has(command);
      const env: Record<string, string> = fullscreen
        ? { HOME: home, USER: "user", PATH: "/bin", PWD: pwd, TERM: "xterm" }
        : { HOME: home, USER: "user", PATH: "/bin", PWD: pwd };
      return await withStdin((q) => {
        const stdinPipe = withReadAll(() => q.read());
        const stdout = {
          write: (b: Uint8Array) => {
            emit(b);
          },
        };
        const stderr = {
          write: (b: Uint8Array) => {
            emitData(b);
          },
        };
        // winsize: live tty size getter for vi's TIOCGWINSZ shim (#119).
        const ctx: ShCtx = {
          argv,
          env,
          cwd: pwd,
          stdin: stdinPipe,
          stdout,
          stderr,
          tty,
          stdinIsTty: interactive,
          winsize: () => ({ cols: winCols, rows: winRows }),
        };
        return runner(ctx).catch((err: unknown) => {
          emitData(enc.encode(`${String(argv[0])}: ${errMsg(err)}\n`));
          return 1;
        });
      });
    }

    // M5 (#106 item 3) pipeline callback: run all stages CONCURRENTLY, each in
    // its own applet worker, joined by async pipe queues. Stage 0 reads from the
    // live terminal (M2c); stage N's stdout pushes into stage N+1's stdin queue
    // (the futex stdin path delivers it chunk-by-chunk as the consumer reads).
    // Streaming/interactive pipelines (`tail -f log | grep x`, `yes | head`) now
    // flow instead of hanging on a serial buffer:
    //   • EOF propagates downstream — a stage's exit EOFs the next stage's stdin.
    //   • SIGPIPE-ish upstream teardown — when a stage exits, every stage BEFORE
    //     it is aborted (its writes have nowhere to go), so `yes | head` ends.
    // Pipeline exit code is the LAST stage's (POSIX, no pipefail). Known limit:
    // stdout arrives via non-blocking postMessage, so there's no real
    // backpressure — a producer can outrun its consumer and grow the pipe queue
    // until a downstream exit aborts it (fine for `yes | head`; pathological for
    // an infinite producer piped into a slow-but-never-exiting consumer).
    async function spawnPipeline(stages: string[][], cwd: string) {
      if (!stages.length) return 0;
      const pwd = cwd || home;
      if (cwd) lastCwd = cwd;
      return withStdin(async (q) => {
        // pipes[i] carries stage i's stdout → stage i+1's stdin.
        const pipes = stages.slice(0, -1).map(() => makeSinkQueue());
        const pipeAt = (index: number) => {
          const pipe = pipes[index];
          if (!pipe) throw new Error(`Missing pipeline queue ${String(index)}`);
          return pipe;
        };
        const aborters = stages.map(() => new AbortController());

        const runs = stages.map((argv: string[], i: number) => {
          const isLast = i === stages.length - 1;
          const aborter = aborters[i];
          if (!aborter) throw new Error(`Missing abort controller for pipeline stage ${String(i)}`);
          const stdinPipe = withReadAll(i === 0 ? () => q.read() : () => pipeAt(i - 1).read());
          const stdout = isLast
            ? {
                write: (b: Uint8Array) => {
                  emit(b);
                },
              }
            : {
                write: (b: Uint8Array) => {
                  pipeAt(i).push(b instanceof Uint8Array ? b : new Uint8Array(b));
                },
              };
          const stderr = {
            write: (b: Uint8Array) => {
              emitData(b);
            },
          };

          const ctx: ShCtx = {
            argv,
            env: { HOME: home, USER: "user", PATH: "/bin", PWD: pwd },
            cwd: pwd,
            stdin: stdinPipe,
            stdout,
            stderr,
            tty: isLast ? tty : false, // mid-pipeline stdout is a pipe (#182)
            stdinIsTty: i === 0 && interactive,
            winsize: () => ({ cols: winCols, rows: winRows }),
            signal: aborter.signal,
          };
          return runner(ctx)
            .catch((err: unknown) => {
              emitData(enc.encode(`${argv[0] ?? "pipeline"}: ${errMsg(err)}\n`));
              return 1;
            })
            .then((code) => {
              // This stage is done: its reader sees EOF, its writers see a
              // closed pipe (abort = worker.terminate, the same path as ^C).
              if (!isLast) pipeAt(i).eof();
              for (let j = 0; j < i; j++) aborters[j]?.abort();
              return code;
            });
        });

        const codes = await Promise.all(runs);
        return codes[codes.length - 1] ?? 0;
      });
    }

    // M3a: spawnRedirect — run a single external command with file redirections.
    // `redirs` is [{fd, op, path}] where:
    //   op 0 = truncate write (>)    fd 1 = stdout, 2 = stderr
    //   op 1 = append (>>)            fd 0 = stdin
    //   op 2 = read (<)
    // We only handle fd 0/1/2.  Other fds fall back to plain spawnApplet.
    async function spawnRedirect(
      argv: string[],
      redirs: Array<{ fd: number; op: number; path: string }>,
      cwd: string,
    ) {
      const pwd = cwd || home;
      if (cwd) lastCwd = cwd;
      return withStdin(async (q) => {
        // Build redirect streams for stdin (fd=0), stdout (fd=1), stderr (fd=2).
        // Unknown fds: ignore for now (fall back to terminal I/O).
        let ttyStdout = false,
          ttyStderr = false,
          ttyStdin = false;
        let stdinRead: StdinRead = () => q.read(); // default: terminal
        let stdoutCollect: { chunks: Uint8Array[]; path: string; append: boolean } | null = null;
        let stderrCollect: { chunks: Uint8Array[]; path: string; append: boolean } | null = null;

        // Redirect targets arrive relative to ash's cwd (#143); the host opens
        // them by absolute VFS path, so resolve each against pwd first.
        // op 3 (#182 item 1): the "path" field IS the heredoc body — feed it
        // to the applet's stdin directly, no VFS involved.
        for (const r of redirs) {
          const { fd, op } = r;
          if (fd === 0 && op === 3) {
            ttyStdin = false;
            const body = enc.encode(r.path);
            let hOff = 0;
            stdinRead = () => {
              if (hOff >= body.length) return Promise.resolve(null);
              const chunk = body.subarray(hOff, hOff + 16384);
              hOff += chunk.length;
              return Promise.resolve(chunk);
            };
            continue;
          }
          const path = resolveAgainstCwd(pwd, r.path);
          if (path === "/dev/tty") {
            if (fd === 0 && op === 2) {
              stdinRead = controllingTerminal.read;
              ttyStdin = true;
            }
            // Output already defaults to the terminal, even when a parent
            // shell is capturing this command's stdout.
            if (fd === 1 && op !== 2) ttyStdout = true;
            if (fd === 2 && op !== 2) ttyStderr = true;
            continue;
          }
          if (fd === 0 && op === 2) {
            // stdin from file
            ttyStdin = false;
            let stdinContent = null;
            try {
              stdinContent = await vfs.readBlob(path);
              const buf = new Uint8Array(await stdinContent.arrayBuffer());
              let offset = 0;
              stdinRead = () => {
                if (offset >= buf.length) return Promise.resolve(null);
                const chunk = buf.subarray(offset, offset + 16384);
                offset += chunk.length;
                return Promise.resolve(chunk);
              };
            } catch {
              // File not found — provide empty stdin
              stdinRead = () => Promise.resolve(null);
            }
          } else if (fd === 1 && (op === 0 || op === 1)) {
            ttyStdout = false;
            stdoutCollect = { chunks: [], path, append: op === 1 };
          } else if (fd === 2 && (op === 0 || op === 1)) {
            ttyStderr = false;
            stderrCollect = { chunks: [], path, append: op === 1 };
          }
        }

        const stdout = ttyStdout
          ? { write: emitData }
          : stdoutCollect
            ? {
                write: (b: Uint8Array) =>
                  stdoutCollect.chunks.push(b instanceof Uint8Array ? b : new Uint8Array(b)),
              }
            : {
                write: (b: Uint8Array) => {
                  emit(b);
                },
              };
        const stderr = ttyStderr
          ? { write: emitData }
          : stderrCollect
            ? {
                write: (b: Uint8Array) =>
                  stderrCollect.chunks.push(b instanceof Uint8Array ? b : new Uint8Array(b)),
              }
            : {
                write: (b: Uint8Array) => {
                  emitData(b);
                },
              };

        const ctx: ShCtx = {
          argv,
          env: { HOME: home, USER: "user", PATH: "/bin", PWD: pwd },
          cwd: pwd,
          stdin: withReadAll(stdinRead),
          stdout,
          stderr,
          tty: ttyStdout ? true : stdoutCollect ? false : tty, // redirected stdout is a file (#182)
          stdinIsTty: ttyStdin || (interactive && !redirs.some((r) => r.fd === 0)),
          winsize: () => ({ cols: winCols, rows: winRows }),
        };

        let exitCode;
        try {
          exitCode = await runner(ctx);
        } catch (err) {
          emitData(enc.encode(`${String(argv[0])}: ${errMsg(err)}\n`));
          exitCode = 1;
        }

        // Flush collected stdout/stderr to VFS.
        for (const col of [stdoutCollect, stderrCollect]) {
          if (!col) continue;
          if (col.path === "/dev/null") continue; // #182: discard
          const totalLen = col.chunks.reduce((s, c) => s + c.length, 0);
          const combined = new Uint8Array(totalLen);
          let off = 0;
          for (const c of col.chunks) {
            combined.set(c, off);
            off += c.length;
          }
          try {
            if (col.append) {
              // Read existing content then write combined (append semantics).
              let existing = new Uint8Array(0);
              try {
                const blob = await vfs.readBlob(col.path);
                existing = new Uint8Array(await blob.arrayBuffer());
              } catch {
                // File doesn't exist yet — start fresh.
              }
              const merged = new Uint8Array(existing.length + combined.length);
              merged.set(existing, 0);
              merged.set(combined, existing.length);
              await vfs.write(col.path, {
                type: "file",
                blob: new Blob([merged]),
                mime: "application/octet-stream",
                size: merged.length,
              });
            } else {
              await vfs.write(col.path, {
                type: "file",
                blob: new Blob([combined]),
                mime: "application/octet-stream",
                size: combined.length,
              });
            }
          } catch (err) {
            emitData(enc.encode(`${col.path}: write error: ${errMsg(err)}\n`));
          }
        }

        return exitCode;
      });
    }

    // M3b: spawnCapture — run a single external command and capture its stdout.
    // Returns a Uint8Array of captured stdout bytes, or null if the command is
    // not an external applet (host can't run it).
    async function spawnCapture(argv: string[], cwd: string) {
      const pwd = cwd || home;
      if (cwd) lastCwd = cwd;
      const chunks: Uint8Array[] = [];
      const stdout = {
        write: (b: Uint8Array) => chunks.push(b instanceof Uint8Array ? b : new Uint8Array(b)),
      };
      const stderr = {
        write: (b: Uint8Array) => {
          emitData(b);
        },
      }; // stderr goes to terminal as usual

      // We don't use withForeground here: $(external) runs while ash is blocked
      // waiting for yore_spawn_capture to return; there is no concurrent terminal
      // input during this call, so the stdin routing is irrelevant.
      const ctx: ShCtx = {
        argv,
        env: { HOME: home, USER: "user", PATH: "/bin", PWD: pwd },
        cwd: pwd,
        stdin: withReadAll(() => Promise.resolve(null)), // empty stdin for capture
        stdout,
        stderr,
        tty: false, // $() capture is a pipe (#182)
        stdinIsTty: false,
      };

      try {
        await runner(ctx);
      } catch {
        // Command not found in applet runner → return null so ash falls through
        // to its pipe/fork path (which also fails, same behaviour as before M3b).
        return null;
      }

      const totalLen = chunks.reduce((s, c) => s + c.length, 0);
      const buf = new Uint8Array(totalLen);
      let off = 0;
      for (const c of chunks) {
        buf.set(c, off);
        off += c.length;
      }
      return buf;
    }

    // ── cb forkshell (M6, #106 item 1): fork-without-exec ──────────────────────
    // `block` is ash's serialized shell state + the node to run (opaque to the
    // host). runForkChild boots a FRESH sh.wasm worker with argv ["sh","--fs"]
    // and the block in the start message; the child installs the state and
    // evaluates the node. Children get their own SAB + servicer built from the
    // same makeSpawnEnv factory, so externals, pipelines, $() and further
    // forks inside the child all work recursively.

    // Foreground subshell: child owns the terminal foreground (so `(read x)`
    // reads typed input) and is registered as a job — ^C kills it, ^Z stops
    // it (148 back to ash, like bash). Background (`&`) children are tracked
    // jobs too: ash gets the pid back for `$!`, and `jobs`/`wait`/`fg`/`kill`
    // act on them.
    async function forkRun(block: Uint8Array, bg: number) {
      if (bg) {
        const job = createJob("subshell &");
        void runForkChild(block, { emit: emitData, stdinRead: eofRead, job, tty: true }).then(
          (c) => {
            jobDone(job, c);
          },
        );
        return job.pid;
      }
      if (!interactive) {
        // Forked from a non-terminal shell (capture/pipe stage): the child
        // inherits this shell's stdout sink, stdin source, and tty-ness; no
        // job entry (it IS part of an enclosing job already).
        return runForkChild(block, { emit, stdinRead, tty });
      }
      const job = createJob("subshell");
      const q = makeSinkQueue();
      job.stdinQueue = q;
      void runForkChild(block, { emit, stdinRead: () => q.read(), terminal: true, job }).then(
        (c) => {
          jobDone(job, c);
        },
      );
      return attachForeground(job, (t: string) => {
        emitData(enc.encode(t.replace(/\n/g, "\r\n")));
      });
    }

    async function forkCapture(block: Uint8Array) {
      const chunks: Uint8Array[] = [] as Uint8Array[];
      const status = await runForkChild(block, {
        emit: (b) => chunks.push(b instanceof Uint8Array ? b : new Uint8Array(b)),
        stdinRead: eofRead,
        tty: false, // $() capture is a pipe (#182)
      });
      const totalLen = chunks.reduce((s, c) => s + c.length, 0);
      const captured = new Uint8Array(totalLen);
      let off = 0;
      for (const c of chunks) {
        captured.set(c, off);
        off += c.length;
      }
      return { captured, status };
    }

    // M6b (#106 item 1): pipelines with shell-code stages (builtins,
    // compounds, functions — `seq 3 | while read l`, `echo hi | read x`).
    // Each stage is a serialized forkshell block; run every stage in its own
    // child shell, joined by the same pipe-queue plumbing as spawnPipeline
    // (M5): EOF propagates downstream, an exiting stage tears down the stages
    // before it, exit code is the last stage's. All-external pipelines never
    // get here (the M2b fast path dispatches them as plain applets).
    async function forkPipeline(blocks: Uint8Array[], bg: number) {
      const exec = async (
        // Only `read`/`waitReadable` are used below — a plain SinkQueue (job.
        // stdinQueue) satisfies this structurally, and so does the ad-hoc
        // read-only wrapper built for the non-interactive branch (no
        // push/eof needed there, so no need to fake a full SinkQueue).
        q: ReadableQueue | null,
        /** @type {Job | null} */ job: Job | null,
      ) => {
        if (!blocks.length) return 0;
        const pipes = blocks.slice(0, -1).map(() => makeSinkQueue());
        const pipeAt = (index: number) => {
          const pipe = pipes[index];
          if (!pipe) throw new Error(`Missing fork pipeline queue ${String(index)}`);
          return pipe;
        };
        const kills = blocks.map(() => null as (() => void) | null);
        const runs = blocks.map((block: Uint8Array, i: number) => {
          const isLast = i === blocks.length - 1;
          const stageStdin = i === 0 ? (q ? () => q.read() : eofRead) : () => pipeAt(i - 1).read();
          const stageReadable =
            i === 0
              ? q
                ? (/** @type {number} */ ms: number) => q.waitReadable(ms)
                : undefined
              : (/** @type {number} */ ms: number) => pipeAt(i - 1).waitReadable(ms);
          const stageEmit = isLast
            ? bg
              ? emitData
              : emit
            : (/** @type {Uint8Array} */ b: Uint8Array) => {
                pipeAt(i).push(b instanceof Uint8Array ? b : new Uint8Array(b));
              };
          return runForkChild(block, {
            emit: stageEmit,
            stdinRead: stageStdin,
            stdinReadable: stageReadable,
            job,
            tty: isLast ? (bg ? true : tty) : false, // mid-pipeline = pipe (#182)
            onSpawn: (kill) => {
              kills[i] = kill;
            },
          }).then((code) => {
            if (!isLast) pipeAt(i).eof();
            for (let j = 0; j < i; j++) kills[j]?.();
            return code;
          });
        });
        const codes = await Promise.all(runs);
        return codes[codes.length - 1] ?? 0;
      };
      if (bg) {
        const job = createJob("pipeline &");
        void exec(null, job).then((c) => {
          jobDone(job, c);
        });
        return job.pid;
      }
      if (!interactive) {
        return exec({ read: stdinRead, waitReadable: () => Promise.resolve(true) }, null);
      }
      const job = createJob("pipeline");
      const q = makeSinkQueue();
      job.stdinQueue = q;
      void exec(q, job).then((c) => {
        jobDone(job, c);
      });
      return attachForeground(job, (t: string) => {
        emitData(enc.encode(t.replace(/\n/g, "\r\n")));
      });
    }

    return {
      spawn: spawnApplet,
      spawnPipeline,
      spawnRedirect,
      spawnCapture,
      forkRun,
      forkCapture,
      forkPipeline,
    };
  } // makeSpawnEnv

  /**
   * Boot a forkshell child: a fresh sh-worker running "sh --fs" seeded with
   * the serialized block. Resolves to the child's exit code. `terminal: true`
   * gives the child the terminal foreground (its applets acquire stdin via
   * the LD swap); otherwise its applets share `stdinRead`. `onSpawn` receives
   * a kill function (SIGPIPE-style teardown for pipeline stages — kill
   * resolves the child as 143).
   * @param {Uint8Array} block
   * @param {{ emit: (b: Uint8Array) => void,
   *           stdinRead: () => Promise<Uint8Array|null>,
   *           terminal?: boolean,
   *           job?: Job | null,
   *           tty?: boolean,
   *           stdinReadable?: (ms: number) => Promise<boolean>,
   *           onSpawn?: (kill: () => void) => void }} opts
   * @returns {Promise<number>}
   */
  function runForkChild(
    block: Uint8Array,
    {
      emit,
      stdinRead,
      terminal,
      job,
      tty = true,
      stdinReadable,
      onSpawn,
    }: {
      emit: (b: Uint8Array) => void;
      stdinRead: () => Promise<Uint8Array | null>;
      terminal?: boolean;
      job?: Job | null;
      tty?: boolean;
      stdinReadable?: (ms: number) => Promise<boolean>;
      onSpawn?: (kill: () => void) => void;
    },
  ): Promise<number> {
    return new Promise((resolve) => {
      const childSab = createSab();
      // Job suspension gate (#180): while the job is stopped, defer emits and
      // servicer wake-ups — the worker parks in Atomics.wait at its next
      // syscall (fork children write stdout through the futex too, so a pure
      // producer parks at its next write).
      const gatedEmit = (/** @type {Uint8Array} */ b: Uint8Array) => {
        if (job && job.state === "stopped")
          job.pendingGos.push(() => {
            emit(b);
          });
        else emit(b);
      };
      const env = makeSpawnEnv(gatedEmit, terminal ? null : stdinRead, tty);
      const childServicer = createServicer(childSab, adapter.sync, {
        stdin: stdinRead,
        stdinReadable, // read -t in fork children (#182)
        terminal: controllingTerminal,
        ...env,
        stdoutWrite: (b: Uint8Array) => {
          gatedEmit(b);
        },
      });
      const service = () => {
        if (job && job.state === "stopped")
          job.pendingGos.push(() => {
            observeHostCompletion(childServicer.service());
          });
        else observeHostCompletion(childServicer.service());
      };
      const w = createModuleWorker(SH_WORKER_URL);
      childWorkers.add(w);
      let settled = false;
      const done = (/** @type {number} */ code: number) => {
        if (settled) return;
        settled = true;
        childWorkers.delete(w);
        observeHostCompletion(w.terminate());
        resolve(code);
      };
      onSpawn?.(() => {
        done(143);
      });
      job?.controls.push({
        kill: (code: number) => {
          done(code);
        },
        // #180 trap delivery: store the signo in the child's SAB cell; the
        // child polls it at evaltree/cmdloop and runs its own traps.
        signal: (signo: number) => {
          raiseSignal(childSab, signo);
        },
      });
      w.onmessage = (e: MessageEvent<unknown>) => {
        const m = e.data;
        if (typeof m !== "object" || m === null || !("t" in m)) return;
        if (m.t === "go") service();
        else if (m.t === "out" && "b" in m && m.b instanceof Uint8Array) gatedEmit(m.b);
        else if (m.t === "err" && "b" in m && m.b instanceof Uint8Array) emitData(m.b);
        else if (m.t === "exit" && "code" in m && typeof m.code === "number") done(m.code);
      };
      w.onerror = (e) => {
        console.error("[sh-session] forkshell child worker error:", e);
        done(127);
      };
      w.postMessage({
        module: shModule,
        sab: childSab,
        argv: ["sh", "--fs"],
        env: { ..._opts.env, HOME: home, USER: "user", PATH: "/bin", PWD: home },
        cwd: home, // the child chdir()s to the serialized curdir itself
        forkBlock: block,
        blockingStdout: true,
        hasTerminal: true,
        tty,
      });
    });
  }

  // ── Interactive prompt: ash's own line editor (§23.14) ──────────────────
  // sh.wasm is built with FEATURE_EDITING: ash paints PS1/PS2 and owns
  // history, ^R, Tab completion (with quoting) and cursor editing. It reads
  // the tty's termios, clears ICANON/ECHO/ISIG for its prompt and restores
  // them before running a command; those tcsetattr calls reach the line
  // discipline below through OP.TTY_MODE, so the tty is raw exactly while ash
  // edits a line and cooked while anything else reads it.
  //
  // True while ash itself is blocked reading stdin — a ^C delivered to ash
  // then also wakes that read (see the LD's SIGINT handler).
  let ashReading = false;

  // The OP.READ_STDIN servicer pulls from ash's queue only.  Applets get their
  // own queue wired directly through the runner's stdin pipe (above).
  const rootEnv = makeSpawnEnv(emitData, null);
  const servicer = createServicer(sab, adapter.sync, {
    terminal: controllingTerminal,
    stdin: () => {
      ashReading = true;
      return ashQueue.read().finally(() => {
        ashReading = false;
      });
    },
    ttyMode: (lflag: number) => {
      ld.setLocalModes(lflag);
    },
    stdinReadable: (ms: number) => ashQueue.waitReadable(ms), // read -t (#182)
    ...rootEnv,
  });

  const worker = createModuleWorker(SH_WORKER_URL);

  worker.onmessage = (e: MessageEvent<unknown>) => {
    const m = e.data;
    if (typeof m !== "object" || m === null || !("t" in m)) return;
    if (m.t === "go") observeHostCompletion(servicer.service());
    else if (m.t === "out" && "b" in m && m.b instanceof Uint8Array) emitData(m.b);
    else if (m.t === "err" && "b" in m && m.b instanceof Uint8Array) emitData(m.b);
    else if (m.t === "exit" && "code" in m && typeof m.code === "number") {
      emitData(enc.encode(`\r\n[ash exited ${String(m.code)}]\r\n`));
      observeHostCompletion(worker.terminate());
    }
  };
  worker.onerror = (e) => {
    // An ErrorEvent from a worker that fails to *load* (e.g. a module import
    // blocked by COEP, or no SharedArrayBuffer) is often detail-less in
    // Chromium — message/filename come back empty. Surface whatever we can and
    // log the raw event + nested error so the console has the real cause.
    const event: {
      filename?: string;
      lineno?: number;
      colno?: number;
      message?: unknown;
      error?: unknown;
    } = e;
    const where = event.filename
      ? ` (${event.filename}:${String(event.lineno ?? "?")}:${String(event.colno ?? "?")})`
      : "";
    // This consumed-property projection preserves native optional property reads,
    // including JavaScript's boxing of a primitive thrown value.
    const nested = event.error as { readonly message?: unknown } | null | undefined;
    const detail =
      event.message ||
      nested?.message ||
      "worker failed to load — see console (usually a module/COEP/SharedArrayBuffer issue)";
    console.error("[sh-session] sh-worker error event:", e, "nested error:", event.error);
    emitData(enc.encode(`\r\n[sh-wasm error: ${templateText(detail)}${where}]\r\n`));
    observeHostCompletion(worker.terminate());
  };

  // The line discipline for the renderer↔ash input path, in the modes ash
  // last set (OP.TTY_MODE). Raw while ash's line editor reads a command line;
  // cooked otherwise — echoing keystrokes, handling Backspace/^U/^W and
  // delivering whole lines on Enter to `read`, here-documents typed at the
  // terminal, and the applets ash runs.
  //
  // M2c: while a foreground applet is running, `currentSink` points at the
  // applet's queue, so typed lines go to the applet rather than ash.  ^D and
  // ^C EOF only the applet's queue; ash's queue is untouched.
  const ld = new LineDiscipline({
    onEcho: (b: Uint8Array) => {
      emitData(b);
    },
    onRaw: (b: Uint8Array) => {
      currentSink.push(b);
    }, // raw mode (vi): keystrokes byte-for-byte to the program
    onLine: (b: Uint8Array) => {
      currentSink.push(b);
    },
    onSignal: (sig: string) => {
      if (sig === "SIGINT") {
        if (fgJob) {
          // Foreground fork job (subshell/pipeline): terminate its worker
          // tree — the M5 SIGPIPE teardown, with SIGINT's status (#180).
          killJob(fgJob, 130);
        } else if (currentSink !== ashQueue) {
          // Foreground applet: EOF its stdin so it can unblock + exit.
          currentSink.eof();
        } else {
          // No foreground fork job / applet: deliver SIGINT to the root
          // shell itself (#180) — a trap handler runs, an untrapped ^C
          // aborts whatever evaltree is mid-flight (finally: ^C breaks a
          // busy loop running INSIDE ash) — and wake a cooked `read` so the
          // poll after it picks the signal up now. (At ash's own prompt the
          // tty is raw and the line editor handles ^C itself.)
          raiseSignal(sab, 2);
          if (ashReading) ashQueue.push(enc.encode("\n"));
        }
      } else if (sig === "SIGTSTP") {
        // ^Z: stop the foreground fork job via deferred service (#180) —
        // its workers park in Atomics.wait at their next syscall; ash gets
        // 148 back and returns to the prompt. fg/bg resume it.
        if (fgJob) stopJob(fgJob);
      }
    },
    // ^D on an empty line:
    //   • if an applet is running → EOF its stdin (applet exits, ash resumes)
    //   • otherwise → EOF ash (exit the shell)
    onEof: () => {
      if (currentSink !== ashQueue) {
        currentSink.eof();
      } else {
        closeStdin();
      }
    },
  });

  const startCwd = lastCwd;
  worker.postMessage({
    module: shModule,
    sab,
    argv: ["sh"],
    // cwd honors the caller (Filer's "open terminal here").
    env: { PS1: "$ ", ..._opts.env, HOME: home, USER: "user", PATH: "/bin", PWD: startCwd },
    cwd: startCwd,
    hasTerminal: true,
    // What the spawn bridge runs, for ash's command-name completion (§23.14):
    // they are not files in a $PATH directory ash could list.
    commands: [
      ...new Set([
        ...packages.flatMap((pkg: { applets: string[] }) => pkg.applets),
        ...hostCommands.keys(),
        ...jobCommands.keys(),
        "ssh", // Go SSH client (sdk/net/ssh.ts) — not a WASI applet
        "ping", // vnet ICMP + p2p echo (commands/ping-command.ts) — not a WASI applet
        "ifconfig", // interface report (commands/ifconfig-command.ts) — not a WASI applet
        "aft", // AfterTalk AppleTalk & AFP CLI (commands/aft-command.ts) — not a WASI applet
      ]),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  });

  return {
    write: (bytes: Uint8Array) => {
      // LineDiscipline.write takes an ArrayBuffer-backed view; the renderer's
      // bytes are one, typed more widely.
      ld.write(bytes as Uint8Array<ArrayBuffer>);
    },
    onData,
    resize: (cols: number, rows: number) => {
      // Track the window size so full-screen TUIs (vi) get the right
      // COLUMNS/LINES on spawn (ash itself doesn't read these from outside) —
      // and so the live OP.GET_WINSIZE getter above reports the new size.
      winCols = cols;
      winRows = rows;
      // A running vi is blocked reading stdin between keystrokes; wake it with
      // a NUL (a no-op key in every vi mode) so its next refresh() re-queries
      // the size via the TIOCGWINSZ shim and reflows immediately (#119).
      if (fullscreenForeground) currentSink.push(Uint8Array.of(0));
    },
    kill: () => {
      closeStdin();
      for (const w of childWorkers) observeHostCompletion(w.terminate());
      childWorkers.clear();
      observeHostCompletion(worker.terminate());
    },
  };
}
