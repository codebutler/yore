// executor-window.ts — the page-side driver for Executor. The toolkit view
// hands the retained stage here; the framed screen Canvas,
// input forwarding, audio playback, and clipboard bridging all go through
// `sdk/platform/` (dom.ts/canvas.ts) so this file never names a DOM type.
//
// Engine model (see vendor/executor/SOURCE.md): MODULARIZE + EXPORT_ES6 +
// PROXY_TO_PTHREAD, hosted in a DEDICATED WORKER (apps/executor/
// executor-worker.ts). The worker instantiates the module, so the worker is
// the engine's "main runtime thread": every proxied FS syscall and SDL canvas
// op lands there instead of on the desktop's main thread, and — because
// Atomics.wait is legal on a worker — the FS can block synchronously against
// the Yore VFS (docs/vfs-sync-api-plan.md § Executor). This page half never
// touches the module object; it talks to the worker over messages and reads
// the engine's SharedArrayBuffer heap directly (rootless snapshot table,
// input ring, futex rings) — the same cross-thread SAB seams as before, just
// with the module's home moved off the page. Framed mode transfers the
// visible Canvas Widget's rendering control to the worker via its one-time
// `transferToWorker()` operation — a genuinely
// different shape from the platform engine capability's boot operation;
// the retained Canvas capability owns that worker handoff directly.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json.
//
// Filesystem: MEMFS in the worker. ~/.executor (System Folder, prefs, cnid
// map) is restored from IDBFS in browser workers or from a host-serviced VFSFS
// profile in native workers. The folders the guest
// may use (may-start.ts) appear at /yore — ONE VFSFS root mount in the worker (Strategy A, #660/#711 —
// the worker's createVfsFs node_ops park in Atomics.wait on a standalone
// futex SAB) serviced on THIS thread by mac-volume-servicer.ts against the
// async VFS without ever blocking the page. The VFS's own EROFS policy applies;
// every guest
// FS path — raw fopen/boost-stream syscalls included — is caught at the FS
// layer; the old pc_vfs C bridge (libc-symbol overrides) is retired. Sidecar
// (.finf/.rsrc) Mac metadata synthesizes from records in the backing.

import { ensureVfsDir } from "../../sdk/lib/wasm-fs.ts";
import type * as VfsModuleNamespace from "../../sdk/system/files.ts";
import { createRootlessCompositor, type RootlessCompositor } from "./rootless-window.ts";
import {
  executorBootArgs,
  executorDecorations,
  executorPrefs,
  executorDataDir,
  macDir,
  macDisksDir,
} from "./settings.ts";
import type { MacVfsApi } from "./mac-volume-backing.ts";
import {
  createMacVolumeServicer,
  type MacVolumeServicer,
  type SubscribableMacVfs,
  type MacMount,
} from "./mac-volume-servicer.ts";
import { createMacTcpServicer, type MacTcpServicer } from "./mactcp-servicer.ts";
import { getSharedNetProvider } from "../../sdk/system/kernel/wasi.ts";
import { DATA_OFFSET } from "../../sdk/system/kernel/futex.ts";
import { confirmDialog } from "../../sdk/system/dialog.ts";
import { notify } from "../../sdk/system/notify.ts";
import { quotedName } from "../../sdk/std/shown-name.ts";
import { copyText, getClipboardText } from "../../sdk/system/clipboard.ts";
import { MAC_ROOT, type MacStart } from "./may-start.ts";
import { MovedAside, type PutBack } from "./moved-aside.ts";
import {
  OwnClipboard,
  programView,
  throwAway,
  refuseNetwork,
  type KeyPress,
} from "../../sdk/system/emulated.ts";
import { keepFiles } from "../../sdk/system/emulated/keep.ts";
import { createPcmPlayer } from "../../sdk/system/audio/device.ts";
import { workingArea } from "../../sdk/system/windows/state.ts";
import { onPointer } from "../../sdk/system/screen.ts";
import type { Dispose } from "../../sdk/system/lifecycle.ts";
import { Box, Canvas, hexColor as hex } from "../../sdk/gui/toolkit.ts";
import { postCanvasToWorker } from "../../sdk/lib/engine-worker.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../sdk/system/prefs/storage.ts";
import { workerPersistentStore } from "../../sdk/lib/worker-persistent-store.ts";
import { commitCanvasWorkerFrame, transferCanvasToWorker } from "../../sdk/gui/canvas-surface.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

/** The pointer details a guest mouse event carries, from either the canvas
 *  or the page-wide release. */
