// guest-main.ts — the engine half of the Wine worker split (issue #594): the
// whole vendored berrry-wine stack — wasm run loop, Win98Renderer, managed
// compositor, input mapping, guest C:\ — runs HERE, in one dedicated worker,
// so a busy (or wedged) guest can never jank the Yore desktop. The main-thread
// shell (wine-worker-shell.ts) owns the Yore windows and talks to us only
// through worker/protocol.ts messages; browser canvases are transferred
// OffscreenCanvases, while native canvases are worker-owned software pixels.
//
// This is a straight port of wine-window.ts's boot flow + managed compositor
// (composeManaged/composeDropdown) + input mapping (wireViewInput) with the
// DOM halves replaced by protocol messages: yore-window mounts → view-open /
// canvas replies, setTitle → view-title, style.left/top → view-position, the
// body-mounted dropdown float → the transferred dropdownCanvas + dropdown
// messages, localStorage/window.open → storage-set / open-url (via
// worker/shim.ts), and the old debounced createVfsMirror → a synchronous
// write-through (#660: wrapLiveFs over a SyncVfsClient on msg.sab; the
// shell services each op against the async VFS — see live-fs.ts).
//
// Compiled under BOTH the no-DOM gate (webworker lib) and the root tsconfig
// (dom lib) — hence the structural WorkerScope cast instead of the bare
// importScripts/postMessage globals (importScripts doesn't exist in dom lib),
// and OffscreenCanvas everywhere (it exists in both libs).

import {
  WORKER_RUNTIME_SCRIPTS,
  WM_CLOSE,
  WM_SYSCOMMAND,
  SC_RESTORE,
  HTCLIENT,
  NEEDS_DLL_FILE,
  contentCrop,
  cleanErrorLine,
  cursorTokenForHandle,
  decideClipboardSync,
  hoverCursorToken,
  isResizeToken,
  latin1Decode,
  latin1Encode,
  normalizeNewlines,
  seedExeImage,
  importSiblings,
  resolveDllSet,
  orderDllsByDeps,
  type WineExports,
} from "../wine-common.ts";
import { wrapLiveFs, type LiveGuestFs, type LiveFsHandle } from "../live-fs.ts";
import { SyncVfsClient } from "../../../sdk/system/kernel/futex.ts";
import { watchCanvasCommits } from "../../../sdk/lib/workers.ts";
import { workerFramePublisher } from "../../../sdk/lib/worker-frame-publisher.ts";
import { loadClassicWorkerScripts } from "../../../sdk/lib/classic-worker-scripts.ts";
import { SoftwareCanvas } from "../../../sdk/std/software-canvas2d.ts";
import { createUplink, ROOM_LOCAL_IP, type Uplink } from "./uplink.ts";
import { installWorkerShim } from "./shim.ts";
import {
  applyInstallerState,
  mountRequest,
  type InstallerStore,
  type MountItem,
} from "./launch-setup.ts";
import { createWorkerAudio } from "./audio.ts";
import { createWinePerfCounter } from "./perf-counter.ts";
import {
  HEARTBEAT_MS,
  type BootMessage,
  type CanvasMessage,
  type InputMessage,
  type MainToWorker,
  type TrayIconState,
  type WorkerToMain,
  type WineRunMode,
} from "./protocol.ts";
import { itemAt } from "../../../sdk/std/array.ts";
import { propertyAt } from "../../../sdk/std/record.ts";

// The slice of the dedicated-worker global this module drives. Never use the
// bare globals: this file is ALSO compiled under the root tsconfig's dom lib,
// where importScripts doesn't exist.
interface WorkerScope {
  postMessage(msg: WorkerToMain, transfer?: Transferable[]): unknown;
  importScripts(...urls: string[]): void;
  location: { href: string };
}

function workerCanvas(value: OffscreenCanvas): OffscreenCanvas {
  const descriptor = value as OffscreenCanvas & { type?: string };
  return descriptor.type === "native-pixel-surface"
    ? (new SoftwareCanvas(value.width, value.height) as unknown as OffscreenCanvas)
    : value;
}

// ── Structural types for the vendored classic-script globals ───────────────
// (wine-window.ts's WineInstance/Renderer/GuestWin/WineAssemblyCtor, with
// OffscreenCanvas in place of HTMLCanvasElement — the renderer's offscreen
// factory produces OffscreenCanvas in a worker.)

interface GuestWin {
  hwnd: number;
  x: number;
  y: number;
  w: number;
  h: number;
  style: number;
  visible: boolean;
  isChild: boolean;
  zOrder?: number;
  title?: string;
  /** Set by host_sys_command on SC_MINIMIZE (cleared on SC_RESTORE): the
   *  window is hidden because it's minimized, NOT destroyed — the compositor
   *  minimizes the Yore window rather than closing it. */
  _minimized?: boolean;
  wasm?: { exports: WineExports } | null;
  wasmMemory?: unknown;
  _backCanvas?: OffscreenCanvas;
  /** A shaped window's region (SetWindowRgn), as window-local bands. */
  region?: { rects?: Array<{ x: number; y: number; w: number; h: number }> } | null;
}

/** lib/surface.js's browser surface: the renderer's pixel-level drawing
 *  contract over a 2D context. */
interface CanvasSurface {
  canvas: OffscreenCanvas;
  pushClip(
    rects:
      | { x: number; y: number; w: number; h: number }
      | Array<{ x: number; y: number; w: number; h: number }>,
  ): void;
  popClip(): void;
  clear(x: number, y: number, w: number, h: number): void;
}

interface MenuGeometry {
  win: GuestWin;
  rects: Array<{ x: number; y: number; w: number; h: number }>;
}

interface Renderer {
  windows: Record<string, GuestWin>;
  canvas: OffscreenCanvas;
  inputQueue: unknown[];
  transparentDesktop: boolean;
  _nextZ: number;
  _exited?: boolean;
  wasm: { exports: WineExports } | null;
  wasmMemory: unknown;
  _repaintOnce(): void;
  _syncWindowStyle(win: GuestWin): void;
  _compareTopLevelZ(a: GuestWin, b: GuestWin): number;
  drawWindow(win: GuestWin): void;
  _modalDialogHwnd(): number;
  _draggingWin: { win: GuestWin; pendingX: number; pendingY: number } | null;
  /** Live resize-edge drag — win.x/y/w/h update in place each move. */
  _resizingWin: { win: GuestWin } | null;
  /** Win98 rubber-band resize feedback (guest-screen rect) while sizing. */
  _resizeOutline?: { x: number; y: number; w: number; h: number } | null;
  repaint(): void;
  /** The renderer's composite target and the surface over it. compose()
   *  retargets both per view. */
  surface: CanvasSurface | null;
  ctx: OffscreenCanvasRenderingContext2D | null;
  _flushCanonicalCanvas(canvas: OffscreenCanvas): boolean;
  _blitSurface(canvas: OffscreenCanvas, dx: number, dy: number, dw: number, dh: number): void;
  _overlayFrameLayer(win: GuestWin): { canvas: OffscreenCanvas } | null;
  /** Blits the window's own-surface children (Button / TreeView / ListView)
   *  onto `surface` at guest-screen coordinates. */
  _compositeChildSurfaces(parent: GuestWin): void;
  _openMenuGeometry(): MenuGeometry | null;
  /** Paints the open dropdown (and submenu) onto `ctx` at guest-screen coords. */
  _menuPaintDropdown(): void;
  _paintCaretOverlay(): void;
  _paintResizeOutline(): void;
  invalidate(hwnd: number): void;
  handleMouseDown(x: number, y: number, button: number, opts?: { doubleClick?: boolean }): void;
  /** Receives one line per routing decision the renderer makes for a press. */
  onInputTrace?: (what: string) => void;
  /** The guest owner of a top-level window (GWL_HWNDPARENT), or 0. */
  _windowOwnerHwnd?(win: GuestWin): number;
  handleMouseMove(x: number, y: number): void;
  /** Menu tracking for a move: highlights the row under the point, opens
   *  cascades and switches menu-bar items while a menu is open. */
  handleMenuHover(x: number, y: number): void;
  handleMouseUp(x: number, y: number, button: number): void;
  handleWheel(x: number, y: number, deltaY: number): void;
  handleKeyDown(vk: number): void;
  handleKeyUp(vk: number): void;
  handleKeyPress(charCode: number): void;
  /** Physical key state (high bit = down) and its setter. */
  peekKeyDownState(vk: number): number;
  pokeKeyDownState(vk: number, down: boolean): void;
  /** Shell_NotifyIcon state, per owning process then by "hwnd:id". */
  _notifyIcons: Map<unknown, Map<string, NotifyIcon>>;
  /** Called after every notify-icon change (the renderer's own DOM tray). */
  updateNotificationArea(): void;
  /** Queue the icon's callback message carrying this mouse message. */
  _notifyIconMessage(icon: NotifyIcon, mouseMessage: number): void;
  _mouseX?: number;
  _mouseY?: number;
  /** The window USER last activated (SetForegroundWindow / activate_window). */
  _foregroundWindow?: GuestWin | null;
  /** The EDIT a typed character would go to directly, or 0 (it is queued). */
  _findWatEditTarget?(): number;
}

