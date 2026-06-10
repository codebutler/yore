// js/apps/terminal/sh-session.js — the ash (sh.wasm) session backend (M2/M2b/M2c).
// Runs BusyBox ash as a real WASI process in a dedicated worker, backed by the
// desktop VFS via the futex bridge. External commands (ls, grep, …) are routed
// through the cb.spawn import → OP.SPAWN servicer → makeWorkerBinRunner, the
// same applet runner the JS shell uses. Pipelines of external commands are
// routed through cb.spawn_pipeline → OP.SPAWN_PIPELINE → spawnPipeline, which
// runs stages serially with in-memory pipes (M2b). M2c: terminal input is
// routed to the foreground applet's stdin while a spawn is in flight; ^D / ^C
// EOF the applet only (ash resumes after the applet exits). Shape: same
// { write, onData, resize, kill } duplex as openSession() so the terminal
// renderer is backend-agnostic.

import { loadCoreutils, loadBusybox, makeWorkerBinRunner } from "../../kernel/wasi/coreutils.js";
import { createSab, createServicer } from "../../kernel/wasi/futex.js";
import { createModuleWorker } from "../../make-worker.js";
import { LineDiscipline } from "../../tty/line-discipline.js";
import * as vfs from "../../vfs/index.js";
import { createVfsAdapter } from "./vfs-adapter.js";

const enc = new TextEncoder();

const SH_WASM_URL = new URL("../../../vendor/busybox/sh.wasm", import.meta.url);
const SH_WORKER_URL = new URL("./sh-worker.js", import.meta.url);

let shModulePromise = null;

/** Compile sh.wasm once; subsequent calls return the cached Module. */
function loadSh() {
  return (shModulePromise ??= (async () => {
    const bytes = await (await fetch(SH_WASM_URL)).arrayBuffer();
    return WebAssembly.compile(bytes);
  })());
}

/** Load coreutils+busybox packages once; used by the spawn callback. */
let packagesPromise = null;

function loadPackages() {
  return (packagesPromise ??= Promise.all([loadCoreutils(), loadBusybox()]));
}

/**
 * Open an ash (sh.wasm) session. Returns the byte-duplex the renderer wires to.
 * The session duplex is identical to openSession()'s so the terminal app is
 * backend-agnostic — same { write, onData, resize, kill } shape.
 * @param {{ winsize?: { cols: number, rows: number } }} [_opts]
 */