interface MouseInfo {
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

// The /yore futex ring's data region — the per-round read/write chunk cap for
// the standalone SAB the worker's VFSFS root mount blocks on (the worker
// chunks larger writes under it). Host-side sizing only, no ABI/wasm-symbol
// counterpart to keep in sync (unlike YORE_MACTCP_DATA_BYTES below).
const YORE_VFS_DATA_BYTES = 256 * 1024;

// The yore_mactcp ring's data region (#711) — MUST match YORE_MACTCP_DATA_BYTES in
// codebutler/executor src/wind/mactcp_bridge.cpp (the exported wasm symbol
// name is part of the synchronized Yore host ABI). A
// SEPARATE ring from /yore so a blocking TCPRcv parked on the net futex
// never stalls a guest file call.
const YORE_MACTCP_DATA_BYTES = 64 * 1024;

// Rootless (frameless) window mode — each Mac window becomes a real Yore
// window via the engine's yorebridge (see rootless-window.ts). The DEFAULT;
// "framed" (settings.ts) keeps the whole Mac screen in one Yore window.
function rootlessEnabled(): boolean {
  return executorDecorations() === "frameless";
}

const SCREEN_W = 640;
const SCREEN_H = 480;
// The Mac's disk (macDir() in settings.ts) lives in Executor's data folder,
// writable so Filer drops keep working. Pre-#632 installs used Mac in the
// home folder; migrateLegacyMacDir() moves it on boot.
// The ONE guest mount (a VFSFS root mount): the user's home folder and the
// program's own, by their VFS paths, or the one folder of a program that has no
// more (may-start.ts). The VFS's own policy decides writability, forwarded to
// the guest as real errnos.
const IDBFS_DIR = "/home/web_user/.executor";

/** The files the engine has moved aside, over all Macs: moved-aside.ts. */
const ASIDE_KEY = "yore.executor.movedAside";
// HFS disk images dropped in the Mac folder's Disks/ mount as real Mac volumes:
// MacVolumes (env override, see fileMisc.cpp InitPaths) points at the guest
// path of macDisksDir() under the root mount; the Browser's File >
// Check For Disk (patched to rescan MacVolumes) picks up images dropped while
// the Mac is running.

// ── worker message protocol (must match executor-worker.ts) ───────────────
interface RingsMsg {
  type: "rings";
  sab: SharedArrayBuffer;
  tcpRing: number;
}
interface ReadyMsg {
  type: "ready";
  sab: SharedArrayBuffer;
  table: number;
  inputRing: number;
}
interface SabMsg {
  type: "sab";
  sab: SharedArrayBuffer;
}
interface AudioMsg {
  type: "audio";
  sampleRate: number;
  bufferSize: number;
  channels: Float32Array<ArrayBuffer>[];
}
interface TextMsg {
  type: "scrap-put" | "err" | "log" | "stderr";
  text: string;
}
interface PlainMsg {
  /** `frame`: the framed engine drew this turn (the surface commit). */
  type: "exit" | "quit-done" | "frame";
}
type WorkerMsg = RingsMsg | ReadyMsg | SabMsg | AudioMsg | TextMsg | PlainMsg;

export interface ExecutorDriver {
  /** Boot the engine (no-op if already booted / booting). */
  boot(): Promise<void>;
  teardown(): Promise<void>;
}

/** Options for the driver. `onGuestExit` fires once when the guest OS itself
 *  quits (e.g. the Browser's File ▸ Quit → ExitToShell → process exit), as
 *  opposed to a Yore-side Shut Down. The app routes it to `killApp` so the
 *  Yore window/tray tear down cleanly. */
export interface ExecutorDriverOptions {
  onGuestExit?: () => void;
  /** The startup app's manifest-declared screen-depth override (index.ts's
   *  BUNDLED_APPS — e.g. "1" for MacPaint, a B&W screen-smasher that needs
   *  #792's screen-backed 1-bit path). Consulted only when the Screen depth
   *  pref is "auto"; null/absent means the color default. */
  appBpp?: () => "1" | "32" | null;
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
  /** What is started, and what it may have (may-start.ts). The guest finds its
   *  folders at /yore by their VFS paths; one with only its own finds that one
   *  as /yore itself, reaches no network, and gets the clipboard as the user
   *  pastes. */
  start: MacStart;
}

/** The live handle the manager (index.ts) holds per running Mac app. */
export interface ExecutorInstance extends ExecutorDriver {
  /** The window `group` this instance's windows share (taskbar partition). */
  readonly group: string;
  /** Bring this instance's windows (and menubar) to the front. */
  raise(): void;
}

function debugFlag(key: string): boolean {
  return readLocalStorage(key) === "1";
}

/** Frameless mode mounts NO screen window: omit hostWidget and no page-side
 *  canvas exists at all (the SDL screen canvas is a dummy OffscreenCanvas in
 *  the worker; input arrives via the bridge ring, never a canvas). */
export function createExecutorDriver(
  hostWidget: Box | null,
  opts: ExecutorDriverOptions,
): ExecutorInstance {
  // Per-instance identity (docs/executor-per-instance-plan.md). The default
  // ("executor" group, IDBFS_DIR System Folder) reproduces the pre-plan single
  // instance exactly, so framed mode and the first frameless instance are
  // unchanged. App instances pass a distinct group + idbfsDir so their windows
  // form their own taskbar entry and their System Folder never shares an IDBFS
  // store with another live engine.
  const group = opts.group ?? "executor";
  const idbfsDir = opts.idbfsDir ?? IDBFS_DIR;
  const nativeProfileDir =
    workerPersistentStore() === "vfs"
      ? `${executorDataDir()}/Profiles/` +
        idbfsDir.replace(/[^a-zA-Z0-9._-]/g, (char) => `_${char.charCodeAt(0).toString(16)}_`)
      : null;
  const appLabel = opts.appLabel ?? "Executor";
  const appIcon = opts.appIcon ?? "px-apple-finder";
  const { start } = opts;
  const confined = start.access === "own";
  const ownClipboard = new OwnClipboard();
  /** The user pressed `key`, or a mouse button (null), in one of its windows. */
  function onUserInput(key: KeyPress | null): void {
    ownClipboard.touched();
    if (confined && key && OwnClipboard.pastes(key))
      worker?.postMessage({ type: "scrap", text: getClipboardText() });
  }

  // Framed mode only: the visible screen canvas. Its rendering control is
  // transferred to the worker at boot (SDL's software blit paints it from
  // there); this element keeps the page jobs — focus, and the input listeners
  // that forward into the worker.
  let canvasEl: Canvas | null = null;
  if (hostWidget) {
    hostWidget.clearChildren();
    const stage = new Box()
      .relative()
      .wFull()
      .hFull()
      .flexRow()
      .items("center")
      .justify("center")
      .background(hex("#000"))
      .clip();
    const canvas = new Canvas()
      .controlId("canvas")
      .tabIndex(-1)
      .display("block")
      .w(SCREEN_W)
      .h(SCREEN_H)
      .background(hex("#000"))
      .noOutline()
      .keepFocused();
    stage.child(canvas);
    hostWidget.child(stage);
    canvasEl = canvas;
  }

  let worker: Worker | null = null;
  let bootPromise: Promise<void> | null = null;
  let macServicer: MacVolumeServicer | null = null;
  let macTcpServicer: MacTcpServicer | null = null;
  let compositor: RootlessCompositor | null = null;
  let scrapTimer: ReturnType<typeof setInterval> | null = null;
  let exited = false;
  const cleanups: Dispose[] = [];
  const pcmPlayer = createPcmPlayer();
  cleanups.push(() => {
    pcmPlayer.close();
  });

  type VfsModule = typeof VfsModuleNamespace;

  // A VFS entry carrying classic-Mac xattrs. vfs.list/stat return the loose
  // FileEntry (mac fields via its index signature, typed `unknown`); this is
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
  // `.finf/<Name>` + `.rsrc/<Name>` helper files — lives in the servicer
  // backing (apps/executor/mac-volume-backing.ts), SYNTHESIZED on read and
  // folded on write.

  // ── SAB views for the rootless compositor ────────────────────────────────
  // The compositor reads the engine's snapshot table + writes its input ring
  // through this adapter, which satisfies rootless-window.ts's RootlessModule
  // shape over the worker-posted SharedArrayBuffer. Memory growth mints a NEW
  // SAB object (the worker re-posts it, {type:"sab"}); the static table/ring
  // addresses are valid in every generation, only malloc'd window backing
  // buffers can live beyond an old buffer's length.
  function makeSabModule(initial: SharedArrayBuffer, table: number, inputRing: number) {
    let u8 = new Uint8Array(initial);
    let u32 = new Uint32Array(initial);
    return {
      setBuffer(b: SharedArrayBuffer): void {
        u8 = new Uint8Array(b);
        u32 = new Uint32Array(b);
      },
      get HEAPU8(): Uint8Array {
        return u8;
      },
      get HEAPU32(): Uint32Array {
        return u32;
      },
      _yore_rootless_table: () => table,
      _yore_rootless_ring: () => inputRing,
    };
  }
  let sabModule: ReturnType<typeof makeSabModule> | null = null;

  // What the engine has moved aside and not yet put away.
  const aside = new MovedAside(
    {
      read: () => readLocalStorage(ASIDE_KEY),
      write: (text) => {
        if (text === null) removeLocalStorage(ASIDE_KEY);
        else writeLocalStorage(ASIDE_KEY, text);
      },
    },
    String(performance.timeOrigin),
  );
  /** One that has its own name again needs no word. */
  const tellPutBack = (files: readonly PutBack[]) => {
    for (const { name, now } of files)
      if (name !== now)
        void notify(
          `${quotedName(name)} may not be complete. The version before it is ${quotedName(now)}.`,
          { title: "File Kept", timeout: 0 },
        );
  };

  // ── servicers (page main thread; never block — Atomics.waitAsync drain) ──
  // The /yore servicer owns a STANDALONE SAB (created here, shared to the
  // worker in the boot message): the worker's VFSFS node_ops park in
  // Atomics.wait on it while this thread answers against the async VFS.
  // Created BEFORE the worker spawns, so the mounts are serviceable the
  // moment main()'s MacVolumes scan touches them.
  function startMacServicer(vfs: VfsModule): SharedArrayBuffer {
    const all = { ...keepFiles(vfs), throwAway } as unknown as SubscribableMacVfs & MacVfsApi;
    const initial: MacMount[] = start.mounts(all);
    if (nativeProfileDir)
      initial.push({
        prefix: idbfsDir,
        rootDir: nativeProfileDir,
        files: programView(all, nativeProfileDir),
      });
    mountPrefixes = initial.map(({ prefix }) => prefix);
    macServicer = createMacVolumeServicer(all, {
      mounts: initial,
      dataBytes: YORE_VFS_DATA_BYTES,
      storage: {
        aside,
        onPutBack: tellPutBack,
        onFailed: (isFull) =>
          void notify(
            `Some changes were not saved.${isFull ? " Delete files to make room." : ""}`,
            { title: isFull ? "Storage Full" : "Not Saved", timeout: 0 },
          ),
        onUnsaved: ([name = "", ...others], isFull) =>
          confirmDialog(
            `The changes to ${quotedName(name) || "a file"}${others.length ? ` and ${String(others.length)} more` : ""} were not saved.${isFull ? " Delete files to make room." : ""}`,
            {
              title: isFull ? "Storage Full" : "Not Saved",
              okLabel: "Try Again",
              cancelLabel: "Don’t Save",
            },
          ),
      },
    });
    return macServicer.sab;
  }

  function startMacTcpServicer(sab: SharedArrayBuffer, ringAddr: number): void {
    if (!ringAddr) return; // wasm predates #711
    const backend = confined
      ? { connect: refuseNetwork, resolve: () => Promise.resolve(null) }
      : getSharedNetProvider("emulated").backend;
    macTcpServicer = createMacTcpServicer(backend, {
      ring: {
        buffer: sab,
        byteOffset: ringAddr,
        byteLength: DATA_OFFSET + YORE_MACTCP_DATA_BYTES,
      },
    });
  }

  // The worker FS.mounts a VFSFS at each of these guest prefixes in preRun.
  let mountPrefixes: string[] = [];

  // ── framed-mode input forwarding (retained events → worker injection) ───
  // SDL's listeners now live on the worker's stub canvas; the page forwards
  // real events with fractional coords (dosbox/scummvm pattern).
  function wireFramedInput(cv: Canvas, w: Worker): Dispose {
    let active = true;
    const buttons = [false, false, false];
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (p: MouseInfo) => {
      const r = cv.measure();
      return { fx: (p.clientX - r.left) / r.width, fy: (p.clientY - r.top) / r.height };
    };
    // Click count (the old `MouseEvent.detail` this forwarded, which the
    // worker replays onto the guest's synthetic mouse event). Pointer events
    // always report `detail: 0`, so reproduce the UA's own rule here:
    // consecutive presses of the SAME button within 500ms and a few px of the
    // previous one increment; anything else restarts at 1. A mouseup carries
    // the count of the press it releases, exactly like a real MouseEvent.
    let clickCount = 0;
    let lastPress = { t: -Infinity, x: 0, y: 0, button: -1 };
    const bumpClickCount = (p: MouseInfo) => {
      const t = Date.now();
      const isRepeat =
        p.button === lastPress.button &&
        t - lastPress.t < 500 &&
        Math.abs(p.clientX - lastPress.x) < 4 &&
        Math.abs(p.clientY - lastPress.y) < 4;
      clickCount = isRepeat ? clickCount + 1 : 1;
      lastPress = { t, x: p.clientX, y: p.clientY, button: p.button };
    };
    const sendMouse = (kind: string, p: MouseInfo, button?: number, detail = 0) => {
      if (!active) return;
      const { fx, fy } = frac(p);
      w.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        detail,
        ctrl: p.ctrl,
        shift: p.shift,
        alt: p.alt,
        meta: p.meta,
      });
    };
    // Hover/press stay canvas-scoped (fire only while the pointer is over the
    // canvas), matching the original mousemove/mousedown wiring.
    cv.onPointer((sample) => {
      const p = {
        clientX: sample.clientX,
        clientY: sample.clientY,
        button: sample.button,
        ...sample.modifiers,
      };
      if (sample.phase === "move") sendMouse("mousemove", p);
      else if (sample.phase === "down") {
        if (!active) return;
        cv.focus();
        onUserInput(null);
        if (p.button < 3) buttons[p.button] = true;
        bumpClickCount(p);
        sendMouse("mousedown", p, p.button, clickCount);
      }
    });
    cv.onRightClick(() => ({ type: "prevent-default" }));
    // Release rides the WINDOW regardless of where the pointer physically is
    // (drag release outside the canvas) — the original bound "mouseup" to
    // `window`, not the canvas.
    const releasePointer = new AbortController();
    onPointer(
      (p) => {
        if (p.phase !== "up") return;
        if (!active) return;
        const button =
          p.button === "left" ? 0 : p.button === "middle" ? 1 : p.button === "right" ? 2 : -1;
        if (button < 0) return;
        buttons[button] = false;
        sendMouse(
          "mouseup",
          {
            clientX: p.x,
            clientY: p.y,
            button,
            ctrl: p.ctrl,
            shift: p.shift,
            alt: p.alt,
            meta: p.meta,
          },
          button,
          button === lastPress.button ? clickCount : 0,
        );
      },
      { signal: releasePointer.signal },
    );

