// sdk/lib/aftertalk/internal/aftertalk-worker.ts — Dedicated module worker that
// fetches `AfterTalkGUI.wasm` + assets over CORS (with Cache Storage caching),
// hydrates persisted `/home/aftertalk/` nodes (native YoreFS `forks.rsrc` &
// `posix.xattrs`), wires all `aftertalk_gui` + WASI imports, and renders Dear
// ImGui either into per-window Yore CSD canvases (via ONE shared WebGL2
// OffscreenCanvas) or a single fallback canvas.

import { createWasiShim, type WasiMutationEvent } from "./wasi-shim.ts";
import { WebGL2ImGuiRenderer } from "./webgl-imgui.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CACHE_NAME = "yore-aftertalk-v2";
const HOME_PREFIX = "/home/aftertalk/";
const WINDOW_DESC_BYTES = 48;

// Window flags bitmask in `CImGui_WasiWindowDesc.flags`
export const WASI_WIN_FLAG_POPUP = 1 << 0;
export const WASI_WIN_FLAG_MODAL = 1 << 1;
export const WASI_WIN_FLAG_TOOLTIP = 1 << 2;
export const WASI_WIN_FLAG_COLLAPSED = 1 << 3;
export const WASI_WIN_FLAG_FOCUSED = 1 << 4;
export const WASI_WIN_FLAG_NO_TASKBAR = 1 << 5;

// Exact Dear ImGui v1.93.1 ImGuiKey enum values (`imgui.h`)
const KEY_MAP: Readonly<Record<string, number>> = {
  Tab: 512,
  ArrowLeft: 513,
  ArrowRight: 514,
  ArrowUp: 515,
  ArrowDown: 516,
  PageUp: 517,
  PageDown: 518,
  Home: 519,
  End: 520,
  Insert: 521,
  Delete: 522,
  Backspace: 523,
  Space: 524,
  Enter: 525,
  Escape: 526,
  ControlLeft: 527,
  ShiftLeft: 528,
  AltLeft: 529,
  MetaLeft: 530,
  ControlRight: 531,
  ShiftRight: 532,
  AltRight: 533,
  MetaRight: 534,
  ContextMenu: 535,
  Digit0: 536,
  Digit1: 537,
  Digit2: 538,
  Digit3: 539,
  Digit4: 540,
  Digit5: 541,
  Digit6: 542,
  Digit7: 543,
  Digit8: 544,
  Digit9: 545,
  KeyA: 546,
  KeyB: 547,
  KeyC: 548,
  KeyD: 549,
  KeyE: 550,
  KeyF: 551,
  KeyG: 552,
  KeyH: 553,
  KeyI: 554,
  KeyJ: 555,
  KeyK: 556,
  KeyL: 557,
  KeyM: 558,
  KeyN: 559,
  KeyO: 560,
  KeyP: 561,
  KeyQ: 562,
  KeyR: 563,
  KeyS: 564,
  KeyT: 565,
  KeyU: 566,
  KeyV: 567,
  KeyW: 568,
  KeyX: 569,
  KeyY: 570,
  KeyZ: 571,
  F1: 572,
  F2: 573,
  F3: 574,
  F4: 575,
  F5: 576,
  F6: 577,
  F7: 578,
  F8: 579,
  F9: 580,
  F10: 581,
  F11: 582,
  F12: 583,
  Quote: 596,
  Comma: 597,
  Minus: 598,
  Period: 599,
  Slash: 600,
  Semicolon: 601,
  Equal: 602,
  BracketLeft: 603,
  Backslash: 604,
  BracketRight: 605,
  Backquote: 606,
  NumpadEnter: 627,
};

interface AfterTalkGuiExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  wasi_gui_alloc: (size: number) => number;
  wasi_gui_free: (ptr: number) => void;
  wasi_gui_register_asset: (pPtr: number, pLen: number, dPtr: number, dLen: number) => void;
  wasi_gui_register_icon_rgba: (
    nPtr: number,
    nLen: number,
    w: number,
    h: number,
    rPtr: number,
    rLen: number,
  ) => void;
  wasi_gui_init: (w: number, h: number, dpr: number, dark: number, macOS: number) => void;
  wasi_gui_frame: (dt: number, w: number, h: number, dpr: number) => number;
  wasi_gui_mouse_pos: (x: number, y: number) => void;
  wasi_gui_mouse_button: (btn: number, down: number) => void;
  wasi_gui_mouse_wheel: (dx: number, dy: number) => void;
  wasi_gui_key: (key: number, down: number) => void;
  wasi_gui_mod: (ctrl: number, shift: number, alt: number, meta: number) => void;
  wasi_gui_text: (ptr: number, len: number) => void;
  wasi_gui_set_clipboard_cache: (ptr: number, len: number) => void;
  wasi_gui_set_dark_mode?: (dark: number) => void;
  wasi_gui_set_appearance_mode?: (mode: number) => void;
  wasi_gui_set_focused?: (focused: number) => void;
  wasi_gui_set_lan_mode?: (enabled: number) => void;
  wasi_gui_set_p2p_autostart?: (enabled: number) => void;
  // Multi-window WASI ABI (optional — gracefully falls back when absent)
  wasi_gui_get_windows_packet?: () => number;
  wasi_gui_focus_window?: (id: number) => void;
  wasi_gui_set_window_pos?: (id: number, x: number, y: number) => void;
  wasi_gui_close_window?: (id: number) => number;
  wasi_gui_set_work_area?: (x: number, y: number, w: number, h: number) => void;
  wasi_gui_file_picker_add_file?: (
    reqId: number,
    nPtr: number,
    nLen: number,
    dPtr: number,
    dLen: number,
  ) => void;
  wasi_gui_file_picker_complete?: (reqId: number) => void;
  wasi_gui_complete_image_decode?: (
    reqId: number,
    w: number,
    h: number,
    rPtr: number,
    rLen: number,
  ) => void;
  aftertalk_eth_mac?: (outPtr: number) => number;
  aftertalk_eth_rx?: (ptr: number, len: number) => void;
  aftertalk_trigger_nbp_refresh?: () => void;
  aftertalk_open_chooser?: () => void;
  aftertalk_open_printers?: () => void;
  aftertalk_demo_shutdown?: () => void;
  aftertalk_yorefs_sync_mounts?: (ptr: number, len: number) => void;
  aftertalk_yorefs_mount_complete?: (reqId: number, ok: number, mPtr: number, mLen: number) => void;
  aftertalk_vnet_on_tcp_connected?: (connId: number, ok: number) => void;
  aftertalk_vnet_on_tcp_data?: (connId: number, ptr: number, len: number) => void;
  aftertalk_vnet_on_tcp_close?: (connId: number, isErr: number) => void;
  aftertalk_vnet_on_udp_data?: (
    sockId: number,
    hPtr: number,
    hLen: number,
    srcPort: number,
    dPtr: number,
    dLen: number,
  ) => void;
  aftertalk_vnet_on_http_fetch_done?: (
    reqId: number,
    status: number,
    ctPtr: number,
    ctLen: number,
    bPtr: number,
    bLen: number,
    ePtr: number,
    eLen: number,
  ) => void;
  aftertalk_p2p_set_identity?: (ptr: number, len: number) => void;
  aftertalk_p2p_on_state_json?: (ptr: number, len: number) => void;
  aftertalk_p2p_on_inbox_json?: (ptr: number, len: number) => void;
}

