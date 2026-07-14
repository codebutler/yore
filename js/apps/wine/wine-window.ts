// wine-window.ts — the DOM-owning driver for Wine. The toolkit view (view.ts)
// hands this file the empty guest-desktop host via `.hostEl()`; everything
// that genuinely needs DOM — the 640×480 <canvas> the Win98 renderer paints,
// canvas mouse/keyboard wiring, the classic-script runtime loading, the
// compile Worker — lives here. DOM-typed, zero `any`, registered in
// tsconfig.drivers.json (which also exempts it from the no-DOM gate).
//
// The vendored runtime (vendor/wine-assembly/ — see its SOURCE.md) is a set
// of CLASSIC scripts defining globals (`WineAssembly`, `DllLoader`, …), typed
// here with small structural interfaces at the seam. Integration points this
// driver relies on (re-check on re-vendor):
//   - `WineAssembly._wasmModulePromise` — pre-set so the static
//     getWasmModule() never main-thread-compiles (we compile in
//     wat-worker.js instead, per .claude/rules/workers.md).
//   - `wine.apiTable` — pre-set so init() skips its relative
//     `src/api_table.json` fetch (which would 404 off our layout).
//   - `loadExe(url)` fetches — reimplemented as loadExeBytes() below so the
//     exe comes from pc's VFS, not HTTP.
//   - `wine.hostCtx.vfs` — the guest C:\ (populated with the exe's pc-VFS
//     sibling files so data/DLL lookups work offline).

import { loadScript } from "../../audio.js";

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
}

interface WineVfs {
  files: Map<string, { data: Uint8Array; attrs: number }>;
  dirs: Set<string>;
}

interface WineRenderer {
  windows: Record<string, unknown>;
  repaint(): void;
  mapCanvasPoint?(x: number, y: number): { x: number; y: number };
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
  renderer: WineRenderer | null;
  apiTable: unknown;
  verbose: boolean;
  hostCtx?: { vfs?: WineVfs };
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
// bare identifiers resolve against the shared global scope at runtime.
declare const WineAssembly: WineAssemblyCtor;
declare const DllLoader: DllLoaderApi;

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
}

export interface WineDriver {
  boot(input: WineBootInput): Promise<void>;
  teardown(): void;
  isRunning(): boolean;
}

export interface WineCallbacks {
  onStatus: (msg: string) => void;
}

const GUEST_W = 640;
const GUEST_H = 480;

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

