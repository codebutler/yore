// wine-window.ts — the DOM-owning driver for Wine, running in MANAGED mode:
// pc is the window manager, exactly like real Wine under X11/macOS.
//
// Real Wine's managed mode hands every Win32 top-level window to the host
// window manager: the host draws the frame (titlebar/border/close), the
// Windows window keeps its decorated styles logically (GetWindowRect,
// SM_CYCAPTION, hit-testing all still work), and Wine simply never composites
// the non-client frame to screen — the host frame covers that region and
// close/move requests are translated into Win32 messages. This driver does
// the same:
//
//   - Each visible guest TOP-LEVEL window gets its own pc cb-window whose
//     body is a canvas showing ONLY the window's content region (client area
//     + menu bar) cropped out of the guest window's back-canvas. The Win98
//     caption and resize borders are never composited anywhere visible, and
//     the teal desktop is never drawn at all (the stock desktop composite —
//     `_repaintOnce` — is replaced wholesale by the managed compositor).
//   - pc's titlebar drives the guest: title text follows WM_SETTEXT, the ×
//     posts WM_CLOSE (so "unsaved changes?" dialogs still appear — as their
//     own pc windows), dialogs/secondary windows mount as sibling cb-windows
//     grouped under the app.
//   - Mouse/keyboard land on each view's canvas and are translated into the
//     guest's virtual-desktop coordinates; clicking a view raises its guest
//     window in guest z-order (host activation → guest activation), and a
//     modal dialog swallows clicks aimed at other windows of its process,
//     mirroring Win32 owner-disable semantics.
//
// The interpreter runtime is the vendored wine-assembly (see its SOURCE.md).
// Integration points this driver relies on (re-check on re-vendor):
//   - `WineAssembly._wasmModulePromise` — pre-set so the static
//     getWasmModule() never main-thread-compiles (wat-worker.js compiles
//     off-thread instead, per .claude/rules/workers.md).
//   - `wine.apiTable` — pre-set so init() skips its relative
//     `src/api_table.json` fetch (which would 404 off our layout).
//   - `loadExe(url)` fetches — reimplemented as loadExeBytes() below so the
//     exe comes from pc's VFS, not HTTP.
//   - `wine.hostCtx.vfs` — the guest C:\ (populated with the exe's pc-VFS
//     sibling files so data/DLL lookups work offline).
//   - Renderer internals used by the managed compositor: per-window
//     `_backCanvas` (ALL painting — chrome, menu bar, client — lands there;
//     stock repaint is pure composite), `drawWindow` (triggers the WAT
//     menu-bar paint), `_menuBarPos`/`menu_paint_dropdown` (dropdown overlay
//     in desktop coords), `host_move_commit`/`post_message_q` (geometry and
//     WM_CLOSE), `_modalDialogHwnd` (modality).
//
// DOM-typed, zero `any`, registered in tsconfig.drivers.json (which also
// exempts it from the no-DOM gate).

import { loadScript } from "../../audio.js";
import { mountToolkitWindow } from "../../gui-app.ts";
import { closeWindow, showWindowGroup } from "../../window-actions.js";
import { alertDialog } from "../../dialog.js";
import { createVfsMirror } from "../../wasm-fs/index.js";
import { buildGuestFrame } from "./view.ts";
import { makeMirrorBridge, wrapVfsForMirror, type GuestFs } from "./mirror.ts";
import type { WineDecorations } from "./settings.ts";

const VENDOR_BASE = "vendor/wine-assembly/";

// Load order mirrors upstream index.html (compile-wat.js is worker-only and
// recorder.js is not vendored). loadScript caches per URL, so re-running this
// after a quit/relaunch is free.
const RUNTIME_SCRIPTS = [
  "lib/mem-utils.js",
  "lib/dib.js",
  "lib/resources-icon.js",
  "lib/renderer-input.js",
  "lib/renderer.js",
  "lib/dll-loader.js",
  "lib/storage.js",
  "lib/filesystem.js",
  "lib/hlp-parser.js",
  "lib/vendor/webaudio-tinysynth.js",
  "lib/host-imports.js",
  "lib/thread-manager.js",
  "host.js",
];

// ── Structural types for the vendored classic-script globals ──────────────

interface WineExports {
  get_staging(): number;
  load_pe(len: number): number;
  init_dx_com_thunks?(): void;
  set_exe_name?(ptr: number, len: number): void;
  set_extra_cmdline?(ptr: number, len: number): void;
  set_winver?(ver: number): void;
  post_message_q?(hwnd: number, msg: number, wParam: number, lParam: number): void;
  menu_open_hwnd?(): number;
  menu_open_top?(): number;
  menu_open_hover?(): number;
  menu_bar_item_x?(hwnd: number, top: number): number;
  menu_paint_dropdown?(hwnd: number, top: number, x: number, y: number, hover: number): void;
  menu_dropdown_height?(hwnd: number, top: number): number;
  wnd_top_level?(hwnd: number): number;
  get_esp?(): number;
}

// The guest C:\ filesystem (vendored VirtualFS) — structural type shared with
// the mirror adapter (mirror.ts), which wraps its mutating methods.
type WineVfs = GuestFs;

// The vendored host-import context (`getImports()`'s `ctx`, also stored as
// `wine.hostCtx`). `exports` is a live getter → `instance.exports`; `_espTop`
// is stamped by this driver to arm the stack-corruption guard (see boot()).
interface WineHostCtx {
  vfs?: WineVfs;
  lastUnimplemented?: string;
  exports?: { get_esp?(): number } | null;
  _espTop?: number;
}

// The global `createHostImports(ctx)` factory (a vendored classic-script
// function). We wrap it to install a `log_api_exit` hook without editing the
// vendored source — see the stack guard in boot().
interface HostImportsBase {
  host: { log_api_exit?: () => void } & Record<string, unknown>;
}
type HostImportsFactory = (ctx: WineHostCtx) => HostImportsBase;

// One guest window record in the renderer's `windows` map.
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
  wasm?: { exports: WineExports } | null;
  wasmMemory?: unknown;
  _backCanvas?: CanvasImageSource & { width: number; height: number };
  _dxFrameLayer?: { canvas: CanvasImageSource } | null;
  clientRect?: { x: number; y: number; w: number; h: number };
}

