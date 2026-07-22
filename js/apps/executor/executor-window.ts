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
// survive relaunch. The Mac disk (/Home/Library/Mac) and any in-place launch
// folder are served LIVE from the pc VFS by the sync-VFS servicer (#660
// Strategy B; the C bridge is vendor/executor/pc_vfs/pc_vfs_bridge.cpp, the
// host half is mac-volume-servicer.ts) — no bulk seed, no createVfsMirror.
// Guest reads/writes round-trip to the desktop VFS on the fly (version history
// applies to writes); Filer-side changes are visible on the guest's next read
// via cache invalidation. Sidecar (.finf/.rsrc) Mac metadata synthesizes from
// records in the backing. See startMacServicer() below.

import { ensureVfsDir } from "../../wasm-fs/index.ts";
import { installCanvasRefocus } from "../../wasm-canvas.ts";
import { createRootlessCompositor, type RootlessCompositor } from "./rootless-window.ts";
import { executorDecorations, MAC_DIR, MAC_DISKS_DIR } from "./settings.ts";
import {
  createMacVolumeServicer,
  type MacVolumeServicer,
  type SubscribableMacVfs,
  type MacMount,
} from "./mac-volume-servicer.ts";
import { createMacTcpServicer, type MacTcpServicer } from "./mactcp-servicer.ts";
import { getSharedNetProvider } from "../../kernel/wasi/net-backend.ts";
import { DATA_OFFSET } from "../../kernel/wasi/futex.ts";
import { copyText, getClipboardText } from "../../clipboard.ts";
import type { EmscriptenFS } from "../../emscripten-types.ts";

// The pc_vfs ring's data region — MUST match PC_VFS_DATA_BYTES in
// vendor/executor/pc_vfs/pc_vfs_bridge.cpp. The host maps the ring at
// `_pc_vfs_ring()` for `DATA_OFFSET + PC_VFS_DATA_BYTES` bytes.
const PC_VFS_DATA_BYTES = 256 * 1024;

// The pc_mactcp ring's data region (#711) — MUST match PC_MACTCP_DATA_BYTES in
// vendor/executor/pc_vfs/mactcp_bridge.cpp. A SEPARATE ring from /mac so a
// blocking TCPRcv parked on the net futex never stalls a /mac file call.
const PC_MACTCP_DATA_BYTES = 64 * 1024;

// Rootless (frameless) window mode — each Mac window becomes a real pc
// window via the engine's pc-bridge (see rootless-window.ts). The DEFAULT;
// "framed" (settings.ts) keeps the whole Mac screen in one pc window.
function rootlessEnabled(): boolean {
  return executorDecorations() === "frameless";
}

const SCREEN_W = 640;
const SCREEN_H = 480;
// The Mac's disk (MAC_DIR in settings.ts) lives under Library — an
// app-managed location like /Home/Library/Discs, shell-writable via the
// USER_WRITABLE_EXCEPTIONS carve-out in js/vfs/index.js so Filer drops
// keep working. Pre-#632 installs used /Home/Mac; migrateLegacyMacDir()
// moves it on boot.
const USER_DIR = MAC_DIR;
const LEGACY_USER_DIR = "/Home/Mac";
const GUEST_DIR = "/mac";
const IDBFS_DIR = "/home/web_user/.executor";
// HFS disk images dropped in the Mac folder's Disks/ mount as real Mac volumes:
// MacVolumes (env override, see fileMisc.cpp InitPaths) points at the guest
// /mac/Disks path, which the servicer serves live from /Home/Library/Mac/Disks;
// the Browser's File > Check For Disk (patched to rescan MacVolumes) picks up
// images dropped while the Mac is running.
const DISKS_DIR = MAC_DISKS_DIR;
const GUEST_DISKS = GUEST_DIR + "/Disks";
const SYNC_INTERVAL_MS = 30_000;