export function createWineDriver(hostEl: unknown, cb: WineCallbacks): WineDriver {
  const host = hostEl as HTMLElement;

  let wine: WineInstance | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let unwireInput: (() => void) | null = null;
  let exitWatch: ReturnType<typeof setInterval> | null = null;
  let booted = false;

  function wireInput(cv: HTMLCanvasElement, w: WineInstance): () => void {
    const renderer = () => w.renderer;
    const point = (clientX: number, clientY: number) => {
      const r = cv.getBoundingClientRect();
      const x = Math.floor(((clientX - r.left) * cv.width) / Math.max(1, r.width));
      const y = Math.floor(((clientY - r.top) * cv.height) / Math.max(1, r.height));
      const rd = renderer();
      return rd?.mapCanvasPoint ? rd.mapCanvasPoint(x, y) : { x, y };
    };

    let dragging = false;
    const windowMouseMove = (e: MouseEvent) => {
      if (!dragging) return;
      e.preventDefault();
      const { x, y } = point(e.clientX, e.clientY);
      renderer()?.handleMouseMove(x, y);
    };
    const windowMouseUp = (e: MouseEvent) => {
      if (!dragging) return;
      dragging = false;
      e.preventDefault();
      const { x, y } = point(e.clientX, e.clientY);
      renderer()?.handleMouseUp(x, y, e.button);
      window.removeEventListener("mousemove", windowMouseMove, true);
      window.removeEventListener("mouseup", windowMouseUp, true);
    };

    const onMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      cv.focus();
      const { x, y } = point(e.clientX, e.clientY);
      renderer()?.handleMouseDown(x, y, e.button);
      dragging = true;
      window.addEventListener("mousemove", windowMouseMove, true);
      window.addEventListener("mouseup", windowMouseUp, true);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { x, y } = point(e.clientX, e.clientY);
      renderer()?.handleWheel(x, y, e.deltaY);
    };
    const onContextMenu = (e: Event) => e.preventDefault();
    const onKeyDown = (e: KeyboardEvent) => {
      const rd = renderer();
      if (!rd) return;
      rd.handleKeyDown(e.keyCode);
      if (keepForBrowser(e)) return;
      // WM_CHAR delivery: single-char keys (and Enter) synthesize the char here
      // — mirrors upstream's charCodeFromKeyEvent keydown path.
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
      renderer()?.handleKeyUp(e.keyCode);
      if (!keepForBrowser(e)) e.preventDefault();
    };

    cv.addEventListener("mousedown", onMouseDown);
    cv.addEventListener("wheel", onWheel, { passive: false });
    cv.addEventListener("contextmenu", onContextMenu);
    cv.addEventListener("keydown", onKeyDown);
    cv.addEventListener("keyup", onKeyUp);

    return () => {
      cv.removeEventListener("mousedown", onMouseDown);
      cv.removeEventListener("wheel", onWheel);
      cv.removeEventListener("contextmenu", onContextMenu);
      cv.removeEventListener("keydown", onKeyDown);
      cv.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousemove", windowMouseMove, true);
      window.removeEventListener("mouseup", windowMouseUp, true);
    };
  }

  async function boot(input: WineBootInput): Promise<void> {
    if (booted) return;
    booted = true;
    try {
      cb.onStatus("Loading runtime…");
      await ensureRuntime();

      cb.onStatus("Compiling x86 interpreter…");
      const W = WineAssembly;
      const [apiTable] = await Promise.all([ensureApiTable(W), ensureWasmModule(W)]);

      canvas = document.createElement("canvas");
      canvas.width = GUEST_W;
      canvas.height = GUEST_H;
      canvas.tabIndex = 0;
      canvas.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;image-rendering:pixelated;";
      host.appendChild(canvas);

      const w = new W();
      wine = w;
      // Upstream narrates every run slice to console + a #log element pc
      // doesn't have — silence it (real failures still console.error).
      w.logToUI = () => {};
      w.apiTable = apiTable;
      w.primeAudio();
      cb.onStatus("Booting…");
      await w.init(canvas);

      cb.onStatus("Loading PE…");
      loadExeBytes(w, input.bytes, input.name);
      importSiblings(w, input.siblings);

      const ex = w.instance!.exports;
      if (input.winver && ex.set_winver) ex.set_winver(input.winver);
      if (input.args && ex.set_extra_cmdline) {
        w._extraArgs = input.args;
        const argBytes = new TextEncoder().encode(input.args);
        const staging = ex.get_staging();
        new Uint8Array(w.memory!.buffer).set(argBytes, staging);
        ex.set_extra_cmdline(staging, argBytes.length);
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
      const dllConfigs: Array<{ name: string; bytes: Uint8Array }> = [];
      for (const name of wanted) {
        const bytes = byBase.get(name);
        if (bytes) dllConfigs.push({ name, bytes });
      }
      if (dllConfigs.length) cb.onStatus(`Loading ${dllConfigs.length} DLL(s)…`);
      await w.loadDlls(dllConfigs);

      unwireInput = wireInput(canvas, w);
      canvas.focus();
      w.run();
      cb.onStatus(`Running ${input.name}`);

      exitWatch = setInterval(() => {
        if (wine && !wine.running) {
          cb.onStatus("Program exited");
          if (exitWatch) clearInterval(exitWatch);
          exitWatch = null;
        }
      }, 1000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      cb.onStatus("Failed: " + msg);
      console.error("[wine] boot failed:", err);
      throw err;
    }
  }

  function teardown(): void {
    if (exitWatch) {
      clearInterval(exitWatch);
      exitWatch = null;
    }
    unwireInput?.();
    unwireInput = null;
    if (wine) {
      wine.running = false; // stops the setTimeout run loop
      try {
        void wine._audioCtx?.close();
      } catch {
        /* already closed */
      }
      wine = null;
    }
    canvas?.remove();
    canvas = null;
  }

  return {
    boot,
    teardown,
    isRunning: () => !!wine?.running,
  };
}
