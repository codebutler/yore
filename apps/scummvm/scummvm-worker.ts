import type { SyncVfsClient as SyncClient } from "../../sdk/system/kernel/futex.ts";
import type { createVfsFs as makeVfsFs } from "../../sdk/lib/emscripten-vfs-fs.ts";
import type { workerFramePublisher as framePublisher } from "../../sdk/lib/worker-frame-publisher.ts";
import type {
  ScummCanvasTransfer,
  ScummModuleConfig,
  ScummRuntime,
  ScummInput,
  ScummWorkerHost,
} from "../../sdk/lib/engine-worker.ts";
// scummvm-worker.js — runs the stock single-threaded ASYNCIFY ScummVM build
// OFF the browser main thread, inside this dedicated Web Worker (issue #280).
//
// Why a worker and not PROXY_TO_PTHREAD: ScummVM's emscripten port is built for
// cooperative single-threading (ASYNCIFY yields between frames; audio/timer are
// browser callbacks, not OS threads). PROXY_TO_PTHREAD promotes those to real
// pthreads, which deadlock on mutexes the port treats as no-ops. Running the
// stock single-threaded build inside ONE worker keeps it single-threaded (no
// real threads → no deadlock) while still moving it off the main thread.
//
// This is a CLASSIC worker (it importScripts() the MODULARIZE glue). The host
// (apps/scummvm/engine.ts) transfers a rendering surface, forwards input as
// typed messages, and receives the PCM we ship out. The platform adapter owns
// the compatibility layer required by the vendored Emscripten build.
//
// Message protocol (host ⇄ worker):
//   →  { type:"boot", canvas, base, args, games, dataFiles, userFiles }
//   →  { type:"input", ev:"mouse"|"key", ... }
//   →  { type:"flush" }   request an IDBFS save sync (acked with "flushed")
//   →  { type:"quit" }    final flush + acks "quit-done"
//   ←  { type:"ready" | "log" | "err" | "audio" | "title" | "flushed" | "quit-done" }
//   ←  { type:"frame" }   the engine drew this turn (only when boot.displayPaced)

// This worker intentionally remains classic: the vendored ScummVM glue is a
// classic script and the platform host must use importScripts() to install it.
// Load the ESM platform adapter dynamically so the classic worker parser never
// sees a runtime import declaration.
let hostReady: Promise<ScummWorkerHost> | null = null;
function loadHost(base: string): Promise<ScummWorkerHost> {
  hostReady ??= import(new URL("sdk/platform/vendors/scummvm-worker-host.ts", base).href).then(
    (namespace: unknown) => {
      if (
        namespace === null ||
        typeof namespace !== "object" ||
        !("installScummWorkerHost" in namespace) ||
        typeof namespace.installScummWorkerHost !== "function"
      ) {
        throw new TypeError("Missing installScummWorkerHost worker entry point");
      }
      // This URL names our pinned worker host; validate its entry point before
      // applying the host ABI, retaining the original factory and return value.
      const install = namespace.installScummWorkerHost as () => ScummWorkerHost;
      return install();
    },
  );
  return hostReady;
}

interface GameSpec {
  readonly id: string;
  readonly files: readonly string[];
}
interface BootMessage {
  readonly type: "boot";
  readonly canvas: ScummCanvasTransfer;
  readonly base: string;
  readonly args: readonly string[];
  readonly games: readonly GameSpec[];
  readonly dataFiles: readonly string[];
  readonly sab: SharedArrayBuffer;
  readonly saveSab?: SharedArrayBuffer;
  readonly defaultIni?: string;
  /** A compositing renderer shows the canvas, so every drawn frame must be
   *  committed to it (`CanvasWorkerTransfer.displayPaced`). */
  readonly displayPaced?: boolean;
}
interface InputMessage extends ScummInput {
  readonly type: "input";
}
type ScummMessage =
  | BootMessage
  | InputMessage
  | { readonly type: "flush" }
  | { readonly type: "quit" };

// ───────────────────────── boot ───────────────────────────────────────────────
let runtime: ScummRuntime | null = null;
let syncing = false;
let liveSaves = false;

async function fetchBytes(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error("fetch " + url + " (" + String(r.status) + ")");
  return new Uint8Array(await r.arrayBuffer());
}