export interface WorkerMountSummary {
  readonly path: string;
  readonly volume: string;
  readonly server: string;
  readonly address: string;
  readonly readOnly: boolean;
}

export interface WorkerPersistedXattr {
  readonly name: string;
  readonly bytes: ArrayBuffer;
}

export interface WorkerPersistedNode {
  readonly relPath: string;
  readonly isDir: boolean;
  readonly bytes?: ArrayBuffer;
  readonly xattrs: readonly WorkerPersistedXattr[];
}

export interface ParsedWasiWindow {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly flags: number;
  readonly title: string;
  readonly listIndices: readonly number[];
  readonly zOrder: number;
}

type ToWorkerMsg =
  | {
      readonly type: "init";
      readonly multiWindow: boolean;
      readonly canvas?: OffscreenCanvas;
      readonly width: number;
      readonly height: number;
      readonly workX: number;
      readonly workY: number;
      readonly workW: number;
      readonly workH: number;
      readonly dpr: number;
      readonly darkMode: boolean;
      readonly isMacOS: boolean;
      readonly displayPaced: boolean;
      readonly baseUrl: string;
      readonly storageSeed: Record<string, string>;
      readonly mounts: readonly WorkerMountSummary[];
      readonly persistedNodes: readonly WorkerPersistedNode[];
      readonly p2pIdentityJson: string | null;
      readonly autoStartP2P: boolean;
    }
  | {
      readonly type: "view-canvas";
      readonly winId: number;
      readonly canvas: OffscreenCanvas;
      readonly displayPaced: boolean;
    }
  | {
      readonly type: "single-canvas";
      readonly canvas: OffscreenCanvas;
      readonly width: number;
      readonly height: number;
      readonly dpr: number;
      readonly displayPaced: boolean;
    }
  | {
      readonly type: "resize";
      readonly width: number;
      readonly height: number;
      readonly dpr: number;
    }
  | {
      readonly type: "work-area";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly dpr: number;
    }
  | { readonly type: "frame-due" }
  | { readonly type: "dark-mode"; readonly dark: boolean }
  | { readonly type: "focus"; readonly focused: boolean }
  | { readonly type: "focus-window"; readonly id: number }
  | { readonly type: "set-window-pos"; readonly id: number; readonly x: number; readonly y: number }
  | { readonly type: "close-window"; readonly id: number }
  | { readonly type: "mouse-move"; readonly x: number; readonly y: number }
  | {
      readonly type: "mouse-button";
      readonly button: number;
      readonly down: boolean;
      readonly x: number;
      readonly y: number;
      readonly ctrl: boolean;
      readonly shift: boolean;
      readonly alt: boolean;
      readonly meta: boolean;
    }
  | { readonly type: "wheel"; readonly dx: number; readonly dy: number }
  | {
      readonly type: "key";
      readonly down: boolean;
      readonly code: string;
      readonly key: string;
      readonly ctrl: boolean;
      readonly shift: boolean;
      readonly alt: boolean;
      readonly meta: boolean;
      readonly clipboard?: string;
    }
  | { readonly type: "eth-rx"; readonly frame: ArrayBuffer }
  | { readonly type: "yorefs-sync-mounts"; readonly mounts: readonly WorkerMountSummary[] }
  | {
      readonly type: "yorefs-mount-complete";
      readonly reqId: number;
      readonly ok: boolean;
      readonly message: string;
    }
  | {
      readonly type: "file-picked";
      readonly reqId: number;
      readonly files: ReadonlyArray<{ readonly name: string; readonly bytes: ArrayBuffer }>;
    }
  | { readonly type: "tcp-connected"; readonly connId: number; readonly ok: boolean }
  | { readonly type: "tcp-data"; readonly connId: number; readonly bytes: ArrayBuffer }
  | { readonly type: "tcp-close"; readonly connId: number; readonly isError: boolean }
  | {
      readonly type: "udp-data";
      readonly sockId: number;
      readonly host: string;
      readonly port: number;
      readonly bytes: ArrayBuffer;
    }
  | { readonly type: "p2p-state"; readonly json: string }
  | { readonly type: "p2p-inbox"; readonly json: string }
  | { readonly type: "action"; readonly name: "chooser" | "printers" | "refresh" }
  | { readonly type: "shutdown" };

interface WorkerGlobal {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<ToWorkerMsg>) => void) | null;
}

const workerScope = self as unknown as WorkerGlobal;

function post(msg: unknown, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

interface ViewCanvasSlot {
  readonly canvas: OffscreenCanvas;
  readonly ctx2d: OffscreenCanvasRenderingContext2D;
  readonly displayPaced: boolean;
}

interface TrackedWinState {
  x: number;
  y: number;
  w: number;
  h: number;
  flags: number;
  title: string;
  zOrder: number;
}

/** Parses `CImGui_WasiWindowsHeader` + `CImGui_WasiWindowDesc[]` from WASM memory. */
export function parseWasiWindowsPacket(buffer: ArrayBuffer, packetPtr: number): ParsedWasiWindow[] {
  if (!packetPtr) return [];
  const dv = new DataView(buffer);
  const windowCount = dv.getUint32(packetPtr + 0, true);
  const windowsPtr = dv.getUint32(packetPtr + 4, true);
  const listIndicesCount = dv.getUint32(packetPtr + 8, true);
  const listIndicesPtr = dv.getUint32(packetPtr + 12, true);
  if (windowCount === 0 || !windowsPtr) return [];

  const out: ParsedWasiWindow[] = [];
  for (let i = 0; i < windowCount; i++) {
    const off = windowsPtr + i * WINDOW_DESC_BYTES;
    const id = dv.getUint32(off + 0, true);
    const x = dv.getFloat32(off + 4, true);
    const y = dv.getFloat32(off + 8, true);
    const w = dv.getFloat32(off + 12, true);
    const h = dv.getFloat32(off + 16, true);
    const flags = dv.getUint32(off + 20, true);
    const titlePtr = dv.getUint32(off + 24, true);
    const titleLen = dv.getUint32(off + 28, true);
    const listIdxOffset = dv.getUint32(off + 32, true);
    const listIdxCount = dv.getUint32(off + 36, true);
    const zOrder = dv.getUint32(off + 40, true);

    if (w < 1 || h < 1) continue;

    const title =
      titlePtr && titleLen > 0 ? decoder.decode(new Uint8Array(buffer, titlePtr, titleLen)) : "";

    const listIndices: number[] = [];
    if (listIndicesPtr && listIdxCount > 0 && listIdxOffset + listIdxCount <= listIndicesCount) {
      for (let j = 0; j < listIdxCount; j++) {
        listIndices.push(dv.getUint32(listIndicesPtr + (listIdxOffset + j) * 4, true));
      }
    }

    out.push({ id, x, y, w, h, flags, title, listIndices, zOrder });
  }
  return out;
}

async function openCacheSafe(): Promise<Cache | null> {
  try {
    if (typeof caches === "undefined") return null;
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchCorsCached(url: string, cache: Cache | null): Promise<Response> {
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit?.ok) return hit;
    } catch {
      /* ignore cache read error */
    }
  }
  const res = await fetch(url, { mode: "cors", credentials: "omit" });
  if (!res.ok) throw new Error(`HTTP ${String(res.status)} for ${url}`);
  if (cache) {
    try {
      await cache.put(url, res.clone());
    } catch {
      /* ignore quota / opaque cache put error */
    }
  }
  return res;
}

