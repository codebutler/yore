// js/apps/terminal/sh-session.js — the ash (sh.wasm) session backend (M2/M2b).
// Runs BusyBox ash as a real WASI process in a dedicated worker, backed by the
// desktop VFS via the futex bridge. External commands (ls, grep, …) are routed
// through the cb.spawn import → OP.SPAWN servicer → makeWorkerBinRunner, the
// same applet runner the JS shell uses. Pipelines of external commands are
// routed through cb.spawn_pipeline → OP.SPAWN_PIPELINE → spawnPipeline, which
// runs stages serially with in-memory pipes (M2b). Shape: same { write, onData,
// resize, kill } duplex as openSession() so the terminal renderer is
// backend-agnostic.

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

  // Stdin pipe: bytes typed in the terminal → pushed into the ash worker's
  // BlockingStdin via OP.READ_STDIN. We buffer them in a queue so the
  // OP.READ_STDIN servicer can drain them.
  const stdinChunks = [];
  let stdinEof = false;
  let stdinWaiter = null; // resolve() from a pending readStdin promise
  function pushStdin(bytes) {
    if (stdinEof) return;
    if (stdinWaiter) {
      const resolve = stdinWaiter;
      stdinWaiter = null;
      resolve(bytes);
    } else {
      stdinChunks.push(bytes);
    }
  }
  function stdinReader() {
    if (stdinChunks.length) return Promise.resolve(stdinChunks.shift());
    if (stdinEof) return Promise.resolve(null);
    return new Promise((resolve) => {
      stdinWaiter = resolve;
    });
  }

  // The spawn callback: given argv from ash's cb.spawn, run the applet via the
  // worker-based bin runner. Stdio is wired to the terminal output (emitData).
  // M2a: stdin is closed (EOF) — the applet reads nothing from terminal input.
  async function spawnApplet(argv) {
    const stdinPipe = { read: () => Promise.resolve(null) }; // EOF stdin (M2a)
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
    try {
      return await runner(ctx);
    } catch (err) {
      emitData(enc.encode(`${argv[0]}: ${err?.message ?? err}\n`));
      return 1;
    }
  }

  // M2b pipeline callback: run all stages serially with in-memory pipes.
  // Each stage's stdout is collected into a buffer and fed as stdin to the next
  // stage. The last stage writes directly to the terminal. stderr from every
  // stage goes straight to the terminal.
  async function spawnPipeline(stages) {
    let inputBuf = null; // null = EOF stdin for first stage
    let exitCode = 0;

    for (let i = 0; i < stages.length; i++) {
      const argv = stages[i];
      const isLast = i === stages.length - 1;

      // Build stdin from the previous stage's output (or EOF for stage 0).
      let inputOffset = 0;
      const stdinPipe =
        inputBuf === null
          ? { read: () => Promise.resolve(null) }
          : {
              read: () => {
                if (inputOffset >= inputBuf.length) return Promise.resolve(null);
                // Feed up to 16 KiB at a time so large outputs don't stall.
                const chunk = inputBuf.subarray(inputOffset, inputOffset + 16384);
                inputOffset += chunk.length;
                return Promise.resolve(chunk);
              },
            };

      // Collect this stage's stdout (unless last — last goes direct to terminal).
      const outputChunks = [];
      const stdout = isLast
        ? { write: (b) => emitData(b) }
        : { write: (b) => outputChunks.push(b instanceof Uint8Array ? b : new Uint8Array(b)) };
      const stderr = { write: (b) => emitData(b) };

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
  }

  const servicer = createServicer(sab, adapter.sync, {
    stdin: stdinReader,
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
  function closeStdin() {
    stdinEof = true;
    if (stdinWaiter) {
      const resolve = stdinWaiter;
      stdinWaiter = null;
      resolve(null);
    }
  }
  const ld = new LineDiscipline({
    onEcho: (b) => emitData(b),
    onLine: (b) => pushStdin(b),
    onSignal: (sig) => {
      // ^C: the LD already echoed "^C" and dropped the partial line; nudge ash to
      // redraw its prompt with an empty line. (Interrupting a running applet is
      // future work — a cb_spawn abort.)
      if (sig === "SIGINT") pushStdin(enc.encode("\n"));
    },
    onEof: closeStdin, // ^D on an empty line → ash sees EOF and exits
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
