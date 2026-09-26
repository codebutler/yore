// Process — a single entry in the kernel's process table (§8.1 of
// docs/terminal.md). One shape covers both kinds of command: a JS shell
// intrinsic and a wasm32-wasi program (§9). The kernel constructs and drives
// these; app/shell code holds the returned handle and calls `wait()`.
//
// Pure, browser-free — no DOM, no registry import — so it loads headless for
// `bun test`. The registry/service wiring lives in bootstrap.js.

/** Signal name → number (POSIX-ish; enough for exit-code encoding + tests). */
export const SIGNUM = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGTERM: 15,
  SIGCONT: 18,
  SIGSTOP: 19,
  SIGTSTP: 20,
  SIGWINCH: 28,
};

/** A shell exits 128+N when killed by signal N. */
const SIG_EXIT_BASE = 128;

/** Signals that, undelivered to a handler, cooperatively cancel a process. */
const TERMINATING = new Set(["SIGINT", "SIGTERM", "SIGQUIT", "SIGHUP"]);

type ProcStatus =
  | { state: "running" }
  | { state: "stopped" }
  | { state: "exited"; code: number }
  | { state: "signaled"; signal: string };

export class Process {
  pid: number;
  pgid: number;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  kind: "builtin" | "wasi";
  fds: object[]; // [stdin, stdout, stderr, …] (Stream-like)
  status: ProcStatus;
  _ac: AbortController;
  _settled: boolean;
  _resolveExit: (code: number) => void;
  _exit: Promise<number>;
  _onKill: ((sig: string) => void) | null;

  /**
   * @param {{
   *   pid: number, pgid: number, argv: string[],
   *   env: Record<string,string>, cwd: string,
   *   kind: 'builtin' | 'wasi',
   *   fds: object[],   // [stdin, stdout, stderr, …] (Stream-like)
   * }} spec
   */
  constructor(spec: {
    pid: number;
    pgid: number;
    argv: string[];
    env: Record<string, string>;
    cwd: string;
    kind: "builtin" | "wasi";
    fds: object[]; // [stdin, stdout, stderr, …] (Stream-like)
  }) {
    this.pid = spec.pid;
    this.pgid = spec.pgid;
    this.argv = spec.argv;
    this.env = spec.env;
    this.cwd = spec.cwd;
    this.kind = spec.kind;
    this.fds = spec.fds;

    /** @type {{state:'running'}|{state:'stopped'}|{state:'exited',code:number}|{state:'signaled',signal:string}} */
    this.status = { state: "running" };

    this._ac = new AbortController();
    this._settled = false;
    /** @type {(code: number) => void} */
    this._resolveExit = (): void => {};
    this._exit = new Promise((res) => {
      this._resolveExit = res;
    });
    /** Hook the kernel sets for hard teardown (e.g. worker.terminate for wasi). */
    this._onKill = null;
  }

  get stdin() {
    return this.fds[0];
  }
  get stdout() {
    return this.fds[1];
  }
  get stderr() {
    return this.fds[2];
  }

  /** AbortSignal a builtin observes for cooperative `^C` cancellation. */
  get abortSignal() {
    return this._ac.signal;
  }

  /** Resolves with the exit code once the process settles. */
  wait() {
    return this._exit;
  }

  /** Install the kernel's hard-kill hook (wasi worker.terminate, etc.). */
  setOnKill(fn: (sig: string) => void) {
    this._onKill = fn;
  }

  /**
   * Deliver a signal.
   *  - SIGKILL: hard teardown + settle as signaled (true preemption for wasi).
   *  - SIGINT/SIGTERM/SIGQUIT/SIGHUP: cooperative — abort the signal a builtin
   *    watches; the builtin should bail and return, settling the process.
   *  - SIGTSTP/SIGSTOP: mark stopped. SIGCONT: resume. SIGWINCH: no-op here
   *    (the pty/shell handle resize via env + onResize).
   * @param {string} sig
   */
  signal(sig: string) {
    if (this._settled) return;
    if (sig === "SIGKILL") {
      this._hardKill(sig);
      return;
    }
    if (TERMINATING.has(sig)) {
      this._ac.abort(new Error(sig));
      // A wasi process can't observe AbortSignal; the kernel's _onKill
      // terminates its worker. A builtin observes abortSignal and returns.
      if (this.kind === "wasi" && this._onKill) {
        this._onKill(sig);
        this._finish({ state: "signaled", signal: sig });
      }
      return;
    }
    if (sig === "SIGTSTP" || sig === "SIGSTOP") {
      if (this.status.state === "running") this.status = { state: "stopped" };
      return;
    }
    if (sig === "SIGCONT") {
      if (this.status.state === "stopped") this.status = { state: "running" };
      return;
    }
    // SIGWINCH and anything else: delivered, no default action.
  }

  _hardKill(sig: string) {
    if (this._settled) return;
    if (this._onKill) {
      try {
        this._onKill(sig);
      } catch {
        /* ignore teardown errors */
      }
    }
    this._ac.abort(new Error(sig));
    this._finish({ state: "signaled", signal: sig });
  }

  /** @internal Called by the kernel when the command returns or is killed. */
  _finish(status: { state: "exited"; code: number } | { state: "signaled"; signal: string }) {
    if (this._settled) return;
    this._settled = true;
    this.status = status;
    const code =
      status.state === "exited"
        ? status.code
        : SIG_EXIT_BASE + (SIGNUM[status.signal as keyof typeof SIGNUM] ?? 0);
    this._resolveExit(code);
  }

  get settled() {
    return this._settled;
  }
}
