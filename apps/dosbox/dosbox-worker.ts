import type { SyncVfsClient as SyncClient } from "../../sdk/system/kernel/futex.ts";
import type { createVfsFs as makeVfsFs } from "../../sdk/lib/emscripten-vfs-fs.ts";
import type { workerFramePublisher as framePublisher } from "../../sdk/lib/worker-frame-publisher.ts";
import type {
  DosboxCanvasTransfer,
  DosboxCommandInterface,
  DosboxFileSystem,
  DosboxWorkerHost,
} from "../../sdk/lib/engine-worker.ts";
// dosbox-worker.js — runs the single-threaded `wdosbox` DOSBox build OFF the
// browser main thread, inside this dedicated Web Worker (#660, the DOSBox leg
// of the sync-VFS substrate). Same harness as scummvm-worker.ts; the pieces
// that differ are called out inline.
//
// Why a worker: DOSBox's FS must live on a thread that can block on
// Atomics.wait, so the VFSFS mount (C:\ → pc's /Home/Library/dosbox) can service
// each guest FS request synchronously against the async desktop VFS over a
// SharedArrayBuffer. On the main thread Atomics.wait is illegal.
//
// We keep the vendored js-dos 6.22 loader (its conf/extract/fs/main/ci
// conveniences), driving it here rather than on the page. The platform host
// supplies the loader's worker compatibility environment; passing an
// `onprogress` option short-circuits js-dos's UI builder.
//
// Message protocol (host ⇄ worker):
//   →  { type:"boot", canvas, base, sab, mount?, program? }
//   →  { type:"input", ev:"mouse"|"key", ... }
//   →  { type:"rescan" }   drop DOSBox's mounted-dir cache (external VFS change)
//   →  { type:"quit" }
//   ←  { type:"go" | "ready" | "log" | "err" | "audio" | "title" | "exit" }

// This worker intentionally remains classic: the vendored js-dos loader is a
// classic script and the platform host must use importScripts() to install it.
// Load the ESM platform adapter dynamically so the classic worker parser never
// sees a runtime import declaration.
let hostReady: Promise<DosboxWorkerHost> | null = null;
function loadHost(base: string): Promise<DosboxWorkerHost> {
  hostReady ??= import(new URL("sdk/platform/vendors/dosbox-worker-host.ts", base).href).then(
    (namespace: unknown) => {
      if (
        namespace === null ||
        typeof namespace !== "object" ||
        !("installDosboxWorkerHost" in namespace) ||
        typeof namespace.installDosboxWorkerHost !== "function"
      ) {
        throw new TypeError("Missing installDosboxWorkerHost worker entry point");
      }
      // This URL names our pinned worker host; validate its entry point before
      // applying the host ABI, retaining the original factory and return value.
      const install = namespace.installDosboxWorkerHost as () => DosboxWorkerHost;
      return install();
    },
  );
  return hostReady;
}

interface InputMessage {
  readonly type: "input";
  readonly ev: "mouse" | "key";
  readonly kind: string;
  readonly x?: number;
  readonly y?: number;
  readonly fx?: number;
  readonly fy?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly button?: number;
  readonly buttons?: number;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly key?: string;
  readonly code?: string;
  readonly keyCode?: number;
  readonly charCode?: number;
  readonly location?: number;
  readonly repeat?: boolean;
  readonly deltaY?: number;
  readonly deltaMode?: number;
  readonly detail?: number;
}

interface BootMessage {
  readonly type: "boot";
  readonly canvas: DosboxCanvasTransfer;
  readonly base: string;
  readonly sab?: SharedArrayBuffer;
  readonly mount?: boolean;
  /** A compositing renderer shows the canvas, so drawn frames must be
   *  committed to it (`CanvasWorkerTransfer.displayPaced`). */
  readonly displayPaced?: boolean;
  readonly program?:
    | { readonly bytes: Uint8Array<ArrayBuffer>; readonly name: string; readonly run?: string }
    | { readonly zipBytes: Uint8Array<ArrayBuffer> };
}

