import type { SyncVfsClient as SyncClient } from "../../sdk/system/kernel/futex.ts";
import type { createVfsFs as makeVfsFs } from "../../sdk/lib/emscripten-vfs-fs.ts";
import type { workerFramePublisher as framePublisher } from "../../sdk/lib/worker-frame-publisher.ts";
import type {
  Tic80CanvasTransfer,
  Tic80FileSystem,
  Tic80Input,
  Tic80ModuleConfig,
  Tic80WorkerHost,
} from "../../sdk/lib/engine-worker.ts";

// tic80-worker.ts — runs the prebuilt TIC-80 (vendor/tic80/tic80.js) off the
// browser main thread, inside this dedicated Web Worker (issue #280).
//
// The vendor host owns the browser compatibility surface required by the
// classic Emscripten glue. This worker owns only TIC-80's typed protocol and
// live VFS mount, so app code never manufactures browser-shaped values.
//
// Protocol (host ⇄ worker):
//   → { type:"boot", canvas, base, sab }
//   → { type:"input", ev:"mouse"|"key", ... }
//   → { type:"keys", text }
//   → { type:"quit" }
//   ← { type:"ready"|"console-ready"|"audio"|"log"|"err"|"go" }

// This worker intentionally remains classic: the vendored TIC-80 glue is a
// classic script and the platform host must use importScripts() to install it.
// Load the ESM platform adapter dynamically so the classic worker parser never
// sees a runtime import declaration.
let hostReady: Promise<Tic80WorkerHost> | null = null;
function loadHost(base: string): Promise<Tic80WorkerHost> {
  hostReady ??= import(new URL("sdk/platform/vendors/tic80-worker-host.ts", base).href).then(
    (namespace: unknown) => {
      if (
        namespace === null ||
        typeof namespace !== "object" ||
        !("installTic80WorkerHost" in namespace) ||
        typeof namespace.installTic80WorkerHost !== "function"
      ) {
        throw new TypeError("Missing installTic80WorkerHost worker entry point");
      }
      // This URL names our pinned worker host; validate its entry point before
      // applying the host ABI, retaining the original factory and return value.
      const install = namespace.installTic80WorkerHost as () => Tic80WorkerHost;
      return install();
    },
  );
  return hostReady;
}

interface BootMessage {
  readonly type: "boot";
  readonly canvas: Tic80CanvasTransfer;
  readonly base: string;
  readonly sab: SharedArrayBuffer;
  /** A compositing renderer shows the canvas, so drawn frames must be
   *  committed to it (`CanvasWorkerTransfer.displayPaced`). */
  readonly displayPaced?: boolean;
}

type InputMessage = Tic80Input & { readonly type: "input" };
type WorkerMessage =
  | BootMessage
  | InputMessage
  | { readonly type: "keys"; readonly text: string }
  | { readonly type: "quit" };

// ───────────────────────────────────────────────────────────────────────────
// Type console input by synthesizing keydown/keyup held across frames. TIC-80
// samples the held-key array once per frame; a same-tick down+up is invisible.
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function typeKeys(text: string): Promise<void> {
  if (!hostReady) return;
  const host = await hostReady;
  for (const ch of text) {
    if (ch === "\n") {
      host.dispatchInput({ ev: "key", kind: "keydown", key: "Enter", code: "Enter", keyCode: 13 });
      await sleep(50);
      host.dispatchInput({ ev: "key", kind: "keyup", key: "Enter", code: "Enter", keyCode: 13 });
      await sleep(34);
    } else {
      const code = "Key" + ch.toUpperCase();
      host.dispatchInput({
        ev: "key",
        kind: "keydown",
        key: ch,
        code,
        keyCode: ch.toUpperCase().charCodeAt(0),
        charCode: ch.charCodeAt(0),
      });
      await sleep(34);
      host.dispatchInput({
        ev: "key",
        kind: "keyup",
        key: ch,
        code,
        keyCode: ch.toUpperCase().charCodeAt(0),
      });
      await sleep(16);
    }
  }
}