async function decodeIconRgba(
  url: string,
  cache: Cache | null,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const res = await fetchCorsCached(url, cache);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const w = bmp.width;
  const h = bmp.height;
  const oc = new OffscreenCanvas(w, h);
  const ctx = oc.getContext("2d");
  if (!ctx) throw new Error("2D context unavailable for icon decode");
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const imgData = ctx.getImageData(0, 0, w, h);
  return {
    width: w,
    height: h,
    rgba: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
  };
}

async function fetchAssets(
  assetRoot: string,
  cache: Cache | null,
): Promise<{
  fonts: Array<{ path: string; bytes: Uint8Array }>;
  icons: Array<{ name: string; width: number; height: number; rgba: Uint8Array }>;
}> {
  const root = assetRoot.endsWith("/") ? assetRoot : `${assetRoot}/`;
  const [charcoal, geneva, manifestRes] = await Promise.all([
    fetchCorsCached(`${root}Fonts/Charcoal.ttf`, cache).then((r) => r.arrayBuffer()),
    fetchCorsCached(`${root}Fonts/Geneva.ttf`, cache).then((r) => r.arrayBuffer()),
    fetchCorsCached(`${root}icons-manifest.json`, cache),
  ]);
  const manifest = (await manifestRes.json()) as string[];
  const icons: Array<{ name: string; width: number; height: number; rgba: Uint8Array }> = [];
  await Promise.all(
    manifest.map(async (entry) => {
      try {
        const fileName = entry.endsWith(".png") ? entry : `${entry}.png`;
        const decoded = await decodeIconRgba(`${root}Icons/${fileName}`, cache);
        icons.push({ name: entry.replace(/\.png$/i, ""), ...decoded });
      } catch {
        /* non-fatal icon skip */
      }
    }),
  );
  return {
    fonts: [
      { path: "Fonts/Charcoal.ttf", bytes: new Uint8Array(charcoal) },
      { path: "Fonts/Geneva.ttf", bytes: new Uint8Array(geneva) },
    ],
    icons,
  };
}

async function fetchWasmBytes(wasmUrl: string, cache: Cache | null): Promise<ArrayBuffer> {
  if (cache) {
    try {
      const hit = await cache.match(wasmUrl);
      if (hit?.ok) {
        const cachedVer = hit.headers.get("etag") || hit.headers.get("last-modified") || "";
        let stale = false;
        if (cachedVer) {
          try {
            const head = await fetch(wasmUrl, {
              method: "HEAD",
              mode: "cors",
              credentials: "omit",
            });
            const remoteVer = head.headers.get("etag") || head.headers.get("last-modified") || "";
            if (head.ok && remoteVer && remoteVer !== cachedVer) stale = true;
          } catch {
            /* offline — use cached copy */
          }
        }
        if (!stale) {
          post({ type: "status", text: "Loading cached AfterTalk engine…" });
          return await hit.arrayBuffer();
        }
      }
    } catch {
      /* fall through to network */
    }
  }

  post({ type: "status", text: "Downloading AfterTalk WebAssembly engine…" });
  const res = await fetch(wasmUrl, { mode: "cors", credentials: "omit" });
  if (!res.ok) throw new Error(`Failed to fetch ${wasmUrl} (HTTP ${String(res.status)})`);

  const etag = res.headers.get("etag");
  const lastModified = res.headers.get("last-modified");
  const contentLength = Number(res.headers.get("content-length") || "0");
  if (!res.body) {
    return await res.arrayBuffer();
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastReported = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (loaded - lastReported >= 1_500_000) {
      lastReported = loaded;
      const mb = (loaded / (1024 * 1024)).toFixed(1);
      if (contentLength > 0) {
        const totalMb = (contentLength / (1024 * 1024)).toFixed(1);
        post({ type: "status", text: `Downloading AfterTalk (${mb} / ${totalMb} MB)…` });
      } else {
        post({ type: "status", text: `Downloading AfterTalk (${mb} MB)…` });
      }
    }
  }

  const total = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    total.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (cache) {
    try {
      const headers: Record<string, string> = { "content-type": "application/wasm" };
      if (etag) headers["etag"] = etag;
      if (lastModified) headers["last-modified"] = lastModified;
      await cache.put(wasmUrl, new Response(total, { headers }));
    } catch {
      /* ignore cache write failure */
    }
  }

  return total.buffer;
}

let singleCanvas: OffscreenCanvas | null = null;
let singleCtx2d: OffscreenCanvasRenderingContext2D | null = null;
let renderer: WebGL2ImGuiRenderer | null = null;
let wasmExports: AfterTalkGuiExports | null = null;
let wasmMemory: WebAssembly.Memory | null = null;
let multiWindowActive = false;
let waitingFallbackCanvas = false;
let logicalWidth = 960;
let logicalHeight = 640;
let workX = 0;
let workY = 0;
let workW = 960;
let workH = 640;
let dpr = 1;
let currentDarkMode = false;
let displayPaced = false;
let stopped = false;
const isStopped = () => stopped;
let rafId = 0;
let fallbackTimerId: ReturnType<typeof setTimeout> | null = null;
let lastTime = 0;
let lastCursor = -1;
let nextTcpConnId = 1;
let nextUdpSockId = 1;
let primaryAssigned = false;
const storageCache = new Map<string, string>();
const viewSlots = new Map<number, ViewCanvasSlot>();
const trackedWindows = new Map<number, TrackedWinState>();

function readUTF8(ptr: number, len: number): string {
  if (!ptr || len <= 0 || !wasmMemory) return "";
  return decoder.decode(new Uint8Array(wasmMemory.buffer, ptr, len));
}

function withWasmBytes<T>(bytes: Uint8Array, fn: (ptr: number, len: number) => T): T {
  const ex = wasmExports;
  const mem = wasmMemory;
  if (!ex || !mem) throw new Error("AfterTalkGUI wasm not initialized");
  const ptr = ex.wasi_gui_alloc(Math.max(1, bytes.byteLength));
  try {
    if (bytes.byteLength > 0) {
      new Uint8Array(mem.buffer, ptr, bytes.byteLength).set(bytes);
    }
    return fn(ptr, bytes.byteLength);
  } finally {
    ex.wasi_gui_free(ptr);
  }
}

function syncSingleCanvasBacking(): void {
  const bw = Math.max(1, Math.round(logicalWidth * dpr));
  const bh = Math.max(1, Math.round(logicalHeight * dpr));
  if (singleCanvas) {
    if (singleCanvas.width !== bw) singleCanvas.width = bw;
    if (singleCanvas.height !== bh) singleCanvas.height = bh;
  }
  if (singleCtx2d && renderer) {
    if (renderer.canvas.width !== bw) renderer.canvas.width = bw;
    if (renderer.canvas.height !== bh) renderer.canvas.height = bh;
  }
}