// The slice of Win98Renderer the managed compositor drives. `_repaintOnce`
// is replaced on the INSTANCE (the stock desktop composite never runs).
interface Renderer {
  windows: Record<string, GuestWin>;
  canvas: HTMLCanvasElement;
  inputQueue: unknown[];
  transparentDesktop: boolean;
  _nextZ: number;
  _exited?: boolean;
  wasm: { exports: WineExports } | null;
  wasmMemory: unknown;
  _repaintOnce(): void;
  _syncWindowStyle(win: GuestWin): void;
  _computeClientRect(win: GuestWin): void;
  _hasMenuBar(win: GuestWin): boolean;
  drawWindow(win: GuestWin): void;
  _menuBarPos(win: GuestWin): { barX: number; barY: number; barH: number };
  _modalDialogHwnd(): number;
  /** Live caption-drag state — pendingX/Y track the cursor each move; the guest
   *  only commits win.x/y on mouseup. Native mode reads pending to move the pc
   *  window live (see syncDragResize). */
  _draggingWin: { win: GuestWin; pendingX: number; pendingY: number } | null;
  /** Live resize-edge drag — win.x/y/w/h update in place each move + repaint. */
  _resizingWin: { win: GuestWin } | null;
  _activeChildDraw: {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    ox: number;
    oy: number;
    hwnd: number;
  } | null;
  repaint(): void;
  handleMouseDown(x: number, y: number, button: number): void;
  handleMouseMove(x: number, y: number): void;
  handleMouseUp(x: number, y: number, button: number): void;
  handleWheel(x: number, y: number, deltaY: number): void;
  handleKeyDown(vk: number): void;
  handleKeyUp(vk: number): void;
  handleKeyPress(charCode: number): void;
}

interface WineInstance {
  instance: { exports: WineExports } | null;
  memory: { buffer: ArrayBufferLike } | null;
  running: boolean;
  renderer: Renderer | null;
  apiTable: unknown;
  verbose: boolean;
  hostCtx?: WineHostCtx;
  _exeBytes?: Uint8Array;
  _exeName?: string;
  _exeUrl?: string;
  _extraArgs?: string;
  _audioCtx?: { close(): Promise<void> } | null;
  primeAudio(): unknown;
  logToUI(msg: string): void;
  init(canvas: HTMLCanvasElement): Promise<void>;
  loadDlls(dlls: Array<{ name: string; bytes: Uint8Array }>): Promise<void>;
  run(stepsPerSlice?: number): void;
}

interface WineAssemblyCtor {
  new (): WineInstance;
  supportsWasmTailCalls(): boolean;
  /** Upstream's session-wide compiled-module cache — getWasmModule() returns
   *  it when set, so pre-seeding it routes ALL compiles through our worker. */
  _wasmModulePromise?: Promise<WebAssembly.Module>;
  /** pc-side session cache for src/api_table.json. */
  _pcApiTable?: Promise<unknown>;
}

interface DllLoaderApi {
  detectRequiredDlls(exeBytes: Uint8Array): string[];
}

// Global lexical/window bindings created by the classic scripts above — the
// bare identifiers resolve against the shared global scope at runtime (only
// referenced inside functions that run after ensureRuntime()).
declare const WineAssembly: WineAssemblyCtor;
declare const DllLoader: DllLoaderApi;
declare const Win98Renderer: new (canvas: HTMLCanvasElement) => Renderer;

// ── Public driver surface ──────────────────────────────────────────────────

export interface WineBootInput {
  /** Guest-visible exe name, e.g. "calc.exe". */
  name: string;
  bytes: Uint8Array;
  /** The exe's pc-VFS sibling files (rel path from the exe's folder → bytes),
   *  mapped into the guest as c:\<relpath> for data/DLL lookups. */
  siblings: Array<{ relPath: string; bytes: Uint8Array }>;
  /** Extra command line, e.g. "/s" for screensavers. */
  args?: string;
  /** GetVersion override some apps need (demo catalog's `winver`). */
  winver?: number;
  /** DLL basenames to force-load (beyond import-table detection). */
  dlls?: string[];
  /** Writable pc-VFS folder backing the guest C:\ — the program's own folder,
   *  when writable. Set → two-way mirror (guest writes/saves land here and
   *  persist, visible in Filer). Undefined → transient in-memory C:\ only
   *  (read-only locations, e.g. a mounted disc). */
  mirrorDir?: string;
}

export interface WineDriver {
  boot(input: WineBootInput): Promise<void>;
  /** pc titlebar × on the primary window. Returns true when translated into
   *  a guest WM_CLOSE (window stays open until the guest closes); false when
   *  there's no live guest window and the pc window should just close. */
  requestClose(): boolean;
  teardown(): void;
  isRunning(): boolean;
}

export interface WineCallbacks {
  onStatus: (msg: string) => void;
  /** Hide/show the primary window's boot statusbar (hidden once adopted). */
  setStatusVisible: (visible: boolean) => void;
  setTitle: (title: string) => void;
  /** The primary cb-window element (set by index.ts right after mount). */
  getPrimaryWin: () => unknown;
}

// Managed mode keeps a fixed guest screen (windows are cropped + re-hosted, so
// the guest's own coordinate space is invisible). Native mode instead makes the
// guest screen == the real pc desktop (see desktopSize) so window coordinates
// ARE pc-desktop coordinates: no virtual desktop, maximize fills the screen,
// and drag maps 1:1.
const GUEST_W = 640;
const GUEST_H = 480;

const WM_CLOSE = 0x0010;
const WS_CAPTION = 0x00c00000;
const WS_BORDER = 0x00800000;

// The usable pc desktop (#content is fixed inset:0, so its origin is the
// viewport; subtract the taskbar so a maximized guest window doesn't hide under
// it). This is the guest's screen size in native mode.
function desktopSize(): { w: number; h: number } {
  const taskbar = document.querySelector("cb-taskbar");
  const taskH = taskbar instanceof HTMLElement ? taskbar.offsetHeight : 40;
  return {
    w: Math.max(320, window.innerWidth),
    h: Math.max(240, window.innerHeight - taskH),
  };
}

// Non-system DLLs that must be supplied as real files (the interpreter
// implements the Win32 core — kernel32/user32/gdi32/… — natively, but these
// are ordinary libraries a program ships or expects alongside it). Used only
// to name a missing dependency in the failure alert.
const NEEDS_DLL_FILE = new Set([
  "msvcrt.dll",
  "mfc42.dll",
  "mfc42u.dll",
  "msvcp60.dll",
  "oleaut32.dll",
  "d3drm.dll",
  "cards.dll",
]);

// The VC6 / MFC 4.2 usermode runtime DLLs vendored under vendor/wine-runtime
// (see its SOURCE.md). Served as a fallback when a program imports one but its
// file isn't sitting next to the exe — so MFC/CRT apps (mspaint, wordpad, …)
// run without the user hand-placing DLLs. Basenames are lowercase.
const BUNDLED_RUNTIME_DLLS = new Set([
  "mfc42.dll",
  "mfc42u.dll",
  "msvcp60.dll",
  "msvcrt.dll",
  "msvcirt.dll",
  "oleaut32.dll",
  "olepro32.dll",
  "comcat.dll",
  "asycfilt.dll",
]);

async function loadBundledRuntimeDll(name: string): Promise<Uint8Array | null> {
  try {
    const url = new URL(`../../../vendor/wine-runtime/${name}`, import.meta.url);
    const resp = await fetch(url);
    if (!resp.ok) return null;
    return new Uint8Array(await resp.arrayBuffer());
  } catch {
    return null;
  }
}

