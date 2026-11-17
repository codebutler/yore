import type { WASI, Fd } from "../../../../../vendor/wasi/wasi.mjs";
import { workerFaultText, type WasiWorkerStart } from "./worker-protocol.ts";
// sdk/system/kernel/internal/wasi/wasi-worker.js — the worker half of route B (§13.2/§15). A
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
import { runWasi, BlockingStdin, TerminalFd, joinVfs } from "./host.ts";
import { SyncVfsClient } from "../../futex.ts";
import { MemVfs } from "./sync-vfs.ts";
import { wasi } from "../../../../../vendor/wasi/wasi.mjs";

// Surface uncaught worker faults (a COEP-blocked import that fails to *load*
// this module can't be caught here — it reaches the main thread's
// worker.onerror — but these catch runtime errors that would otherwise vanish).
self.addEventListener("error", (e) => {
  try {
    const where = e.filename ? ` (${String(e.filename.split("/").pop())}:${String(e.lineno)})` : "";
    postMessage({
      t: "err",
      b: new TextEncoder().encode(`wasi-worker error: ${e.message || "(no message)"}${where}\n`),
    });
  } catch {}
});

function environmentPath(
  environment: Readonly<Partial<Record<string, string>>>,
): string | undefined {
  return environment.PATH;
}