function syncSaves(done: (() => void) | null): void {
  if (liveSaves) {
    done?.();
    return;
  }
  if (!runtime || syncing) {
    done?.();
    return;
  }
  syncing = true;
  try {
    runtime.FS.syncfs(false, () => {
      syncing = false;
      done?.();
    });
  } catch {
    syncing = false;
    done?.();
  }
}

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
  const { base, args, games, dataFiles } = msg;
  // Live VFSFS mount for /vfs (#660): a classic worker can't static-import, so
  // dynamic-import the sync-VFS client and build it over the shared SAB. The
  // client blocks THIS worker on Atomics.wait while the host services the async
  // VFS — no bulk copy of the game folder.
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
  const saveClient = msg.saveSab
    ? new SyncVfsClient(msg.saveSab, {
        onGo: () => {
          self.postMessage({ type: "save-go" });
        },
      })
    : null;
  liveSaves = saveClient !== null;
  // ScummVM is push-driven: it draws when the guest flushes and takes no frame
  // callbacks, so it only commits. Measured without this under the
  // html-in-canvas compositor: 13 frames drawn as the cursor moved, 0 shown.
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

  // Fetch bundled game + /data support bytes up front so preRun writes them
  // synchronously into MEMFS.
  const gameBytes = new Map<string, Uint8Array>();
  for (const g of games) {
    for (const f of g.files)
      gameBytes.set(
        g.id + "/" + f,
        await fetchBytes(base + "vendor/scummvm/games/" + g.id + "/" + f),
      );
  }
  const dataBytes: Uint8Array[] = [];
  for (const name of dataFiles)
    dataBytes.push(await fetchBytes(base + "vendor/scummvm/data/" + name));

  const createScummVMModule = await host.loadModule();
  const config: ScummModuleConfig = {
    canvas: offscreen,
    arguments: args,
    locateFile: (path) => (path === "scummvm.wasm" ? base + "vendor/scummvm/scummvm.wasm" : path),
    preRun: () => {
      const FS = config.FS;
      if (!FS) throw new Error("scummvm: runtime filesystem unavailable");
      FS.mkdir("/games");
      for (const g of games) {
        FS.mkdir("/games/" + g.id);
        for (const f of g.files) {
          const bytes = gameBytes.get(g.id + "/" + f);
          if (!bytes) throw new Error(`scummvm: missing bundled file ${g.id}/${f}`);
          FS.createDataFile("/games/" + g.id, f, bytes, true, false);
        }
      }
      FS.mkdir("/data");
      dataFiles.forEach((name, i) => {
        const bytes = dataBytes[i];
        if (!bytes) throw new Error(`Missing data file bytes for ${name}`);
        FS.createDataFile("/data", name, bytes, true, false);
      });
      // User games: mount /vfs as a LIVE view of /Home/Games (#660). The host
      // services reads over the SAB, so game data is read on demand instead of
      // bulk-copied into MEMFS at boot.
      FS.mkdir("/vfs");
      FS.mount(createVfsFs(FS, client), {}, "/vfs");
      // Browser saves use IDBFS. Native saves use the same live VFS seam as
      // user games, so no IndexedDB emulation or mirror is needed.
      FS.mkdir("/saves");
      FS.mount(saveClient ? createVfsFs(FS, saveClient) : FS.filesystems.IDBFS, {}, "/saves");
      const seedConfig = () => {
        if (!FS.analyzePath("/saves/scummvm.ini").exists) {
          FS.writeFile("/saves/scummvm.ini", msg.defaultIni || "[scummvm]\n");
        } else {
          // Heal a persisted fullscreen=true (no gesture at boot → broken).
          const ini = FS.readFile("/saves/scummvm.ini", { encoding: "utf8" });
          const cleaned = ini.replace(/^fullscreen=true\n?/gm, "");
          if (cleaned !== ini) FS.writeFile("/saves/scummvm.ini", cleaned);
        }
      };
      if (saveClient) seedConfig();
      else {
        config.addRunDependency?.("scummvm-idbfs");
        FS.syncfs(true, () => {
          seedConfig();
          config.removeRunDependency?.("scummvm-idbfs");
        });
      }
    },
    print: (t) => {
      self.postMessage({ type: "log", text: t });
    },
    printErr: (t) => {
      self.postMessage({ type: "err", text: t });
    },
    setStatus: () => {},
    monitorRunDependencies: () => {},
    quit: (_status, toThrow) => {
      self.postMessage({ type: "exit" });
      throw toThrow;
    },
  };

  runtime = await createScummVMModule(config);
  // Periodic save flush.
  if (!liveSaves)
    setInterval(() => {
      syncSaves(null);
    }, 15000);
  self.postMessage({ type: "ready" });
}

self.onmessage = async (e: MessageEvent<ScummMessage>): Promise<void> => {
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
      } catch (error) {
        self.postMessage({
          type: "err",
          text: "input: " + (error instanceof Error ? error.message : String(error)),
        });
      }
      break;
    case "flush":
      syncSaves(() => {
        self.postMessage({ type: "flushed" });
      });
      break;
    case "quit":
      try {
        if (!hostReady) return;
        const host = await hostReady;
        host.stopAudio();
      } catch {}
      syncSaves(() => {
        self.postMessage({ type: "quit-done" });
      });
      break;
  }
};