// Structural types for the emscripten module surface we touch (the module
// itself is a wasm-glue object; we keep the seam narrow and typed). Extends
// the shared EmscriptenFS (js/emscripten-types.ts) with the IDBFS-mount
// members this driver additionally calls.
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
  /** pc_vfs bridge (#660 Strategy B): byte address of the futex ring in the
   * shared wasm heap. The host maps `HEAPU8.buffer` here to service /mac. */
  _pc_vfs_ring(): number;
  /** Register/drop a guest mount prefix the bridge routes to the servicer
   * (#660 run-from-anywhere). Paired with the host servicer's addMount/removeMount. */
  _pc_vfs_mount(prefixPtr: number): void;
  _pc_vfs_unmount(prefixPtr: number): void;
  /** MacTCP `.IPP` networking veneer (#711): byte address of the net futex ring
   * in the shared wasm heap. OPTIONAL — present only in a wasm rebuilt with
   * mactcp_bridge.cpp; the driver feature-detects it so an older wasm still boots. */
  _pc_mactcp_ring?(): number;
  _malloc(n: number): number;
  _free(ptr: number): void;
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
  /** Startup-app hook (issue #638): return the VFS path (under MAC_DIR) of a
   *  classic application to launch as Executor's startup app on THIS boot, or
   *  null for a normal Browser boot. Called once at boot; the app clears its
   *  pending launch when read. The seed tree (readVfsTree → writeTree) is
   *  written before main(), so the app exists guest-side before Executor's
   *  InitAppFiles resolves it — see boot(). */
  startupApp?: () => string | null;
  /** Per-instance identity (the per-instance-Executor plan,
   *  docs/executor-per-instance-plan.md). Each running Mac app is its own
   *  engine instance; `group` partitions its windows in the taskbar (the
   *  menubar strip is the group-lead primary window → one task button per
   *  app), `appLabel`/`appIcon` name that entry, and `idbfsDir` namespaces the
   *  instance's System Folder so concurrent engines don't share one IDBFS. */
  instanceKey?: string;
  group?: string;
  appLabel?: string;
  appIcon?: string;
  idbfsDir?: string;
  /** Run-from-anywhere (#660): a READ-ONLY VFS folder to mount as an extra Mac
   *  volume so a classic app launches IN PLACE (from an ISO, /Network, or
   *  /Home/Documents) without being copied into the Mac disk first. `rootDir`
   *  is its absolute VFS path; it appears guest-side at `prefix` (e.g. "/ext"),
   *  and a `startupApp` under `rootDir` is translated onto it. */
  externalMount?: { prefix: string; rootDir: string };
}

/** The live handle the manager (index.ts) holds per running Mac app. */
export interface ExecutorInstance extends ExecutorDriver {
  /** The window `group` this instance's windows share (taskbar partition). */
  readonly group: string;
  /** Bring this instance's windows (and menubar) to the front. */
  raise(): void;
}

/** Frameless mode mounts NO screen window: pass hostEl=null and the SDL
 *  canvas stays detached (SDL's software blit + size queries work off-DOM;
 *  input arrives via the bridge ring, never the canvas). */