function anyViewDisplayPaced(): boolean {
  for (const slot of viewSlots.values()) {
    if (slot.displayPaced) return true;
  }
  return displayPaced;
}

function clearFallbackTimer(): void {
  if (fallbackTimerId !== null) {
    clearTimeout(fallbackTimerId);
    fallbackTimerId = null;
  }
}

function armMultiWindowFallbackTimer(): void {
  clearFallbackTimer();
  if (stopped || !multiWindowActive) return;
  // When display-paced, keep ticking at ~30Hz if no canvas has committed yet
  // (e.g., while secondary windows are mounting or all windows are hidden).
  fallbackTimerId = setTimeout(() => {
    fallbackTimerId = null;
    if (!stopped && multiWindowActive) renderOneFrame();
  }, 50);
}

function renderMultiWindowFrame(headerPtr: number): void {
  const ex = wasmExports;
  const mem = wasmMemory;
  const ren = renderer;
  if (!ex || !mem || !ren || !ex.wasi_gui_get_windows_packet) return;

  const meta = ren.readFrameMeta(mem.buffer, headerPtr);
  if (meta && meta.mouseCursor !== lastCursor) {
    lastCursor = meta.mouseCursor;
    post({ type: "cursor", cursor: lastCursor });
  }

  const pktPtr = ex.wasi_gui_get_windows_packet();
  const windows = parseWasiWindowsPacket(mem.buffer, pktPtr);
  const seen = new Set<number>();

  for (const win of windows) {
    seen.add(win.id);
    const isTransient =
      (win.flags & (WASI_WIN_FLAG_POPUP | WASI_WIN_FLAG_TOOLTIP | WASI_WIN_FLAG_NO_TASKBAR)) !== 0;
    const prev = trackedWindows.get(win.id);
    if (!prev) {
      const primary = !primaryAssigned && !isTransient;
      if (primary) primaryAssigned = true;
      trackedWindows.set(win.id, {
        x: win.x,
        y: win.y,
        w: win.w,
        h: win.h,
        flags: win.flags,
        title: win.title,
        zOrder: win.zOrder,
      });
      post({
        type: "view-open",
        id: win.id,
        x: win.x,
        y: win.y,
        w: win.w,
        h: win.h,
        flags: win.flags,
        title: win.title,
        zOrder: win.zOrder,
        primary,
      });
    } else if (
      Math.round(prev.x) !== Math.round(win.x) ||
      Math.round(prev.y) !== Math.round(win.y) ||
      Math.ceil(prev.w) !== Math.ceil(win.w) ||
      Math.ceil(prev.h) !== Math.ceil(win.h) ||
      prev.title !== win.title ||
      prev.flags !== win.flags ||
      prev.zOrder !== win.zOrder
    ) {
      prev.x = win.x;
      prev.y = win.y;
      prev.w = win.w;
      prev.h = win.h;
      prev.flags = win.flags;
      prev.title = win.title;
      prev.zOrder = win.zOrder;
      post({
        type: "view-geom",
        id: win.id,
        x: win.x,
        y: win.y,
        w: win.w,
        h: win.h,
        flags: win.flags,
        title: win.title,
        zOrder: win.zOrder,
      });
    }
  }

  for (const oldId of trackedWindows.keys()) {
    if (!seen.has(oldId)) {
      trackedWindows.delete(oldId);
      viewSlots.delete(oldId);
      post({ type: "view-close", id: oldId });
    }
  }

  let committedAny = false;
  for (const win of windows) {
    const slot = viewSlots.get(win.id);
    if (!slot) continue;
    const rendered = ren.renderWindow(mem.buffer, headerPtr, {
      x: win.x,
      y: win.y,
      w: win.w,
      h: win.h,
      listIndices: win.listIndices,
    });
    if (!rendered) continue;
    if (slot.canvas.width !== rendered.fbWidth) slot.canvas.width = rendered.fbWidth;
    if (slot.canvas.height !== rendered.fbHeight) slot.canvas.height = rendered.fbHeight;
    slot.ctx2d.clearRect(0, 0, rendered.fbWidth, rendered.fbHeight);
    slot.ctx2d.drawImage(ren.canvas, 0, 0);
    if (slot.displayPaced) {
      post({ type: "frame-commit", winId: win.id });
      committedAny = true;
    }
  }

  if (anyViewDisplayPaced()) {
    if (!committedAny) armMultiWindowFallbackTimer();
    else clearFallbackTimer();
  }
}

function renderOneFrame(): void {
  if (stopped || waitingFallbackCanvas || !wasmExports || !wasmMemory || !renderer) return;
  const now = performance.now();
  const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000.0));
  lastTime = now;
  const headerPtr = wasmExports.wasi_gui_frame(dt, logicalWidth, logicalHeight, dpr);

  if (multiWindowActive) {
    renderMultiWindowFrame(headerPtr);
    return;
  }

  const meta = renderer.renderFrame(wasmMemory.buffer, headerPtr);
  if (singleCtx2d && singleCanvas) {
    singleCtx2d.clearRect(0, 0, singleCanvas.width, singleCanvas.height);
    singleCtx2d.drawImage(renderer.canvas, 0, 0);
  }
  if (meta && meta.mouseCursor !== lastCursor) {
    lastCursor = meta.mouseCursor;
    post({ type: "cursor", cursor: lastCursor });
  }
  if (displayPaced) {
    post({ type: "frame-commit", winId: 0 });
  }
}

function scheduleNextFrame(): void {
  if (stopped || waitingFallbackCanvas) return;
  if (multiWindowActive ? anyViewDisplayPaced() : displayPaced) return;
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    renderOneFrame();
    scheduleNextFrame();
  });
}

function syncYoreFSMounts(mounts: readonly WorkerMountSummary[]): void {
  if (!wasmExports?.aftertalk_yorefs_sync_mounts) return;
  const bytes = encoder.encode(JSON.stringify(mounts));
  withWasmBytes(bytes, (ptr, len) => {
    wasmExports?.aftertalk_yorefs_sync_mounts?.(ptr, len);
  });
}

function forwardVfsMutation(ev: WasiMutationEvent): void {
  if (!ev.path.startsWith(HOME_PREFIX)) return;
  const relPath = ev.path.slice(HOME_PREFIX.length);
  if (!relPath) return;
  if (ev.op === "write") {
    const copy = ev.bytes.slice();
    post({ type: "vfs-write", relPath, bytes: copy.buffer }, [copy.buffer]);
  } else if (ev.op === "delete") {
    post({ type: "vfs-delete", relPath });
  } else if (ev.op === "xattr") {
    if (ev.bytes === null) {
      post({ type: "vfs-xattr-delete", relPath, name: ev.name });
    } else {
      const copy = ev.bytes.slice();
      post({ type: "vfs-xattr-set", relPath, name: ev.name, bytes: copy.buffer }, [copy.buffer]);
    }
  } else {
    post({ type: "vfs-mkdir", relPath });
  }
}