    // Keyboard is delegated from the focused retained Canvas. keepFocused()
    // restores focus after window-chrome interaction, preserving the old
    // window-wide SDL behavior without exposing the native element.
    cv.onKeyStroke((k) => {
      if (!active) return;
      if (k.kind === "down") onUserInput(k);
      w.postMessage({
        type: "input",
        ev: "key",
        kind: k.kind === "down" ? "keydown" : "keyup",
        key: k.key,
        code: k.code,
        keyCode: k.keyCode,
        location: k.location,
        repeat: k.repeat,
        ctrl: k.ctrl,
        shift: k.shift,
        alt: k.alt,
        meta: k.meta,
      });
      return { type: "prevent-default" };
    });

    return () => {
      active = false;
      releasePointer.abort();
    };
  }

  // The guest OS exited itself (Browser File ▸ Quit → ExitToShell). The
  // worker filters the boot-time PROXY_TO_PTHREAD stub exit and posts
  // {type:"exit"} only for a genuine post-boot quit; here we tear the Yore
  // side down so a dead Mac doesn't linger as a frozen window + tray icon.
  function handleGuestExit(): void {
    if (exited) return;
    exited = true;
    const w = worker;
    worker = null;
    bootPromise = null;
    pageTeardown();
    // The wasm already exited; give any straggler glue unwind a beat, then
    // kill the worker (and with it any leftover pthread workers).
    setTimeout(() => w?.terminate(), 500);
    const onExit = opts.onGuestExit;
    if (onExit) setTimeout(onExit, 0);
  }

  // Page-side teardown common to guest-exit and Yore-side Shut Down: listeners,
  // compositor, servicers, timers. (Servicer stop also wakes any parked
  // guest wait so a blocked pthread never outlives the servicer.)
  function pageTeardown(): void {
    if (scrapTimer !== null) {
      clearInterval(scrapTimer);
      scrapTimer = null;
    }
    while (cleanups.length) cleanups.pop()?.();
    compositor?.dispose();
    compositor = null;
    filesClosed ??= closeFiles();
    macTcpServicer?.stop();
    macTcpServicer = null;
    sabModule = null;
  }

  /** Everything it wrote is stored, and its answer follows it. */
  let filesClosed: Promise<void> | null = null;
  async function closeFiles(): Promise<void> {
    await macServicer?.stop();
    macServicer = null;
    await start.ended();
  }

  // One-time migration: a pre-#632 install's /Home/Mac moves (inode-
  // preserving folder rename) to /Home/Library/executor/Mac. If the destination
  // already exists (fresh install ran first), children move over
  // individually and the emptied legacy folder is removed.
  async function migrateLegacyMacDir(): Promise<void> {
    const vfs = await import("../../sdk/system/files.ts");
    const legacyDir = `${vfs.folder("home")}/Mac`;
    const userDir = macDir();
    const legacy = await vfs.stat(legacyDir).catch(() => null);
    if (!legacy || legacy.type !== "folder") return;
    const dest = await vfs.stat(userDir).catch(() => null);
    if (!dest) {
      await ensureVfsDir(executorDataDir());
      await vfs.move(legacyDir, userDir);
      return;
    }
    const kids = (await vfs.list(legacyDir).catch(() => [])) as MacEntry[];
    for (const k of kids) {
      await vfs
        .move(k.path, userDir + "/" + k.name)
        .catch((e: unknown) => console.warn("[executor] migrate failed:", k.path, e));
    }
    const left = await vfs.list(legacyDir).catch(() => null);
    if (left && left.length === 0) await vfs.remove(legacyDir).catch(() => {});
  }

  // The env the engine reads at InitPaths (worker applies it onto Module.ENV
  // in preRun). Built page-side: localStorage isn't reachable in a worker.
  function buildEnv(rootless: boolean): Record<string, string> {
    const env: Record<string, string> = {};
    if (rootless) env.YORE_ROOTLESS_WINDOWS = "1";
    // SDL2's emscripten backend attaches keyboard listeners to the element
    // this hint names — '#canvas' (resolved to Module.canvas by the patched
    // glue), the worker's stub canvas our injected events dispatch on.
    env.SDL_EMSCRIPTEN_KEYBOARD_ELEMENT = "#canvas";
    // Namespace every ~/.executor path under this instance's IDBFS dir
    // (InitPaths reads these env overrides — src/file/fileMisc.cpp). Each
    // engine instance therefore self-extracts + persists its OWN System
    // Folder in its OWN IndexedDB store (keyed by the mountpoint), so two
    // live engines never clobber a shared ~/.executor.
    env.SystemFolder = idbfsDir + "/System Folder";
    env.Configuration = idbfsDir + "/Configuration";
    env.ExecutorDirectoryMap = idbfsDir + "/cnidmap";
    env.OffsetFile = idbfsDir + "/offset_file";
    env.PrintersIni = idbfsDir + "/printers.ini";
    env.PrintDef = idbfsDir + "/printdef.ini";
    // Mount HFS disk images from the mirrored Disks folder as Mac volumes
    // (boot scan + the Check For Disk rescan). The instance's own images dir
    // stays first so IDBFS-side images still work.
    // Only the Browser's Mac has them: an image is never asked about.
    env.MacVolumes = idbfsDir + "/images";
    if (!start.path) env.MacVolumes += ":" + MAC_ROOT + macDisksDir().slice(macDir().length);
    // localStorage["yore.executor.netDebug"]="1" → the MacTCP `.IPP` driver
    // narrates every socket call it services ([mactcp] lines, #711).
    if (debugFlag("yore.executor.netDebug")) env.YORE_MACTCP_DEBUG = "1";
    if (debugFlag("yore.executor.rootlessDebug")) env.YORE_VIDEO_DEBUG = "1";
    // localStorage["yore.executor.netSelfTest"]="<host>:<port>:<msg>" → the
    // in-engine MacTCP boot self-test (#711). Test harness only.
    const selftest = readLocalStorage("yore.executor.netSelfTest");
    if (selftest) {
      const [sHost, sPort, ...sMsg] = selftest.split(":");
      env.YORE_MACTCP_SELFTEST_HOST = sHost || "10.0.2.1";
      env.YORE_MACTCP_SELFTEST_PORT = sPort || "7";
      if (sMsg.length) env.YORE_MACTCP_SELFTEST_MSG = sMsg.join(":");
    }
    return env;
  }

  async function boot(): Promise<void> {
    if (worker || bootPromise) return bootPromise ?? undefined;
    bootPromise = (async () => {
      await migrateLegacyMacDir().catch((e: unknown) =>
        console.warn("[executor] /Home/Mac migration failed:", e),
      );
      // No bulk seed: the guest reads the VFS live through the servicer. Just make
      // sure the Mac folder + the disk-image drop folder EXIST in the VFS (so
      // the drop folders are discoverable in Filer and the MacVolumes scan
      // finds them through the servicer).
      const vfsMod: VfsModule = await import("../../sdk/system/files.ts");
      await ensureVfsDir(macDir()).catch(() => {});
      await ensureVfsDir(macDisksDir()).catch(() => {});
      if (nativeProfileDir) await ensureVfsDir(nativeProfileDir);
      tellPutBack(await aside.putBackEarlier(vfsMod));

      // Host provided → framed (the canvas IS the Mac screen), even when the
      // global decoration preference is frameless.
      const rootless = hostWidget == null && rootlessEnabled();
      // Rootless: the guest screen IS the Yore desktop (identity coordinate
      // map) — size it to the viewport minus the taskbar. Whole-screen apps
      // (MacPaint's gray "desk" window with its palettes) then fill the
      // screen like on a real Mac; windowed apps (Geomys) still float.
      //
      // Screen depth (the "Screen depth" pref, ExecutorBpp): default color
      // (32-bit) — the menubar, theme backgrounds, and plain B&W-port
      // window content all live at the shared screen depth. Under "auto"
      // the startup app's manifest override (opts.appBpp — MacPaint
      // declares "1": a B&W screen-smasher whose rootless support, #792,
      // needs screen-backed 1-bit windows) takes effect. An explicit pref
      // always wins. Engines are per-app instances, so the choice is per
      // launched Mac.
      const wa = workingArea();
      const deskW = Math.max(SCREEN_W, wa.width);
      const deskH = Math.max(SCREEN_H, wa.height);
      const bppPref = executorPrefs().bpp;
      const rootlessBpp = bppPref !== "auto" ? bppPref : (opts.appBpp?.() ?? "32");
      const args = rootless
        ? ["--size", `${String(deskW)}x${String(deskH)}`, "--bpp", rootlessBpp]
        : ["--size", `${String(SCREEN_W)}x${String(SCREEN_H)}`];
      // Hub Settings shortlist (appearance / system / applzone / refresh /
      // sticky / sound) — see settings.ts. Applied every boot so a prefs
      // change takes effect on the next Mac launch without a rebuild.
      args.push(...executorBootArgs());

      // Startup-app auto-launch (issue #638): when a double-click on a classic
      // Mac application is what boots the Mac, hand Executor the app's guest
      // path as a positional argument. Executor's main() collects it into
      // remainingArgs → InitAppFiles → executor_main Launch()es the APPL
      // instead of the Browser. /yore is the VFS root, or the one folder it
      // sees (/Home/Documents/Game.app → /yore/Home/Documents/Game.app).
      if (start.guestPath) args.push(start.guestPath);

      // Stand up the /yore servicer + its standalone futex SAB BEFORE the
      // worker exists — the worker's VFSFS mounts are serviceable from their
      // first syscall, no handshake needed for the FS.
      const vfsSab = startMacServicer(vfsMod);

      // A MODULE worker: executor-worker.ts has a runtime import and loads the
      // engine with import() (vendor/executor/executor.mjs), never
      // importScripts(). Spawned classic, as it was from #971 until now, the
      // browser refuses to parse it ("Cannot use import statement outside a
      // module") and the engine never starts.
      // localStorage["yore.executor.bootDebug"]="1" → `[executor-boot]`
      // lines timing each stage from the worker's spawn to the first guest
      // window or frame: where a slow or stuck boot spends its time (the iOS
      // desktop's ahead-of-time executable interprets any wasm not in its
      // image, ~30× slower).
      const bootDebug = debugFlag("yore.executor.bootDebug");
      const spawned = performance.now();
      const bootStage = (stage: string) => {
        if (bootDebug)
          console.log(`[executor-boot] ${stage} +${(performance.now() - spawned).toFixed(0)} ms`);
      };
      let firstFrame = true;
      let firstWindow = true;
      const w = new Worker(new URL("./executor-worker.ts", import.meta.url), { type: "module" });
      worker = w;
      bootStage("worker spawned");

      let bootResolve!: () => void;
      let bootReject!: (e: Error) => void;
      const ready = new Promise<void>((res, rej) => {
        bootResolve = res;
        bootReject = rej;
        // First boot self-extracts a System Folder — generous timeout.
        setTimeout(() => {
          rej(new Error("executor: worker never became ready"));
        }, 120_000);
      });

      w.onmessage = (e: { data: WorkerMsg }) => {
        const m = e.data;
        switch (m.type) {
          case "rings":
            bootStage("rings (preRun)");
            // preRun handshake: map the MacTCP futex ring (the /yore servicer
            // was created before the worker spawned), then release main().
            startMacTcpServicer(m.sab, m.tcpRing);
            w.postMessage({ type: "servicers-ready" });
            break;
          case "frame":
            if (firstFrame) bootStage("first frame");
            firstFrame = false;
            if (canvasEl) commitCanvasWorkerFrame(canvasEl);
            break;
          case "ready":
            bootStage("ready");
            if (rootless) {
              sabModule = makeSabModule(m.sab, m.table, m.inputRing);
              compositor = createRootlessCompositor(sabModule, {
                group,
                appLabel,
                appIcon,
                onUserInput,
                onWindowMounted: (title) => {
                  if (firstWindow) bootStage(`first window "${title}"`);
                  firstWindow = false;
                },
              });
              compositor.start();
            }
            bootResolve();
            break;
          case "sab":
            sabModule?.setBuffer(m.sab);
            break;
          case "audio":
            if (!exited) pcmPlayer.play(m.sampleRate, m.channels);
            break;
          case "scrap-put":
            if (!confined || ownClipboard.mayCopy()) void copyText(m.text);
            break;
          case "exit":
            handleGuestExit();
            break;
          case "err":
            console.warn("[executor]", m.text);
            bootReject(new Error(m.text || "executor boot failed"));
            break;
          case "log":
            console.log("[executor]", m.text);
            break;
          case "stderr":
            console.warn("[executor]", m.text);
            break;
        }
      };
      // Contain glue errors: without preventDefault a worker error bubbles to
      // the page's global handler → desktop BSOD over a recoverable engine.
      w.onerror = (ev: { message?: string; preventDefault(): void }) => {
        ev.preventDefault();
        console.warn("[executor worker]", ev.message);
      };

      const bootMsg: Record<string, unknown> = {
        type: "boot",
        rootless,
        args,
        idbfsDir,
        nativeProfileDir,
        endsWithProgram: start.access === "files",
        env: buildEnv(rootless),
        mounts: mountPrefixes,
        vfsSab, // SHARED (a SharedArrayBuffer structured-clones, not transfers)
        vfsDebug: debugFlag("yore.executor.vfsDebug"),
        bootDebug,
        scrapText: confined ? "" : getClipboardText(),
      };
      let canvasTransfer: ReturnType<typeof transferCanvasToWorker> | null = null;
      if (canvasEl) {
        canvasTransfer = transferCanvasToWorker(canvasEl, SCREEN_W, SCREEN_H);
      }
      if (canvasTransfer) bootMsg.displayPaced = canvasTransfer.displayPaced;
      if (canvasTransfer) postCanvasToWorker(w, canvasTransfer, bootMsg);
      else w.postMessage(bootMsg);

      // Yore clipboard → guest Scrap mirror: the guest's paste reads the
      // worker-cached text synchronously, so push it whenever it changes.
      if (!confined) {
        let lastScrap = getClipboardText();
        scrapTimer = setInterval(() => {
          const t = getClipboardText();
          if (t !== lastScrap) {
            lastScrap = t;
            worker?.postMessage({ type: "scrap", text: t });
          }
        }, 1000);
      }

      if (canvasEl) {
        cleanups.push(wireFramedInput(canvasEl, w));
        canvasEl.focus();
      }

      await ready;
    })().catch((err: unknown) => {
      bootPromise = null;
      throw err;
    });
    return bootPromise;
  }

  async function teardown(): Promise<void> {
    const w = worker;
    worker = null;
    bootPromise = null;
    // Latch `exited` so a late guest-exit message can't re-enter
    // handleGuestExit after we've torn down.
    exited = true;
    pcmPlayer.close();
    // The app registry removes Executor's Yore windows synchronously, while
    // the worker gets up to three seconds below to flush IDBFS and stop its
    // pthreads.  Stop the rootless compositor before that wait: otherwise its
    // next animation frame can observe the guest's still-live window table and
    // call rect()/visible() on host widgets the registry has already
    // disposed, escalating an ordinary mode switch or Kill into a desktop
    // BSOD.  The Mac volume/TCP servicers deliberately remain alive until the
    // worker has quit so an in-flight guest syscall can still finish.
    compositor?.dispose();
    compositor = null;
    if (!w) {
      pageTeardown();
      await filesClosed;
      return;
    }
    // Ask the worker to flush IDBFS + terminate its pthreads; hard-kill it if
    // it never answers (wedged engine).
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      const onMsg = (e: { data: WorkerMsg }) => {
        if (e.data.type === "quit-done") {
          clearTimeout(timer);
          resolve();
        }
      };
      w.addEventListener("message", onMsg);
      w.postMessage({ type: "quit" });
    });
    // Servicers stop AFTER the worker quit (a guest FS call mid-flight keeps
    // getting answered until the threads are dead).
    pageTeardown();
    w.terminate();
    await filesClosed;
  }

  // Bring this instance's windows (and its menubar) to the front. Frameless:
  // the compositor raises its group-lead strip (which surfaces the menubar and
  // the frontmost content window). Framed: focus the screen canvas.
  function raise(): void {
    if (compositor) compositor.raise();
    else if (canvasEl?.lifecycle === "mounted") canvasEl.focus();
  }

  return { boot, teardown, raise, group };
}