export function createExecutorDriver(
  hostEl: unknown,
  opts: ExecutorDriverOptions = {},
): ExecutorInstance {
  const host = hostEl as HTMLElement | null;

  // Per-instance identity (docs/executor-per-instance-plan.md). The default
  // ("executor" group, IDBFS_DIR System Folder) reproduces the pre-plan single
  // instance exactly, so framed mode and the first frameless instance are
  // unchanged. App instances pass a distinct group + idbfsDir so their windows
  // form their own taskbar entry and their System Folder never shares an IDBFS
  // store with another live engine.
  const group = opts.group ?? "executor";
  const idbfsDir = opts.idbfsDir ?? IDBFS_DIR;
  const appLabel = opts.appLabel ?? "Executor";
  const appIcon = opts.appIcon ?? "px-apple";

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
  let macServicer: MacVolumeServicer | null = null;
  let macTcpServicer: MacTcpServicer | null = null;
  let compositor: RootlessCompositor | null = null;
  let liveCanvas = canvas;
  let exited = false;

  function flush(m: ExecutorModule): Promise<void> {
    return new Promise((resolve) => m.FS.syncfs(false, () => resolve()));
  }

  type VfsModule = typeof import("../../vfs/index.ts");

  // A VFS entry carrying classic-Mac xattrs. vfs.list/stat return the loose
  // VfsEntry (mac fields via its index signature, typed `unknown`); this is
  // the concrete slice this driver reads. path/name are always present on a
  // real listing row.
  interface MacEntry {
    name: string;
    path: string;
    type?: string;
    macType?: string;
    macCreator?: string;
    finderFlags?: number;
    forks?: { rsrc?: Blob } | null;
  }

  // The BasiliskII sidecar translation — a record's Mac xattrs
  // (macType/macCreator/finderFlags + forks.rsrc) crossing into the guest as
  // `.finf/<Name>` + `.rsrc/<Name>` helper files — now lives in the servicer
  // backing (js/apps/executor/mac-volume-backing.ts), SYNTHESIZED on read and
  // folded on write. The old host-side seed + push + debounced fold (#660
  // Strategy B) are gone: the /mac volume reads live through the servicer.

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
    // The wasm has exited — do NOT touch the FS (syncfs would proxy onto the
    // dead thread). Stop the servicer (main-side only, no FS touch) and drop
    // the references; the module is gone.
    macServicer?.stop();
    macServicer = null;
    macTcpServicer?.stop();
    macTcpServicer = null;
    module = null;
    bootPromise = null;
    // Defer out of the wasm exit call stack (we're invoked from inside the
    // runtime's quit_ unwind), then quit the pc app so its window + tray go
    // away. The guest is already dead, so a forceful teardown is right — no
    // graceful close prompt to run.
    const onExit = opts.onGuestExit;
    if (onExit) setTimeout(onExit, 0);
  }

  // Stand up the /mac sync-VFS servicer on the browser-main thread (#660
  // Strategy B): it maps the guest's shared wasm heap at `_pc_vfs_ring()` and
  // services the pthread's `_pc_vfs_*` file calls against the real VFS, live —
  // replacing the two-way createVfsMirror. `vfs.subscribe` invalidation makes
  // Filer-side edits visible on the guest's next read; sidecars synthesize
  // from records in the backing, so there is no push. Started in preRun so it
  // is live before main()'s MacVolumes scan touches /mac.
  function startMacServicer(m: ExecutorModule, vfs: VfsModule): void {
    const ringAddr = m._pc_vfs_ring();
    // Marshal a JS string into a fresh wasm-heap C string for the mount export
    // (_malloc/_free are exported; strings can't cross the boundary directly).
    const withCString = (fn: (ptr: number) => void, s: string): void => {
      const bytes = new TextEncoder().encode(s + "\0");
      const ptr = m._malloc(bytes.length);
      m.HEAPU8.set(bytes, ptr);
      try {
        fn(ptr);
      } finally {
        m._free(ptr);
      }
    };
    const external = opts.externalMount;
    const initial: MacMount[] = [{ prefix: GUEST_DIR, rootDir: USER_DIR }];
    if (external)
      initial.push({ prefix: external.prefix, rootDir: external.rootDir, readOnly: true });

    macServicer = createMacVolumeServicer(vfs as unknown as SubscribableMacVfs, {
      mounts: initial,
      ring: {
        buffer: m.HEAPU8.buffer as SharedArrayBuffer,
        byteOffset: ringAddr,
        byteLength: DATA_OFFSET + PC_VFS_DATA_BYTES,
      },
    });
    // Tell the guest bridge which prefixes to route, and drop an empty MEMFS
    // placeholder dir for each so the guest's Browser lists the mount at "/"
    // (descending into it hits the live bridge). main()'s scan + a startupApp
    // resolution touch these paths, so register before main() runs.
    for (const mnt of initial) {
      withCString((p) => m._pc_vfs_mount(p), mnt.prefix);
      try {
        m.FS.mkdir(mnt.prefix);
      } catch {
        /* already present */
      }
    }
  }

  // Stand up the MacTCP `.IPP` net servicer (#711) on the browser-main thread:
  // it maps the guest's shared wasm heap at `_pc_mactcp_ring()` and drives every
  // socket the guest opens through the shared vnet host-socket seam (hostConnect)
  // — so an Executor app's socket comes out of pc's own IP, exactly like Wine's
  // winsock. Feature-detected: only a wasm rebuilt with mactcp_bridge.cpp exports
  // the ring, so an older engine simply has no networking (the app still boots).
  function startMacTcpServicer(m: ExecutorModule): void {
    if (typeof m._pc_mactcp_ring !== "function") return; // wasm predates #711
    const ringAddr = m._pc_mactcp_ring();
    if (!ringAddr) return;
    macTcpServicer = createMacTcpServicer(getSharedNetProvider().backend, {
      ring: {
        buffer: m.HEAPU8.buffer as SharedArrayBuffer,
        byteOffset: ringAddr,
        byteLength: DATA_OFFSET + PC_MACTCP_DATA_BYTES,
      },
    });
  }

  // One-time migration: a pre-#632 install's /Home/Mac moves (inode-
  // preserving folder rename) to /Home/Library/Mac. If the destination
  // already exists (fresh install ran first), children move over
  // individually and the emptied legacy folder is removed.
  async function migrateLegacyMacDir(): Promise<void> {
    const vfs = await import("../../vfs/index.ts");
    const legacy = await vfs.stat(LEGACY_USER_DIR).catch(() => null);
    if (!legacy || legacy.type !== "folder") return;
    const dest = await vfs.stat(USER_DIR).catch(() => null);
    if (!dest) {
      await ensureVfsDir("/Home/Library");
      await vfs.move(LEGACY_USER_DIR, USER_DIR);
      return;
    }
    const kids = (await vfs.list(LEGACY_USER_DIR).catch(() => [])) as MacEntry[];
    for (const k of kids) {
      await vfs
        .move(k.path, USER_DIR + "/" + k.name)
        .catch((e: unknown) => console.warn("[executor] migrate failed:", k.path, e));
    }
    const left = await vfs.list(LEGACY_USER_DIR).catch(() => null);
    if (left && left.length === 0) await vfs.remove(LEGACY_USER_DIR).catch(() => {});
  }

  async function boot(): Promise<void> {
    if (module || bootPromise) return bootPromise ?? undefined;
    bootPromise = (async () => {
      await migrateLegacyMacDir().catch((e: unknown) =>
        console.warn("[executor] /Home/Mac migration failed:", e),
      );
      // No bulk seed: the guest reads /mac live through the servicer. Just make
      // sure the Mac folder + the disk-image drop folder EXIST in the VFS (so
      // the drop folders are discoverable in Filer and the MacVolumes scan
      // finds them through the servicer).
      const vfsMod: VfsModule = await import("../../vfs/index.ts");
      await ensureVfsDir(USER_DIR).catch(() => {});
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
      // Rootless: 32bpp is required — window backing buffers inherit the
      // screen depth and the JS blitter reads big-endian XRGB.
      const args = rootless
        ? ["--size", `${deskW}x${deskH}`, "--bpp", "32"]
        : ["--size", `${SCREEN_W}x${SCREEN_H}`];

      // Startup-app auto-launch (issue #638): when a double-click on a classic
      // Mac application is what boots the Mac, hand Executor the app's guest
      // path as a positional argument. Executor's main() collects it into
      // remainingArgs → InitAppFiles → executor_main Launch()es the APPL
      // instead of the Browser (the emulated-Finder "startup document"). The
      // app was just seeded into /mac by writeTree above, so it resolves via
      // nativePathToFSSpec at startup. MAC_DIR ↔ /mac, so translate the VFS
      // path to the guest native path. (A running Mac can't be told to open
      // in-guest yet — that needs an engine-side pending-launch hook; the
      // app side only sets this when Executor is cold-booting.)
      const startVfs = opts.startupApp?.() ?? null;
      const ext = opts.externalMount;
      if (startVfs && (startVfs === USER_DIR || startVfs.startsWith(USER_DIR + "/"))) {
        args.push(GUEST_DIR + startVfs.slice(USER_DIR.length));
      } else if (
        startVfs &&
        ext &&
        (startVfs === ext.rootDir || startVfs.startsWith(ext.rootDir + "/"))
      ) {
        // Run-from-anywhere (#660): a startup app in the external read-only mount
        // resolves at its guest prefix (e.g. /Home/Documents/Game.app → /ext/Game.app).
        args.push(ext.prefix + startVfs.slice(ext.rootDir.length));
      }

      const config = {
        canvas,
        arguments: args,
        preRun: [
          () => {
            const m = config as unknown as ExecutorModule;
            if (rootless) m.ENV.PC_ROOTLESS_WINDOWS = "1";
            // SDL2's emscripten backend attaches keyboard listeners to the
            // element this hint names — '#canvas' (resolved to Module.canvas
            // by the patched glue) keeps Executor's keys off the desktop and
            // other apps' keys out of the Mac.
            m.ENV.SDL_EMSCRIPTEN_KEYBOARD_ELEMENT = "#canvas";

            // Namespace every ~/.executor path under this instance's IDBFS dir
            // (InitPaths reads these env overrides — src/file/fileMisc.cpp). Each
            // engine instance therefore self-extracts + persists its OWN System
            // Folder in its OWN IndexedDB store (keyed by the mountpoint), so two
            // live engines never clobber a shared ~/.executor. The default
            // idbfsDir reproduces the classic single-instance paths exactly.
            m.ENV.SystemFolder = idbfsDir + "/System Folder";
            m.ENV.Configuration = idbfsDir + "/Configuration";
            m.ENV.ExecutorDirectoryMap = idbfsDir + "/cnidmap";
            m.ENV.OffsetFile = idbfsDir + "/offset_file";
            m.ENV.PrintersIni = idbfsDir + "/printers.ini";
            m.ENV.PrintDef = idbfsDir + "/printdef.ini";
            // Mount HFS disk images from the mirrored Disks folder as Mac
            // volumes (boot scan + the Check For Disk rescan). The instance's
            // own images dir stays first so IDBFS-side images still work.
            m.ENV.MacVolumes = idbfsDir + "/images:" + GUEST_DISKS;
            // localStorage["cb.executor.vfsDebug"]="1" → the pc_vfs shim
            // (vendor/executor/pc_vfs/pc_vfs_bridge.cpp) narrates every /mac
            // libc call it routes ([pc-vfs] lines), for diagnosing the bridge.
            try {
              if (globalThis.localStorage?.getItem("cb.executor.vfsDebug") === "1")
                m.ENV.PC_VFS_DEBUG = "1";
              // localStorage["cb.executor.netDebug"]="1" → the MacTCP `.IPP`
              // driver (mactcp_bridge.cpp) narrates every socket call it services
              // ([mactcp] lines), for diagnosing the net veneer (#711).
              if (globalThis.localStorage?.getItem("cb.executor.netDebug") === "1")
                m.ENV.PC_MACTCP_DEBUG = "1";
              // localStorage["cb.executor.netSelfTest"]="<host>:<port>:<msg>" →
              // the in-engine MacTCP self-test (#711): at boot the driver does a
              // real OpenDriver/TCPCreate/ActiveOpen/Send/Rcv round-trip to a
              // gateway echo service, logging SELFTEST PASS/FAIL. Test harness
              // only — never set in normal use.
              const selftest = globalThis.localStorage?.getItem("cb.executor.netSelfTest");
              if (selftest) {
                const [sHost, sPort, ...sMsg] = selftest.split(":");
                m.ENV.PC_MACTCP_SELFTEST_HOST = sHost || "10.0.2.1";
                m.ENV.PC_MACTCP_SELFTEST_PORT = sPort || "7";
                if (sMsg.length) m.ENV.PC_MACTCP_SELFTEST_MSG = sMsg.join(":");
              }
            } catch {
              /* storage disabled */
            }

            // Persist the instance's System Folder / prefs / cnidmap in IDBFS.
            // Restore must complete before main() — hold the runtime on a
            // run dependency until syncfs(true) finishes. On first run the
            // mount is empty and Executor self-extracts its System Folder.
            m.FS.mkdir(idbfsDir);
            m.FS.mount(m.FS.filesystems.IDBFS, {}, idbfsDir);
            m.addRunDependency("executor-idbfs");
            m.FS.syncfs(true, (err: unknown) => {
              if (err) console.warn("[executor] IDBFS restore failed:", err);
              m.removeRunDependency("executor-idbfs");
            });

            // Stand up the /mac servicer BEFORE main()'s MacVolumes scan (and
            // any InitPaths /mac access): the guest reads /mac live through
            // the pc_vfs ring, no bulk seed into MEMFS. The Mac + Disks folders
            // already exist in the VFS (ensureVfsDir above), so the scan finds
            // them through the servicer.
            startMacServicer(m, vfsMod);
            // MacTCP net servicer (#711): the guest's `.IPP` driver isn't touched
            // until an app opens a socket, but the ring must be mapped before the
            // driver's first call, so stand it up here alongside the /mac ring.
            startMacTcpServicer(m);
          },
        ],
        print: (t: string) => console.log("[executor]", t),
        printErr: (t: string) => console.warn("[executor]", t),
        // Mac Scrap ↔ pc clipboard bridge (issue #659). The SDL2 vdriver's
        // putScrap/getScrap (vendor/executor patches) call these on the page's
        // main thread via MAIN_THREAD_EM_ASM. Bridging the guest Scrap to pc's
        // central clipboard (not SDL's, which on emscripten is a per-module
        // in-memory buffer with no browser bridge) is what makes copy/paste
        // cross per-instance engines AND reach the rest of pc. TEXT only in v1;
        // the C++ side handles the '\r'↔'\n' and Latin-1 conversions.
        //   pcPutScrap:     guest copied TEXT → push to pc's clipboard.
        //   pcGetScrapText: guest pasting → pc's current clipboard text
        //                   (synchronous mirror; "" when empty → in-memory Scrap).
        pcPutScrap: (text: string) => {
          void copyText(text);
        },
        pcGetScrapText: () => getClipboardText(),
        // Fires when the guest OS exits itself. The patched glue's quit_
        // calls Module.onExit on the main thread on any exit; handleGuestExit
        // filters out the boot-time PROXY_TO_PTHREAD stub exit (see there).
        onExit: () => handleGuestExit(),
      };

      module = await factory.default(config);

      // Rootless: start the per-window compositor (mounts one pc window
      // per Mac window off the engine's snapshot table). Per instance: its
      // windows share this instance's `group` (the menubar strip is the
      // group-lead → one taskbar entry), labelled by the running Mac app.
      if (rootless) {
        compositor = createRootlessCompositor(module, { group, appLabel, appIcon });
        compositor.start();
      }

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
    // Stop the /mac servicer (main-side: unsubscribe + wake any parked wait so
    // terminateAllThreads doesn't leave the pthread blocked). Writes already
    // landed live through the ring — there is no mirror flush to run.
    macServicer?.stop();
    macServicer = null;
    macTcpServicer?.stop();
    macTcpServicer = null;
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

  // Bring this instance's windows (and its menubar) to the front. Frameless:
  // the compositor raises its group-lead strip (which surfaces the menubar and
  // the frontmost content window). Framed: focus the screen canvas.
  function raise(): void {
    if (compositor) compositor.raise();
    else if (liveCanvas.isConnected) liveCanvas.focus();
  }

  return { boot, teardown, raise, group };
}
