// executor-window.ts — the DOM-owning driver for Executor. The toolkit view
// hands the stage host here via `.hostEl()`; everything that genuinely needs
// DOM — the SDL <canvas> (id "canvas"; the glue's patched findEventTarget
// resolves '#canvas' to Module.canvas inside the shadow root), boot, focus
// routing, and teardown — lives here. DOM-typed, zero `any`: registered in
// tsconfig.drivers.json (which also exempts it from the no-DOM gate).
//
// Engine model (see vendor/executor/SOURCE.md): MODULARIZE + EXPORT_ES6 +
// PROXY_TO_PTHREAD. Each boot dynamic-imports the ES-module factory and
// creates a fresh, scope-isolated instance — no shared classic-script
// globals, so no emscripten-slot claim is needed (DOOM/ScummVM/TIC-80 share
// the classic glue; Executor doesn't).
//
// Filesystem: MEMFS. ~/.executor (System Folder, prefs, cnid map) is an
// IDBFS mount restored before main() runs and flushed periodically + at
// teardown, so Mac-side prefs and anything saved into the System Folder
// survive relaunch. /Home/Mac (pc VFS) ↔ vol:/mac is a live two-way mirror
// (the shared createVfsMirror, same as Wine/DOSBox): seeded before boot,
// then guest writes flush back into the VFS (version history applies) and
// Filer-side changes push into the running Mac. AppleDouble "%name"
// resource-fork siblings ride along untouched (Executor reads them
// natively). Outbound tracking rides FS.trackingDelegate (-sFS_DEBUG build);
// under PROXY_TO_PTHREAD the FS syscalls are proxied to the main runtime
// thread, so the delegate fires in this JS context — verified, not assumed.

import {
  readVfsTree,
  writeTree,
  createFsBridge,
  createVfsMirror,
  ensureVfsDir,
} from "../../wasm-fs/index.ts";
import { installCanvasRefocus } from "../../wasm-canvas.ts";
import { createRootlessCompositor, type RootlessCompositor } from "./rootless-window.ts";
import { executorDecorations } from "./settings.ts";
import type { EmscriptenFS } from "../../emscripten-types.ts";

// Rootless (frameless) window mode — each Mac window becomes a real pc
// window via the engine's pc-bridge (see rootless-window.ts). The DEFAULT;
// "framed" (settings.ts) keeps the whole Mac screen in one pc window.
function rootlessEnabled(): boolean {
  return executorDecorations() === "frameless";
}

const SCREEN_W = 640;
const SCREEN_H = 480;
const USER_DIR = "/Home/Mac";
const GUEST_DIR = "/mac";
const GUEST_PREFIX = "mac/"; // GUEST_DIR as a bridge-relative prefix
const IDBFS_DIR = "/home/web_user/.executor";
// HFS disk images dropped in /Home/Mac/Disks mount as real Mac volumes:
// MacVolumes (env override, see fileMisc.cpp InitPaths) points at the
// mirrored guest twin, so boot mounts what's already there and the
// Browser's File > Check For Disk (patched to rescan MacVolumes) picks up
// images dropped while the Mac is running.
const DISKS_DIR = USER_DIR + "/Disks";
const GUEST_DISKS = GUEST_DIR + "/Disks";
const SYNC_INTERVAL_MS = 30_000;

// Engine-owned top-level dirs whose mutations are never user content
// (~/.executor prefs churn lives under home/). Only paths under /mac are
// mirrored; anything else a Mac app writes to vol: stays session-only.
const SYS_DIRS = new Set(["home", "dev", "proc", "tmp"]);

// Structural types for the emscripten module surface we touch (the module
// itself is a wasm-glue object; we keep the seam narrow and typed). Extends
// the shared EmscriptenFS (js/emscripten-types.ts) with the IDBFS-mount
// members this driver additionally calls — writeTree/createFsBridge
// (js/wasm-fs/index.ts) take the base EmscriptenFS shape.
interface EmFS extends EmscriptenFS {
  mount(fs: unknown, opts: object, path: string): void;
  syncfs(populate: boolean, cb: (err: unknown) => void): void;
  filesystems: { IDBFS: unknown };
}
interface ExecutorModule {
  FS: EmFS;
  ENV: Record<string, string>;
  PThread?: { terminateAllThreads?: () => void };
  SDL2?: { audioContext?: AudioContext };
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _pc_rootless_table(): number;
  _pc_rootless_ring(): number;
  addRunDependency(id: string): void;
  removeRunDependency(id: string): void;
}
type ExecutorFactory = (config: object) => Promise<ExecutorModule>;