interface NotifyIcon {
  hwnd: number;
  id: number;
  flags: number;
  hIcon: number;
  tip: string;
  /** The shell's copy of the icon (lib/host-imports.js snapshotNotifyIcon). */
  pixels?: { width: number; height: number; data: Uint8ClampedArray } | null;
}

interface WineInstance {
  instance: { exports: WineExports } | null;
  memory: { buffer: ArrayBufferLike } | null;
  running: boolean;
  renderer: Renderer | null;
  apiTable: unknown;
  verbose: boolean;
  hostCtx?: { vfs?: LiveGuestFs; lastUnimplemented?: string };
  _exeBytes?: Uint8Array;
  _exeName?: string;
  _exeUrl?: string;
  readString(ptr: number): string;
  logToUI(msg: string): void;
  init(canvas?: unknown): Promise<void>;
  loadExe(
    url: string,
    opts: { bytes: Uint8Array; args?: string; win16Modules?: string[] },
  ): Promise<number>;
  /** Mount files at their guest paths (aliases, decoded images, fonts). */
  loadFiles(
    items: MountItem[],
    options: { transfer: { retained: Map<string, Uint8Array> } },
  ): Promise<unknown>;
  /** The process ANSI code page, read by init(). */
  ansiCodePage?: number;
  /** The desktop's colour depth (8 or 32), read by init(). */
  desktopColorDepth?: number;
  loadDlls(dlls: Array<{ name: string; bytes: Uint8Array }>): Promise<void>;
  run(stepsPerSlice?: number): void;
  stop(options?: unknown): void;
  /** The name GetComputerName / gethostname answer with. */
  computerName?: string;
  /** Attach the process to a virtual LAN wire at this room address. */
  joinVlan(wire: Uplink["wire"], ip: string): unknown;
  /** Optional route out of the room (see uplink.ts). */
  netUplink?: Uplink["netUplink"];
  /** Run the next slice now instead of at the end of a parked sleep. */
  _wakeStep?(): void;
}

interface HostImports {
  host: { has_dom?: () => number } & Record<string, unknown>;
  gdi: unknown;
}

interface WineAssemblyCtor {
  new (): WineInstance;
  supportsWasmTailCalls(): boolean;
  /** Upstream's session-wide compiled-module cache — pre-seeding it makes
   *  init()'s getWasmModule() a cache hit (never a main-loop compile). */
  _wasmModulePromise?: Promise<WebAssembly.Module>;
  /** Fetch + compile build/wine-assembly(.compat).wasm (session-cached). */
  getWasmModule(): Promise<WebAssembly.Module>;
  prototype: {
    getImports(this: unknown, opts?: unknown): HostImports;
  };
}

interface DllLoaderApi {
  detectRequiredDlls(exeBytes: Uint8Array): string[];
}

// Global bindings created by the classic scripts loaded via importScripts —
// the bare identifiers resolve against the worker global at runtime (only
// referenced inside functions that run after bootGuest's importScripts).
declare const WineAssembly: WineAssemblyCtor;
declare const DllLoader: DllLoaderApi;
declare const dllRegistry: {
  isBuiltinOnlyDll(name: string): boolean;
  isLoadableDll(name: string): boolean;
};
declare const StorageImports: InstallerStore;
declare const processBoot: {
  setEnvironmentVariable(
    exports: WineExports,
    memory: ArrayBufferLike,
    name: string,
    value: string,
  ): boolean;
};
declare const Win98Renderer: new (canvas: OffscreenCanvas) => Renderer;
declare const surfaceLib: { CanvasSurface: new (canvas: OffscreenCanvas) => CanvasSurface };
// One transferred Yore-window canvas presenting one guest top-level window.
interface View {
  hwnd: number;
  primary: boolean;
  /** null until the shell's `canvas` reply arrives (mount in flight). */
  canvas: OffscreenCanvas | null;
  ctx: OffscreenCanvasRenderingContext2D | null;
  crop: { x: number; y: number; w: number; h: number };
  /** The transferred bitmap has been sized at least once. */
  sized: boolean;
  lastTitle: string | null;
  /** The HICON last narrated as this window's taskbar icon (0 = none). */
  lastIcon: number | null;
  lastX: number | null;
  lastY: number | null;
  /** The guest window is minimized (its Yore window is in the taskbar). Kept so
   *  the minimize/restore edges are each narrated to the shell exactly once. */
  minimized: boolean;
  /** The primary view outlived its guest window with nothing to rebind onto,
   *  so its Yore window is hidden until the program shows a window again. */
  hidden?: boolean;
  /** Pending hide of an orphaned primary (see ORPHAN_HIDE_MS). */
  orphanTimer?: ReturnType<typeof setTimeout> | null;
  /** The renderer surface over `canvas`, built on first paint. */
  surface?: CanvasSurface;
}

/** How long the primary may have no guest window before its Yore window
 *  hides. A program that closes one window and opens the next (a setup
 *  dialog, then its main window) shows nothing in between for a moment; the
 *  primary waits that out rather than vanish and come back. */
const ORPHAN_HIDE_MS = 500;

/** A taskbar button's icon size (Win98's small icon). */
const SHELL_ICON_PX = 16;

