// js/kernel/wasi/coreutils.js — load the vendored uutils multicall binary and
// expose it as a kernel wasiRunner (§14 of docs/terminal.md). The kernel
// resolves a command that isn't a shell intrinsic to here: argv is rewritten
// to ["coreutils", <applet>, …] and run on the WASI host over the SyncVfs.
//
// Module + applet list load once (cached). `applets.json` is the `/bin` mount
// list + the source for `type`/`which`/completion.

import { runWasi } from "./host.js";
import { createSab, createServicer } from "./futex.js";

const enc = new TextEncoder();
const WORKER_URL = new URL("./wasi-worker.js", import.meta.url);
const WASM_URL = new URL("../../../vendor/coreutils/coreutils.wasm", import.meta.url);
const APPLETS_URL = new URL("../../../vendor/coreutils/applets.json", import.meta.url);

/** Read bytes from a URL. Works in the browser (relative asset) and under Bun
 * (whose `fetch` handles the `file:` URL `import.meta.url` resolves to). */
async function loadBytes(url) {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

let loadPromise = null;

/**
 * Compile coreutils.wasm + read the applet list, once.
 * @returns {Promise<{ module: WebAssembly.Module, applets: string[] }>}
 */
export function loadCoreutils() {
  return (loadPromise ??= (async () => {
    const [wasmBytes, appletBytes] = await Promise.all([
      loadBytes(WASM_URL),
      loadBytes(APPLETS_URL),
    ]);
    const module = await WebAssembly.compile(wasmBytes);
    const applets = JSON.parse(new TextDecoder().decode(appletBytes));
    return { module, applets };
  })());
}

/**
 * Build a kernel wasiRunner backed by the coreutils multicall binary.
 * @param {{
 *   module: WebAssembly.Module,
 *   applets: string[],
 *   syncVfs: object,    // synchronous SyncVfs (the futex client in production)
 * }} opts
 * @returns {(ctx: object) => Promise<number>}
 */
export function makeCoreutilsRunner({ module, applets, syncVfs }) {
  const set = new Set(applets);
  return async (ctx) => {
    const applet = ctx.argv[0];
    if (!set.has(applet)) {
      ctx.stderr.write(enc.encode(`${applet}: command not found\n`));
      return 127;
    }
    // The synchronous host needs stdin up-front; the process's stdin Stream is
    // drained here (works for an ended/piped stdin — the worker path will
    // block on the futex for live interactive input instead).
    const stdin = await ctx.stdin.readAll();
    return runWasi({
      module,
      argv: ["coreutils", ...ctx.argv],
      env: ctx.env,
      cwd: ctx.cwd,
      syncVfs,
      stdin,
      onStdout: (b) => ctx.stdout.write(b),
      onStderr: (b) => ctx.stderr.write(b),
    });
  };
}

/**
 * Build a kernel wasiRunner that runs coreutils in a WORKER over the futex
 * bridge (route B) — the production path: the real ASYNC VFS, live + lazy, plus
 * blocking interactive stdin, plus preemptible `^C` (worker.terminate). One
 * worker per spawn (terminated on exit / interrupt).
 * @param {{
 *   module: WebAssembly.Module,
 *   applets: string[],
 *   asyncVfs: object,          // async SyncVfs-shaped backing (the real VFS)
 *   workerUrl?: URL,
 * }} opts
 * @returns {(ctx: object) => Promise<number>}
 */
export function makeWorkerCoreutilsRunner({ module, applets, asyncVfs, workerUrl = WORKER_URL }) {
  const set = new Set(applets);
  return (ctx) => {
    const applet = ctx.argv[0];
    if (!set.has(applet)) {
      ctx.stderr.write(enc.encode(`${applet}: command not found\n`));
      return Promise.resolve(127);
    }
    const sab = createSab();
    const servicer = createServicer(sab, asyncVfs, { stdin: () => ctx.stdin.read() });
    const worker = new Worker(workerUrl, { type: "module" });
    ctx.proc?.setOnKill?.(() => worker.terminate());

    return new Promise((resolve) => {
      let done = false;
      const finish = (code) => {
        if (done) return;
        done = true;
        ctx.signal?.removeEventListener?.("abort", onAbort);
        worker.terminate();
        resolve(code);
      };
      const onAbort = () => finish(130); // ^C / SIGINT
      ctx.signal?.addEventListener?.("abort", onAbort);
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.t === "go") servicer.service();
        else if (m.t === "out") ctx.stdout.write(m.b);
        else if (m.t === "err") ctx.stderr.write(m.b);
        else if (m.t === "exit") finish(m.code);
      };
      worker.onerror = () => finish(1);
      worker.postMessage({
        module,
        sab,
        argv: ["coreutils", ...ctx.argv],
        env: ctx.env,
        cwd: ctx.cwd,
      });
    });
  };
}