export interface ExecutorDriver {
  /** Boot the engine (no-op if already booted / booting). */
  boot(): Promise<void>;
  teardown(): Promise<void>;
}

// Swallow glue-originated errors for `ms` after teardown begins — pthread
// termination is async and a straggler worker op must not trip the desktop
// BSOD (same guard as DOOM's suppressEngineTeardownErrors).
function suppressTeardownErrors(ms: number): void {
  const fromExecutor = (stack?: string, filename?: string): boolean =>
    (typeof stack === "string" && stack.includes("executor")) ||
    (typeof filename === "string" && filename.includes("executor.mjs"));
  const onError = (e: ErrorEvent): void => {
    if (fromExecutor(e.error?.stack, e.filename)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  };
  const onReject = (e: PromiseRejectionEvent): void => {
    const reason = e.reason as { stack?: string } | undefined;
    if (fromExecutor(reason?.stack)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  };
  window.addEventListener("error", onError, true);
  window.addEventListener("unhandledrejection", onReject, true);
  setTimeout(() => {
    window.removeEventListener("error", onError, true);
    window.removeEventListener("unhandledrejection", onReject, true);
  }, ms);
}

/** Options for the driver. `onGuestExit` fires once when the guest OS itself
 *  quits (e.g. the Browser's File ▸ Quit → ExitToShell → process exit), as
 *  opposed to a pc-side Shut Down. The app routes it to `killApp` so the pc
 *  window/tray tear down cleanly. */
export interface ExecutorDriverOptions {
  onGuestExit?: () => void;
}

/** Frameless mode mounts NO screen window: pass hostEl=null and the SDL
 *  canvas stays detached (SDL's software blit + size queries work off-DOM;
 *  input arrives via the bridge ring, never the canvas). */
export function createExecutorDriver(
  hostEl: unknown,
  opts: ExecutorDriverOptions = {},
): ExecutorDriver {
  const host = hostEl as HTMLElement | null;

  const canvas = document.createElement("canvas");
  canvas.id = "canvas";
  canvas.width = SCREEN_W;
  canvas.height = SCREEN_H;
  canvas.tabIndex = -1;
  canvas.style.cssText = `display:block;width:${SCREEN_W}px;height:${SCREEN_H}px;background:#000;outline:0`;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  if (host) {
    host.innerHTML = "";
    const stage = document.createElement("div");
    stage.style.cssText =
      "position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#000;overflow:hidden";
    stage.appendChild(canvas);
    host.appendChild(stage);
  }

  let module: ExecutorModule | null = null;
  let bootPromise: Promise<void> | null = null;
  let syncTimer: number | null = null;
  let mirror: ReturnType<typeof createVfsMirror> | null = null;
  let compositor: RootlessCompositor | null = null;
  let liveCanvas = canvas;
  let exited = false;

  function flush(m: ExecutorModule): Promise<void> {
    return new Promise((resolve) => m.FS.syncfs(false, () => resolve()));
  }

  // SDL registers its DOM mouse/keyboard listeners on the canvas element.
  // Swapping in a clone drops every one of them in a single node replace.
  function dropCanvasListeners(): void {
    if (liveCanvas.parentNode) {
      const clone = liveCanvas.cloneNode(false);
      liveCanvas.parentNode.replaceChild(clone, liveCanvas);
      liveCanvas = clone as HTMLCanvasElement;
    }
  }

  // The guest OS exited itself (Browser File ▸ Quit → ExitToShell → the
  // emscripten runtime's main/SDL pthread ends). The patched glue calls this
  // via Module.onExit from quit_ on the main thread. The crash itself is
  // stopped in the glue (proxied input to a dead thread is now dropped, see
  // vendor/executor/patch-glue.mjs); here we just tear the pc side down so a
  // dead Mac doesn't linger as a frozen window + tray icon.
  function handleGuestExit(): void {
    // Ignore the boot-time exit: with PROXY_TO_PTHREAD the main-thread
    // callMain stub exits (status 0) DURING the factory call, before
    // `module` is assigned — the real main() keeps running on its pthread.
    // A genuine guest quit only fires onExit after boot, when `module` is
    // set. (Quitting a Mac *app* relaunches the Browser via a C++
    // ExitToShellException, which never reaches _proc_exit, so it doesn't
    // hit this path at all.)
    if (exited || !module) return;
    exited = true;
    // Belt-and-suspenders: swallow any straggler glue error during the async
    // pthread termination so it can't trip the desktop BSOD.
    suppressTeardownErrors(2500);
    dropCanvasListeners();
    if (syncTimer !== null) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    compositor?.dispose();
    compositor = null;
    // The wasm has exited — do NOT touch the FS (mirror flush / syncfs would
    // proxy onto the dead thread). Just drop the references; the module is
    // gone.
    mirror = null;
    module = null;
    bootPromise = null;
    // Defer out of the wasm exit call stack (we're invoked from inside the
    // runtime's quit_ unwind), then quit the pc app so its window + tray go
    // away. The guest is already dead, so a forceful teardown is right — no
    // graceful close prompt to run.
    const onExit = opts.onGuestExit;
    if (onExit) setTimeout(onExit, 0);
  }

  // The shared bridge is FS-root-relative; the mirror wants paths relative
  // to /Home/Mac. Confine + remap everything to the /mac subtree.
  function setupMirror(m: ExecutorModule): void {
    const raw = createFsBridge(m.FS, { sysDirs: SYS_DIRS });
    const sub = (rel: string): string => GUEST_PREFIX + rel;
    const strip = (p: string | null | undefined): string | null =>
      typeof p === "string" && p.startsWith(GUEST_PREFIX) ? p.slice(GUEST_PREFIX.length) : null;

    mirror = createVfsMirror({
      vfsDir: USER_DIR,
      bridge: {
        readFile: (rel: string) => raw.readFile(sub(rel)),
        writeFile: (rel: string, bytes: Uint8Array) => raw.writeFile(sub(rel), bytes),
        mkdir: (rel: string) => raw.mkdir(sub(rel)),
        removePath: (rel: string) => raw.removePath(sub(rel)),
        dirExists: (rel: string) => raw.dirExists(sub(rel)),
      },
      isLive: () => !!module,
    });

    // Outbound: forward only /mac mutations, re-rooted for the mirror.
    interface Change {
      kind: "write" | "delete" | "move";
      path?: string;
      from?: string | null;
      to?: string | null;
    }
    raw.installTracking((c: Change) => {
      if (c.kind === "move") {
        const from = strip(c.from);
        const to = strip(c.to);
        if (from || to) mirror?.onChange({ kind: "move", from, to });
        return;
      }
      const path = strip(c.path);
      if (path) mirror?.onChange({ kind: c.kind, path });
    });

    mirror.install(); // inbound: Filer-side changes → live FS
  }

  async function boot(): Promise<void> {
    if (module || bootPromise) return bootPromise ?? undefined;
    bootPromise = (async () => {
      // Read the user's Mac files up front so preRun can write them
      // synchronously. ensure:true creates /Home/Mac on first launch so the
      // drop-folder is discoverable in Filer.
      const userFiles = await readVfsTree(USER_DIR, { ensure: true }).catch((e: unknown) => {
        console.warn("[executor] /Home/Mac import failed:", e);
        return [] as { path: string; bytes: Uint8Array }[];
      });
      // The disk-image drop folder must exist so it's discoverable in Filer
      // and present in the guest for the MacVolumes scan.
      await ensureVfsDir(DISKS_DIR).catch(() => {});

      const factory = (await import("../../../vendor/executor/executor.mjs")) as unknown as {
        default: ExecutorFactory;
      };

      // The factory mutates `config` into the live Module, so the preRun
      // closure reads runtime pieces (FS, ENV, run dependencies) off it.
      const rootless = rootlessEnabled();
      // Rootless: the guest screen IS the pc desktop (identity coordinate
      // map) — size it to the viewport minus the taskbar so maximize/drag
      // pins (apps pass screen bounds) span the real desktop.
      const taskbar = document.querySelector("cb-taskbar");
      const taskH = taskbar instanceof HTMLElement ? taskbar.offsetHeight : 40;
      const deskW = Math.max(SCREEN_W, window.innerWidth);
      const deskH = Math.max(SCREEN_H, window.innerHeight - taskH);
      const config = {
        canvas,
        // Rootless: 32bpp is required — window backing buffers inherit the
        // screen depth and the JS blitter reads big-endian XRGB.
        arguments: rootless
          ? ["--size", `${deskW}x${deskH}`, "--bpp", "32"]
          : ["--size", `${SCREEN_W}x${SCREEN_H}`],
        preRun: [
          () => {
            const m = config as unknown as ExecutorModule;
            if (rootless) m.ENV.PC_ROOTLESS_WINDOWS = "1";
            // SDL2's emscripten backend attaches keyboard listeners to the
            // element this hint names — '#canvas' (resolved to Module.canvas
            // by the patched glue) keeps Executor's keys off the desktop and
            // other apps' keys out of the Mac.
            m.ENV.SDL_EMSCRIPTEN_KEYBOARD_ELEMENT = "#canvas";

            // Mount HFS disk images from the mirrored Disks folder as Mac
            // volumes (boot scan + the Check For Disk rescan). The default
            // ~/.executor/images stays first so IDBFS-side images still work.
            m.ENV.MacVolumes = IDBFS_DIR + "/images:" + GUEST_DISKS;

            // Persist ~/.executor (System Folder, prefs, cnidmap) in IDBFS.
            // Restore must complete before main() — hold the runtime on a
            // run dependency until syncfs(true) finishes. On first run the
            // mount is empty and Executor self-extracts its System Folder.
            m.FS.mkdir(IDBFS_DIR);
            m.FS.mount(m.FS.filesystems.IDBFS, {}, IDBFS_DIR);
            m.addRunDependency("executor-idbfs");
            m.FS.syncfs(true, (err: unknown) => {
              if (err) console.warn("[executor] IDBFS restore failed:", err);
              m.removeRunDependency("executor-idbfs");
            });

            // User files → vol:/mac (Disks/ subtree included — the boot
            // MacVolumes scan needs the images present before main()).
            writeTree(m.FS, GUEST_DIR, userFiles);
            try {
              m.FS.mkdir(GUEST_DISKS);
            } catch {
              /* already exists (seeded above) */
            }
          },
        ],
        print: (t: string) => console.log("[executor]", t),
        printErr: (t: string) => console.warn("[executor]", t),
        // Fires when the guest OS exits itself. The patched glue's quit_
        // calls Module.onExit on the main thread on any exit; handleGuestExit
        // filters out the boot-time PROXY_TO_PTHREAD stub exit (see there).
        onExit: () => handleGuestExit(),
      };

      module = await factory.default(config);

      // Rootless: start the per-window compositor (mounts one pc window
      // per Mac window off the engine's snapshot table).
      if (rootless) {
        compositor = createRootlessCompositor(module);
        compositor.start();
      }

      // Live two-way /Home/Mac ↔ vol:/mac mirror. Installed after boot so
      // the preRun seed isn't echoed back out as guest writes.
      setupMirror(module);

      // Periodic pref flush (cheap: IDBFS diffs mtimes).
      syncTimer = window.setInterval(() => {
        if (module) void flush(module);
      }, SYNC_INTERVAL_MS);

      // SDL pulls keys off the focused canvas; window-chrome clicks steal
      // focus. The shared helper re-grabs it while the engine is live.
      // (Framed mode only — frameless injects input via the bridge ring.)
      if (host) {
        canvas.focus();
        installCanvasRefocus(canvas, { isLive: () => !!module });
      }
    })().catch((err: unknown) => {
      bootPromise = null;
      throw err;
    });
    return bootPromise;
  }

  async function teardown(): Promise<void> {
    const m = module;
    module = null;
    bootPromise = null;
    // Also latch `exited` so a late glue quit_ → onExit (from the runtime
    // finally unwinding) doesn't re-enter handleGuestExit after we've torn
    // down on the pc side.
    exited = true;
    if (syncTimer !== null) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    if (!m) return;

    compositor?.dispose();
    compositor = null;
    suppressTeardownErrors(2500);
    // Flush the mirror BEFORE the threads die — capture reads off the live FS.
    const mm = mirror;
    mirror = null;
    if (mm) {
      try {
        await mm.dispose();
      } catch (e) {
        console.warn("[executor] mirror flush failed:", e);
      }
    }
    try {
      await flush(m); // final pref persist before the threads die
    } catch (e) {
      console.warn("[executor] final syncfs failed:", e);
    }
    try {
      m.SDL2?.audioContext?.close();
    } catch {
      /* already closed */
    }
    try {
      m.PThread?.terminateAllThreads?.();
    } catch (e) {
      console.warn("[executor] terminateAllThreads:", e);
    }
    // Drop SDL's canvas-side listeners (clone swap; the per-instance
    // window-side listeners die with the instance's scope).
    dropCanvasListeners();
  }

  return { boot, teardown };
}