async function boot(msg: Extract<ToWorkerMsg, { type: "init" }>): Promise<void> {
  logicalWidth = Math.max(320, Math.round(msg.width));
  logicalHeight = Math.max(240, Math.round(msg.height));
  workX = Math.round(msg.workX);
  workY = Math.round(msg.workY);
  workW = Math.max(320, Math.round(msg.workW));
  workH = Math.max(240, Math.round(msg.workH));
  dpr = Math.max(1, Math.min(3, msg.dpr || 1));
  currentDarkMode = msg.darkMode;
  displayPaced = msg.displayPaced;

  for (const [k, v] of Object.entries(msg.storageSeed)) {
    storageCache.set(k, v);
  }

  const wasi = createWasiShim({
    args: ["AfterTalkGUI"],
    onStdout: () => {},
    onStderr: (line) => {
      if (line.trim()) console.warn("[AfterTalkGUI stderr]", line);
    },
  });

  // Hydrate persisted user files, directories, native YoreFS `forks.rsrc`
  // (`com.apple.ResourceFork`), and `posix.xattrs` before `_initialize()`.
  for (const node of msg.persistedNodes) {
    const fullPath = `${HOME_PREFIX}${node.relPath}`;
    if (node.isDir) {
      wasi.mkdir(fullPath);
    } else {
      wasi.writeFile(fullPath, node.bytes ? new Uint8Array(node.bytes) : new Uint8Array(0));
    }
    for (const x of node.xattrs) {
      wasi.setXattr(fullPath, x.name, new Uint8Array(x.bytes));
    }
  }
  wasi.setMutationObserver(forwardVfsMutation);

  const aftertalkGuiImports: WebAssembly.ModuleImports = {
    wasi_imgui_create_texture(pixelsPtr: number, w: number, h: number, nearest: number): number {
      if (!wasmMemory || !renderer) return 0;
      const slice = new Uint8Array(wasmMemory.buffer, pixelsPtr, w * h * 4);
      return renderer.createTexture(slice, w, h, nearest !== 0);
    },
    wasi_imgui_update_texture(
      texId: number,
      pixelsPtr: number,
      fullW: number,
      fullH: number,
      rx: number,
      ry: number,
      rw: number,
      rh: number,
    ): void {
      if (!wasmMemory || !renderer) return;
      const slice = new Uint8Array(wasmMemory.buffer, pixelsPtr, fullW * fullH * 4);
      renderer.updateTexture(texId, slice, fullW, fullH, rx, ry, rw, rh);
    },
    wasi_imgui_destroy_texture(texId: number): void {
      renderer?.destroyTexture(texId);
    },
    wasi_imgui_set_clipboard(ptr: number, len: number): void {
      post({ type: "clipboard-set", text: readUTF8(ptr, len) });
    },
    wasi_gui_play_pcm_audio(
      samplesPtr: number,
      byteLen: number,
      sampleRate: number,
      channels: number,
      bitsPerSample: number,
    ): void {
      if (!samplesPtr || byteLen <= 0 || !wasmMemory) return;
      const copy = new Uint8Array(wasmMemory.buffer, samplesPtr, byteLen).slice();
      post(
        {
          type: "audio-pcm",
          bytes: copy.buffer,
          sampleRate,
          channels,
          bitsPerSample,
        },
        [copy.buffer],
      );
    },
    wasi_gui_stop_audio(): void {
      post({ type: "audio-stop" });
    },
    wasi_gui_download_file(
      namePtr: number,
      nameLen: number,
      dataPtr: number,
      dataLen: number,
    ): void {
      if (!wasmMemory) return;
      const name = readUTF8(namePtr, nameLen) || "download.bin";
      const copy =
        dataPtr && dataLen > 0
          ? new Uint8Array(wasmMemory.buffer, dataPtr, dataLen).slice()
          : new Uint8Array(0);
      post({ type: "download-file", name, bytes: copy.buffer }, [copy.buffer]);
    },
    wasi_gui_pick_files(reqId: number, multiple: number): void {
      post({ type: "pick-files", reqId: reqId >>> 0, multiple: multiple !== 0 });
    },
    wasi_gui_decode_image(reqId: number, dataPtr: number, dataLen: number): void {
      const id = reqId >>> 0;
      const bytes =
        wasmMemory && dataPtr && dataLen > 0
          ? new Uint8Array(wasmMemory.buffer, dataPtr, dataLen).slice()
          : new Uint8Array(0);
      void (async () => {
        try {
          if (bytes.byteLength === 0) throw new Error("empty");
          const bmp = await createImageBitmap(new Blob([bytes.buffer]));
          try {
            const maxDim = 2048;
            let w = bmp.width | 0;
            let h = bmp.height | 0;
            if (w > maxDim || h > maxDim) {
              const s = Math.min(maxDim / w, maxDim / h);
              w = Math.max(1, Math.round(w * s));
              h = Math.max(1, Math.round(h * s));
            }
            const oc = new OffscreenCanvas(w, h);
            const ctx = oc.getContext("2d");
            if (!ctx) throw new Error("no 2d context");
            ctx.drawImage(bmp, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            const rgba = new Uint8Array(
              imgData.data.buffer,
              imgData.data.byteOffset,
              imgData.data.byteLength,
            );
            withWasmBytes(rgba, (rPtr, rLen) => {
              wasmExports?.wasi_gui_complete_image_decode?.(id, w, h, rPtr, rLen);
            });
          } finally {
            bmp.close();
          }
        } catch {
          wasmExports?.wasi_gui_complete_image_decode?.(id, 0, 0, 0, 0);
        }
      })();
    },
    wasi_gui_open_url(ptr: number, len: number): void {
      const url = readUTF8(ptr, len);
      if (url) post({ type: "open-url", url });
    },
    wasi_gui_storage_get(keyPtr: number, keyLen: number, outPtr: number, outCap: number): number {
      if (!wasmMemory) return -1;
      const key = readUTF8(keyPtr, keyLen);
      const val = storageCache.get(key);
      if (val === undefined) return -1;
      const encoded = encoder.encode(val);
      const n = Math.min(outCap, encoded.length);
      new Uint8Array(wasmMemory.buffer, outPtr, n).set(encoded.subarray(0, n));
      return n;
    },
    wasi_gui_storage_set(keyPtr: number, keyLen: number, valPtr: number, valLen: number): void {
      const key = readUTF8(keyPtr, keyLen);
      const val = readUTF8(valPtr, valLen);
      storageCache.set(key, val);
      post({ type: "storage-set", key, value: val });
    },
    wasi_gui_log(level: number, ptr: number, len: number): void {
      const text = readUTF8(ptr, len);
      if (level >= 3) console.warn("[AfterTalkGUI]", text);
    },

    // Live EtherTalk Phase 2 Ethernet frame bridge to Yore's vnet
    aftertalk_eth_tx(framePtr: number, frameLen: number): void {
      if (!framePtr || frameLen < 14 || !wasmMemory) return;
      const copy = new Uint8Array(wasmMemory.buffer, framePtr, frameLen).slice();
      post({ type: "eth-tx", frame: copy.buffer }, [copy.buffer]);
    },

    // YoreFS AFP volume mount bridge
    aftertalk_yorefs_mount(reqId: number, jsonPtr: number, jsonLen: number): void {
      const id = reqId >>> 0;
      const raw = readUTF8(jsonPtr, jsonLen);
      let req: unknown = {};
      try {
        req = raw ? JSON.parse(raw) : {};
      } catch {
        req = {};
      }
      post({ type: "yorefs-mount", reqId: id, req });
    },
    aftertalk_yorefs_unmount(pathPtr: number, pathLen: number): void {
      const mountPath = readUTF8(pathPtr, pathLen);
      if (mountPath) post({ type: "yorefs-unmount", mountPath });
    },
    aftertalk_yorefs_reveal(pathPtr: number, pathLen: number): void {
      const mountPath = readUTF8(pathPtr, pathLen);
      if (mountPath) post({ type: "yorefs-reveal", mountPath });
    },

    // WASI VFS extended attributes (`com.apple.ResourceFork`, `com.apple.FinderInfo`, etc.)
    aftertalk_vfs_getxattr(
      pathPtr: number,
      pathLen: number,
      namePtr: number,
      nameLen: number,
      outPtr: number,
      outCap: number,
    ): number {
      if (outCap < 0) return -1;
      const path = readUTF8(pathPtr, pathLen);
      const name = readUTF8(namePtr, nameLen);
      if (!path || !name) return -1;
      const val = wasi.getXattr(path, name);
      if (val === null) return -1;
      if (outCap === 0) return val.byteLength;
      if (!outPtr || !wasmMemory) return -1;
      const n = Math.min(outCap, val.byteLength);
      if (n > 0) {
        new Uint8Array(wasmMemory.buffer, outPtr, n).set(val.subarray(0, n));
      }
      return n;
    },
    aftertalk_vfs_setxattr(
      pathPtr: number,
      pathLen: number,
      namePtr: number,
      nameLen: number,
      valPtr: number,
      valLen: number,
    ): number {
      if (valLen < 0) return -1;
      const path = readUTF8(pathPtr, pathLen);
      const name = readUTF8(namePtr, nameLen);
      if (!path || !name) return -1;
      const bytes =
        valPtr && valLen > 0 && wasmMemory
          ? new Uint8Array(wasmMemory.buffer, valPtr, valLen).slice()
          : new Uint8Array(0);
      return wasi.setXattr(path, name, bytes) ? 0 : -1;
    },
    aftertalk_vfs_removexattr(
      pathPtr: number,
      pathLen: number,
      namePtr: number,
      nameLen: number,
    ): number {
      const path = readUTF8(pathPtr, pathLen);
      const name = readUTF8(namePtr, nameLen);
      if (!path || !name) return -1;
      return wasi.removeXattr(path, name) ? 0 : -1;
    },
    aftertalk_vfs_listxattr(
      pathPtr: number,
      pathLen: number,
      outPtr: number,
      outCap: number,
    ): number {
      if (outCap < 0) return -1;
      const path = readUTF8(pathPtr, pathLen);
      if (!path) return -1;
      const names = wasi.listXattr(path);
      if (names === null) return -1;
      if (names.length === 0) return 0;
      const encoded = names.map((n) => encoder.encode(n));
      let total = 0;
      for (const b of encoded) total += b.byteLength + 1;
      if (outCap === 0) return total;
      if (!outPtr || !wasmMemory) return -1;
      const flat = new Uint8Array(total);
      let off = 0;
      for (const b of encoded) {
        flat.set(b, off);
        off += b.byteLength;
        flat[off++] = 0;
      }
      const n = Math.min(outCap, total);
      new Uint8Array(wasmMemory.buffer, outPtr, n).set(flat.subarray(0, n));
      return n;
    },

    // Virtual TCP/UDP/HTTP bridge over Yore's vnet
    aftertalk_vnet_tcp_listen(): number {
      return -1;
    },
    aftertalk_vnet_tcp_unlisten(): void {},
    aftertalk_vnet_tcp_connect(hostPtr: number, hostLen: number, port: number): number {
      const host = readUTF8(hostPtr, hostLen);
      if (!host) return -1;
      const connId = nextTcpConnId++;
      post({ type: "tcp-connect", connId, host, port });
      return connId;
    },
    aftertalk_vnet_tcp_send(connId: number, dataPtr: number, dataLen: number): number {
      if (!wasmMemory || !dataPtr || dataLen <= 0) return -1;
      const copy = new Uint8Array(wasmMemory.buffer, dataPtr, dataLen).slice();
      post({ type: "tcp-send", connId, bytes: copy.buffer }, [copy.buffer]);
      return dataLen;
    },
    aftertalk_vnet_tcp_close(connId: number): void {
      post({ type: "tcp-close", connId });
    },
    aftertalk_vnet_udp_open(): number {
      const sockId = nextUdpSockId++;
      post({ type: "udp-open", sockId });
      return sockId;
    },
    aftertalk_vnet_udp_send(
      sockId: number,
      hostPtr: number,
      hostLen: number,
      port: number,
      dataPtr: number,
      dataLen: number,
    ): number {
      if (!wasmMemory) return -1;
      const host = readUTF8(hostPtr, hostLen);
      if (!host) return -1;
      const copy =
        dataPtr && dataLen > 0
          ? new Uint8Array(wasmMemory.buffer, dataPtr, dataLen).slice()
          : new Uint8Array(0);
      post({ type: "udp-send", sockId, host, port, bytes: copy.buffer }, [copy.buffer]);
      return copy.byteLength;
    },
    aftertalk_vnet_udp_close(sockId: number): void {
      post({ type: "udp-close", sockId });
    },
    aftertalk_vnet_macip_register(): number {
      return 0;
    },
    aftertalk_vnet_macip_unregister(): void {},
    aftertalk_vnet_macip_tx(): number {
      return 0;
    },
    aftertalk_vnet_http_fetch(
      reqId: number,
      methodPtr: number,
      methodLen: number,
      urlPtr: number,
      urlLen: number,
    ): number {
      const method = readUTF8(methodPtr, methodLen) || "GET";
      const url = readUTF8(urlPtr, urlLen);
      if (!url) return -1;
      void (async () => {
        try {
          const res = await fetch(url, { method, mode: "cors", credentials: "omit" });
          const ct = res.headers.get("content-type") || "text/html; charset=utf-8";
          const body = new Uint8Array(await res.arrayBuffer());
          const ctBytes = encoder.encode(ct);
          const errBytes = new Uint8Array(0);
          withWasmBytes(ctBytes, (cPtr, cLen) => {
            withWasmBytes(body, (bPtr, bLen) => {
              withWasmBytes(errBytes, (ePtr, eLen) => {
                wasmExports?.aftertalk_vnet_on_http_fetch_done?.(
                  reqId,
                  res.status,
                  cPtr,
                  cLen,
                  bPtr,
                  bLen,
                  ePtr,
                  eLen,
                );
              });
            });
          });
        } catch (err) {
          const ctBytes = encoder.encode("text/plain");
          const empty = new Uint8Array(0);
          const errBytes = encoder.encode(err instanceof Error ? err.message : String(err));
          withWasmBytes(ctBytes, (cPtr, cLen) => {
            withWasmBytes(empty, (bPtr, bLen) => {
              withWasmBytes(errBytes, (ePtr, eLen) => {
                wasmExports?.aftertalk_vnet_on_http_fetch_done?.(
                  reqId,
                  502,
                  cPtr,
                  cLen,
                  bPtr,
                  bLen,
                  ePtr,
                  eLen,
                );
              });
            });
          });
        }
      })();
      return 0;
    },

    // WebRTC + Nostr AppleTalk P2P bridge (handled on main thread by BrowserP2PBridge)
    aftertalk_p2p_start(cfgPtr: number, cfgLen: number): void {
      post({ type: "p2p-start", json: readUTF8(cfgPtr, cfgLen) });
    },
    aftertalk_p2p_update_config(cfgPtr: number, cfgLen: number): void {
      post({ type: "p2p-update-config", json: readUTF8(cfgPtr, cfgLen) });
    },
    aftertalk_p2p_stop(): void {
      post({ type: "p2p-stop" });
    },
    aftertalk_p2p_action(actionPtr: number, actionLen: number): void {
      post({ type: "p2p-action", json: readUTF8(actionPtr, actionLen) });
    },
    aftertalk_p2p_accept_signal(codePtr: number, codeLen: number): void {
      post({ type: "p2p-accept-signal", code: readUTF8(codePtr, codeLen) });
    },

    // Optional browser-only bridges (graceful no-ops inside Yore sandbox)
    wasi_fs_is_supported(): number {
      return 0;
    },
    wasi_fs_request(): void {},
    aftertalk_ana_audio_start_capture(): number {
      return 0;
    },
    aftertalk_ana_audio_stop_capture(): void {},
    aftertalk_ana_audio_start_playback(): number {
      return 0;
    },
    aftertalk_ana_audio_tx_pcm(): void {},
    aftertalk_ana_audio_stop_playback(): void {},
    aftertalk_print_job_received(): void {},
    aftertalk_print_job_open(): void {},
    aftertalk_serial_is_supported(): number {
      return 0;
    },
    aftertalk_serial_open(): number {
      return 0;
    },
    aftertalk_serial_tx(): void {},
    aftertalk_serial_close(): void {},
    aftertalk_tashtalk_open(): number {
      return 0;
    },
    aftertalk_tashtalk_close(): void {},
  };

  const base = msg.baseUrl.endsWith("/") ? msg.baseUrl : `${msg.baseUrl}/`;
  const cache = await openCacheSafe();

  const [assets, wasmBytes] = await Promise.all([
    fetchAssets(`${base}assets/`, cache),
    fetchWasmBytes(`${base}AfterTalkGUI.wasm`, cache),
  ]);

  if (isStopped()) return;

  post({ type: "status", text: "Starting Swift + Dear ImGui + EtherTalk Phase 2…" });
  const instantiated = await WebAssembly.instantiate(wasmBytes, {
    wasi_snapshot_preview1: wasi.imports,
    aftertalk_gui: aftertalkGuiImports,
  });

  if (isStopped()) return;

  const exports = instantiated.instance.exports as unknown as AfterTalkGuiExports;
  wasmExports = exports;
  wasmMemory = exports.memory;
  wasi.setMemory(exports.memory);

  const supportsMultiWindow = typeof exports.wasi_gui_get_windows_packet === "function";
  multiWindowActive = msg.multiWindow && supportsMultiWindow;

  if (multiWindowActive) {
    // ONE shared transparent WebGL2 OffscreenCanvas used to render each
    // ImGui window sequentially and blit to its own Yore window canvas.
    renderer = new WebGL2ImGuiRenderer(new OffscreenCanvas(1, 1), { transparent: true });
  } else if (msg.canvas) {
    singleCanvas = msg.canvas;
    syncSingleCanvasBacking();
    renderer = new WebGL2ImGuiRenderer(singleCanvas, { transparent: false });
  } else {
    // Multi-window was requested, but this WASM binary doesn't export
    // `wasi_gui_get_windows_packet` yet: fall back gracefully to single-window.
    waitingFallbackCanvas = true;
    renderer = new WebGL2ImGuiRenderer(new OffscreenCanvas(1, 1), { transparent: false });
  }

  exports._initialize?.();

  for (const font of assets.fonts) {
    const pathBytes = encoder.encode(font.path);
    withWasmBytes(pathBytes, (pPtr, pLen) => {
      withWasmBytes(font.bytes, (dPtr, dLen) => {
        exports.wasi_gui_register_asset(pPtr, pLen, dPtr, dLen);
      });
    });
  }
  for (const icon of assets.icons) {
    const nameBytes = encoder.encode(icon.name);
    withWasmBytes(nameBytes, (nPtr, nLen) => {
      withWasmBytes(icon.rgba, (rPtr, rLen) => {
        exports.wasi_gui_register_icon_rgba(nPtr, nLen, icon.width, icon.height, rPtr, rLen);
      });
    });
  }

  exports.wasi_gui_set_lan_mode?.(1);
  exports.wasi_gui_set_p2p_autostart?.(msg.autoStartP2P ? 1 : 0);

  if (msg.p2pIdentityJson && exports.aftertalk_p2p_set_identity) {
    const idBytes = encoder.encode(msg.p2pIdentityJson);
    withWasmBytes(idBytes, (ptr, len) => {
      exports.aftertalk_p2p_set_identity?.(ptr, len);
    });
  }

  if (multiWindowActive) {
    exports.wasi_gui_set_work_area?.(workX, workY, workW, workH);
  } else {
    syncSingleCanvasBacking();
  }

  exports.wasi_gui_init(
    logicalWidth,
    logicalHeight,
    dpr,
    currentDarkMode ? 1 : 0,
    msg.isMacOS ? 1 : 0,
  );
  exports.wasi_gui_set_appearance_mode?.(currentDarkMode ? 2 : 1);

  let mac = "02:af:7a:00:00:01";
  if (exports.aftertalk_eth_mac) {
    const buf = new Uint8Array(6);
    withWasmBytes(buf, (ptr) => {
      const n = exports.aftertalk_eth_mac?.(ptr) ?? 0;
      if (n === 6 && wasmMemory) {
        const out = new Uint8Array(wasmMemory.buffer, ptr, 6);
        mac = Array.from(out)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(":");
      }
    });
  }

  syncYoreFSMounts(msg.mounts);

  lastTime = performance.now();
  post({ type: "ready", mac, multiWindow: multiWindowActive });

  if (waitingFallbackCanvas) {
    post({ type: "fallback-single-window" });
    return;
  }

  renderOneFrame();
  scheduleNextFrame();
}

workerScope.onmessage = (ev: MessageEvent<ToWorkerMsg>) => {
  const msg = ev.data;
  if (msg.type === "init") {
    void boot(msg).catch((err: unknown) => {
      post({ type: "error", message: err instanceof Error ? err.message : String(err) });
    });
    return;
  }

  if (msg.type === "shutdown") {
    stopped = true;
    clearFallbackTimer();
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    viewSlots.clear();
    trackedWindows.clear();
    try {
      wasmExports?.aftertalk_demo_shutdown?.();
    } catch {
      /* best-effort shutdown */
    }
    return;
  }

  if (stopped) return;

  if (msg.type === "resize") {
    logicalWidth = Math.max(320, Math.round(msg.width));
    logicalHeight = Math.max(240, Math.round(msg.height));
    dpr = Math.max(1, Math.min(3, msg.dpr || 1));
    if (!multiWindowActive) syncSingleCanvasBacking();
    return;
  }

  if (msg.type === "work-area") {
    workX = Math.round(msg.x);
    workY = Math.round(msg.y);
    workW = Math.max(320, Math.round(msg.width));
    workH = Math.max(240, Math.round(msg.height));
    dpr = Math.max(1, Math.min(3, msg.dpr || 1));
    if (multiWindowActive) {
      logicalWidth = workX + workW;
      logicalHeight = workY + workH;
      wasmExports?.wasi_gui_set_work_area?.(workX, workY, workW, workH);
    }
    return;
  }

  if (msg.type === "dark-mode") {
    currentDarkMode = msg.dark;
    wasmExports?.wasi_gui_set_dark_mode?.(msg.dark ? 1 : 0);
    wasmExports?.wasi_gui_set_appearance_mode?.(msg.dark ? 2 : 1);
    return;
  }

  if (msg.type === "view-canvas") {
    const ctx2d = msg.canvas.getContext("2d");
    if (!ctx2d) return;
    viewSlots.set(msg.winId, {
      canvas: msg.canvas,
      ctx2d,
      displayPaced: msg.displayPaced,
    });
    if (msg.displayPaced) {
      displayPaced = true;
    }
    if (wasmExports && multiWindowActive) {
      renderOneFrame();
      scheduleNextFrame();
    }
    return;
  }

  if (msg.type === "single-canvas") {
    singleCanvas = msg.canvas;
    singleCtx2d = singleCanvas.getContext("2d");
    logicalWidth = Math.max(320, Math.round(msg.width));
    logicalHeight = Math.max(240, Math.round(msg.height));
    dpr = Math.max(1, Math.min(3, msg.dpr || 1));
    displayPaced = msg.displayPaced;
    syncSingleCanvasBacking();
    waitingFallbackCanvas = false;
    if (wasmExports) {
      renderOneFrame();
      scheduleNextFrame();
    }
    return;
  }

  const ex = wasmExports;
  if (!ex) return;

  switch (msg.type) {
    case "frame-due":
      if (multiWindowActive ? anyViewDisplayPaced() : displayPaced) {
        clearFallbackTimer();
        renderOneFrame();
      }
      return;
    case "focus":
      ex.wasi_gui_set_focused?.(msg.focused ? 1 : 0);
      return;
    case "focus-window":
      ex.wasi_gui_focus_window?.(msg.id >>> 0);
      return;
    case "set-window-pos":
      ex.wasi_gui_set_window_pos?.(msg.id >>> 0, msg.x, msg.y);
      return;
    case "close-window":
      ex.wasi_gui_close_window?.(msg.id >>> 0);
      return;
    case "mouse-move":
      ex.wasi_gui_mouse_pos(msg.x, msg.y);
      return;
    case "mouse-button":
      ex.wasi_gui_mouse_pos(msg.x, msg.y);
      ex.wasi_gui_mod(msg.ctrl ? 1 : 0, msg.shift ? 1 : 0, msg.alt ? 1 : 0, msg.meta ? 1 : 0);
      ex.wasi_gui_mouse_button(msg.button, msg.down ? 1 : 0);
      return;
    case "wheel":
      ex.wasi_gui_mouse_wheel(msg.dx, msg.dy);
      return;
    case "key": {
      ex.wasi_gui_mod(msg.ctrl ? 1 : 0, msg.shift ? 1 : 0, msg.alt ? 1 : 0, msg.meta ? 1 : 0);
      if (msg.down && msg.clipboard !== undefined) {
        const clipBytes = encoder.encode(msg.clipboard);
        withWasmBytes(clipBytes, (ptr, len) => {
          ex.wasi_gui_set_clipboard_cache(ptr, len);
        });
      }
      const imguiKey = KEY_MAP[msg.code];
      if (imguiKey !== undefined) {
        ex.wasi_gui_key(imguiKey, msg.down ? 1 : 0);
      }
      if (msg.down && !msg.ctrl && !msg.meta && !msg.alt && msg.key.length === 1) {
        const textBytes = encoder.encode(msg.key);
        withWasmBytes(textBytes, (ptr, len) => {
          ex.wasi_gui_text(ptr, len);
        });
      }
      return;
    }
    case "eth-rx": {
      const frame = new Uint8Array(msg.frame);
      if (frame.byteLength >= 14 && ex.aftertalk_eth_rx) {
        withWasmBytes(frame, (ptr, len) => {
          ex.aftertalk_eth_rx?.(ptr, len);
        });
      }
      return;
    }
    case "yorefs-sync-mounts":
      syncYoreFSMounts(msg.mounts);
      return;
    case "yorefs-mount-complete": {
      const bytes = encoder.encode(msg.message);
      withWasmBytes(bytes, (ptr, len) => {
        ex.aftertalk_yorefs_mount_complete?.(msg.reqId >>> 0, msg.ok ? 1 : 0, ptr, len);
      });
      return;
    }
    case "file-picked": {
      for (const f of msg.files) {
        const nameBytes = encoder.encode(f.name);
        const dataBytes = new Uint8Array(f.bytes);
        withWasmBytes(nameBytes, (nPtr, nLen) => {
          withWasmBytes(dataBytes, (dPtr, dLen) => {
            ex.wasi_gui_file_picker_add_file?.(msg.reqId >>> 0, nPtr, nLen, dPtr, dLen);
          });
        });
      }
      ex.wasi_gui_file_picker_complete?.(msg.reqId >>> 0);
      return;
    }
    case "tcp-connected":
      ex.aftertalk_vnet_on_tcp_connected?.(msg.connId, msg.ok ? 1 : 0);
      return;
    case "tcp-data": {
      const data = new Uint8Array(msg.bytes);
      withWasmBytes(data, (ptr, len) => {
        ex.aftertalk_vnet_on_tcp_data?.(msg.connId, ptr, len);
      });
      return;
    }
    case "tcp-close":
      ex.aftertalk_vnet_on_tcp_close?.(msg.connId, msg.isError ? 1 : 0);
      return;
    case "udp-data": {
      const hostBytes = encoder.encode(msg.host);
      const data = new Uint8Array(msg.bytes);
      withWasmBytes(hostBytes, (hPtr, hLen) => {
        withWasmBytes(data, (dPtr, dLen) => {
          ex.aftertalk_vnet_on_udp_data?.(msg.sockId, hPtr, hLen, msg.port, dPtr, dLen);
        });
      });
      return;
    }
    case "p2p-state": {
      const bytes = encoder.encode(msg.json);
      withWasmBytes(bytes, (ptr, len) => {
        ex.aftertalk_p2p_on_state_json?.(ptr, len);
      });
      return;
    }
    case "p2p-inbox": {
      const bytes = encoder.encode(msg.json);
      withWasmBytes(bytes, (ptr, len) => {
        ex.aftertalk_p2p_on_inbox_json?.(ptr, len);
      });
      return;
    }
    case "action":
      if (msg.name === "chooser") ex.aftertalk_open_chooser?.();
      else if (msg.name === "printers") ex.aftertalk_open_printers?.();
      else ex.aftertalk_trigger_nbp_refresh?.();
      return;
  }
};