type DosboxMessage =
  | BootMessage
  | InputMessage
  | { readonly type: "rescan" }
  | { readonly type: "quit" };

// ───────────────────────── boot ───────────────────────────────────────────────
let ci: DosboxCommandInterface | null = null; // js-dos command interface once main() runs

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
  const { base, sab, mount } = msg;
  const program = msg.program;
  // Push-driven, like every emulator here: commit only, no frame callbacks.
  let publish: (() => void) | null = null;
  const offscreen = host.canvas(
    msg.canvas,
    msg.displayPaced
      ? () => {
          publish?.();
          self.postMessage({ type: "frame" });
        }
      : undefined,
  );
  publish = workerFramePublisher(msg, "canvas", offscreen);

  // Live VFSFS client over the shared SAB (classic worker → dynamic import).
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
  const client = sab
    ? new SyncVfsClient(sab, {
        onGo: () => {
          self.postMessage({ type: "go" });
        },
      })
    : null;

  const Dos = await host.loadDos(base);

  const dos = Dos(offscreen, {
    wdosboxUrl: base + "vendor/dosbox/wdosbox.js",
    // Providing onprogress suppresses js-dos's UI builder entirely.
    onprogress: () => {},
    log: () => {},
    onerror: (message: string) => {
      self.postMessage({ type: "err", text: "js-dos: " + message });
    },
  });

  ci = await new Promise<DosboxCommandInterface>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("dosbox: wasm runtime never initialized"));
    }, 45_000);
    dos
      .ready(
        async (
          fs: DosboxFileSystem,
          main: (args: string[]) => DosboxCommandInterface | PromiseLike<DosboxCommandInterface>,
        ) => {
          try {
            const FS = fs.fs;
            let args: string[] = [];
            if (mount && client) {
              // Persistent C: → live VFSFS view of /Home/Library/dosbox. js-dos's
              // main() hardcodes `-c "mount c ." -c "c:"` (C: = emscripten root /).
              // Mount VFSFS at /vfs, then append args that unmount C: and remount it
              // onto /vfs, so C: is the live host drive with no bulk copy.
              FS.mkdir("/vfs");
              FS.mount(createVfsFs(FS, client), {}, "/vfs");
              args = ["-c", "mount -u c", "-c", "mount c /vfs -t dir", "-c", "c:"];
            } else if (program && "zipBytes" in program) {
              const url = URL.createObjectURL(new Blob([program.zipBytes]));
              await fs.extract(url);
              URL.revokeObjectURL(url);
            } else if (program && "bytes" in program) {
              fs.createFile("C:/" + program.name, program.bytes);
              if (program.run) args = ["-c", program.run];
            }
            clearTimeout(timer);
            Promise.resolve(main(args)).then(resolve, reject);
          } catch (e) {
            clearTimeout(timer);
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the exact vendor/FS rejection reason for the owning boot promise.
            reject(e);
          }
        },
      )
      .catch((error: unknown) => {
        clearTimeout(timer);
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Forward the engine initialization failure without replacing its identity.
        reject(error);
      });
  });

  // Route the DOSBox window title (set via the guest) out to the host chrome.
  try {
    ci.on("title", (t) => {
      self.postMessage({ type: "title", text: t });
    });
  } catch {}
  self.postMessage({ type: "ready" });
}

self.onmessage = async (e: MessageEvent<DosboxMessage>): Promise<void> => {
  const m = e.data;
  switch (m.type) {
    case "boot":
      try {
        await boot(m);
      } catch (err) {
        self.postMessage({
          type: "err",
          text: "BOOT FAILED: " + (err instanceof Error ? err.message : String(err)),
        });
      }
      break;
    case "input":
      try {
        if (!hostReady) return;
        const host = await hostReady;
        host.dispatchInput(m);
      } catch (err) {
        self.postMessage({
          type: "err",
          text: "input: " + (err instanceof Error ? err.message : String(err)),
        });
      }
      break;
    case "rescan":
      try {
        ci?.shell("rescan");
      } catch {}
      break;
    case "quit":
      try {
        ci?.exit();
      } catch {}
      self.postMessage({ type: "exit" });
      break;
  }
};