export function createGuestMain(scope: unknown): (data: unknown) => void {
  const ws = scope as WorkerScope;
  const post = (msg: WorkerToMain, transfer?: Transferable[]): unknown =>
    ws.postMessage(msg, transfer);

  // Audio bridge: the shim installs this proxy as the worker's AudioContext;
  // graph mutations stream to main as audio-ops (see worker/audio.ts).
  const audio = createWorkerAudio(post);

  // In-flight guest Open-dialog Upload requests (pick-file → picked-file).
  let nextPickReq = 1;
  const pickPending = new Map<number, { dlgHwnd: number; destDir: string }>();

  let booted = false;
  let wine: WineInstance | null = null;
  let renderer: Renderer | null = null;
  let mode: WineRunMode = "managed";
  let exeName = "program.exe";
  /** This machine's name, for the guest's gethostname (Yore's net-fs hostname). */
  let hostname = "pc";
  let exited = false;
  let primaryAssigned = false;
  // The last crash/error line the interpreter logged — the failure reason we
  // report if the program dies before opening a window.
  let lastError: string | null = null;
  // Cursor state (see wine-common.ts "Hover cursors are computed HOST-SIDE"):
  // `baseCursor` is the hover-derived class cursor (frame sizing arrows,
  // EDIT I-beam, arrow); `overrideCursor` is a guest SetCursor choice that
  // wins until the hover cursor changes. `lastCursor` = what the shell has.
  let lastCursor = "default";
  let baseCursor = "default";
  let overrideCursor: string | null = null;
  let lastHit = HTCLIENT;
  let missingDlls: string[] = [];
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let exitWatch: ReturnType<typeof setInterval> | null = null;
  // Clipboard bridge state: what both clipboards last agreed on, and the latest
  // Yore-clipboard text the shell forwarded (clipboard-host). See syncClipboardOnce.
  let clipWatch: ReturnType<typeof setInterval> | null = null;
  // localStorage["yore.berrrywine.perfDebug"]="1" (rides BootMessage): a
  // [wine-perf] line every two seconds (perf-counter.ts).
  let perfReport: ReturnType<typeof setInterval> | null = null;
  let clipLastSynced = "";
  let clipHostText = "";
  // Host-app focus (Yore window group active). NC paint's active caption bit
  // gates on this — false when another Yore app is frontmost.
  let hostAppActive = true;
  // Last guest frontmost top-level — compose diffs this so opening/closing a
  // dialog (Help → About) re-paints both captions (survivor goes active again).
  let lastFrontHwnd = 0;
  let lastKeyboardHwnd = 0;
  const views = new Map<number, View>();
  // The renderer's own guest-screen surface. Nothing presents it; compose()
  // retargets r.surface/r.ctx per view and falls back to these when no view
  // owns what is being drawn.
  let screenSurface: CanvasSurface | null = null;
  let screenCtx: OffscreenCanvasRenderingContext2D | null = null;

  // The dropdown float surface (transferred at boot) + its last narrated
  // state — anchorX/Y is the guest-desktop coord of the box's top-left (the
  // WAT's own hittest anchor), which dropdown-relative input maps back onto.
  let dropdownCanvas: OffscreenCanvas | null = null;
  let dropdownCtx: OffscreenCanvasRenderingContext2D | null = null;
  const dropdown = {
    visible: false,
    anchorX: 0,
    anchorY: 0,
    ownerHwnd: 0,
    dx: 0,
    dy: 0,
    w: 0,
    h: 0,
  };

  // #660 live filesystem: guest C:\ mutations to the exe's folder land in Yore's
  // VFS synchronously (over msg.sab), and the Z:\ drive browses the user's home folder
  // live (over msg.hostSab) — each a SyncVfsClient blocked on Atomics.wait while the
  // shell's matching servicer runs the op. `flush()` drains still-open files on
  // exit/shutdown. See live-fs.ts.
  let liveFs: LiveFsHandle | null = null;

  // The guest's way out of its virtual LAN room (see uplink.ts): the engine's
  // own Winsock carries every connection as vln/1 frames; this terminates the
  // ones leaving the room and relays them through the shell's network seam.
  let uplink: Uplink | null = null;

  const exports = (): WineExports | null => wine?.instance?.exports ?? null;

  // A guest HICON as SHELL_ICON_PX² straight RGBA (a fresh, transferable
  // buffer), rasterized by the engine into one scratch block of guest memory.
  let iconScratch = 0;
  function rasterizeIcon(hIcon: number): ArrayBuffer | null {
    const ex = exports();
    const mem = wine?.memory;
    if (
      !ex?.icon_rasterize_rgba ||
      !ex.guest_alloc ||
      !ex.get_image_base ||
      !ex.get_guest_base ||
      !mem
    )
      return null;
    const bytes = SHELL_ICON_PX * SHELL_ICON_PX * 4;
    if (!iconScratch) iconScratch = ex.guest_alloc(bytes) >>> 0;
    if (!iconScratch) return null;
    const wa = (iconScratch - ex.get_image_base() + ex.get_guest_base()) >>> 0;
    if (!ex.icon_rasterize_rgba(hIcon, SHELL_ICON_PX, wa)) return null;
    return new Uint8Array(mem.buffer, wa, bytes).slice().buffer;
  }

  // Clipboard bridge (worker half). The system EDIT control keeps ONE in-guest
  // plaintext buffer (patches/clipboard-exports.patch exposes it) shared by
  // Ctrl+C/X/V and the Edit menu's WM_COPY/WM_CUT/WM_PASTE — so syncing that
  // buffer, not the stubbed Win32 clipboard API, covers every editor
  // (notepad/wordpad/write/calc/…). A guest copy is posted out
  // (clipboard-copy → sdk/system/clipboard.ts on main); a Yore copy the shell forwarded
  // via clipboard-host is written in. Runs between run slices, so guest memory
  // is never read mid-mutation.
  function syncClipboardOnce(): void {
    const ex = exports();
    const mem = wine?.memory;
    if (!ex || !mem) return;
    const { get_clipboard_ptr, get_clipboard_len, set_clipboard } = ex;
    const alloc = ex.guest_alloc;
    const imgBase = ex.get_image_base;
    const gBase = ex.get_guest_base;
    // Bridge disabled when the runtime was re-vendored without the patch.
    if (!get_clipboard_ptr || !get_clipboard_len || !set_clipboard || !alloc || !imgBase || !gBase)
      return;
    try {
      const g2w = (ga: number): number => (ga - imgBase.call(ex) + gBase.call(ex)) >>> 0;
      let guest = "";
      const len = get_clipboard_len.call(ex) >>> 0;
      const ptr = get_clipboard_ptr.call(ex) >>> 0;
      if (ptr && len) guest = latin1Decode(new Uint8Array(mem.buffer, g2w(ptr), len));
      const { dir, text } = decideClipboardSync(
        normalizeNewlines(guest),
        clipHostText,
        clipLastSynced,
      );
      if (dir === "none") return;
      if (dir === "toHost") {
        post({ type: "clipboard-copy", text });
        clipLastSynced = text;
        return;
      }
      // toGuest: install a fresh guest buffer holding the host text.
      const enc = latin1Encode(text);
      const gp = alloc.call(ex, enc.length) >>> 0;
      if (!gp) return; // guest OOM — leave the in-guest clipboard untouched
      new Uint8Array(mem.buffer).set(enc, g2w(gp));
      set_clipboard.call(ex, gp, enc.length);
      clipLastSynced = text;
    } catch {
      // Detached buffer (memory grew) / bad read — skip; next tick re-reads.
    }
  }

  // ── Guest cursor ──────────────────────────────────────────────────────────

  // localStorage["yore.berrrywine.cursorDebug"]="1" (rides BootMessage): narrate the
  // whole cursor pipeline. `q` in the lines below is the guest post-queue
  // depth out of its hard 64-slot cap — at 64, posts (incl. WM_SETCURSOR)
  // are silently DROPPED.
  let cursorDebug = false;
  // localStorage["yore.berrrywine.keyDebug"]="1" (rides BootMessage): one
  // [wine-keys] line per key the renderer routes, before and after.
  let keyDebug = false;
  function keyState(r: Renderer): string {
    const instances: Array<{ exports: WineExports }> = [];
    for (const w of Object.values(r.windows)) {
      if (w.wasm && !instances.includes(w.wasm)) instances.push(w.wasm);
    }
    if (r.wasm && !instances.includes(r.wasm)) instances.push(r.wasm);
    const hex = (n: number): string => (n >>> 0).toString(16);
    const focus = instances
      .map((inst, i) => `#${String(i)}:${hex(inst.exports.get_focus_hwnd?.() ?? 0)}`)
      .join(",");
    const owner = r.wasm ? instances.indexOf(r.wasm) : -1;
    const fg = r._foregroundWindow;
    const fgInst = fg?.wasm ? instances.indexOf(fg.wasm) : -1;
    let edit = "?";
    try {
      edit = hex(r._findWatEditTarget?.() ?? 0);
    } catch (e) {
      edit = `threw ${String(e)}`;
    }
    return (
      `owner=#${String(owner)} focus=[${focus}] fg=${fg ? hex(fg.hwnd) : "0"}(#${String(fgInst)})` +
      ` modal=${hex(r._modalDialogHwnd())} edit=${edit} queue=${String(r.inputQueue.length)}`
    );
  }
  const cdbg = (...args: unknown[]): void => {
    if (cursorDebug) console.log("[wine-cursor:worker]", ...args);
  };
  const qDepth = (): number => exports()?.get_post_queue_count?.() ?? -1;

  function postCursor(name: string): void {
    if (name === lastCursor) {
      cdbg(`postCursor ${name} (dedup — shell already has it)`);
      return;
    }
    cdbg(`postCursor ${lastCursor} → ${name} (→ shell)`);
    lastCursor = name;
    post({ type: "cursor", name });
  }

  const applyEffectiveCursor = (): void => {
    postCursor(overrideCursor ?? baseCursor);
  };

  // A guest SetCursor (app custom cursor, hourglass — or a WM_SETCURSOR echo
  // from defwndproc). Host-side hover already owns the frame/class cursors,
  // so echoes of those are dropped; anything else overrides the hover cursor
  // until the pointer reaches a region with a different one.
  function onGuestSetCursor(hcur: number): void {
    const name = cursorTokenForHandle(hcur);
    cdbg(`guest set_cursor(0x${(hcur >>> 0).toString(16)}) → ${name} q=${String(qDepth())}`);
    if (lastHit !== HTCLIENT) {
      cdbg("  ignored (pointer on frame — host owns frame cursors)");
      return;
    }
    if (isResizeToken(name)) {
      cdbg("  ignored (stale frame WM_SETCURSOR echo in client area)");
      return;
    }
    overrideCursor = name;
    applyEffectiveCursor();
  }

  // Host-side hover cursor (see wine-common.ts): hit-test the move like the
  // vendored hover loop does, resolve the control under the pointer, and
  // apply the Win98 class cursor directly — no guest round-trip, so it can't
  // lag or race the guest's message queue. A hover-cursor CHANGE drops any
  // guest override (real Win32: the class cursor of the new region applies
  // until the app's SetCursor runs again). Skipped while a caption/resize
  // drag or mouse capture is live (the drag owns the cursor).
  function trackHoverHit(r: Renderer, gx: number, gy: number): void {
    const we = exports();
    if (!we?.hittest_sync) return;
    if (r._draggingWin || r._resizingWin || (we.get_capture_hwnd?.() ?? 0)) return;
    // Same window pick as the vendored handleMouseMove's hover loop.
    let hit = HTCLIENT;
    let hitHwnd = 0;
    for (const win of Object.values(r.windows)) {
      if (!win.visible) continue;
      if (gx >= win.x && gx < win.x + win.w && gy >= win.y && gy < win.y + win.h) {
        hit = we.hittest_sync(win.hwnd, gx, gy) | 0;
        hitHwnd = win.hwnd;
        break;
      }
    }
    let ctrlClass = 0;
    if (hit === HTCLIENT && hitHwnd) {
      const child = (we.wnd_child_from_point_deep?.(hitHwnd, gx, gy) ?? 0) >>> 0;
      if (child) ctrlClass = (we.ctrl_get_class?.(child) ?? 0) | 0;
    }
    if (hit !== lastHit) {
      cdbg(
        `hit ${String(lastHit)} → ${String(hit)} hwnd=0x${hitHwnd.toString(16)} ctrlClass=${String(ctrlClass)} at (${String(gx)},${String(gy)}) q=${String(qDepth())}`,
      );
    }
    lastHit = hit;
    const base = hoverCursorToken(hit, ctrlClass);
    if (base !== baseCursor) {
      cdbg(
        `hover cursor ${baseCursor} → ${base}${overrideCursor ? " (drops guest override)" : ""}`,
      );
      baseCursor = base;
      overrideCursor = null;
      applyEffectiveCursor();
    }
  }

  function topLevelOf(hwnd: number): number {
    const ex = exports();
    if (ex?.wnd_top_level) {
      const top = ex.wnd_top_level(hwnd) >>> 0;
      if (top && renderer?.windows[top]) return top;
    }
    return hwnd;
  }

  /** The top-level window holding the guest's keyboard focus, else `front`. */
  function keyboardTopLevelHwnd(front: number): number {
    const focus = (exports()?.get_focus_hwnd?.() ?? 0) >>> 0;
    if (!focus) return front;
    const top = topLevelOf(focus);
    const win = renderer ? propertyAt(renderer.windows, String(top)) : undefined;
    return win && win.visible && !win._minimized ? top : front;
  }

  /** Frontmost visible top-level hwnd by guest zOrder (0 if none). */
  function frontTopLevelHwnd(): number {
    const r = renderer;
    if (!r) return 0;
    let best = 0;
    let bestZ = -1;
    for (const k of Object.keys(r.windows)) {
      const w = propertyAt(r.windows, k);
      if (!w || w.isChild || !w.visible || w._minimized) continue;
      const z = w.zOrder || 0;
      if (z > bestZ) {
        bestZ = z;
        best = w.hwnd >>> 0;
      }
    }
    return best;
  }

  /** Repaint every top-level caption so active/inactive colors catch up. */
  function invalidateCaptions(): void {
    const r = renderer;
    if (!r) return;
    for (const k of Object.keys(r.windows)) {
      const w = propertyAt(r.windows, k);
      if (!w || w.isChild || !w.visible) continue;
      r.invalidate(w.hwnd);
    }
  }

  function setHostAppActive(focused: boolean): void {
    if (hostAppActive === focused) return;
    hostAppActive = focused;
    invalidateCaptions();
  }

  function stopIntervals(): void {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (exitWatch) {
      clearInterval(exitWatch);
      exitWatch = null;
    }
    if (clipWatch) {
      clearInterval(clipWatch);
      clipWatch = null;
    }
    if (perfReport) {
      clearInterval(perfReport);
      perfReport = null;
    }
  }

  // ── Live filesystem (#660) ──────────────────────────────────────────────────

  /** Wire the guest's two live drives to YoreFS. `exeSab` (when the exe folder
   *  is writable) backs C:\ write-through; `hostSab` backs the Z:\ → home live
   *  drive. Each client blocks the worker on Atomics.wait and posts its `drive`
   *  tag so the shell services the matching servicer's SAB. */
  function setupLiveDrives(
    vfs: LiveGuestFs,
    sabs: { exeSab?: SharedArrayBuffer; hostSab?: SharedArrayBuffer },
  ): void {
    const exe = sabs.exeSab
      ? new SyncVfsClient(sabs.exeSab, { onGo: () => post({ type: "go", drive: "c" }) })
      : undefined;
    const host = sabs.hostSab
      ? new SyncVfsClient(sabs.hostSab, { onGo: () => post({ type: "go", drive: "z" }) })
      : undefined;
    liveFs = wrapLiveFs(vfs, { exe, host });
  }

  // ── Exit narration (port of wine-window.ts exitReason) ───────────────────

  function buildExitReason(): string | null {
    if (missingDlls.length) {
      return `Missing required file${missingDlls.length > 1 ? "s" : ""}: ${missingDlls.join(", ")} — this program can't run without ${missingDlls.length > 1 ? "them" : "it"}.`;
    }
    if (lastError) return cleanErrorLine(lastError);
    const unimpl = wine?.hostCtx?.lastUnimplemented;
    if (unimpl) return `The program used a Windows feature that isn't supported yet: ${unimpl}.`;
    // A window was seen → clean exit; none → it died before showing anything.
    return primaryAssigned ? null : "The program exited before opening a window.";
  }

  // ── The managed compositor (replaces Win98Renderer._repaintOnce) ─────────
  // Worker-side port of wine-window.ts composeManaged: instead of mounting
  // yore-windows it narrates view-open/geom/title/position/close and paints
  // into the transferred canvases.

  function hasNotifyIcon(r: Renderer): boolean {
    for (const perProcess of r._notifyIcons.values()) if (perProcess.size > 0) return true;
    return false;
  }

  // The orphaned primary has a guest window again: cancel its pending hide;
  // the shell shows a hidden one on the view-rebind just posted.
  function adoptOrphan(view: View): void {
    if (view.orphanTimer) clearTimeout(view.orphanTimer);
    view.orphanTimer = null;
    view.hidden = false;
  }

  function compose(r: Renderer): void {
    const wins = Object.values(r.windows)
      .filter((w) => w.visible && !w.isChild && w.w > 0 && w.h > 0)
      .sort((a, b) => r._compareTopLevelZ(a, b));

    const live = new Set<number>(wins.map((w) => w.hwnd));
    for (const win of wins) {
      r._syncWindowStyle(win);
      let view = views.get(win.hwnd);
      if (!view) {
        // If the primary's guest window just died (PuTTY config → terminal),
        // rebind it onto this hwnd instead of spawning a secondary Yore window
        // that we'd immediately close. Avoids a mount race where the
        // secondary's async toolkit window survives the close/rebind.
        const zombiePrimary = [...views.values()].find(
          (v) =>
            v.primary && !live.has(v.hwnd) && !propertyAt(r.windows, String(v.hwnd))?._minimized,
        );
        if (zombiePrimary) {
          const from = zombiePrimary.hwnd;
          views.delete(from);
          zombiePrimary.hwnd = win.hwnd;
          zombiePrimary.sized = false;
          zombiePrimary.lastTitle = null;
          zombiePrimary.lastIcon = null;
          zombiePrimary.lastX = null;
          zombiePrimary.lastY = null;
          zombiePrimary.crop = contentCrop(win, mode);
          views.set(win.hwnd, zombiePrimary);
          post({ type: "view-rebind", from, to: win.hwnd });
          adoptOrphan(zombiePrimary);
          view = zombiePrimary;
        } else {
          // First-ever window adopts the shell's boot panel (primary); later
          // ones get sibling Yore windows. Painting starts once the shell
          // transfers the canvas back (the `canvas` reply).
          const crop = contentCrop(win, mode);
          view = {
            hwnd: win.hwnd,
            primary: !primaryAssigned,
            canvas: null,
            ctx: null,
            crop,
            sized: false,
            lastTitle: null,
            lastIcon: null,
            lastX: null,
            lastY: null,
            minimized: false,
          };
          primaryAssigned = true;
          views.set(win.hwnd, view);
          const ownerHwnd = r._windowOwnerHwnd?.(win) ?? 0;
          post({
            type: "view-open",
            hwnd: win.hwnd,
            primary: view.primary,
            owner: ownerHwnd ? topLevelOf(ownerHwnd) : 0,
            w: crop.w,
            h: crop.h,
            x: win.x,
            y: win.y,
            title: win.title || exeName,
          });
        }
      }
      // This window is visible again: if it was minimized, tell the shell to
      // restore its Yore window (guest-initiated restore, or the follow-up to a
      // taskbar restore-request). Narrated once per minimize/restore edge.
      if (view.minimized) {
        view.minimized = false;
        post({ type: "view-restore", hwnd: win.hwnd });
      }
      if (!view.canvas || !view.ctx) continue; // canvas transfer still in flight

      // Geometry: crop (content-only managed, whole-window native) → resize
      // the transferred bitmap here, tell the shell to refit CSS/Yore window.
      const crop = contentCrop(win, mode);
      if (crop.w !== view.crop.w || crop.h !== view.crop.h || !view.sized) {
        view.crop = crop;
        if (view.canvas.width !== crop.w) view.canvas.width = crop.w;
        if (view.canvas.height !== crop.h) view.canvas.height = crop.h;
        view.sized = true;
        post({ type: "view-geom", hwnd: win.hwnd, w: crop.w, h: crop.h });
      } else {
        view.crop = crop;
      }

      // Native: guest coords ARE Yore-desktop coords — land the Yore window on
      // the guest position (live pending position while THIS window is
      // mid-caption-drag, so compose agrees with the drag sync instead of
      // snapping the window back each frame). Only narrated on change.
      if (mode === "native") {
        const drag = r._draggingWin;
        const dragging = drag && drag.win.hwnd === win.hwnd;
        const x = dragging ? drag.pendingX : win.x;
        const y = dragging ? drag.pendingY : win.y;
        if (x !== view.lastX || y !== view.lastY) {
          view.lastX = x;
          view.lastY = y;
          post({ type: "view-position", hwnd: win.hwnd, x, y });
        }
      }

      // Title follows the guest caption (the shell no-ops it in native mode,
      // where the guest's own titlebar shows).
      const t = win.title || exeName;
      if (t !== view.lastTitle) {
        view.lastTitle = t;
        post({ type: "view-title", hwnd: win.hwnd, title: t });
      }
      // The taskbar button shows the window's own icon, as Win98's does. The
      // HICON changes when the program sets a new one, so compare handles.
      const icon = exports()?.window_shell_icon?.(win.hwnd) ?? 0;
      if (icon !== view.lastIcon) {
        view.lastIcon = icon;
        const rgba = icon ? rasterizeIcon(icon) : null;
        post(
          { type: "view-icon", hwnd: win.hwnd, width: SHELL_ICON_PX, height: SHELL_ICON_PX, rgba },
          rgba ? [rgba] : undefined,
        );
      }

      paintView(r, win, view, crop, view.ctx, view.canvas);
    }

    // Views whose guest window dropped out of the visible set. A MINIMIZED
    // window (still in r.windows, hidden by SC_MINIMIZE) is not gone: keep the
    // view and minimize the Yore window instead of closing/freezing it. A truly
    // gone (destroyed or SW_HIDE) window closes its Yore window — except the
    // primary frame, which the app session owns until the program exits.
    // When the primary guest window dies while a sibling still lives (PuTTY's
    // config dialog → terminal), rebind the primary view onto that sibling so
    // the boot panel shows the new window instead of a stale config corpse.
    for (const view of Array.from(views.values())) {
      if (live.has(view.hwnd)) continue;
      const gwin = propertyAt(r.windows, String(view.hwnd));
      if (gwin?._minimized) {
        if (!view.minimized) {
          view.minimized = true;
          post({ type: "view-minimize", hwnd: view.hwnd });
        }
        continue;
      }
      if (view.primary && !exited) {
        const successor = itemAt(wins, wins.length - 1);
        if (successor) {
          const other = views.get(successor.hwnd);
          if (other && other !== view) {
            views.delete(other.hwnd);
            post({ type: "view-close", hwnd: other.hwnd });
          }
          const from = view.hwnd;
          views.delete(from);
          view.hwnd = successor.hwnd;
          view.sized = false;
          view.lastTitle = null;
          view.lastIcon = null;
          view.lastX = null;
          view.lastY = null;
          views.set(view.hwnd, view);
          post({ type: "view-rebind", from, to: view.hwnd });
          adoptOrphan(view);
          continue;
        }
        // No other window is visible, yet the program runs on from the
        // notification area (AOL Instant Messenger closes its buddy list and
        // keeps its tray icon). Hide the primary instead of leaving the dead window's last
        // frame up; the next window it shows is rebound onto it (above, and
        // the zombie-primary rebind in the loop over `wins`), showing it again.
        if (!view.hidden && !view.orphanTimer) {
          const orphan = view;
          orphan.orphanTimer = setTimeout(() => {
            orphan.orphanTimer = null;
            if (exited || orphan.hidden || views.get(orphan.hwnd) !== orphan) return;
            const gwin = propertyAt(r.windows, String(orphan.hwnd));
            if (gwin?.visible || gwin?._minimized) return;
            // Only a program the user can still reach: one with an icon in
            // the notification area. Anything else keeps its last frame, so
            // the user can still close it.
            if (!hasNotifyIcon(r)) return;
            orphan.hidden = true;
            post({ type: "view-hide", hwnd: orphan.hwnd });
          }, ORPHAN_HIDE_MS);
        }
        continue;
      }
      views.delete(view.hwnd);
      post({ type: "view-close", hwnd: view.hwnd });
    }

    // Caption active bit follows the guest frontmost top-level. When a dialog
    // opens (Help → About) or closes, the survivor must NC-repaint or it keeps
    // the grey inactive caption from while the dialog was up.
    const front = frontTopLevelHwnd();
    if (front !== lastFrontHwnd) {
      const prev = lastFrontHwnd;
      lastFrontHwnd = front;
      if (prev && propertyAt(r.windows, String(prev))) r.invalidate(prev);
      if (front && propertyAt(r.windows, String(front))) r.invalidate(front);
    }

    // The window the keyboard belongs to: the top-level holding the guest's
    // keyboard focus (a dialog's edit control), else the frontmost. Z-order
    // alone is not it: Winamp's Open dialog sits below Winamp's own windows.
    const keyboard = keyboardTopLevelHwnd(front);
    if (keyboard !== lastKeyboardHwnd) {
      lastKeyboardHwnd = keyboard;
      post({ type: "view-keyboard", hwnd: keyboard });
    }

    composeDropdown(r);
    paintOverlays(r);
  }

  // One guest top-level into its view. The renderer composites through
  // `r.surface` (a CanvasSurface over `r.ctx`) in guest-screen coordinates, so
  // point both at this view, translated so the crop's top-left lands on the
  // canvas origin, and run the steps the vendored _repaintOnce runs for one
  // window: its chrome (drawWindow refreshes the WAT-owned menu bar into the
  // back-canvas), the canonical back-canvas, any DirectX frame layer, and the
  // child controls that own a surface (Button — incl. radios and group-box
  // frames — TreeView and ListView), which never paint into the parent's
  // back-canvas. compose() replaces _repaintOnce wholesale, so leaving out any
  // of these silently drops that whole class from the screen (PR #802: a PuTTY
  // config dialog with labels and edits but no tree, radios or buttons).
  function paintView(
    r: Renderer,
    win: GuestWin,
    view: View,
    crop: View["crop"],
    ctx: OffscreenCanvasRenderingContext2D,
    canvas: OffscreenCanvas,
  ): void {
    if (!view.surface || view.surface.canvas !== view.canvas) {
      view.surface = new surfaceLib.CanvasSurface(canvas);
    }
    const surface = view.surface;
    const ox = win.x + crop.x;
    const oy = win.y + crop.y;
    // Canvas state survives until the next bitmap resize, so the caret blink
    // (which XORs straight into r.ctx) keeps landing in the right place.
    ctx.setTransform(1, 0, 0, 1, -ox, -oy);
    ctx.imageSmoothingEnabled = false;
    r.surface = surface;
    r.ctx = ctx;
    r.wasm = win.wasm || wine?.instance || null;
    r.wasmMemory = win.wasmMemory || wine?.memory;
    surface.clear(ox, oy, crop.w, crop.h);
    const shaped = win.region?.rects;
    surface.pushClip(
      shaped
        ? shaped.map((b) => ({ x: win.x + b.x, y: win.y + b.y, w: b.w, h: b.h }))
        : { x: ox, y: oy, w: crop.w, h: crop.h },
    );
    try {
      r.drawWindow(win);
      const back = win._backCanvas;
      if (back) {
        r._flushCanonicalCanvas(back);
        r._blitSurface(back, win.x, win.y, back.width, back.height);
        const layer = r._overlayFrameLayer(win);
        if (layer)
          r._blitSurface(layer.canvas, win.x, win.y, layer.canvas.width, layer.canvas.height);
      }
      r._compositeChildSurfaces(win);
    } finally {
      surface.popClip();
    }
  }

  // What the vendored _repaintOnce draws over every window: the caret (a XOR
  // in place, so it goes into the view of the window that owns it, and r.ctx
  // is LEFT on that view for the blink timer) and the resize rubber band (the
  // window being sized, in native mode where the guest draws its own frame).
  function paintOverlays(r: Renderer): void {
    const viewFor = (hwnd: number): View | undefined => {
      const v = hwnd ? views.get(topLevelOf(hwnd)) : undefined;
      return v?.ctx && v.surface ? v : undefined;
    };
    const target = (v: View | undefined): void => {
      r.surface = v?.surface ?? screenSurface;
      r.ctx = v?.ctx ?? screenCtx;
    };
    if (r._resizeOutline && r._resizingWin) {
      target(viewFor(r._resizingWin.win.hwnd));
      r._paintResizeOutline();
    }
    const ex = exports();
    let caretHwnd = 0;
    try {
      if (ex?.get_caret_visible?.()) caretHwnd = (ex.get_caret_hwnd?.() ?? 0) >>> 0;
    } catch {
      caretHwnd = 0;
    }
    target(viewFor(caretHwnd));
    r._paintCaretOverlay();
  }

  function hideDropdown(): void {
    if (!dropdown.visible) return;
    dropdown.visible = false;
    post({ type: "dropdown", visible: false });
  }

  // Open dropdown menus are TOP-LEVEL surfaces, not window content (a menu
  // taller than its window must show in full): paint into the transferred
  // dropdownCanvas and tell the shell where to float it — dx/dy relative to
  // the OWNER view's canvas origin so the shell can map through that canvas's
  // client rect. Repaints of an unchanged box need no message.
  //
  // The renderer's own _menuPaintDropdown paints the open menu (and its open
  // submenu) onto `r.ctx` at guest-screen coordinates, so point `r.ctx` at the
  // float translated by the menu's bounding box.
  function composeDropdown(r: Renderer): void {
    const geom = r._openMenuGeometry();
    if (!geom || !geom.rects.length || !dropdownCanvas || !dropdownCtx) {
      hideDropdown();
      return;
    }
    const ownerHwnd = topLevelOf(geom.win.hwnd);
    const view = views.get(ownerHwnd);
    const owner = view ? propertyAt(r.windows, String(ownerHwnd)) : undefined;
    if (!view?.canvas || !owner) {
      hideDropdown();
      return;
    }

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const rect of geom.rects) {
      x0 = Math.min(x0, rect.x);
      y0 = Math.min(y0, rect.y);
      x1 = Math.max(x1, rect.x + rect.w);
      y1 = Math.max(y1, rect.y + rect.h);
    }
    const dw = Math.max(1, x1 - x0);
    const dh = Math.max(1, y1 - y0);
    if (dropdownCanvas.width !== dw) dropdownCanvas.width = dw;
    if (dropdownCanvas.height !== dh) dropdownCanvas.height = dh;
    dropdownCtx.setTransform(1, 0, 0, 1, 0, 0);
    dropdownCtx.clearRect(0, 0, dw, dh);
    dropdownCtx.setTransform(1, 0, 0, 1, -x0, -y0);
    dropdownCtx.imageSmoothingEnabled = false;
    const prevCtx = r.ctx;
    r.ctx = dropdownCtx;
    try {
      r._menuPaintDropdown();
    } finally {
      r.ctx = prevCtx;
    }

    dropdown.anchorX = x0;
    dropdown.anchorY = y0;
    const dx = x0 - (owner.x + view.crop.x);
    const dy = y0 - (owner.y + view.crop.y);
    if (
      !dropdown.visible ||
      dropdown.ownerHwnd !== ownerHwnd ||
      dropdown.dx !== dx ||
      dropdown.dy !== dy ||
      dropdown.w !== dw ||
      dropdown.h !== dh
    ) {
      dropdown.visible = true;
      dropdown.ownerHwnd = ownerHwnd;
      dropdown.dx = dx;
      dropdown.dy = dy;
      dropdown.w = dw;
      dropdown.h = dh;
      post({ type: "dropdown", visible: true, ownerHwnd, dx, dy, w: dw, h: dh });
    }
  }

  // ── Input: forwarded DOM events → guest virtual-desktop coordinates ──────
  // Port of wireViewInput's guest mapping: the shell sends canvas-local
  // device px (or absolute guest coords in native mode); we add the owning
  // window's origin + crop, apply Win32 modal blocking + activation-raise,
  // and feed the renderer's handlers.

  // Bring the guest's Shift/Ctrl/Alt down state in line with the flags the
  // browser reported on this key event, for a modifier whose own key-down was
  // never seen. A key message's own modifier (the Shift key itself) is left to
  // its handler.
  function syncModifiers(r: Renderer, msg: InputMessage): void {
    const mods = msg.mods;
    if (!mods) return;
    const pairs: Array<[number, boolean]> = [
      [0x10, mods.shift],
      [0x11, mods.ctrl],
      [0x12, mods.alt],
    ];
    for (const [vk, down] of pairs) {
      if (vk === msg.vk) continue;
      if (((r.peekKeyDownState(vk) & 0x8000) !== 0) !== down) r.pokeKeyDownState(vk, down);
    }
  }

  function applyInput(msg: InputMessage): void {
    const r = renderer;
    if (!r) return;
    const isPointer =
      msg.kind === "down" || msg.kind === "up" || msg.kind === "move" || msg.kind === "wheel";
    const isDropdown = !msg.abs && msg.hwnd === 0 && isPointer;

    let gx = msg.x ?? 0;
    let gy = msg.y ?? 0;
    if (isDropdown) {
      // Only forward while a menu is genuinely open — guards the case where
      // the same gesture already closed it through a view canvas.
      if (!((exports()?.menu_open_hwnd?.() ?? 0) | 0)) return;
      gx = dropdown.anchorX + (msg.x ?? 0);
      gy = dropdown.anchorY + (msg.y ?? 0);
    } else if (isPointer && !msg.abs) {
      const view = views.get(msg.hwnd);
      if (!view) return;
      const owner = propertyAt(r.windows, String(msg.hwnd));
      gx = (owner?.x ?? 0) + view.crop.x + (msg.x ?? 0);
      gy = (owner?.y ?? 0) + view.crop.y + (msg.y ?? 0);
    }

    switch (msg.kind) {
      case "down": {
        // Win32 owner-disable: while a modal dialog is up, clicks aimed at the
        // process's other windows are swallowed (skip for dropdown/abs — the
        // dropdown belongs to the active window, and native mapping is
        // window-independent).
        if (!isDropdown && !msg.abs) {
          const m = r._modalDialogHwnd() | 0;
          if (m && topLevelOf(m) !== msg.hwnd && m !== msg.hwnd) return;
        }
        // Host activation → guest activation: raise the clicked window in
        // guest z-order so coordinate hit-testing resolves to it. Caption
        // colors follow z-order via is_window_active — invalidate so the
        // previous front window's titlebar goes grey.
        const owner = propertyAt(r.windows, String(msg.hwnd));
        const prevFront = frontTopLevelHwnd();
        if (owner) owner.zOrder = ++r._nextZ;
        const nextFront = frontTopLevelHwnd();
        if (prevFront && prevFront !== nextFront) {
          if (propertyAt(r.windows, String(prevFront))) r.invalidate(prevFront);
          if (nextFront && propertyAt(r.windows, String(nextFront))) r.invalidate(nextFront);
        }
        r.handleMouseDown(gx, gy, msg.button ?? 0, { doubleClick: msg.dbl });
        break;
      }
      case "up":
        r.handleMouseUp(gx, gy, msg.button ?? 0);
        break;
      case "move": {
        if (!isDropdown) trackHoverHit(r, gx, gy);
        // Menu tracking is its own renderer entry point. Upstream's page shell
        // calls it on every move before handleMouseMove, which relies on it:
        // with a menu open, handleMouseMove only records the point. Without
        // this, no menu row -- menu bar dropdown or TrackPopupMenu -- ever
        // highlighted under the pointer.
        r.handleMenuHover(gx, gy);
        r.handleMouseMove(gx, gy);
        // Native live window-move (port of syncLiveDrag): the guest only
        // commits win.x/y on mouseup, so mirror the pending drag position to
        // the shell every move for live feedback.
        if (mode === "native") {
          const drag = r._draggingWin;
          if (drag) {
            const dview = views.get(drag.win.hwnd);
            if (dview) {
              dview.lastX = drag.pendingX;
              dview.lastY = drag.pendingY;
            }
            post({
              type: "view-position",
              hwnd: drag.win.hwnd,
              x: drag.pendingX,
              y: drag.pendingY,
            });
          }
        }
        break;
      }
      case "wheel":
        r.handleWheel(gx, gy, msg.deltaY ?? 0);
        break;
      case "keydown":
        syncModifiers(r, msg);
        r.handleKeyDown(msg.vk ?? 0);
        break;
      case "keyup":
        syncModifiers(r, msg);
        r.handleKeyUp(msg.vk ?? 0);
        break;
      case "keypress":
        if (keyDebug) console.log(`[wine-keys] char ${String(msg.ch)} before ${keyState(r)}`);
        r.handleKeyPress(msg.ch ?? 0);
        if (keyDebug) console.log(`[wine-keys] char ${String(msg.ch)} after ${keyState(r)}`);
        break;
    }
  }

  // ── Notification area (Shell_NotifyIcon) ────────────────────────────────
  // The renderer keeps each process's notify icons (with the shell's own
  // pixel copy, taken at NIM_ADD/NIM_MODIFY) and calls
  // updateNotificationArea() after every change; its own implementation
  // builds DOM buttons, and a worker has no document. Replace it with a
  // snapshot for the shell, which shows the icons in Yore's tray and sends
  // clicks back as tray-mouse.
  let trayScheduled = false;

  function postTrayIcons(r: Renderer): void {
    trayScheduled = false;
    const icons: TrayIconState[] = [];
    for (const perProcess of r._notifyIcons.values()) {
      for (const [key, icon] of perProcess) {
        const px = icon.pixels;
        icons.push({
          key,
          tip: icon.flags & 0x04 ? icon.tip : "",
          width: px?.width ?? 0,
          height: px?.height ?? 0,
          rgba: px ? px.data.slice().buffer : null,
        });
      }
    }
    post({ type: "tray-icons", icons });
  }

  function installTrayBridge(r: Renderer): void {
    r.updateNotificationArea = () => {
      if (trayScheduled) return;
      trayScheduled = true;
      setTimeout(() => {
        postTrayIcons(r);
      }, 0);
    };
  }

  function onTrayMouse(key: string, mouseMessage: number, x: number, y: number): void {
    const r = renderer;
    if (!r) return;
    for (const perProcess of r._notifyIcons.values()) {
      const icon = perProcess.get(key);
      if (!icon) continue;
      // The callback's reader asks GetCursorPos where the click was (that is
      // where a tray menu opens), so the guest cursor goes there first.
      r._mouseX = x;
      r._mouseY = y;
      r._notifyIconMessage(icon, mouseMessage);
      return;
    }
  }

  // ── Boot (port of wine-window.ts boot()) ─────────────────────────────────

  async function bootGuest(msg: BootMessage): Promise<void> {
    if (booted) return;
    booted = true;
    exeName = msg.name;
    mode = msg.mode;
    if (msg.hostname) hostname = msg.hostname;
    try {
      if (typeof OffscreenCanvas === "undefined")
        (globalThis as unknown as { OffscreenCanvas: typeof SoftwareCanvas }).OffscreenCanvas =
          SoftwareCanvas;
      // The shim MUST precede importScripts: the vendored classic scripts
      // link through window.* reads (and storage.js snapshots localStorage)
      // at load time.
      installWorkerShim({
        storageSeed: msg.storageSeed,
        onStorageSet: (key, value) => post({ type: "storage-set", key, value }),
        onOpenUrl: (url) => post({ type: "open-url", url }),
        audioContextClass: audio.AudioContextClass,
      });

      post({ type: "status", text: "Loading runtime…" });
      // The runtime names its own assets relative to its root (build/*.wasm,
      // src/api_table.json, fonts/*.fon, lib/*.json) the way its page does;
      // in this worker a relative URL would resolve against apps/berrrywine/worker/.
      // Resolve those against the vendored tree instead. The cache key rides
      // WINE_SOURCE_VERSION (host.js appends ?v= to every asset it fetches).
      const g = globalThis as unknown as { WINE_SOURCE_VERSION?: string; fetch: typeof fetch };
      g.WINE_SOURCE_VERSION = "yore";
      const baseFetch = g.fetch.bind(globalThis);
      g.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        baseFetch(typeof input === "string" ? new URL(input, msg.vendorBase).href : input, init);
      // Same for the Workers it spawns (the GPU stream's shared render Worker,
      // lib/d3d-render-worker.js): a relative script URL is the runtime's.
      const BaseWorker = globalThis.Worker;
      (globalThis as unknown as { Worker: typeof Worker }).Worker = class extends BaseWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(typeof url === "string" ? new URL(url, msg.vendorBase).href : url, options);
        }
      };
      await loadClassicWorkerScripts(WORKER_RUNTIME_SCRIPTS.map((f) => msg.vendorBase + f));

      const W = WineAssembly;
      if (msg.wasmModule) {
        // Session-cached on main from a previous boot's `compiled` message.
        W._wasmModulePromise = Promise.resolve(msg.wasmModule);
      } else {
        // Cold cache: compile the prebuilt engine here (we ARE off the main
        // thread already) and post the module back so the shell caches it for
        // the session.
        post({ type: "status", text: "Compiling x86 interpreter…" });
        post({ type: "compiled", module: await W.getWasmModule() });
      }

      dropdownCanvas = workerCanvas(msg.dropdownCanvas);
      if (msg.dropdownDisplayPaced) {
        const publishDropdown = workerFramePublisher(msg, "dropdownCanvas", dropdownCanvas);
        watchCanvasCommits(dropdownCanvas, () => {
          publishDropdown?.();
          post({ type: "dropdown-frame" });
        });
      }
      dropdownCtx = dropdownCanvas.getContext("2d");

      // The renderer's canvas is the guest's virtual screen (nothing
      // composites to it — compose() replaces _repaintOnce wholesale). Its
      // SIZE is the guest screen: fixed 640×480 managed, the Yore desktop in
      // native (screen-resize keeps it current).
      const screen = new OffscreenCanvas(msg.screen.w, msg.screen.h);
      const r = new Win98Renderer(screen);
      r.transparentDesktop = true;
      // The vendored _repaintOnce also records which top-level windows the
      // composite showed (selection.displayWindows); repaint() stores that on
      // its current-display record, and stop() walks it. compose() paints the
      // per-window views, never this screen canvas, so the screen showed none.
      r._repaintOnce = (selection?: { displayWindows?: unknown[] }) => {
        compose(r);
        if (selection) selection.displayWindows = [];
      };
      renderer = r;
      installTrayBridge(r);
      screenSurface = r.surface;
      screenCtx = r.ctx;

      // Bridge the guest Open/Save dialog's Upload/Download buttons to the
      // main thread (host.js's own overrides use document.createElement —
      // dead behind the shim). has_dom → 1 keeps the buttons rendered; the
      // replacements round-trip through the shell's Yore file picker / VFS.
      // Runtime override of vendored behavior — same spirit as the
      // _repaintOnce/logToUI replacements; the vendored file is untouched.
      // oxlint-disable-next-line typescript/unbound-method -- Capture before replacing; invoked with origGetImports.call(this, opts) below.
      const origGetImports = W.prototype.getImports;
      W.prototype.getImports = function (this: unknown, opts?: unknown): HostImports {
        const im = origGetImports.call(this, opts);
        im.host.has_dom = () => 1;
        // Upload: ask the shell to pick a Yore file; picked-file writes it into
        // the guest C:\ at the dialog's current folder and refreshes the
        // listbox (the worker half of host.js's pick_file_upload).
        im.host.pick_file_upload = (dlgHwnd: number, destDirWa: number) => {
          const w = wine;
          if (!w) return;
          const destDir = w.readString(destDirWa) || "C:\\";
          const reqId = nextPickReq++;
          pickPending.set(reqId, { dlgHwnd, destDir });
          post({ type: "pick-file", reqId });
        };
        // Cursor: the vendored set_cursor writes canvas.style — dead on an
        // OffscreenCanvas. Translate the guest cursor handle (WM_SETCURSOR's
        // IDC_SIZE* over resize borders, apps' own SetCursor) to a Yore cursor
        // theme token and let the shell style the view canvases (deduped —
        // the guest re-posts WM_SETCURSOR on every mouse move).
        im.host.set_cursor = (hcur: number) => {
          onGuestSetCursor(hcur);
        };
        // Foreground window: while another Yore app is frontmost, no Wine
        // window is the foreground one — its caption goes inactive and
        // GetForegroundWindow answers NULL, as on a desktop where another
        // program has the focus.
        const origForeground = im.host.foreground_window as () => number;
        im.host.foreground_window = (): number => (hostAppActive ? origForeground() : 0);
        // Download: read the guest file and hand the bytes to the shell,
        // which asks for a Yore folder and writes it there.
        im.host.file_download = (pathWa: number) => {
          const w = wine;
          const vfs = w?.hostCtx?.vfs;
          if (!w || !vfs) return;
          const p = w.readString(pathWa);
          if (!p) return;
          const entry = vfs.files.get(p.toLowerCase());
          if (!entry) return;
          const name = p.replace(/^.*\\/, "") || "file";
          // slice(): a plain copy — entry.data may view shared wasm memory,
          // which can't transfer, and the guest keeps using its own bytes.
          const bytes = entry.data.slice();
          post({ type: "file-download", name, bytes }, [bytes.buffer]);
        };
        // Unimplemented Win32 entry point (issue #797). The vendored handler
        // dumps registers/stack to the console and records the name; the WAT
        // then traps, killing the guest. Narrate the name to the shell FIRST so
        // it can say WHICH feature is missing — with devtools closed the console
        // dump reaches nobody, and a dead window looks like a hang.
        const origCrash = im.host.crash_unimplemented as (
          namePtr: number,
          esp: number,
          eip: number,
          ebp: number,
        ) => void;
        im.host.crash_unimplemented = (
          namePtr: number,
          esp: number,
          eip: number,
          ebp: number,
        ): void => {
          origCrash(namePtr, esp, eip, ebp);
          post({ type: "unimplemented", api: wine?.hostCtx?.lastUnimplemented ?? "" });
        };
        return im;
      };

      const w = new W();
      wine = w;
      const setup = msg.setup ?? {};
      if (setup.desktopColorDepth) w.desktopColorDepth = setup.desktopColorDepth;
      if (setup.ansiCodePage) w.ansiCodePage = setup.ansiCodePage;
      w.verbose = !!msg.verbose;
      cursorDebug = !!msg.cursorDebug;
      keyDebug = !!msg.keyDebug;
      if (msg.perfDebug && !perfReport) {
        // The engine's run loop reports each slice to window.WinePerf (the
        // shim's window is this global).
        const perf = createWinePerfCounter(() => performance.now());
        Reflect.set(globalThis, "WinePerf", perf);
        perfReport = setInterval(() => {
          console.log(perf.report());
        }, 2000);
      }
      cdbg("cursor debug ON (worker runner)");
      // Upstream narrates every run slice to a #log element (shimmed to null
      // here, but skip the work) — keep only the crash/error line, the
      // failure reason we surface if the program dies before showing a window.
      w.logToUI = (m: string) => {
        if (typeof m === "string" && (m.startsWith("ERROR:") || /unimplemented/i.test(m))) {
          lastError = m;
        }
      };
      w.apiTable = msg.apiTable;
      w.renderer = r; // set before init so it won't create its own
      post({ type: "status", text: "Booting…" });
      await w.init(undefined);

      // localStorage["yore.berrrywine.userTrace"] (settings.ts wineUserTrace): the
      // renderer's routing of each press, then USER's handling of it.
      if (msg.userTrace) {
        r.onInputTrace = (what) => {
          console.log("[wine-input]", what);
        };
        w.instance?.exports.set_user_trace?.(msg.userTrace);
      }

      post({ type: "status", text: "Loading PE…" });
      importSiblings(w, msg.siblings);
      seedExeImage(w, msg.bytes, msg.name);
      // A catalog program's installation: what its installer wrote, and the
      // files the engine mounts itself (aliases, decoded scene images).
      applyInstallerState(StorageImports, setup);
      const mounts = mountRequest(setup, msg.siblings);
      if (mounts) await w.loadFiles(mounts.items, { transfer: { retained: mounts.retained } });
      w.computerName = hostname;
      uplink = createUplink({
        request: (req) => post(req),
        wake: () => w._wakeStep?.(),
      });
      w.netUplink = uplink.netUplink;
      w.joinVlan(uplink.wire, ROOM_LOCAL_IP);
      // The exe's own folder is the guest C:\ (siblings above), so the engine
      // sees it launched from there.
      await w.loadExe("c:\\" + msg.name.toLowerCase(), {
        bytes: msg.bytes,
        args: msg.args,
        win16Modules: setup.win16Modules,
      });

      // #660: the exe's folder IS the guest C:\ (importSiblings bulk-seeds it as
      // a one-shot RO import; the fragile vendored read path — findFirstFile
      // fallbacks, MapViewOfFile — runs on identical data). Wrap the guest FS so
      // every C:\ WRITE persists straight through to YoreFS (when the folder is
      // writable, msg.sab present), and mount the Z:\ live drive onto the home folder
      // (msg.hostSab, when it may have them) so guests can browse the host in place.
      if (w.hostCtx?.vfs && (msg.sab || msg.hostSab)) {
        setupLiveDrives(w.hostCtx.vfs, {
          exeSab: msg.mirror ? msg.sab : undefined,
          hostSab: msg.hostSab,
        });
      }
      const instance = w.instance;
      if (!instance)
        throw new TypeError("Wine loaded the EXE without creating a WebAssembly instance");
      const ex = instance.exports;
      if (msg.winver && ex.set_winver) ex.set_winver(msg.winver);
      const memory = w.memory;
      for (const [name, value] of Object.entries(setup.environment ?? {})) {
        if (!memory || !processBoot.setEnvironmentVariable(ex, memory.buffer, name, value)) {
          throw new Error(`Couldn't set the environment variable ${name}`);
        }
      }

      // DLLs: union of the import table's needs and the caller's list, from
      // sibling files + the bundled VC6/MFC4.2 runtime fallback (recursing
      // through each DLL's own imports), dependency-ordered.
      const wanted = new Set((msg.dlls ?? []).map((n) => n.toLowerCase()));
      try {
        for (const n of DllLoader.detectRequiredDlls(msg.bytes)) {
          wanted.add(n.toLowerCase());
        }
      } catch {
        /* detection is best-effort */
      }
      const byBase = new Map(
        msg.siblings.map((s) => [
          s.relPath.slice(s.relPath.lastIndexOf("/") + 1).toLowerCase(),
          s.bytes,
        ]),
      );
      const detect = (b: Uint8Array): string[] => DllLoader.detectRequiredDlls(b);
      const resolved = await resolveDllSet({
        wanted,
        byBase,
        detect,
        runtimeDllBase: msg.runtimeDllBase,
        builtinOnly: (name) => dllRegistry.isBuiltinOnlyDll(name),
        seeds: new Set((msg.dlls ?? []).map((n) => n.toLowerCase())),
        ...(setup.registryDlls
          ? { loadable: (name: string) => dllRegistry.isLoadableDll(name) }
          : {}),
      });
      const dllConfigs = orderDllsByDeps(resolved, detect);
      // Non-system DLLs the program imports but we couldn't supply — kept for
      // the exit reason (the most common startup death).
      const provided = new Set(dllConfigs.map((d) => d.name));
      missingDlls = Array.from(wanted).filter((n) => NEEDS_DLL_FILE.has(n) && !provided.has(n));
      if (dllConfigs.length)
        post({ type: "status", text: `Loading ${String(dllConfigs.length)} DLL(s)…` });
      await w.loadDlls(dllConfigs);

      w.run();
      post({ type: "running" });
      post({ type: "status", text: `Starting ${msg.name}…` });

      // Freeze signal: the run loop yields per slice via setTimeout, so this
      // interval only fires while the event loop is breathing — a wedged
      // slice (infinite guest loop, stuck wasm) stops the beats, and THAT is
      // the shell's watchdog signal. Don't try to be cleverer.
      heartbeat = setInterval(() => {
        post({ type: "heartbeat" });
      }, HEARTBEAT_MS);
      // Clipboard bridge poll: 250ms is imperceptible for copy→paste and cheap.
      clipWatch = setInterval(syncClipboardOnce, 250);

      exitWatch = setInterval(() => {
        if (!wine) return;
        if (!wine.running || renderer?._exited) {
          exited = true;
          stopIntervals();
          // Persist any file the program left open the moment it exits.
          const unsaved = liveFs?.flush() ?? [];
          post({ type: "exited", unsaved, reason: buildExitReason(), sawWindow: primaryAssigned });
        }
      }, 1000);
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      post({ type: "fatal", message: lastError ? cleanErrorLine(lastError) : m });
    }
  }

  // ── Other messages ────────────────────────────────────────────────────────

  function attachCanvas(msg: CanvasMessage): void {
    const view = views.get(msg.hwnd);
    if (!view) return; // guest window died while the canvas was in flight
    view.canvas = workerCanvas(msg.canvas);
    // The guest is push-driven: compose() draws whenever Win32 repaints. Under
    // a compositing renderer nothing else reports those frames (measured on
    // Notepad: 26 frames drawn while typing, 1 shown). `view.hwnd` is read at
    // post time because a primary view can be rebound to another hwnd.
    if (msg.displayPaced) {
      const publish = workerFramePublisher(msg, "canvas", view.canvas);
      watchCanvasCommits(view.canvas, () => {
        publish?.();
        post({ type: "view-frame", hwnd: view.hwnd });
      });
    }
    view.ctx = view.canvas.getContext("2d");
    if (view.ctx) view.ctx.imageSmoothingEnabled = false;
    // Guest GDI often paints into `_backCanvas` during CreateWindow / WinHelp
    // *before* the shell's OffscreenCanvas transfer arrives. compose() skips
    // the blit while `view.canvas` is null, so without a post-attach
    // invalidate the window stays blank forever (title updates still work —
    // they ride view-open/view-title, not the bitmap).
    if (renderer) renderer.invalidate(msg.hwnd);
  }

  // picked-file reply: write the chosen Yore file into the guest C:\ at the
  // Open dialog's folder and refresh its listbox — the worker half of
  // host.js's pick_file_upload onchange.
  function onPickedFile(reqId: number, name: string | null, bytes: Uint8Array | null): void {
    const pend = pickPending.get(reqId);
    pickPending.delete(reqId);
    if (!pend || !name || !bytes) return; // cancelled
    const vfs = wine?.hostCtx?.vfs;
    if (!vfs) return;
    const fullPath = pend.destDir.replace(/\\$/, "") + "\\" + name;
    vfs.files.set(fullPath.toLowerCase(), { data: bytes, attrs: 0x20 });
    const ex = exports();
    if (ex?.opendlg_refresh_listbox && renderer?.windows[pend.dlgHwnd]) {
      ex.opendlg_refresh_listbox(pend.dlgHwnd);
      renderer.invalidate(pend.dlgHwnd);
    }
  }

  function doShutdown(): void {
    stopIntervals();
    if (wine) {
      try {
        wine.stop(); // stops the run loop and releases its timers
      } catch {
        wine.running = false;
      }
    }
    post({ type: "shutdown-done", unsaved: liveFs?.flush() ?? [] });
  }

  return (data: unknown): void => {
    const msg = data as MainToWorker;
    switch (msg.type) {
      case "boot":
        void bootGuest(msg);
        break;
      case "canvas":
        attachCanvas(msg);
        break;
      case "input":
        applyInput(msg);
        break;
      case "host-focus":
        setHostAppActive(msg.focused);
        break;
      case "close-request": {
        const ex = exports();
        if (ex?.post_message_q && renderer?.windows[msg.hwnd]) {
          ex.post_message_q(msg.hwnd, WM_CLOSE, 0, 0);
        }
        break;
      }
      case "restore-request": {
        // Taskbar restore of a minimized guest window: post SC_RESTORE so the
        // guest un-minimizes (visible=true) and relays out; compose then
        // narrates view-restore back to the shell.
        const ex = exports();
        if (ex?.post_message_q && renderer?.windows[msg.hwnd]) {
          ex.post_message_q(msg.hwnd, WM_SYSCOMMAND, SC_RESTORE, 0);
        }
        break;
      }
      case "screen-resize":
        // Native mode: the guest screen follows the Yore desktop
        // (get_screen_size + SC_MAXIMIZE read canvas.width/height live).
        if (renderer) {
          if (renderer.canvas.width !== msg.w) renderer.canvas.width = msg.w;
          if (renderer.canvas.height !== msg.h) renderer.canvas.height = msg.h;
        }
        break;
      case "shutdown":
        doShutdown();
        break;
      case "audio-time":
        audio.onTime(msg.ctxTime, msg.state);
        break;
      case "audio-ended":
        audio.onEnded(msg.node);
        break;
      case "audio-decoded":
        audio.onDecoded(msg.id, msg.ok, msg.duration);
        break;
      case "picked-file":
        onPickedFile(msg.reqId, msg.name, msg.bytes);
        break;
      case "clipboard-host":
        // Yore's clipboard changed; remember it and reconcile now so a paste
        // right after a cross-app copy sees the text without waiting a tick.
        clipHostText = normalizeNewlines(msg.text);
        syncClipboardOnce();
        break;
      case "uplink-event":
        uplink?.deliver(msg);
        break;
      case "tray-mouse":
        onTrayMouse(msg.key, msg.msg, msg.x, msg.y);
        break;
      case "debug-hang":
        // TEST ONLY: pin the event loop forever. Heartbeats stop because the
        // interval can never fire — proving the shell's freeze watchdog
        // end-to-end without needing a wedging guest program.
        for (;;) {
          /* spin */
        }
    }
  };
}
