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
// survive relaunch. /Home/Library/Mac (pc VFS) ↔ vol:/mac is a live two-way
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
import { executorDecorations, MAC_DIR, MAC_DISKS_DIR } from "./settings.ts";
import {
  sidecarPathsFor,
  sidecarOwnerOf,
  encodeFInfo,
  decodeFInfo,
} from "../../vfs/plugins/classic-mac/basilisk-sidecars.ts";
import { copyText, getClipboardText } from "../../clipboard.ts";
import type { EmscriptenFS } from "../../emscripten-types.ts";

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
const GUEST_PREFIX = "mac/"; // GUEST_DIR as a bridge-relative prefix
const IDBFS_DIR = "/home/web_user/.executor";
// HFS disk images dropped in the Mac folder's Disks/ mount as real Mac volumes:
// MacVolumes (env override, see fileMisc.cpp InitPaths) points at the
// mirrored guest twin, so boot mounts what's already there and the
// Browser's File > Check For Disk (patched to rescan MacVolumes) picks up
// images dropped while the Mac is running.
const DISKS_DIR = MAC_DISKS_DIR;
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
  let mirror: ReturnType<typeof createVfsMirror> | null = null;
  let compositor: RootlessCompositor | null = null;
  let sidecarUnsub: (() => void) | null = null;
  const sidecarTimers = new Map<string, number>();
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

  // ── BasiliskII sidecar translation (phase 3 plan B; see
  //    js/vfs/plugins/classic-mac/basilisk-sidecars.ts) ──
  // A record's Mac xattrs (macType/macCreator/finderFlags + forks.rsrc)
  // cross into the guest as `.finf/<Name>` + `.rsrc/<Name>` helper
  // files, which Executor's local volume reads natively and hides from
  // the HFS view. Host-side, sidecars never become records: guest
  // writes to them fold back into the owning record's fields.

  // Walk the Mac folder's records and materialize sidecar seed files
  // (mirror-relative paths; writeTree creates the implied helper dirs).
  async function collectSidecarFiles(
    vfs: VfsModule,
  ): Promise<{ path: string; bytes: Uint8Array }[]> {
    const out: { path: string; bytes: Uint8Array }[] = [];
    const walk = async (dir: string, rel: string): Promise<void> => {
      const kids = (await vfs.list(dir).catch(() => [])) as MacEntry[];
      for (const k of kids) {
        const krel = rel ? rel + "/" + k.name : k.name;
        if (k.type === "folder") {
          await walk(k.path, krel);
          continue;
        }
        const hasFinf = typeof k.macType === "string" && typeof k.macCreator === "string";
        const rsrc = k.forks?.rsrc;
        const hasRsrc = rsrc instanceof Blob && rsrc.size > 0;
        if (!hasFinf && !hasRsrc) continue;
        const sc = sidecarPathsFor(krel);
        if (hasFinf) {
          out.push({
            path: sc.finf,
            bytes: encodeFInfo({
              macType: k.macType!, // guaranteed by hasFinf
              macCreator: k.macCreator!,
              finderFlags: k.finderFlags ?? 0,
            }),
          });
        }
        if (hasRsrc) {
          out.push({ path: sc.rsrc, bytes: new Uint8Array(await rsrc.arrayBuffer()) });
        }
      }
    };
    await walk(USER_DIR, "");
    return out;
  }

  // Debounced per-(owner,kind) fold of a guest-written sidecar into the
  // owning record. `readSidecar` reads the sidecar's current guest
  // bytes (null = deleted).
  function scheduleSidecarFold(
    vfs: VfsModule,
    ownerRel: string,
    kind: "rsrc" | "finf",
    readSidecar: () => Uint8Array | null,
  ): void {
    const key = kind + ":" + ownerRel;
    const prev = sidecarTimers.get(key);
    if (prev !== undefined) clearTimeout(prev);
    sidecarTimers.set(
      key,
      window.setTimeout(() => {
        sidecarTimers.delete(key);
        void (async () => {
          const ownerPath = USER_DIR + "/" + ownerRel;
          const rec = await vfs.stat(ownerPath).catch(() => null);
          if (!rec || rec.type === "folder") return; // no owner (yet) — skip
          const bytes = readSidecar();
          if (kind === "rsrc") {
            const forks: Record<string, Blob> = {};
            for (const [name, blob] of Object.entries(rec.forks || {})) {
              if (blob instanceof Blob) forks[name] = blob;
            }
            if (bytes && bytes.length) {
              // Copy off the (possibly SAB-backed) guest view before
              // wrapping in a Blob.
              const copy = new Uint8Array(bytes.length);
              copy.set(bytes);
              forks.rsrc = new Blob([copy]);
            } else {
              delete forks.rsrc;
            }
            await vfs
              .patch(ownerPath, { forks: Object.keys(forks).length ? forks : null })
              .catch((e: unknown) => console.warn("[executor] rsrc fold failed:", ownerRel, e));
          } else {
            const info = decodeFInfo(bytes);
            if (!info) return; // deleted/garbled finf — keep prior fields
            await vfs
              .patch(ownerPath, info)
              .catch((e: unknown) => console.warn("[executor] finf fold failed:", ownerRel, e));
          }
        })();
      }, 300),
    );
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
  // to the Mac folder. Confine + remap everything to the /mac subtree.
  function setupMirror(m: ExecutorModule, vfs: VfsModule): void {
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
    // Sidecar paths (.rsrc/.finf helper files) never reach the mirror —
    // they fold into the owning record's xattrs instead, so no `.rsrc`
    // folder or `%`-style artifact ever becomes a host record.
    interface Change {
      kind: "write" | "delete" | "move";
      path?: string;
      from?: string | null;
      to?: string | null;
    }
    const routeSidecar = (rel: string, kind: "write" | "delete"): boolean => {
      const sc = sidecarOwnerOf(rel);
      if (!sc) return false;
      if ("owner" in sc) {
        scheduleSidecarFold(vfs, sc.owner, sc.kind, () =>
          kind === "delete" ? null : raw.readFile(sub(rel)),
        );
      }
      return true; // sidecar (or the helper dir itself): swallow
    };
    raw.installTracking((c: Change) => {
      if (c.kind === "move") {
        const from = strip(c.from);
        const to = strip(c.to);
        // A move touching a sidecar folds both endpoints (delete-at-from,
        // write-at-to); ordinary moves forward to the mirror.
        const fromSc = from ? routeSidecar(from, "delete") : false;
        const toSc = to ? routeSidecar(to, "write") : false;
        if (fromSc || toSc) return;
        if (from || to) mirror?.onChange({ kind: "move", from, to });
        return;
      }
      const path = strip(c.path);
      if (!path) return;
      if (routeSidecar(path, c.kind)) return;
      mirror?.onChange({ kind: c.kind, path });
    });

    mirror.install(); // inbound: Filer-side changes → live FS

    // Inbound sidecars: a Filer/plugin-side change to a record's Mac
    // xattrs pushes fresh .finf/.rsrc files into the running guest
    // (bridge writes are suppression-wrapped, so nothing echoes back).
    const pushSidecars = async (path: string): Promise<void> => {
      const rel = path.slice(USER_DIR.length + 1);
      if (!rel || rel.includes("/.")) return;
      const sc = sidecarPathsFor(rel);
      const rec = (await vfs.stat(path).catch(() => null)) as MacEntry | null;
      if (!rec || rec.type === "folder") {
        raw.removePath(sub(sc.rsrc));
        raw.removePath(sub(sc.finf));
        return;
      }
      if (typeof rec.macType === "string" && typeof rec.macCreator === "string") {
        raw.writeFile(
          sub(sc.finf),
          encodeFInfo({
            macType: rec.macType,
            macCreator: rec.macCreator,
            finderFlags: rec.finderFlags ?? 0,
          }),
        );
      }
      const rsrc = rec.forks?.rsrc;
      if (rsrc instanceof Blob && rsrc.size > 0) {
        raw.writeFile(sub(sc.rsrc), new Uint8Array(await rsrc.arrayBuffer()));
      }
    };
    sidecarUnsub = vfs.subscribe(USER_DIR + "/", (evt: { path: string }) => {
      if (!module) return;
      void pushSidecars(evt.path).catch(() => {});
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
      // Read the user's Mac files up front so preRun can write them
      // synchronously. ensure:true creates the Mac folder on first launch
      // so the drop-folder is discoverable in Filer.
      const userFiles = await readVfsTree(USER_DIR, { ensure: true }).catch((e: unknown) => {
        console.warn("[executor]", USER_DIR, "import failed:", e);
        return [] as { path: string; bytes: Uint8Array }[];
      });
      // Records carrying Mac xattrs seed .finf/.rsrc sidecars alongside
      // their data forks, so the guest sees real type/creator + forks.
      const vfsMod: VfsModule = await import("../../vfs/index.ts");
      const sidecars = await collectSidecarFiles(vfsMod).catch((e: unknown) => {
        console.warn("[executor] sidecar seed failed:", e);
        return [] as { path: string; bytes: Uint8Array }[];
      });
      userFiles.push(...sidecars);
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
      if (startVfs && (startVfs === USER_DIR || startVfs.startsWith(USER_DIR + "/"))) {
        args.push(GUEST_DIR + startVfs.slice(USER_DIR.length));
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

      // Live two-way Mac-folder ↔ vol:/mac mirror. Installed after boot so
      // the preRun seed isn't echoed back out as guest writes.
      setupMirror(module, vfsMod);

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
    sidecarUnsub?.();
    sidecarUnsub = null;
    for (const t of sidecarTimers.values()) clearTimeout(t);
    sidecarTimers.clear();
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

  // Bring this instance's windows (and its menubar) to the front. Frameless:
  // the compositor raises its group-lead strip (which surfaces the menubar and
  // the frontmost content window). Framed: focus the screen canvas.
  function raise(): void {
    if (compositor) compositor.raise();
    else if (liveCanvas.isConnected) liveCanvas.focus();
  }

  return { boot, teardown, raise, group };
}
