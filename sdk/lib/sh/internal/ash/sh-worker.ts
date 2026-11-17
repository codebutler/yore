import type { WASI, Fd as importWasiFd } from "../../../../../vendor/wasi/wasi.mjs";
import {
  workerFaultText,
  type AshWorkerStart,
} from "../../../../system/kernel/internal/wasi/worker-protocol.ts";
// sdk/lib/sh/internal/ash/sh-worker.js — the worker half for running sh.wasm (ash).
// Mirrors wasi-worker.js but additionally provides the `cb` import module so
// ash can call yore.spawn / yore.spawn_pipeline to run external commands via the
// futex OP.SPAWN / OP.SPAWN_PIPELINE bridge (M2 / M2b #91 option B).
//
// Protocol (worker → main): same as wasi-worker.js:
//   { t:"go" }           — a futex request awaits service (VFS or SPAWN)
//   { t:"out"|"err", b } — stdout/stderr bytes
//   { t:"exit", code }   — ash exited
// (main → worker): one start message { module, sab, argv, env, cwd }.
import {
  runWasi,
  BlockingStdin,
  BlockingStdout,
  BytesStdin,
} from "../../../../system/kernel/internal/wasi/host.ts";
import { SyncVfsClient } from "../../../../system/kernel/futex.ts";

// Surface uncaught errors back to the terminal + console. (A failure to *load*
// this module — e.g. a COEP-blocked import — can't be caught here; it reaches
// the main thread's worker.onerror instead. These cover runtime faults.)
self.addEventListener("error", (e) => {
  const enc = new TextEncoder();
  const where = e.filename ? ` (${String(e.filename.split("/").pop())}:${String(e.lineno)})` : "";
  try {
    postMessage({
      t: "err",
      b: enc.encode(`sh-worker error: ${e.message || "(no message)"}${where}\n`),
    });
  } catch {}
});
self.addEventListener("unhandledrejection", (e) => {
  const enc = new TextEncoder();
  try {
    postMessage({
      t: "err",
      b: enc.encode(`sh-worker unhandledrejection: ${workerFaultText(e.reason)}\n`),
    });
  } catch {}
});

