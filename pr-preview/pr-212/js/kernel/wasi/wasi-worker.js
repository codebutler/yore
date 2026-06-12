// @ts-nocheck
// js/kernel/wasi/wasi-worker.js — the worker half of route B (§13.2/§15). A
// wasm32-wasi program (uutils coreutils) runs HERE, where its syscalls block
// on Atomics.wait via the futex SyncVfsClient — so a stock binary sees a
// synchronous, live VFS and blocking stdin while the main thread services them
// asynchronously. stdout/stderr are posted back as they're written; the exit
// code is posted when _start returns. `^C` is the main thread calling
// worker.terminate().
//
// Protocol (worker → main): { t:"go" } a futex request awaits service;
// { t:"out"|"err", b } stdout/stderr bytes; { t:"exit", code }.
// (main → worker): one start message { module, sab, argv, env, cwd }.
import { runWasi, BlockingStdin } from "./host.js";
import { SyncVfsClient } from "./futex.js";

// Surface uncaught worker faults (a COEP-blocked import that fails to *load*
// this module can't be caught here — it reaches the main thread's
// worker.onerror — but these catch runtime errors that would otherwise vanish).
self.addEventListener("error", (e) => {
  try {
    const where = e.filename ? ` (${String(e.filename).split("/").pop()}:${e.lineno})` : "";
    postMessage({
      t: "err",
      b: new TextEncoder().encode(`wasi-worker error: ${e.message || "(no message)"}${where}\n`),
    });
  } catch {}
});

self.onmessage = (e) => {
  const { module, sab, argv, env, cwd, tty } = e.data;
  const client = new SyncVfsClient(sab, { onGo: () => postMessage({ t: "go" }) });
  const stdinFd = new BlockingStdin((size) => client.readStdin(size));
  let code;
  try {
    code = runWasi({
      module,
      argv,
      env,
      cwd,
      syncVfs: client,
      stdinFd,
      stdoutIsTty: tty !== false,
      onStdout: (b) => postMessage({ t: "out", b }),
      onStderr: (b) => postMessage({ t: "err", b }),
      // busybox.wasm's vi shims import cb.poll_stdin for the ESC-lookahead
      // (real buffered-readability, not a timeout guess — #112) and
      // cb.get_winsize for ioctl(TIOCGWINSZ) (live reflow on resize — #119).
      // Harmless for the other multicall binaries, which don't import them.
      extraImports: {
        cb: {
          poll_stdin: () => client.pollStdin(),
          get_winsize: () => client.getWinsize(),
        },
      },
    });
  } catch (err) {
    console.error("[wasi-worker] runWasi threw:", err);
    postMessage({
      t: "err",
      b: new TextEncoder().encode(`wasi: ${err?.stack ?? err?.message ?? err}\n`),
    });
    code = 1;
  }
  postMessage({ t: "exit", code });
};