// ───────────────────────── live VFS mount ───────────────────────────────────
// TIC-80's persist dir is a live VFSFS mount. The SyncVfsClient blocks this
// worker on Atomics.wait while the host services the async desktop VFS and
// wakes us through the `go` message.
async function boot(msg: BootMessage): Promise<void> {
  const host = await loadHost(msg.base);
  const publisherNamespace: unknown = await import(
    new URL("sdk/lib/worker-frame-publisher.ts", msg.base).href
  );
  if (
    publisherNamespace === null ||
    typeof publisherNamespace !== "object" ||
    !("workerFramePublisher" in publisherNamespace) ||
    typeof publisherNamespace.workerFramePublisher !== "function"
  ) {
    throw new TypeError("Missing workerFramePublisher worker entry point");
  }
  const workerFramePublisher = publisherNamespace.workerFramePublisher as typeof framePublisher;
  const here = msg.base;
  const [clientNamespace, fsNamespace] = await Promise.all<[unknown, unknown]>([
    import(new URL("sdk/system/kernel/futex.ts", here).href),
    import(new URL("sdk/lib/wasm-fs/internal/emscripten-vfs-fs.ts", here).href),
  ]);
  if (
    clientNamespace === null ||
    typeof clientNamespace !== "object" ||
    !("SyncVfsClient" in clientNamespace) ||
    typeof clientNamespace.SyncVfsClient !== "function"
  ) {
    throw new TypeError("Missing SyncVfsClient worker entry point");
  }
  if (
    fsNamespace === null ||
    typeof fsNamespace !== "object" ||
    !("createVfsFs" in fsNamespace) ||
    typeof fsNamespace.createVfsFs !== "function"
  ) {
    throw new TypeError("Missing createVfsFs worker entry point");
  }
  const SyncVfsClient = clientNamespace.SyncVfsClient as typeof SyncClient;
  const createVfsFs = fsNamespace.createVfsFs as typeof makeVfsFs;
  const client = new SyncVfsClient(msg.sab, {
    onGo: () => {
      self.postMessage({ type: "go" });
    },
  });
  // Push-driven: the console draws on its own loop and takes no frame
  // callbacks, so it only commits. Measured without this under the
  // html-in-canvas compositor: 13 frames drawn, 1 shown.
  let publish: (() => void) | null = null;
  const canvas = await host.canvas(
    msg.canvas,
    msg.displayPaced
      ? () => {
          publish?.();
          self.postMessage({ type: "frame" });
        }
      : undefined,
  );
  publish = workerFramePublisher(msg, "canvas", canvas);
  const config: Tic80ModuleConfig = {
    canvas,
    arguments: [],
    locateFile: (path) => (path === "tic80.wasm" ? msg.base + "vendor/tic80/tic80.wasm" : path),
    showAddPopup: (callback) => {
      callback(null, null);
    },
    print: (value) => {
      const text = value;
      self.postMessage({ type: "log", text });
      if (text.includes("type help")) self.postMessage({ type: "console-ready" });
    },
    printErr: (value) => {
      self.postMessage({ type: "err", text: value });
    },
    setStatus: () => {},
    monitorRunDependencies: () => {},
    onRuntimeInitialized: () => {
      self.postMessage({ type: "ready" });
    },
  };

  try {
    await host.loadModule(msg.base, config);
  } catch (error) {
    self.postMessage({
      type: "err",
      text: "BOOT FAILED: " + (error instanceof Error ? error.message : String(error)),
    });
    return;
  }
  host.mountLiveFileSystem((fileSystem: Tic80FileSystem) => createVfsFs(fileSystem, client));
}

self.onmessage = async (event: MessageEvent<WorkerMessage>): Promise<void> => {
  const message = event.data;
  switch (message.type) {
    case "boot":
      try {
        await boot(message);
      } catch (error) {
        self.postMessage({
          type: "err",
          text: "BOOT FAILED: " + (error instanceof Error ? error.message : String(error)),
        });
      }
      break;
    case "input":
      try {
        if (!hostReady) return;
        const host = await hostReady;
        host.dispatchInput(message);
      } catch (error) {
        self.postMessage({
          type: "err",
          text: "input: " + (error instanceof Error ? error.message : String(error)),
        });
      }
      break;
    case "keys":
      void typeKeys(message.text);
      break;
    case "quit":
      try {
        if (!hostReady) return;
        const host = await hostReady;
        host.stopAudio();
      } catch {
        // Best effort: the worker is about to terminate.
      }
      self.postMessage({ type: "quit-done" });
      break;
  }
};
