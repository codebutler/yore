// @ts-nocheck
// js/apps/terminal/sh-worker.js — the worker half for running sh.wasm (ash).
// Mirrors wasi-worker.js but additionally provides the `cb` import module so
// ash can call cb.spawn to run external commands via the futex OP.SPAWN bridge
// (M2 #91 option B).
//
// Protocol (worker → main): same as wasi-worker.js:
//   { t:"go" }           — a futex request awaits service (VFS or SPAWN)
//   { t:"out"|"err", b } — stdout/stderr bytes
//   { t:"exit", code }   — ash exited
// (main → worker): one start message { module, sab, argv, env, cwd }.
import { runWasi, BlockingStdin } from "../../kernel/wasi/host.js";
import { SyncVfsClient } from "../../kernel/wasi/futex.js";

self.onmessage = (e) => {
  const { module, sab, argv, env, cwd } = e.data;
  const client = new SyncVfsClient(sab, { onGo: () => postMessage({ t: "go" }) });
  const stdinFd = new BlockingStdin((size) => client.readStdin(size));

  // The cb import module. cb.spawn reads the NUL-separated argbuf from wasm
  // linear memory (captured via onInstance after instantiation) and calls
  // client.spawn() which parks on Atomics.wait while the main-thread servicer
  // runs the applet via makeWorkerBinRunner and sends back the exit code.
  let wasmMemory = null;
  const cbImports = {
    spawn(argbufPtr, len, argc) {
      if (!wasmMemory) return 127;
      // Copy the argbuf out of wasm linear memory before the blocking wait.
      const argbufCopy = new Uint8Array(wasmMemory.buffer, argbufPtr, len).slice();
      return client.spawn(argbufCopy, argc);
    },
  };

  let code;
  try {
    code = runWasi({
      module,
      argv,
      env,
      cwd,
      syncVfs: client,
      stdinFd,
      extraImports: { cb: cbImports },
      onInstance: (inst) => {
        // Capture the wasm Memory export so cb.spawn can dereference argbufPtr.
        wasmMemory = inst.exports.memory;
      },
      onStdout: (b) => postMessage({ t: "out", b }),
      onStderr: (b) => postMessage({ t: "err", b }),
    });
  } catch (err) {
    postMessage({ t: "err", b: new TextEncoder().encode(`sh-wasm: ${err?.message ?? err}\n`) });
    code = 1;
  }
  postMessage({ t: "exit", code });
};