// Order a resolved DLL set so every dependency precedes its dependents (mfc42
// imports msvcrt/msvcp60/oleaut32) — DFS topological sort over each DLL's own
// import table, restricted to DLLs actually in the set. Cycles are broken by
// the `visiting` guard.
function orderDllsByDeps(
  resolved: Map<string, Uint8Array>,
): Array<{ name: string; bytes: Uint8Array }> {
  const order: Array<{ name: string; bytes: Uint8Array }> = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): void => {
    if (done.has(name) || visiting.has(name)) return;
    const bytes = resolved.get(name);
    if (!bytes) return;
    visiting.add(name);
    try {
      for (const dep of DllLoader.detectRequiredDlls(bytes) || []) {
        const d = dep.toLowerCase();
        if (resolved.has(d)) visit(d);
      }
    } catch {
      /* best-effort dependency scan */
    }
    visiting.delete(name);
    done.add(name);
    order.push({ name, bytes });
  };
  for (const name of resolved.keys()) visit(name);
  return order;
}

// Turn the interpreter's raw crash line — "ERROR: <msg> @ EIP=0x… yield=N
// [unimplemented: X]" — into a human-readable one sentence.
function cleanErrorLine(line: string): string {
  const base = /^ERROR:\s*(.*?)\s*@ EIP=/.exec(line)?.[1] ?? line.replace(/^ERROR:\s*/, "");
  const unimpl = /\[unimplemented:\s*([^\]]+)\]/.exec(line)?.[1];
  if (unimpl) return `${base || "The program crashed"} (unimplemented Windows API: ${unimpl}).`;
  return base || "The program crashed at startup.";
}

// Two-way mirror between the guest C:\ and the exe's pc-VFS folder (the DOSBox
// model). The heavy lifting — coalescing, debounced flush, byte-diffing, parent
// dirs, teardown flush — is the SHARED createVfsMirror (js/wasm-fs/, hoisted
// from DOSBox). The Wine-specific adapter (bridge + FsChange emission over the
// VirtualFS) lives in mirror.ts (pure, bun-tested). Seeding is already done by
// importSiblings (the exe's folder IS C:\); this adds the write-back half.
function setupMirror(
  vfs: WineVfs,
  mirrorDir: string,
): { flush: () => Promise<void>; dispose: () => Promise<void> } {
  const mirror = createVfsMirror({ vfsDir: mirrorDir, bridge: makeMirrorBridge(vfs) });
  wrapVfsForMirror(vfs, (c) => mirror.onChange(c));
  return {
    flush: () => Promise.resolve(mirror.flush()),
    dispose: () => mirror.dispose(),
  };
}

async function ensureRuntime(): Promise<void> {
  for (const f of RUNTIME_SCRIPTS) await loadScript(VENDOR_BASE + f);
}

// Compile src/*.wat → WebAssembly.Module in a classic Worker (wat-worker.js).
// Cached on the WineAssembly class for the whole session — recompiling per
// launch would cost seconds each time for identical output.
function ensureWasmModule(W: WineAssemblyCtor): Promise<WebAssembly.Module> {
  if (!W._wasmModulePromise) {
    W._wasmModulePromise = new Promise<WebAssembly.Module>((resolve, reject) => {
      const worker = new Worker(new URL("./wat-worker.js", import.meta.url));
      const fail = (msg: string) => {
        W._wasmModulePromise = undefined; // allow a retry after a failure
        worker.terminate();
        reject(new Error(msg));
      };
      worker.onmessage = (e: MessageEvent<{ module?: WebAssembly.Module; error?: string }>) => {
        if (e.data.module) {
          resolve(e.data.module);
          worker.terminate();
        } else {
          fail(e.data.error || "WAT compile failed");
        }
      };
      worker.onerror = (e) => fail(e.message || "WAT compile worker crashed");
      worker.postMessage({ tailCalls: W.supportsWasmTailCalls() });
    });
  }
  return W._wasmModulePromise;
}

function ensureApiTable(W: WineAssemblyCtor): Promise<unknown> {
  if (!W._pcApiTable) {
    W._pcApiTable = fetch(VENDOR_BASE + "src/api_table.json").then((r) => {
      if (!r.ok) throw new Error("api_table.json: HTTP " + r.status);
      return r.json();
    });
  }
  return W._pcApiTable;
}

// Port of host.js loadExe() minus its fetch — the bytes come from pc's VFS.
function loadExeBytes(wine: WineInstance, bytes: Uint8Array, name: string): number {
  const ex = wine.instance!.exports;
  const staging = ex.get_staging();
  new Uint8Array(wine.memory!.buffer).set(bytes, staging);
  const entry = ex.load_pe(bytes.length);
  ex.init_dx_com_thunks?.();
  wine._exeBytes = bytes;
  wine._exeName = name;
  wine._exeUrl = "";
  const vfs = wine.hostCtx?.vfs;
  if (vfs) {
    vfs.files.set("c:\\app.exe", { data: bytes, attrs: 0x20 });
    vfs.files.set("c:\\" + name.toLowerCase(), { data: bytes, attrs: 0x20 });
  }
  if (ex.set_exe_name) {
    const nameBytes = new TextEncoder().encode(name);
    new Uint8Array(wine.memory!.buffer).set(nameBytes, staging);
    ex.set_exe_name(staging, nameBytes.length);
  }
  return entry;
}