function runProcess(spec: WasiWorkerStart, inheritedFds?: Fd[], depth = 0): number {
  const { module, sab, argv, env, cwd, tty, stdinIsTty, hasTerminal, caBundle, commands } = spec;
  const client = new SyncVfsClient(sab, {
    onGo: () => {
      postMessage({ t: "go" });
    },
  });
  const stdinFd = new BlockingStdin((size) => client.readStdin(size), stdinIsTty !== false);
  const enc = new TextEncoder();
  // curl's CA bundle: a read-only in-memory /etc so curl opens /etc/ssl/cert.pem
  // (its compiled CURL_CA_BUNDLE) without touching the desktop VFS.
  const extraPreopens = caBundle
    ? [{ path: "/etc", syncVfs: MemVfs.from({ ssl: { "cert.pem": caBundle } }) }]
    : undefined;
  // Captured after instantiation so the yore.sock_* net imports can read/write
  // wasm linear memory (host/send/recv buffers pointed at by the C shim).
  let wasmMemory: WebAssembly.Memory | null = null;
  let wasiRuntime: WASI | null = null;
  let code;
  try {
    code = runWasi({
      module,
      inheritedFds,
      runCommand: (args, environment, directory, fds) => {
        if (depth >= 64) return -wasi.ERRNO_2BIG; // E2BIG, bounded guest recursion
        const name = args[0];
        if (!name) return -wasi.ERRNO_NOENT;
        const candidates = name.includes("/")
          ? [name.startsWith("/") ? name : directory + "/" + name]
          : (environmentPath(environment) ?? "/bin")
              .split(":")
              .map((p) => (p || directory) + "/" + name);
        // Package commands are the executable /bin mount; arbitrary VFS files
        // are not assumed executable and PATH is respected.
        const match = candidates
          .map((path) => {
            const normalized = joinVfs("/", path);
            return normalized.startsWith("/bin/") && !normalized.slice(5).includes("/")
              ? commands?.find((c) => c.name === normalized.slice(5))
              : undefined;
          })
          .find(Boolean);
        if (!match) return -wasi.ERRNO_NOENT; // ENOENT is distinct from a child exiting 127
        if (environment.YORE_DEBUG_COMMANDS === "1")
          postMessage({
            t: "err",
            b: enc.encode(
              "[wasi-command] " +
                JSON.stringify({
                  args,
                  directory,
                  fds: fds.map((fd: Fd | null | undefined) =>
                    fd
                      ? {
                          type: fd.constructor.name,
                          path: "path" in fd ? fd.path : undefined,
                          prestat: "prestatName" in fd ? fd.prestatName : undefined,
                        }
                      : null,
                  ),
                }) +
                "\n",
            ),
          });
        return runProcess(
          {
            ...spec,
            module: match.module,
            argv: match.multicall === false ? args : [match.argv0, match.name, ...args.slice(1)],
            env: { ...match.defaults, ...environment, PWD: directory },
            caBundle: match.caBundle,
            cwd: directory,
          },
          fds,
          depth + 1,
        );
      },
      argv,
      env,
      cwd,
      syncVfs: client,
      stdinFd,
      terminal: hasTerminal
        ? {
            read: (size: number) => client.readTty(size),
            write: (bytes: Uint8Array) => client.writeTty(bytes),
            poll: (ms: number) => client.pollTty(ms),
          }
        : undefined,
      onWasi: (w) => {
        wasiRuntime = w;
      },
      extraPreopens,
      stdoutIsTty: tty !== false,
      onStdout: (b) => {
        postMessage({ t: "out", b });
      },
      onStderr: (b) => {
        postMessage({ t: "err", b });
      },
      onInstance: (inst) => {
        const memory = inst.exports.memory;
        if (!(memory instanceof WebAssembly.Memory))
          throw new TypeError("WASI process requires an exported memory");
        wasmMemory = memory;
      },
      // busybox.wasm's vi shims import yore.poll_stdin for the ESC-lookahead
      // (real buffered-readability, not a timeout guess — #112) and
      // yore.get_winsize for ioctl(TIOCGWINSZ) (live reflow on resize — #119).
      // The yore.sock_* net bridge (#91 net utils: curl / wget / nslookup) reads
      // its buffers out of wasm memory and round-trips to the futex net
      // servicer. All harmless for binaries that don't import them.
      extraImports: {
        yore: {
          poll_stdin: () => client.pollStdin(),
          poll_fd: (fd: number, timeout: number) => {
            if (timeout < 0 || timeout > 100) return 1;
            return wasiRuntime?.fds[fd] instanceof TerminalFd
              ? client.pollTty(timeout)
              : client.pollStdin();
          },
          get_winsize: () => client.getWinsize(),
          // ── net bridge ────────────────────────────────────────────────────
          sock_connect: (fd: number, hostPtr: number, hostLen: number, port: number) => {
            if (!wasmMemory) return -5; // NET_ERR.ENOSYS
            const host = new TextDecoder().decode(
              new Uint8Array(wasmMemory.buffer, hostPtr, hostLen).slice(),
            );
            return client.sockConnect(fd, host, port);
          },
          sock_send: (fd: number, bufPtr: number, len: number) => {
            if (!wasmMemory) return -5;
            const bytes = new Uint8Array(wasmMemory.buffer, bufPtr, len).slice();
            return client.sockSend(fd, bytes);
          },
          sock_recv: (fd: number, bufPtr: number, maxlen: number, nonblock: number) => {
            if (!wasmMemory) return -5;
            const { status, bytes } = client.sockRecv(fd, maxlen, nonblock !== 0);
            if (status > 0) {
              new Uint8Array(wasmMemory.buffer, bufPtr, status).set(bytes.subarray(0, status));
            }
            return status;
          },
          sock_close: (fd: number) => {
            client.sockClose(fd);
            return 0;
          },
          sock_poll: (fd: number, timeoutMs: number) => client.sockPoll(fd, timeoutMs),
          sock_resolve: (hostPtr: number, hostLen: number, outPtr: number, outSize: number) => {
            if (!wasmMemory) return -5;
            const host = new TextDecoder().decode(
              new Uint8Array(wasmMemory.buffer, hostPtr, hostLen).slice(),
            );
            const ip = client.resolve(host);
            if (!ip) return -3; // NET_ERR.ECONNREFUSED
            const ipBytes = enc.encode(ip);
            const n = Math.min(ipBytes.length, outSize);
            new Uint8Array(wasmMemory.buffer, outPtr, n).set(ipBytes.subarray(0, n));
            return n;
          },
        },
      },
    });
  } catch (err) {
    console.error("[wasi-worker] runWasi threw:", err);
    postMessage({
      t: "err",
      b: new TextEncoder().encode(`wasi: ${workerFaultText(err)}\n`),
    });
    code = 1;
  }
  return code;
}
self.onmessage = (e: MessageEvent<WasiWorkerStart>) => {
  const code = runProcess(e.data);
  postMessage({ t: "exit", code });
};
