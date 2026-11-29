import type { VfsService } from "./sync-vfs.ts";
import {
  workerEventDetail,
  type WasiWorkerStart,
  type WasiCommandImage,
  type WasiWorkerMessage,
} from "./worker-protocol.ts";
// sdk/system/kernel/internal/wasi/coreutils.ts — load the vendored wasm multicall binaries and
// expose them as a runner (§14 of docs/terminal.md): ash's spawn bridge
// (sh-session.ts) hands it every command that is not a host command.
//
// Packages mounted on /bin, each `{ argv0, module, applets }`:
//   - coreutils (uutils) — ls/cat/cp/wc/sort/… (vendor/coreutils/)  [multicall]
//   - busybox            — grep/sed/awk/vi     (vendor/busybox/)   [multicall]
//   - file               — file/libmagic       (vendor/file/)      [single]
//   - curl               — curl + mbedTLS      (vendor/curl-wasi/) [single]
//   - vim                — Vim 9.2 TUI         (vendor/vim/)       [single]
//   - viu                — image viewer        (vendor/viu/)       [single]
// The runner maps an applet name → its package (first package wins on a clash;
// `vi` is BusyBox, `vim` is this package) and rewrites argv to
// `[<argv0>, <applet>, …]` for multicall packages. A non-multicall package IS
// its sole applet, so argv passes through unchanged. Module + applet list per
// package load once (cached). Each package's `applets.json` is its `/bin` mount
// list + the source for `type`/`which`/completion.

import { runWasi } from "./host.ts";
import { createSab, createServicer, type TerminalIO } from "../../futex.ts";
import { createNetBridge, type NetBackend } from "./net-bridge.ts";
import { createModuleWorker } from "../../../../platform/make-worker.ts";

const enc = new TextEncoder();
const WORKER_URL = new URL("./wasi-worker.ts", import.meta.url);
const COREUTILS_WASM = new URL("../../../../../vendor/coreutils/coreutils.wasm", import.meta.url);
const COREUTILS_APPLETS = new URL("../../../../../vendor/coreutils/applets.json", import.meta.url);
const BUSYBOX_WASM = new URL("../../../../../vendor/busybox/busybox.wasm", import.meta.url);
const BUSYBOX_APPLETS = new URL("../../../../../vendor/busybox/applets.json", import.meta.url);
const FILE_WASM = new URL("../../../../../vendor/file/file.wasm", import.meta.url);
const FILE_APPLETS = new URL("../../../../../vendor/file/applets.json", import.meta.url);
const CURL_WASM = new URL("../../../../../vendor/curl-wasi/curl.wasm", import.meta.url);
const CURL_APPLETS = new URL("../../../../../vendor/curl-wasi/applets.json", import.meta.url);
const CURL_CACERT = new URL("../../../../../vendor/curl-wasi/cacert.pem", import.meta.url);
const VIM_WASM = new URL("../../../../../vendor/vim/vim.wasm", import.meta.url);
const VIM_APPLETS = new URL("../../../../../vendor/vim/applets.json", import.meta.url);
const VIU_WASM = new URL("../../../../../vendor/viu/viu.wasm", import.meta.url);
const VIU_APPLETS = new URL("../../../../../vendor/viu/applets.json", import.meta.url);

/** Read bytes from a URL. Works in the browser (relative asset) and under Bun
 * (whose `fetch` handles the `file:` URL `import.meta.url` resolves to). */
