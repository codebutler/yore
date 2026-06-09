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

self.onmessage = (e) => {
  const { module, sab, argv, env, cwd } = e.data;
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
      onStdout: (b) => postMessage({ t: "out", b }),
      onStderr: (b) => postMessage({ t: "err", b }),
    });
  } catch (err) {
    postMessage({ t: "err", b: new TextEncoder().encode(`wasi: ${err?.message ?? err}\n`) });
    code = 1;
  }
  postMessage({ t: "exit", code });
};