export async function openShSession(_opts = {}) {
  const adapter = createVfsAdapter(vfs);

  // Load applet packages and sh.wasm in parallel — both are cached.
  const [packages, shModule] = await Promise.all([loadPackages(), loadSh()]);

  // Build the runner used by spawnApplet. Each ash tab gets its own runner
  // instance pointing at the same packages + async VFS.
  const runner = makeWorkerBinRunner({ packages, asyncVfs: adapter.sync });

  // Output pipe: bytes from ash's stdout/stderr (or from spawned applets whose
  // output is forwarded by the spawn servicer) flow here to the renderer.
  const listeners = [];
  function onData(cb) {
    listeners.push(cb);
  }
  function emitData(bytes) {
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

  function makeSinkQueue() {
    const chunks = /** @type {Uint8Array[]} */ ([]);
    let isEof = false;
    let waiter = /** @type {((v: Uint8Array | null) => void) | null} */ (null);

    function push(bytes) {
      if (isEof) return;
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
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve(null);
      }
    }
    function read() {
      if (chunks.length) return Promise.resolve(chunks.shift());
      if (isEof) return Promise.resolve(null);
      return new Promise((resolve) => {
        waiter = resolve;
      });
    }
    return { push, eof, read };
  }

  // Ash's stdin queue — receives terminal input when no applet is running.
  const ashQueue = makeSinkQueue();

  // Current foreground sink: starts as ash's queue; swapped to an applet's
  // queue while a spawn is in flight.
  let currentSink = ashQueue;

  // Called by the LD when the ash process should exit (^D on empty line with
  // no applet running).
  function closeStdin() {
    ashQueue.eof();
  }

  // ── Spawn helpers ──────────────────────────────────────────────────────────
  // withForeground(fn) swaps in a fresh applet queue as the LD sink, calls
  // fn(queue), and restores ash's queue when the promise settles.  The queue's
  // read() is used as the applet's stdin.

  async function withForeground(fn) {
    const q = makeSinkQueue();
    currentSink = q;
    try {
      return await fn(q);
    } finally {
      q.eof(); // ensure any pending read() resolves at EOF
      currentSink = ashQueue;
    }
  }

  // The spawn callback: given argv from ash's cb.spawn, run the applet via the
  // worker-based bin runner. Stdio is wired to the terminal output (emitData).
  // M2c: stdin is routed from the terminal's LD while the applet is running.
  async function spawnApplet(argv) {
    return withForeground((q) => {
      const stdinPipe = { read: () => q.read() };
      const stdout = { write: (b) => emitData(b) };
      const stderr = { write: (b) => emitData(b) };
      const ctx = {
        argv,
        env: { HOME: "/Home", USER: "user", PATH: "/bin", PWD: "/Home" },
        cwd: "/Home",
        stdin: stdinPipe,
        stdout,
        stderr,
      };
      return runner(ctx).catch((err) => {
        emitData(enc.encode(`${argv[0]}: ${err?.message ?? err}\n`));
        return 1;
      });
    });
  }

  // M2b/M2c pipeline callback: run all stages serially with in-memory pipes.
  // The FIRST stage reads from the live terminal (M2c); later stages read the
  // previous stage's buffered output. stderr from every stage → terminal.
  async function spawnPipeline(stages) {
    return withForeground(async (q) => {
      let inputBuf = /** @type {Uint8Array | null} */ (null); // null = live queue for stage 0
      let exitCode = 0;

      for (let i = 0; i < stages.length; i++) {
        const argv = stages[i];
        const isLast = i === stages.length - 1;

        // Stage 0: read from the live terminal queue.
        // Later stages: read from the previous stage's buffered output.
        let inputOffset = 0;
        const stdinPipe =
          inputBuf === null
            ? { read: () => q.read() }
            : {
                read: () => {
                  if (inputOffset >= /** @type {Uint8Array} */ (inputBuf).length)
                    return Promise.resolve(null);
                  // Feed up to 16 KiB at a time so large outputs don't stall.
                  const chunk = /** @type {Uint8Array} */ (inputBuf).subarray(
                    inputOffset,
                    inputOffset + 16384,
                  );
                  inputOffset += chunk.length;
                  return Promise.resolve(chunk);
                },
              };

        // Collect this stage's stdout (unless last — last goes direct to terminal).
        const outputChunks = /** @type {Uint8Array[]} */ ([]);
        const stdout = isLast
          ? { write: (/** @type {Uint8Array} */ b) => emitData(b) }
          : {
              write: (/** @type {Uint8Array} */ b) =>
                outputChunks.push(b instanceof Uint8Array ? b : new Uint8Array(b)),
            };
        const stderr = { write: (/** @type {Uint8Array} */ b) => emitData(b) };

        const ctx = {
          argv,
          env: { HOME: "/Home", USER: "user", PATH: "/bin", PWD: "/Home" },
          cwd: "/Home",
          stdin: stdinPipe,
          stdout,
          stderr,
        };
        try {
          exitCode = await runner(ctx);
        } catch (err) {
          emitData(enc.encode(`${argv[0]}: ${err?.message ?? err}\n`));
          exitCode = 1;
        }

        if (!isLast) {
          // Merge collected chunks into one buffer for the next stage's stdin.
          const totalLen = outputChunks.reduce((s, c) => s + c.length, 0);
          inputBuf = new Uint8Array(totalLen);
          let off = 0;
          for (const c of outputChunks) {
            inputBuf.set(c, off);
            off += c.length;
          }
        }
      }

      return exitCode;
    });
  }

  // The OP.READ_STDIN servicer pulls from ash's queue only.  Applets get their
  // own queue wired directly through the runner's stdin pipe (above).
  const servicer = createServicer(sab, adapter.sync, {
    stdin: () => ashQueue.read(),
    spawn: spawnApplet,
    spawnPipeline,
  });

  const worker = createModuleWorker(SH_WORKER_URL);

  worker.onmessage = (e) => {
    const m = e.data;
    if (m.t === "go") servicer.service();
    else if (m.t === "out") emitData(m.b);
    else if (m.t === "err") emitData(m.b);
    else if (m.t === "exit") {
      emitData(enc.encode(`\r\n[ash exited ${m.code}]\r\n`));
      worker.terminate();
    }
  };
  worker.onerror = (e) => {
    // An ErrorEvent from a worker that fails to *load* (e.g. a module import
    // blocked by COEP, or no SharedArrayBuffer) is often detail-less in
    // Chromium — message/filename come back empty. Surface whatever we can and
    // log the raw event + nested error so the console has the real cause.
    const where = e?.filename ? ` (${e.filename}:${e.lineno ?? "?"}:${e.colno ?? "?"})` : "";
    const detail =
      e?.message ||
      e?.error?.message ||
      "worker failed to load — see console (usually a module/COEP/SharedArrayBuffer issue)";
    console.error("[sh-session] sh-worker error event:", e, "nested error:", e?.error);
    emitData(enc.encode(`\r\n[sh-wasm error: ${detail}${where}]\r\n`));
    worker.terminate();
  };

  // Cooked-mode line discipline for the renderer↔ash input path. ash is a raw
  // stdin reader with no FEATURE_EDITING, so it never echoes; wired straight to
  // the renderer the user would type blind. The LD echoes keystrokes, handles
  // Backspace/^U/^W, and delivers whole lines to ash's stdin on Enter. (The JS
  // shell self-echoes via its own readline; ash relies on the tty for this.)
  //
  // M2c: while a foreground applet is running, `currentSink` points at the
  // applet's queue, so typed lines go to the applet rather than ash.  ^D and
  // ^C EOF only the applet's queue; ash's queue is untouched.
  const ld = new LineDiscipline({
    onEcho: (b) => emitData(b),
    onLine: (b) => currentSink.push(b),
    onSignal: (sig) => {
      if (sig === "SIGINT") {
        if (currentSink !== ashQueue) {
          // Foreground applet: EOF its stdin so it can unblock + exit.
          currentSink.eof();
        } else {
          // No foreground applet: nudge ash to redraw its prompt.
          ashQueue.push(enc.encode("\n"));
        }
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

  worker.postMessage({
    module: shModule,
    sab,
    argv: ["sh"],
    env: { HOME: "/Home", USER: "user", PS1: "$ ", PATH: "/bin", PWD: "/Home" },
    cwd: "/Home",
  });

  return {
    write: (bytes) => ld.write(bytes),
    onData,
    resize: (_cols, _rows) => {
      /* ash doesn't track COLUMNS/LINES from outside */
    },
    kill: () => {
      closeStdin();
      worker.terminate();
    },
  };
}