async function loadBytes(url: URL) {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

/**
 * Compile a `.wasm` package + read its applet list, once.
 * `multicall` (default true) means the binary dispatches on its first argv, so
 * the runner rewrites argv to `[<argv0>, <applet>, …]` (coreutils/busybox). A
 * non-multicall package (`file`) IS its sole applet — its argv0 already matches
 * `ctx.argv[0]`, so the runner passes `ctx.argv` through unchanged.
 * @returns {Promise<{ argv0: string, module: WebAssembly.Module, applets: string[], multicall: boolean }>}
 */
function loadPackage(
  argv0: string,
  wasmUrl: URL,
  appletsUrl: URL,
  multicall = true,
): Promise<{ argv0: string; module: WebAssembly.Module; applets: string[]; multicall: boolean }> {
  return (async () => {
    const [wasmBytes, appletBytes] = await Promise.all([loadBytes(wasmUrl), loadBytes(appletsUrl)]);
    const module = await WebAssembly.compile(wasmBytes);
    const applets: unknown = JSON.parse(new TextDecoder().decode(appletBytes));
    if (!Array.isArray(applets) || !applets.every((name: unknown) => typeof name === "string"))
      throw new TypeError("WASI applet manifest must be an array of command names");
    return { argv0, module, applets, multicall };
  })();
}

/** argv the worker runs for an applet of `pkg` invoked as `ctx.argv`. */
function packageArgv(pkg: { multicall?: boolean; argv0: string }, argv: string[]) {
  return pkg.multicall === false ? argv : [pkg.argv0, ...argv];
}

// The context a spawner hands a runner: ash's spawn bridge (sh-session.ts),
// or applet-run.fixture.ts in tests. `stdin.read` resolves to the next chunk,
// or null at EOF.
interface WasiCtx {
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  stdin: { read: () => Promise<Uint8Array | null>; readAll: () => Promise<Uint8Array> };
  stdout: { write: (b: Uint8Array) => void };
  stderr: { write: (b: Uint8Array) => void };
  proc?: { setOnKill?: (fn: () => void) => void };
  signal?: {
    addEventListener?: (t: string, fn: () => void) => void;
    removeEventListener?: (t: string, fn: () => void) => void;
  };
  winsize?: () => { cols: number; rows: number };
  tty?: boolean;
  stdinIsTty?: boolean;
  terminal?: TerminalIO;
}

let coreutilsPromise: Promise<{
  argv0: string;
  module: WebAssembly.Module;
  applets: string[];
  multicall: boolean;
}> | null = null;
let busyboxPromise: Promise<{
  argv0: string;
  module: WebAssembly.Module;
  applets: string[];
  multicall: boolean;
}> | null = null;
let filePromise: Promise<{
  argv0: string;
  module: WebAssembly.Module;
  applets: string[];
  multicall: boolean;
}> | null = null;
let curlPromise: Promise<{
  argv0: string;
  module: WebAssembly.Module;
  applets: string[];
  multicall: boolean;
}> | null = null;
let vimPromise: Promise<{
  argv0: string;
  module: WebAssembly.Module;
  applets: string[];
  multicall: boolean;
}> | null = null;

let viuPromise: ReturnType<typeof loadPackage> | null = null;

/** viu image viewer — source-built WASI, with Kitty and block output. */
export function loadViu() {
  return (viuPromise ??= loadPackage("viu", VIU_WASM, VIU_APPLETS, false));
}

/** uutils coreutils package (the real ls/cat/cp/…). */
export function loadCoreutils() {
  return (coreutilsPromise ??= loadPackage("coreutils", COREUTILS_WASM, COREUTILS_APPLETS));
}

/** busybox package (grep/sed/awk — Phase 3, vendor/busybox/SOURCE.md). */
export function loadBusybox() {
  return (busyboxPromise ??= loadPackage("busybox", BUSYBOX_WASM, BUSYBOX_APPLETS));
}

/** file package — real file/libmagic 5.45 with the embedded magic db
 * (vendor/file/SOURCE.md). NOT multicall: its only applet is `file`. */
export function loadFile() {
  return (filePromise ??= loadPackage("file", FILE_WASM, FILE_APPLETS, false));
}

/** curl package — real curl 8.11.1 + mbedTLS over the cb net bridge
 * (vendor/curl-wasi/SOURCE.md). NOT multicall: its only applet is `curl`. Its
 * BSD sockets are bridged to the WISP uplink; HTTPS verifies against the
 * vendored Mozilla CA bundle, served into the guest at /etc/ssl/cert.pem. */
export function loadCurl() {
  return (curlPromise ??= loadPackage("curl", CURL_WASM, CURL_APPLETS, false));
}

/** vim package — real Vim 9.2 TUI (vendor/vim/SOURCE.md). NOT multicall. */
export function loadVim() {
  return (vimPromise ??= loadPackage("vim", VIM_WASM, VIM_APPLETS, false));
}

/** Compiled-in first-run vimrc. Swapfiles need a real /tmp. An explicit
 * `VIMINIT` in the spawn env wins. `'readonly'` is handled by the guest
 * `--wrap=stat` (write bit) plus host directory inheriting rights
 * (`access(W_OK)`), not by this string. */
const VIM_INIT = "set nocompatible noswapfile";

let caBundlePromise: Promise<Uint8Array> | null = null;
/** The Mozilla CA bundle bytes (cached), mounted read-only in the curl worker
 * at /etc/ssl/cert.pem (curl's compiled CURL_CA_BUNDLE path). */
export function loadCaBundle(): Promise<Uint8Array> {
  return (caBundlePromise ??= loadBytes(CURL_CACERT));
}

/** applet-name → package, first package wins on a clash. */
function appletMap(
  packages: { argv0: string; module: WebAssembly.Module; applets: string[]; multicall?: boolean }[],
) {
  const map = new Map<string, (typeof packages)[number]>();
  for (const pkg of packages)
    for (const applet of pkg.applets) if (!map.has(applet)) map.set(applet, pkg);
  return map;
}

/**
 * Build a runner backed by one or more multicall packages, running
 * in a WORKER over the futex bridge (route B) — the production path: the real
 * ASYNC VFS, live + lazy, plus blocking interactive stdin, plus preemptible
 * `^C` (worker.terminate). One worker per spawn (terminated on exit / interrupt).
 * @param {{
 *   packages: { argv0: string, module: WebAssembly.Module, applets: string[]; multicall?: boolean }[],
 *   asyncVfs: object,          // async SyncVfs-shaped backing (the real VFS)
 *   workerUrl?: URL,
 * }} opts
 * @returns {(ctx: object) => Promise<number>}
 */
export function makeWorkerBinRunner({
  packages,
  asyncVfs,
  net,
  caBundle,
  workerUrl = WORKER_URL,
}: {
  packages: { argv0: string; module: WebAssembly.Module; applets: string[]; multicall?: boolean }[];
  asyncVfs: VfsService; // async SyncVfs-shaped backing (the real VFS)
  // Optional net backend (the vnet WISP uplink). When present, SOCK_* / RESOLVE
  // ops are serviced so curl / wget / nslookup can reach the internet; when
  // absent those ops fail with ENOSYS (the tools report a connection failure).
  net?: NetBackend;
  // The Mozilla CA bundle bytes (vendor/curl-wasi/cacert.pem). Mounted
  // read-only at /etc/ssl/cert.pem for `curl` spawns so HTTPS verifies certs.
  caBundle?: Uint8Array;
  workerUrl?: URL;
}): (ctx: WasiCtx) => Promise<number> {
  const map = appletMap(packages);
  return (ctx: WasiCtx) => {
    const applet = ctx.argv[0];
    const pkg = applet === undefined ? undefined : map.get(applet);
    if (!pkg) {
      ctx.stderr.write(enc.encode(`${String(applet)}: command not found\n`));
      return Promise.resolve(127);
    }
    const sab = createSab();
    // A fresh per-spawn socket table (net programs are one-shot processes); torn
    // down with the worker so no stream outlives the command.
    const netBridge = net ? createNetBridge(net) : undefined;
    // ctx.winsize (optional, a () => ({cols, rows}) getter) feeds OP.GET_WINSIZE
    // so a full-screen TUI (vi) sees the LIVE terminal size after a resize (#119).
    const servicer = createServicer(sab, asyncVfs, {
      stdin: () => ctx.stdin.read(),
      stdinIsTty: ctx.stdinIsTty !== false,
      terminal: ctx.terminal,
      winsize: ctx.winsize,
      net: netBridge,
    });
    const worker = createModuleWorker(workerUrl);
    ctx.proc?.setOnKill?.(() => {
      void worker.terminate();
    });

    return new Promise((resolve) => {
      let done = false;
      const finish = (code: number | PromiseLike<number>) => {
        if (done) return;
        done = true;
        ctx.signal?.removeEventListener?.("abort", onAbort);
        netBridge?.closeAll();
        void worker.terminate();
        resolve(code);
      };
      const onAbort = () => {
        finish(130);
      }; // ^C / SIGINT
      ctx.signal?.addEventListener?.("abort", onAbort);
      worker.onmessage = (e: MessageEvent<WasiWorkerMessage>) => {
        const m = e.data;
        switch (m.t) {
          case "go":
            void servicer.service();
            break;
          case "out":
            ctx.stdout.write(m.b);
            break;
          case "err":
            ctx.stderr.write(m.b);
            break;
          case "exit":
            finish(m.code);
            break;
        }
      };
      worker.onerror = (e) => {
        // Don't swallow worker load/runtime failures silently — surface them to
        // the terminal + console (a detail-less ErrorEvent usually means the
        // module worker was blocked by COEP or there's no SharedArrayBuffer).
        const detail = workerEventDetail(
          e,
          "worker failed to load — see console (usually a module/COEP/SharedArrayBuffer issue)",
        );
        console.error("[wasi] applet worker error:", applet, e, "nested:", e.error);
        ctx.stderr.write(enc.encode(`${String(applet)}: worker error: ${detail}\n`));
        finish(1);
      };
      worker.postMessage({
        module: pkg.module,
        commands: [...map].map(
          ([name, image]): WasiCommandImage => ({
            name,
            ...image,
            defaults: name === "vim" ? { VIMINIT: VIM_INIT, TERM: "xterm" } : {},
            caBundle: name === "curl" ? caBundle : undefined,
          }),
        ),
        sab,
        argv: packageArgv(pkg, ctx.argv),
        env: applet === "vim" ? { VIMINIT: VIM_INIT, TERM: "xterm", ...ctx.env } : ctx.env,
        cwd: ctx.cwd,
        // stdout tty-ness (#182 item 5): pipeline/capture stages pass
        // ctx.tty === false so isatty(1) is truthful in the applet.
        tty: ctx.tty !== false,
        stdinIsTty: ctx.stdinIsTty !== false,
        hasTerminal: !!ctx.terminal,
        // curl reads its CA bundle from /etc/ssl/cert.pem — hand the bytes to
        // the worker to mount there (only for curl; other applets don't need it).
        caBundle: applet === "curl" ? caBundle : undefined,
      } satisfies WasiWorkerStart);
    });
  };
}

/**
 * Synchronous (non-worker) package runner — the host needs stdin up-front, so
 * the process's stdin is drained here (works for an ended/piped stdin;
 * the worker path blocks on the futex for live interactive input instead).
 * Used by the `bun test` host tests.
 * @param {{
 *   packages: { argv0: string, module: WebAssembly.Module, applets: string[]; multicall?: boolean }[],
 *   syncVfs: object,
 * }} opts
 * @returns {(ctx: object) => Promise<number>}
 */
export function makeBinRunner({
  packages,
  syncVfs,
}: {
  packages: { argv0: string; module: WebAssembly.Module; applets: string[]; multicall?: boolean }[];
  syncVfs: object;
}): (ctx: WasiCtx) => Promise<number> {
  const map = appletMap(packages);
  return async (ctx: WasiCtx) => {
    const applet = ctx.argv[0];
    const pkg = applet === undefined ? undefined : map.get(applet);
    if (!pkg) {
      ctx.stderr.write(enc.encode(`${String(applet)}: command not found\n`));
      return 127;
    }
    const stdin = await ctx.stdin.readAll();
    return runWasi({
      module: pkg.module,
      argv: packageArgv(pkg, ctx.argv),
      env: applet === "vim" ? { VIMINIT: VIM_INIT, TERM: "xterm", ...ctx.env } : ctx.env,
      cwd: ctx.cwd,
      syncVfs,
      stdin,
      onStdout: (b) => {
        ctx.stdout.write(b);
      },
      onStderr: (b) => {
        ctx.stderr.write(b);
      },
      extraImports: {
        yore: {
          poll_stdin: () => 0,
          poll_fd: () => 0,
          get_winsize: () => {
            const w = ctx.winsize?.();
            return w ? ((w.cols & 0xffff) << 16) | (w.rows & 0xffff) : 0;
          },
        },
      },
    });
  };
}

// --- back-compat single-package wrappers (coreutils-only callers/tests) ------

/** @deprecated use makeWorkerBinRunner with a coreutils package. */
export function makeWorkerCoreutilsRunner({
  module,
  applets,
  asyncVfs,
  workerUrl = WORKER_URL,
}: {
  module: WebAssembly.Module;
  applets: string[];
  asyncVfs: VfsService;
  workerUrl?: URL;
}) {
  return makeWorkerBinRunner({
    packages: [{ argv0: "coreutils", module, applets }],
    asyncVfs,
    workerUrl,
  });
}

/** @deprecated use makeBinRunner with a coreutils package. */
export function makeCoreutilsRunner({
  module,
  applets,
  syncVfs,
}: {
  module: WebAssembly.Module;
  applets: string[];
  syncVfs: object;
}) {
  return makeBinRunner({ packages: [{ argv0: "coreutils", module, applets }], syncVfs });
}