// Map the exe's pc-VFS sibling files into the guest C:\ (lowercased backslash
// paths, parent dirs registered so GetFileAttributes(dir) sees a directory —
// mirrors host.js loadFiles()).
function importSiblings(wine: WineInstance, siblings: WineBootInput["siblings"]): void {
  const vfs = wine.hostCtx?.vfs;
  if (!vfs) return;
  for (const { relPath, bytes } of siblings) {
    const p = "c:\\" + relPath.replace(/\//g, "\\").toLowerCase();
    vfs.files.set(p, { data: bytes, attrs: 0x20 });
    let d = p;
    for (;;) {
      const i = d.lastIndexOf("\\");
      if (i <= 2) break;
      d = d.slice(0, i);
      vfs.dirs.add(d);
    }
  }
}

// Keys the browser/OS keeps even while the guest has focus (close tab, reload,
// devtools, zoom, PrintScreen) — trimmed port of upstream's keepForBrowser.
function keepForBrowser(e: KeyboardEvent): boolean {
  const vk = e.keyCode;
  if (e.metaKey) return true;
  if (vk === 44 || vk === 116 || vk === 122 || vk === 123) return true; // PrtScr F5 F11 F12
  if (e.ctrlKey && (vk === 82 || vk === 87 || vk === 84 || vk === 9)) return true; // R W T Tab
  if (e.ctrlKey && e.shiftKey && (vk === 73 || vk === 74 || vk === 67)) return true; // devtools
  if (e.ctrlKey && (vk === 187 || vk === 189 || vk === 48)) return true; // zoom
  if (e.altKey && vk === 115) return true; // Alt+F4
  return false;
}

// The crop of the guest back-canvas a view shows.
//   managed — everything EXCEPT the caption band and outer resize border (the
//     region real Wine leaves to the app when the host WM owns the frame; the
//     menu bar stays). Matches `_computeClientRect`'s fallback metrics (3px
//     frame, 19px caption, 4px bottom band).
//   native  — the WHOLE window (caption + border included): the guest's own
//     Win98 decoration IS the frame, shown in a chromeless pc window.
function contentCrop(
  win: GuestWin,
  mode: WineDecorations,
): { x: number; y: number; w: number; h: number } {
  if (mode === "native") {
    return { x: 0, y: 0, w: Math.max(1, win.w), h: Math.max(1, win.h) };
  }
  const style = win.style >>> 0;
  const hasCaption = (style & WS_CAPTION) === WS_CAPTION;
  const hasBorder = hasCaption || !!(style & WS_BORDER);
  const bw = hasBorder ? 3 : 0;
  const top = bw + (hasCaption ? 19 : 0);
  const bot = hasBorder ? 4 : 0;
  return {
    x: bw,
    y: top,
    w: Math.max(1, win.w - bw * 2),
    h: Math.max(1, win.h - top - bot),
  };
}

// One pc cb-window presenting one guest top-level window.
interface View {
  hwnd: number;
  primary: boolean;
  /** Mounted and ready to composite. */
  canvas: HTMLCanvasElement | null;
  host: HTMLElement | null;
  winEl: HTMLElement | null;
  setTitle: (t: string) => void;
  crop: { x: number; y: number; w: number; h: number };
  lastTitle: string | null;
  unwire: (() => void) | null;
  /** Secondary views: created by us, closed by us. */
  closeHost: (() => void) | null;
  fitted: boolean;
}

export function createWineDriver(
  hostEl: unknown,
  cb: WineCallbacks,
  mode: WineDecorations = "managed",
): WineDriver {
  const host = hostEl as HTMLElement;
  const native = mode === "native";

  let wine: WineInstance | null = null;
  let renderer: Renderer | null = null;
  let exitWatch: ReturnType<typeof setInterval> | null = null;
  let booted = false;
  let exeName = "program.exe";
  let exited = false;
  let tornDown = false;
  const views = new Map<number, View>();
  let primaryAssigned = false;
  // The open dropdown menu, hosted as a top-level surface (see composeDropdown).
  let dropdown: {
    el: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    /** Guest-desktop coord of the dropdown box's top-left — the WAT's own
     *  hittest anchor, so pointer forwarding maps back to it 1:1. */
    anchorX: number;
    anchorY: number;
    unwire: () => void;
  } | null = null;
  let onResize: (() => void) | null = null;
  let mirror: { flush: () => Promise<void>; dispose: () => Promise<void> } | null = null;
  // The last crash/error line the interpreter logged — the failure reason we
  // show if the program dies before opening a window.
  let lastError: string | null = null;

  const exports = (): WineExports | null => wine?.instance?.exports ?? null;

  function postClose(hwnd: number): boolean {
    const ex = exports();
    if (!ex?.post_message_q || !renderer?.windows[hwnd]) return false;
    ex.post_message_q(hwnd, WM_CLOSE, 0, 0);
    return true;
  }

  // ── Managed window manager: view lifecycle ───────────────────────────────

  function topLevelOf(hwnd: number): number {
    const ex = exports();
    if (ex?.wnd_top_level) {
      const top = ex.wnd_top_level(hwnd) >>> 0;
      if (top && renderer?.windows[top]) return top;
    }
    return hwnd;
  }

  function adoptPrimary(win: GuestWin): View {
    const canvas = document.createElement("canvas");
    canvas.tabIndex = 0;
    canvas.style.cssText = "position:absolute;left:0;top:0;display:block;outline:none;";
    // Native (CSD): the guest's own titlebar handles dragging — mark the canvas
    // [data-no-drag] so pc's whole-window drag never hijacks a guest click
    // (same seam the Wayland compositor uses for CSD clients).
    if (native) canvas.setAttribute("data-no-drag", "");
    host.appendChild(canvas);
    const winEl = (cb.getPrimaryWin() as HTMLElement) ?? null;
    const view: View = {
      hwnd: win.hwnd,
      primary: true,
      canvas,
      host,
      winEl,
      setTitle: native ? () => {} : cb.setTitle,
      crop: { x: 0, y: 0, w: 0, h: 0 },
      lastTitle: null,
      unwire: null,
      closeHost: null,
      fitted: false,
    };
    view.unwire = wireViewInput(view);
    cb.setStatusVisible(false);
    // Native: strip pc's own frame (background/border/shadow) so only the
    // guest's Win98 decoration shows. The window snaps to the guest's own
    // screen coordinates on the first compose (positionNative) — an identity
    // map, so it lands wherever the program placed its window.
    if (native && winEl) winEl.classList.add("wl-csd");
    return view;
  }

  function spawnSecondary(win: GuestWin): View {
    const view: View = {
      hwnd: win.hwnd,
      primary: false,
      canvas: null,
      host: null,
      winEl: null,
      setTitle: () => {},
      crop: { x: 0, y: 0, w: 0, h: 0 },
      lastTitle: null,
      unwire: null,
      closeHost: null,
      fitted: false,
    };
    const crop = contentCrop(win, mode);
    const hwnd = win.hwnd;
    void mountToolkitWindow(
      {
        app: "wine",
        group: "wine",
        // `title` is the cb-window's unique `name` attribute — keep it
        // internal-unique; the visible label is set via chrome.setTitle.
        title: `${exeName} · ${hwnd.toString(16)}`,
        label: win.title || exeName,
        width: crop.w + (native ? 0 : 8),
        height: crop.h + (native ? 0 : 30),
        noResize: true,
        noMaximize: true,
        minimized: true,
        // Native (CSD): no pc frame — the guest's Win98 titlebar is the frame,
        // and its own × posts WM_CLOSE. Managed: pc's × asks the guest to close.
        ...(native ? { noTitlebar: true } : { onClose: () => void postClose(hwnd) }),
      },
      (chrome) => {
        if (!native) {
          chrome.setTitle(win.title || exeName);
          view.setTitle = (t) => chrome.setTitle(t);
        }
        const frame = buildGuestFrame(chrome, native);
        frame.withHost((el) => {
          const hostBox = el as HTMLElement;
          const canvas = document.createElement("canvas");
          canvas.tabIndex = 0;
          canvas.style.cssText = "position:absolute;left:0;top:0;display:block;outline:none;";
          if (native) canvas.setAttribute("data-no-drag", "");
          hostBox.appendChild(canvas);
          view.host = hostBox;
          view.canvas = canvas;
        });
        return frame;
      },
    ).then(({ win: el }) => {
      // Torn down (or the guest window died) while mounting — drop it.
      if (tornDown || !views.has(hwnd)) {
        closeWindow(el);
        return;
      }
      const winEl = el as HTMLElement;
      view.winEl = winEl;
      // Native: strip pc's own frame (background/border/shadow) so only the
      // guest's Win98 decoration shows — the compositor's CSD class.
      if (native) winEl.classList.add("wl-csd");
      view.unwire = wireViewInput(view);
      showWindowGroup(el);
    });
    return view;
  }

  function destroyView(view: View): void {
    view.unwire?.();
    view.unwire = null;
    if (view.primary) {
      // The primary frame belongs to index.ts's instance window: closing it
      // ends the app session (registry maybeQuit runs teardown).
      if (view.canvas) view.canvas.remove();
      view.canvas = null;
      if (view.winEl && exited) closeWindow(view.winEl);
    } else if (view.winEl) {
      closeWindow(view.winEl);
    }
    views.delete(view.hwnd);
  }

  // Size the pc window so its body exactly fits the view's content region.
  function fitView(view: View): void {
    const { winEl, host: hostBox, canvas } = view;
    if (!winEl || !hostBox || !canvas) return;
    canvas.style.width = view.crop.w + "px";
    canvas.style.height = view.crop.h + "px";
    const dw = winEl.offsetWidth - hostBox.clientWidth;
    const dh = winEl.offsetHeight - hostBox.clientHeight;
    if (dw >= 0 && dh >= 0 && winEl.offsetWidth > 0) {
      winEl.style.width = view.crop.w + dw + "px";
      winEl.style.height = view.crop.h + dh + "px";
      view.fitted = true;
    }
  }

  // Native (CSD): the guest screen == the pc desktop, so a guest window at
  // (win.x, win.y) sits at exactly that pc-desktop coordinate — an identity
  // map, no virtual desktop. (#content is fixed inset:0, so its child windows'
  // left/top ARE viewport coordinates.) The guest's own titlebar drag moves
  // win.x/y — compose lands the pc window there each frame; syncLiveDrag
  // carries it during the drag itself.
  function positionNative(view: View, win: GuestWin): void {
    if (!native || !view.winEl) return;
    // While THIS window is mid-caption-drag the guest hasn't committed win.x/y
    // yet (that's on mouseup) — use the live pending position so compose (which
    // runs every guest tick) agrees with syncLiveDrag instead of snapping the
    // window back to its pre-drag spot each frame.
    const drag = renderer?._draggingWin;
    const dragging = drag && drag.win.hwnd === win.hwnd;
    view.winEl.style.left = (dragging ? drag.pendingX : win.x) + "px";
    view.winEl.style.top = (dragging ? drag.pendingY : win.y) + "px";
  }

  // ── The managed compositor (replaces Win98Renderer._repaintOnce) ─────────

  function composeManaged(r: Renderer): void {
    const wins = Object.values(r.windows)
      .filter((w) => w.visible && !w.isChild && w.w > 0 && w.h > 0)
      .sort((a, b) => (a.zOrder || 0) - (b.zOrder || 0));

    const live = new Set<number>();
    for (const win of wins) {
      r._syncWindowStyle(win);
      live.add(win.hwnd);
      let view = views.get(win.hwnd);
      if (!view) {
        if (!primaryAssigned) {
          primaryAssigned = true;
          // A real window opened — disarm the stack guard (its scope is the
          // never-opens-a-window freeze; past here the window is closeable and
          // worker threads may run on their own stacks).
          if (wine?.hostCtx) wine.hostCtx._espTop = 0;
          view = adoptPrimary(win);
        } else {
          view = spawnSecondary(win);
        }
        views.set(win.hwnd, view);
      }
      if (!view.canvas) continue; // secondary still mounting

      // Geometry: crop (content-only for managed, whole-window for native) →
      // canvas size → pc window size, then (native) position.
      const crop = contentCrop(win, mode);
      if (crop.w !== view.crop.w || crop.h !== view.crop.h || !view.fitted) {
        view.crop = crop;
        if (view.canvas.width !== crop.w) view.canvas.width = crop.w;
        if (view.canvas.height !== crop.h) view.canvas.height = crop.h;
        fitView(view);
      } else {
        view.crop = crop;
      }
      positionNative(view, win);

      // Title follows the guest caption (managed only — native shows the
      // guest's own titlebar, so setTitle is a no-op).
      const t = win.title || exeName;
      if (t !== view.lastTitle) {
        view.lastTitle = t;
        view.setTitle(t);
      }

      // Paint: context-switch the renderer to this window's owner instance,
      // let drawWindow refresh the WAT-owned menu bar into the back-canvas,
      // then blit the crop. Managed drops the caption/border pixels (pc frame
      // is the frame); native blits the whole window (Win98 frame IS the frame).
      r.wasm = win.wasm || wine?.instance || null;
      r.wasmMemory = win.wasmMemory || wine?.memory;
      r.drawWindow(win);
      const vctx = view.canvas.getContext("2d");
      if (vctx && win._backCanvas) {
        vctx.imageSmoothingEnabled = false;
        vctx.drawImage(win._backCanvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
        if (win._dxFrameLayer?.canvas) {
          vctx.drawImage(
            win._dxFrameLayer.canvas,
            crop.x,
            crop.y,
            crop.w,
            crop.h,
            0,
            0,
            crop.w,
            crop.h,
          );
        }
      }
    }

    // Views whose guest window is gone (destroyed or hidden) close their pc
    // window — except the primary frame, which the app session owns.
    for (const view of Array.from(views.values())) {
      if (!live.has(view.hwnd) && (!view.primary || exited)) destroyView(view);
    }

    composeDropdown(r);
  }

  // Tear down the floating dropdown surface (menu closed / app gone).
  function hideDropdown(): void {
    if (!dropdown) return;
    dropdown.unwire();
    dropdown.el.remove();
    dropdown = null;
  }

  // Lazily build the top-level dropdown surface + wire its input. The float
  // owns ALL pointer events over its box (it sits above every window), so it
  // forwards them to the guest itself — the owning window's view canvas only
  // covers the window body, not the menu overflow beyond it.
  function ensureDropdown(): NonNullable<typeof dropdown> {
    if (dropdown) return dropdown;
    const el = document.createElement("canvas");
    // Menu z-band (cb-window scheme: windows 100–700, modal/menus 800) so the
    // dropdown floats above its own window and any sibling. pixelated keeps the
    // Win98 bitmap crisp if the surface is ever scaled.
    el.style.cssText =
      "position:fixed;z-index:800;image-rendering:pixelated;" +
      "box-shadow:2px 2px 5px rgb(0 0 0 / 0.35);";
    document.body.appendChild(el);
    const ctx = el.getContext("2d")!;
    const d = { el, ctx, anchorX: 0, anchorY: 0, unwire: () => {} };

    // A pointer over the float maps to a guest-desktop coord: the float's
    // top-left IS the dropdown's guest anchor, so guest = anchor + local
    // (scaled by the surface's own device→css ratio, normally 1:1).
    const toGuest = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      const sx = el.width / Math.max(1, rect.width);
      const sy = el.height / Math.max(1, rect.height);
      return {
        x: d.anchorX + Math.round((e.clientX - rect.left) * sx),
        y: d.anchorY + Math.round((e.clientY - rect.top) * sy),
      };
    };
    // Only forward while a menu is genuinely open — guards the case where a
    // view-canvas capture handler already closed it during the same gesture.
    const menuOpen = () => ((exports()?.menu_open_hwnd?.() ?? 0) as number) | 0;
    const onMove = (e: MouseEvent) => {
      if (menuOpen()) {
        const { x, y } = toGuest(e);
        renderer?.handleMouseMove(x, y);
      }
    };
    const onDown = (e: MouseEvent) => {
      e.preventDefault();
      if (menuOpen()) {
        const { x, y } = toGuest(e);
        renderer?.handleMouseDown(x, y, e.button);
      }
    };
    const onUp = (e: MouseEvent) => {
      e.preventDefault();
      if (menuOpen()) {
        const { x, y } = toGuest(e);
        renderer?.handleMouseUp(x, y, e.button);
      }
    };
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mousedown", onDown);
    el.addEventListener("mouseup", onUp);
    d.unwire = () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mousedown", onDown);
      el.removeEventListener("mouseup", onUp);
    };
    dropdown = d;
    return d;
  }

  // Open dropdown menus are TOP-LEVEL surfaces, not window content: a menu
  // taller/wider than its parent window must show in full (the reported bug was
  // clipping the dropdown to the window body). So instead of blitting the
  // dropdown into the owning view's canvas (clipped to its crop), paint it into
  // a `position:fixed` float at the menu z-band, sized to the whole dropdown
  // and placed at the guest anchor's screen position.
  function composeDropdown(r: Renderer): void {
    const ex = exports();
    if (!ex?.menu_open_hwnd || !ex.menu_paint_dropdown || !ex.menu_bar_item_x) {
      hideDropdown();
      return;
    }
    const hwnd = ex.menu_open_hwnd() | 0;
    if (!hwnd) return hideDropdown();
    const win = r.windows[hwnd];
    const view = views.get(topLevelOf(hwnd));
    const owner = view ? r.windows[view.hwnd] : undefined;
    if (!win || !view?.canvas || !owner) return hideDropdown();
    const top = (ex.menu_open_top?.() ?? -1) | 0;
    if (top < 0) return hideDropdown();
    const hover = (ex.menu_open_hover?.() ?? 0) | 0;

    // Guest-desktop anchor of the dropdown box — MUST match the WAT's own
    // hittest anchor (bar item x, just below the bar) so forwarded clicks land.
    const { barX, barY, barH } = r._menuBarPos(win);
    const gx = barX + (ex.menu_bar_item_x(hwnd, top) | 0);
    const gy = barY + barH;

    // Full, unclipped dropdown size (width is fixed at 180 in the WAT paint).
    const dw = 180;
    const dh = Math.max(1, (ex.menu_dropdown_height?.(hwnd, top) ?? 0) | 0);

    // Map the guest anchor to a screen position via the owning view's canvas:
    // its top-left is guest (owner.x+crop.x, owner.y+crop.y) at the canvas's
    // device→css scale.
    const rect = view.canvas.getBoundingClientRect();
    const scale = rect.width / Math.max(1, view.canvas.width);
    const screenX = rect.left + (gx - (owner.x + view.crop.x)) * scale;
    const screenY = rect.top + (gy - (owner.y + view.crop.y)) * scale;

    const d = ensureDropdown();
    d.anchorX = gx;
    d.anchorY = gy;
    if (d.el.width !== dw) d.el.width = dw;
    if (d.el.height !== dh) d.el.height = dh;
    d.el.style.left = screenX + "px";
    d.el.style.top = screenY + "px";
    d.el.style.width = dw * scale + "px";
    d.el.style.height = dh * scale + "px";

    // Paint the dropdown at the float's own origin (anchor 0,0, no child offset).
    d.ctx.clearRect(0, 0, dw, dh);
    r.wasm = win.wasm || wine?.instance || null;
    r.wasmMemory = win.wasmMemory || wine?.memory;
    r._activeChildDraw = { canvas: d.el, ctx: d.ctx, ox: 0, oy: 0, hwnd };
    try {
      ex.menu_paint_dropdown(hwnd, top, 0, 0, hover);
    } finally {
      r._activeChildDraw = null;
    }
  }

  // ── Input: view-canvas events → guest virtual-desktop coordinates ────────

  function wireViewInput(view: View): () => void {
    const cv = view.canvas!;
    const r = () => renderer;

    // Native: the guest screen == the pc desktop, so a viewport point maps
    // straight to a guest coordinate (minus the #content origin, which is the
    // viewport top-left). This is WINDOW-INDEPENDENT — it never reads the
    // (moving) canvas rect — so live-dragging a window can't feed its own
    // motion back into the pointer mapping.
    // Managed: each pc window shows a per-window content crop, so map through
    // the canvas rect + the owning guest window's origin.
    const toGuest = (clientX: number, clientY: number) => {
      if (native) {
        const host = document.getElementById("content");
        const origin = host?.getBoundingClientRect();
        return {
          x: Math.round(clientX - (origin?.left ?? 0)),
          y: Math.round(clientY - (origin?.top ?? 0)),
        };
      }
      const rect = cv.getBoundingClientRect();
      const owner = renderer?.windows[view.hwnd];
      const ox = (owner?.x ?? 0) + view.crop.x;
      const oy = (owner?.y ?? 0) + view.crop.y;
      return {
        x: ox + Math.floor(((clientX - rect.left) * cv.width) / Math.max(1, rect.width)),
        y: oy + Math.floor(((clientY - rect.top) * cv.height) / Math.max(1, rect.height)),
      };
    };

    // Native live window-move: the renderer tracks a caption drag in
    // `_draggingWin` (pendingX/Y follow the cursor each move) but only commits
    // win.x/y on mouseup, and its move-outline paints onto the offscreen guest
    // canvas we never show — so without this the window would sit still and
    // then jump. Mirror the pending position onto the pc window every move for
    // live feedback; on release the guest commits and compose lands it in the
    // same spot (no jump). Resize already updates win.* in place + repaints, so
    // the compositor refits it live.
    const syncLiveDrag = (): void => {
      if (!native) return;
      const drag = renderer?._draggingWin;
      if (!drag) return;
      const dview = views.get(drag.win.hwnd);
      if (dview?.winEl) {
        dview.winEl.style.left = drag.pendingX + "px";
        dview.winEl.style.top = drag.pendingY + "px";
      }
    };

    // Win32 owner-disable: while a modal dialog is up, clicks aimed at the
    // process's other windows are swallowed (the dialog keeps focus).
    const modalBlocks = (): boolean => {
      const rd = r();
      if (!rd) return false;
      const m = rd._modalDialogHwnd() | 0;
      return !!m && topLevelOf(m) !== view.hwnd && m !== view.hwnd;
    };

    let dragging = false;
    const windowMouseMove = (e: MouseEvent) => {
      if (!dragging) return;
      e.preventDefault();
      const { x, y } = toGuest(e.clientX, e.clientY);
      r()?.handleMouseMove(x, y);
      syncLiveDrag();
    };
    const windowMouseUp = (e: MouseEvent) => {
      if (!dragging) return;
      dragging = false;
      e.preventDefault();
      const { x, y } = toGuest(e.clientX, e.clientY);
      r()?.handleMouseUp(x, y, e.button);
      window.removeEventListener("mousemove", windowMouseMove, true);
      window.removeEventListener("mouseup", windowMouseUp, true);
    };

    const onMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      cv.focus();
      const rd = r();
      if (!rd) return;
      if (modalBlocks()) return;
      // Host activation → guest activation: raise this window in guest
      // z-order so coordinate hit-testing resolves to it.
      const owner = rd.windows[view.hwnd];
      if (owner) owner.zOrder = ++rd._nextZ;
      const { x, y } = toGuest(e.clientX, e.clientY);
      rd.handleMouseDown(x, y, e.button);
      dragging = true;
      window.addEventListener("mousemove", windowMouseMove, true);
      window.addEventListener("mouseup", windowMouseUp, true);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (dragging) return; // window-capture handler owns it
      const { x, y } = toGuest(e.clientX, e.clientY);
      r()?.handleMouseMove(x, y);
      syncLiveDrag();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { x, y } = toGuest(e.clientX, e.clientY);
      r()?.handleWheel(x, y, e.deltaY);
    };
    const onContextMenu = (e: Event) => e.preventDefault();
    const onKeyDown = (e: KeyboardEvent) => {
      const rd = r();
      if (!rd) return;
      rd.handleKeyDown(e.keyCode);
      if (keepForBrowser(e)) return;
      // WM_CHAR delivery: single-char keys (and Enter) synthesize the char
      // here — mirrors upstream's charCodeFromKeyEvent keydown path.
      const ch =
        !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1
          ? e.key.charCodeAt(0)
          : e.key === "Enter"
            ? 13
            : 0;
      if (ch) rd.handleKeyPress(ch);
      e.preventDefault();
      e.stopPropagation();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      r()?.handleKeyUp(e.keyCode);
      if (!keepForBrowser(e)) e.preventDefault();
    };

    cv.addEventListener("mousedown", onMouseDown);
    cv.addEventListener("mousemove", onMouseMove);
    cv.addEventListener("wheel", onWheel, { passive: false });
    cv.addEventListener("contextmenu", onContextMenu);
    cv.addEventListener("keydown", onKeyDown);
    cv.addEventListener("keyup", onKeyUp);

    return () => {
      cv.removeEventListener("mousedown", onMouseDown);
      cv.removeEventListener("mousemove", onMouseMove);
      cv.removeEventListener("wheel", onWheel);
      cv.removeEventListener("contextmenu", onContextMenu);
      cv.removeEventListener("keydown", onKeyDown);
      cv.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousemove", windowMouseMove, true);
      window.removeEventListener("mouseup", windowMouseUp, true);
    };
  }

  // ── Boot ──────────────────────────────────────────────────────────────────

  async function boot(input: WineBootInput): Promise<void> {
    if (booted) return;
    booted = true;
    exeName = input.name;
    try {
      cb.onStatus("Loading runtime…");
      await ensureRuntime();

      cb.onStatus("Compiling x86 interpreter…");
      const W = WineAssembly;
      const [apiTable] = await Promise.all([ensureApiTable(W), ensureWasmModule(W)]);

      // The renderer needs a canvas for its virtual screen metrics; it stays
      // detached (nothing composites to it — the managed compositor replaces
      // _repaintOnce wholesale). Its SIZE is the guest's screen: native mode
      // sizes it to the real pc desktop so window coordinates are pc-desktop
      // coordinates and maximize fills the screen (get_screen_size + the
      // SC_MAXIMIZE handler both read canvas.width/height); managed mode keeps
      // a fixed screen since it re-hosts each window anyway.
      const staging = document.createElement("canvas");
      const screen0 = native ? desktopSize() : { w: GUEST_W, h: GUEST_H };
      staging.width = screen0.w;
      staging.height = screen0.h;
      const r = new Win98Renderer(staging);
      r.transparentDesktop = true;
      r._repaintOnce = () => composeManaged(r);
      renderer = r;

      // Native: keep the guest screen == the pc desktop across viewport
      // resizes (get_screen_size reads canvas.width/height live, so future
      // maximizes fill the new size). Debounced to a rAF-ish cadence.
      if (native) {
        onResize = () => {
          if (!renderer) return;
          const s = desktopSize();
          if (renderer.canvas.width !== s.w || renderer.canvas.height !== s.h) {
            renderer.canvas.width = s.w;
            renderer.canvas.height = s.h;
          }
        };
        window.addEventListener("resize", onResize);
      }

      const w = new W();
      wine = w;
      // Upstream narrates every run slice to a #log element pc doesn't have —
      // silence the noise, but KEEP the crash/error line (that's the failure
      // reason we surface if the program dies before showing a window).
      w.logToUI = (m: string) => {
        if (typeof m === "string" && (m.startsWith("ERROR:") || /unimplemented/i.test(m))) {
          lastError = m;
        }
      };
      w.apiTable = apiTable;
      w.renderer = r; // set before init so it won't create its own
      w.primeAudio();
      cb.onStatus("Booting…");

      // Deterministic guest-stack-corruption guard. The interpreter dispatches
      // every Win32 call through a trampoline that does a hardcoded stdcall
      // cleanup (`esp += 4 + nargs*4`) per API; a wrong byte count drifts the
      // guest ESP so every later call reads its args from the wrong stack slots
      // → garbage pointers (bad window titles) and an infinite spin with no
      // trap (plausible-but-wrong memory never faults). The trampoline already
      // calls a post-dispatch hook `log_api_exit` after EVERY call, but the
      // vendored JS binds it to an empty stub. Wrap the global factory (without
      // editing vendored source) so the hook validates the stack pointer: once
      // armed (below, at run start) it throws the moment ESP rises above the
      // entry frame — impossible in correct code — turning the silent freeze
      // into a real fault surfaced by run()'s catch. No timers, no thresholds:
      // it fires on the exact corrupting call. Restored right after init()
      // binds the imports so the wrap can't leak to other subsystems.
      const glob = globalThis as unknown as { createHostImports?: HostImportsFactory };
      const origFactory = glob.createHostImports;
      if (origFactory) {
        glob.createHostImports = (hctx: WineHostCtx) => {
          const built = origFactory(hctx);
          built.host.log_api_exit = () => {
            const top = hctx._espTop;
            if (!top || !hctx.exports) return;
            let esp: number;
            try {
              esp = (hctx.exports.get_esp?.() ?? 0) >>> 0;
            } catch {
              return;
            }
            if (esp && esp > (top >>> 0) + 16) {
              throw new Error(
                `guest stack corrupted: ESP=0x${esp.toString(16)} rose above the ` +
                  `run-start stack top 0x${(top >>> 0).toString(16)} — a Win32 call ` +
                  `cleaned up the wrong number of argument bytes (stdcall mismatch).`,
              );
            }
          };
          return built;
        };
      }
      try {
        await w.init(staging);
      } finally {
        if (origFactory) glob.createHostImports = origFactory;
      }

      cb.onStatus("Loading PE…");
      loadExeBytes(w, input.bytes, input.name);
      importSiblings(w, input.siblings);

      // Two-way filesystem mirror (DOSBox model): the program's own folder is
      // the guest C:\ (importSiblings seeded it), so wrap the guest FS to write
      // saves/new files back there — persisting, visible in Filer. Only when
      // the folder is writable; a read-only location gets a transient C:\.
      if (input.mirrorDir && w.hostCtx?.vfs) {
        mirror = setupMirror(w.hostCtx.vfs, input.mirrorDir);
      }

      const ex = w.instance!.exports;
      if (input.winver && ex.set_winver) ex.set_winver(input.winver);
      if (input.args && ex.set_extra_cmdline) {
        w._extraArgs = input.args;
        const argBytes = new TextEncoder().encode(input.args);
        const stagingPtr = ex.get_staging();
        new Uint8Array(w.memory!.buffer).set(argBytes, stagingPtr);
        ex.set_extra_cmdline(stagingPtr, argBytes.length);
      }

      // DLLs: union of the import table's needs and the caller's list, served
      // from the sibling files (mirrors upstream's detect-and-load).
      const wanted = new Set((input.dlls ?? []).map((n) => n.toLowerCase()));
      try {
        for (const n of DllLoader.detectRequiredDlls(input.bytes) || []) {
          wanted.add(n.toLowerCase());
        }
      } catch {
        /* detection is best-effort */
      }
      const byBase = new Map(
        input.siblings.map((s) => [
          s.relPath.slice(s.relPath.lastIndexOf("/") + 1).toLowerCase(),
          s.bytes,
        ]),
      );
      // Resolve the full DLL set: start from the exe's imports + the caller's
      // list, and pull each one's bytes from a sibling file or — as a fallback —
      // the bundled VC6/MFC4.2 runtime (vendor/wine-runtime). Recurse through
      // each resolved DLL's own imports so a program that ships none of the
      // runtime still links mfc42 → msvcrt/msvcp60/oleaut32. System DLLs the
      // interpreter implements natively resolve to nothing and are skipped.
      const resolved = new Map<string, Uint8Array>();
      const queue = Array.from(wanted);
      while (queue.length) {
        const name = queue.shift()!;
        if (resolved.has(name)) continue;
        const bytes =
          byBase.get(name) ??
          (BUNDLED_RUNTIME_DLLS.has(name) ? await loadBundledRuntimeDll(name) : null);
        if (!bytes) continue;
        resolved.set(name, bytes);
        try {
          for (const dep of DllLoader.detectRequiredDlls(bytes) || []) {
            const d = dep.toLowerCase();
            if (!resolved.has(d)) queue.push(d);
          }
        } catch {
          /* best-effort dependency scan */
        }
      }
      const dllConfigs = orderDllsByDeps(resolved);
      // Non-system DLLs the program imports but we couldn't supply (no sibling
      // file and not in the bundled runtime, e.g. d3drm/cards) — the single
      // most common reason a program dies at startup, so surface it by name.
      const provided = new Set(dllConfigs.map((d) => d.name));
      const missingDlls = Array.from(wanted).filter(
        (n) => NEEDS_DLL_FILE.has(n) && !provided.has(n),
      );
      if (dllConfigs.length) cb.onStatus(`Loading ${dllConfigs.length} DLL(s)…`);
      await w.loadDlls(dllConfigs);

      // Arm the stack-corruption guard: capture the entry point's ESP as the
      // outermost frame it will ever unwind to (read AFTER loadDlls, so a messy
      // DllMain unwind during load isn't the reference, but BEFORE run() so the
      // first guest instruction is measured against it). Disarmed the moment a
      // window opens (composeManaged) — this guards only the "runs but never
      // opens a window" freeze; a windowed app that later hangs is closeable.
      if (w.hostCtx) w.hostCtx._espTop = (ex.get_esp?.() ?? 0) >>> 0;

      w.run();
      cb.onStatus(`Starting ${input.name}…`);

      const exitReason = (): string => {
        if (missingDlls.length) {
          return `Missing required file${missingDlls.length > 1 ? "s" : ""}: ${missingDlls.join(", ")} — this program can't run without ${missingDlls.length > 1 ? "them" : "it"}.`;
        }
        if (lastError) return cleanErrorLine(lastError);
        const unimpl = wine?.hostCtx?.lastUnimplemented;
        if (unimpl)
          return `The program used a Windows feature that isn't supported yet: ${unimpl}.`;
        return "The program exited before opening a window.";
      };

      exitWatch = setInterval(() => {
        if (!wine) return;
        if (!wine.running || renderer?._exited) {
          exited = true;
          // Persist any pending saves the moment the program exits.
          void mirror?.flush();
          // A program that never opened a window (failed to load or exited
          // immediately) leaves the primary window orphaned — and in native
          // mode it has no titlebar to close it. Close it and explain why in a
          // standard alert.
          if (!primaryAssigned) failWithoutWindow(exitReason());
          // Sweep remaining views (the compositor stops running once the
          // guest loop is dead).
          for (const view of Array.from(views.values())) destroyView(view);
          if (exitWatch) clearInterval(exitWatch);
          exitWatch = null;
        }
      }, 1000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[wine] boot failed:", err);
      // Boot threw before any window could appear — dismiss the orphan + alert.
      if (!primaryAssigned) failWithoutWindow(lastError ? cleanErrorLine(lastError) : msg);
      throw err;
    }
  }

  // The primary window never adopted a guest window (load failure / instant
  // exit): close the orphaned boot window (native mode has no titlebar to
  // dismiss it), and explain why in a standard OK alert with the reason.
  let failed = false;
  function failWithoutWindow(reason: string): void {
    if (failed) return;
    failed = true;
    const w = cb.getPrimaryWin();
    if (w) closeWindow(w as Element);
    void alertDialog(`Couldn’t start ${exeName}.\n\n${reason}`, { title: "Wine" });
  }

  function requestClose(): boolean {
    if (exited || !wine?.running) return false;
    const primary = Array.from(views.values()).find((v) => v.primary);
    if (!primary) return false;
    return postClose(primary.hwnd);
  }

  function teardown(): void {
    tornDown = true;
    hideDropdown();
    // Final flush + unhook so a save made just before closing isn't lost
    // (reads current bytes off the live guest FS before it's dropped below).
    void mirror?.dispose();
    mirror = null;
    if (onResize) {
      window.removeEventListener("resize", onResize);
      onResize = null;
    }
    if (exitWatch) {
      clearInterval(exitWatch);
      exitWatch = null;
    }
    for (const view of Array.from(views.values())) {
      view.unwire?.();
      view.unwire = null;
      if (!view.primary && view.winEl) closeWindow(view.winEl);
      views.delete(view.hwnd);
    }
    if (wine) {
      wine.running = false; // stops the setTimeout run loop
      try {
        void wine._audioCtx?.close();
      } catch {
        /* already closed */
      }
      wine = null;
    }
    renderer = null;
  }

  return {
    boot,
    requestClose,
    teardown,
    isRunning: () => !!wine?.running,
  };
}