self.onmessage = (e: MessageEvent<AshWorkerStart>) => {
  const { module, sab, argv, env, cwd, forkBlock, blockingStdout, tty, hasTerminal, commands } =
    e.data;
  // The commands the host spawns, NUL-terminated, for ash's command-name
  // completion (yore.command_names below). Fixed for the session.
  const commandNames = new TextEncoder().encode(
    (commands ?? []).map((name) => name + "\0").join(""),
  );
  const client = new SyncVfsClient(sab, {
    onGo: () => {
      postMessage({ t: "go" });
    },
  });
  const stdinFd = new BlockingStdin((size) => client.readStdin(size));
  // Fork children write stdout through the futex (OP.WRITE_STDOUT) so the
  // job layer can suspend them at their next write (^Z, #180) and apply
  // backpressure; the root shell keeps the non-blocking postMessage path.
  const stdoutFd = blockingStdout
    ? new BlockingStdout((b) => client.writeStdout(b), tty !== false)
    : undefined;

  // The yore import module. yore.spawn / yore.spawn_pipeline / yore.spawn_redirect /
  // yore.spawn_capture read their buffers from wasm linear memory (captured via
  // onInstance after instantiation) and call the matching client method, which
  // parks on Atomics.wait while the main-thread servicer runs the applet(s).
  let wasmMemory: WebAssembly.Memory | null = null;
  let wasiObj: WASI | null = null;
  const yoreImports = {
    spawn(argbufPtr: number, len: number, argc: number) {
      if (!wasmMemory) return 127;
      // Copy the argbuf out of wasm linear memory before the blocking wait.
      const argbufCopy = new Uint8Array(wasmMemory.buffer, argbufPtr, len).slice();
      return client.spawn(argbufCopy, argc);
    },
    spawn_pipeline(bufPtr: number, len: number, nstages: number) {
      if (!wasmMemory) return 127;
      // Copy the pipeline buffer out of wasm linear memory before blocking.
      const pipelineBuf = new Uint8Array(wasmMemory.buffer, bufPtr, len).slice();
      return client.spawnPipeline(pipelineBuf, nstages);
    },
    spawn_redirect(bufPtr: number, len: number, argc: number, nredirs: number) {
      if (!wasmMemory) return 127;
      // Copy the redirect buffer out of wasm linear memory before blocking.
      const buf = new Uint8Array(wasmMemory.buffer, bufPtr, len).slice();
      return client.spawnRedirect(buf, argc, nredirs);
    },
    spawn_capture(
      argbufPtr: number,
      argbufLen: number,
      argc: number,
      outbufPtr: number,
      outbufSize: number,
    ) {
      if (!wasmMemory) return -1;
      // Copy the argbuf out of wasm linear memory before the blocking wait.
      const argbufCopy = new Uint8Array(wasmMemory.buffer, argbufPtr, argbufLen).slice();
      const result = client.spawnCapture(argbufCopy, argc);
      if ("error" in result) return -1;
      // Copy the captured stdout from the SAB data region into wasm memory.
      const { capturedBytes, dataView } = result;
      const toWrite = Math.min(capturedBytes, outbufSize);
      new Uint8Array(wasmMemory.buffer, outbufPtr, toWrite).set(dataView.subarray(0, toWrite));
      return toWrite;
    },
    // ── cb forkshell (M6, #106 item 1) ──────────────────────────────────────
    // fork_run / fork_capture hand ash's serialized forkshell block to the
    // host, which runs it in a fresh sh.wasm child worker. fork_block is the
    // CHILD side: it serves the block this worker was started with (carried
    // in the start message — no futex round needed). len=0 probes the size.
    fork_run(blockPtr: number, len: number, bg: number) {
      if (!wasmMemory) return -1;
      const block = new Uint8Array(wasmMemory.buffer, blockPtr, len).slice();
      return client.forkRun(block, bg);
    },
    fork_capture(
      blockPtr: number,
      len: number,
      outbufPtr: number,
      outbufSize: number,
      statusPtr: number,
    ) {
      if (!wasmMemory) return -1;
      const block = new Uint8Array(wasmMemory.buffer, blockPtr, len).slice();
      const result = client.forkCapture(block);
      if ("error" in result) return -1;
      const { capturedBytes, dataView, status } = result;
      const toWrite = Math.min(capturedBytes, outbufSize);
      new Uint8Array(wasmMemory.buffer, outbufPtr, toWrite).set(dataView.subarray(0, toWrite));
      new DataView(wasmMemory.buffer).setInt32(statusPtr, status, true);
      return toWrite;
    },
    fork_pipeline(bufPtr: number, len: number, bg: number) {
      if (!wasmMemory) return -1;
      const buf = new Uint8Array(wasmMemory.buffer, bufPtr, len).slice();
      return client.forkPipeline(buf, bg);
    },
    // #180 trap delivery: non-blocking shared-memory read of the pending-
    // signal cell (no futex round; the host Atomics.store's it at any time).
    poll_signal(consume: number) {
      return client.pollSignal(consume);
    },
    // #182 item 3: read -t — timed stdin-readability wait over the futex.
    poll_stdin_ms(ms: number) {
      return client.pollStdinMs(ms);
    },
    // §23.14: the line editor's tcsetattr (raw at the prompt, cooked while a
    // command runs) and its terminal width (ioctl TIOCGWINSZ).
    tty_mode(lflag: number) {
      client.setTtyMode(lflag);
    },
    get_winsize() {
      return client.getWinsize();
    },
    // Copies the command names into buf when cap fits them; always returns
    // the bytes needed (§23.14).
    command_names(bufPtr: number, cap: number) {
      if (wasmMemory && cap >= commandNames.length)
        new Uint8Array(wasmMemory.buffer, bufPtr, commandNames.length).set(commandNames);
      return commandNames.length;
    },
    // #182 item 1: heredocs. Insert an in-memory byte Fd into the LIVE WASI
    // fd table and return its index — ash's openhere() dup2s it onto the
    // target fd. No pipe, no temp file, no host round-trip.
    here_fd(textPtr: number, len: number) {
      if (!wasmMemory || !wasiObj) return -1;
      const bytes = new Uint8Array(wasmMemory.buffer, textPtr, len).slice();
      // Lowest free slot (the shim's own path_open allocation strategy) —
      // appending at fds.length lands in the hundreds on a long-lived shell,
      // which trips ash's fd bookkeeping (observed: dup2 EBADF at fd 501).
      let fd = 3;
      const fds: readonly (importWasiFd | null | undefined)[] = wasiObj.fds;
      while (fds.at(fd) !== undefined && fds.at(fd) !== null) fd++;
      wasiObj.fds[fd] = new BytesStdin(bytes);
      return fd;
    },
    fork_block(bufPtr: number, len: number) {
      if (!forkBlock) return -1;
      if (len === 0) return forkBlock.length;
      if (!wasmMemory || len < forkBlock.length) return -1;
      new Uint8Array(wasmMemory.buffer, bufPtr, forkBlock.length).set(forkBlock);
      return forkBlock.length;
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
      terminal: hasTerminal
        ? {
            read: (size) => client.readTty(size),
            write: (bytes) => client.writeTty(bytes),
            poll: (ms) => client.pollTty(ms),
          }
        : undefined,
      stdoutFd,
      extraImports: { yore: yoreImports },
      onInstance: (inst) => {
        // Capture the wasm Memory export so yore.spawn can dereference argbufPtr.
        const memory = inst.exports.memory;
        if (!(memory instanceof WebAssembly.Memory))
          throw new TypeError("ash requires an exported memory");
        wasmMemory = memory;
      },
      onWasi: (w) => {
        // Capture the WASI object so yore.here_fd can insert heredoc fds.
        wasiObj = w;
      },
      onStdout: (b) => {
        postMessage({ t: "out", b });
      },
      onStderr: (b) => {
        postMessage({ t: "err", b });
      },
    });
  } catch (err) {
    console.error("[sh-worker] runWasi threw:", err);
    postMessage({
      t: "err",
      b: new TextEncoder().encode(`sh-wasm: ${workerFaultText(err)}\n`),
    });
    code = 1;
  }
  postMessage({ t: "exit", code });
};
