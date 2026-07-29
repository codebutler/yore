// guest-main.ts — the engine half of the Wine worker split (issue #594): the
// whole vendored wine-assembly stack — wasm run loop, Win98Renderer, managed
// compositor, input mapping, guest C:\ — runs HERE, in one dedicated worker,
// so a busy (or wedged) guest can never jank the pc desktop. The main-thread
// shell (wine-worker-shell.ts) owns the pc windows and talks to us only
// through worker/protocol.ts messages; every canvas we paint is an
// OffscreenCanvas the shell transferred (transferControlToOffscreen).
//
// This is a straight port of wine-window.ts's boot flow + managed compositor
// (composeManaged/composeDropdown) + input mapping (wireViewInput) with the
// DOM halves replaced by protocol messages: cb-window mounts → view-open /
// canvas replies, setTitle → view-title, style.left/top → view-position, the
// body-mounted dropdown float → the transferred dropdownCanvas + dropdown
// messages, localStorage/window.open → storage-set / open-url (via
// worker/shim.ts), and the old debounced createVfsMirror → a synchronous
// write-through (#660: wrapVfsWriteThrough over a SyncVfsClient on msg.sab; the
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
  loadExeBytes,
  importSiblings,
  resolveDllSet,
  orderDllsByDeps,
  type WineExports,
} from "../wine-common.ts";
import { wrapLiveFs, type LiveGuestFs, type LiveFsHandle } from "../live-fs.ts";
import { SyncVfsClient } from "../../../kernel/wasi/futex.ts";
import {
  SyncSockClient,
  FIONBIO,
  INVALID_SOCKET,
  SOCKET_ERROR,
  FD,
  INADDR_NONE,
  dottedToAddr,
} from "./winsock.ts";
import { createWs2Api, writeHostent } from "./ws2-api.ts";
import { installWorkerShim } from "./shim.ts";
import { createWorkerAudio } from "./audio.ts";
import {
  HEARTBEAT_MS,
  type BootMessage,
  type CanvasMessage,
  type InputMessage,
  type MainToWorker,
  type WorkerToMain,
  type WineRunMode,
} from "./protocol.ts";

// The slice of the dedicated-worker global this module drives. Never use the
// bare globals: this file is ALSO compiled under the root tsconfig's dom lib,
// where importScripts doesn't exist.
interface WorkerScope {
  postMessage(msg: WorkerToMain, transfer?: Transferable[]): void;
  importScripts(...urls: string[]): void;
  location: { href: string };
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
   *  minimizes the pc window rather than closing it. */
  _minimized?: boolean;
  wasm?: { exports: WineExports } | null;
  wasmMemory?: unknown;
  _backCanvas?: OffscreenCanvas;
  _backCtx?: OffscreenCanvasRenderingContext2D;
  _dxFrameLayer?: { canvas: OffscreenCanvas } | null;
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
  drawWindow(win: GuestWin): void;
  _menuBarPos(win: GuestWin): { barX: number; barY: number; barH: number };
  _modalDialogHwnd(): number;
  _draggingWin: { win: GuestWin; pendingX: number; pendingY: number } | null;
  /** Live resize-edge drag — win.x/y/w/h update in place each move. */
  _resizingWin: { win: GuestWin } | null;
  _activeChildDraw: {
    canvas: OffscreenCanvas;
    ctx: OffscreenCanvasRenderingContext2D;
    ox: number;
    oy: number;
    hwnd: number;
  } | null;
  repaint(): void;
  invalidate(hwnd: number): void;
  handleMouseDown(x: number, y: number, button: number, opts?: { doubleClick?: boolean }): void;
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
  hostCtx?: { vfs?: LiveGuestFs; lastUnimplemented?: string };
  _exeBytes?: Uint8Array;
  _exeName?: string;
  _exeUrl?: string;
  _extraArgs?: string;
  readString(ptr: number): string;
  logToUI(msg: string): void;
  init(canvas?: unknown): Promise<void>;
  loadDlls(dlls: Array<{ name: string; bytes: Uint8Array }>): Promise<void>;
  run(stepsPerSlice?: number): void;
  /** pc-local: host.js calls this between inner run chunks (freeze watchdog). */
  onSliceHeartbeat?: () => void;
  /** pc-local debug (settings.ts wineTreeDebug): periodic window-tree dump. */
  armWindowTreeDump?: () => void;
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
declare const Win98Renderer: new (canvas: OffscreenCanvas) => Renderer;
// lib/compile-wat.js (worker-only, loaded on a cold cache miss).
declare const compileWat: (
  loadSource: (f: string) => Promise<string>,
  opts: { tailCalls: boolean; sourceVersion: string },
) => Promise<Uint8Array<ArrayBuffer>>;

// One transferred pc-window canvas presenting one guest top-level window.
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
  lastX: number | null;
  lastY: number | null;
  /** The guest window is minimized (its pc window is in the taskbar). Kept so
   *  the minimize/restore edges are each narrated to the shell exactly once. */
  minimized: boolean;
}

export function createGuestMain(scope: unknown): (data: unknown) => void {
  const ws = scope as WorkerScope;
  const post = (msg: WorkerToMain, transfer?: Transferable[]): void =>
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
  /** This machine's name, for the guest's gethostname (pc's net-fs hostname). */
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
  // pc-clipboard text the shell forwarded (clipboard-host). See syncClipboardOnce.
  let clipWatch: ReturnType<typeof setInterval> | null = null;
  let clipLastSynced = "";
  let clipHostText = "";
  // Host-app focus (pc window group active). NC paint's active caption bit
  // gates on this — false when another pc app is frontmost.
  let hostAppActive = true;
  // Last guest frontmost top-level — compose diffs this so opening/closing a
  // dialog (Help → About) re-paints both captions (survivor goes active again).
  let lastFrontHwnd = 0;
  const views = new Map<number, View>();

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

  // #660 live filesystem: guest C:\ mutations to the exe's folder land in pc's
  // VFS synchronously (over msg.sab), and the Z:\ drive browses pc's /Home live
  // (over msg.hostSab) — each a SyncVfsClient blocked on Atomics.wait while the
  // shell's matching servicer runs the op. `flush()` drains still-open files on
  // exit/shutdown. See live-fs.ts.
  let liveFs: LiveFsHandle | null = null;

  // Wine usermode socket egress: winsock (ws2_32) → Wisp. Present only when the
  // Internet uplink was enabled at launch; the WAT's sock_* host imports (below)
  // are ALWAYS installed and fail cleanly when this is null. See winsock.ts.
  let sockClient: SyncSockClient | null = null;
  /** WSAAsyncSelect interest: fd → {hwnd, msg, events}. */
  const asyncSelect = new Map<number, { hwnd: number; msg: number; events: number }>();
  /** Set when sock_recv sees a speech PRIVMSG during sync FD dispatch — AddLine
   *  leaves a non-park "modal" EIP; re-park only then (never after NOTICE/JOIN). */
  let reparksAfterSpeechPrivmsg = false;
  /** Last NICK from Comic Chat (CIUserJoin uses case-sensitive strcmp). */
  let comicIrcNick = "ComicGuest";
  /** After LIST, arm one cooked-SAY inject once 366 is observed in recv. */
  let comicCookedSayArmed = false;
  let comicCookedSayFd = 0;
  /** Rate-limit CRT strncpy clamp logs. */
  let strncpyClampLogs = 0;

  /**
   * chat.exe statically links CRT strncpy. SplitHeight computes
   * nToCopy = end - m_str; when balloon layout is wrong that underflows
   * (~0xFFxxxxxx) and the CRT zero-pads for billions of iters, trashing
   * the heap. Clamp size at entry / pad, and skip the pad epilogue when
   * already mid-smash. Called from heartbeats / host_yield.
   */
  function clampComicChatStrncpy(): void {
    const ex = exports() as
      | (WineExports & {
          get_eip?: () => number;
          get_esp?: () => number;
          get_ecx?: () => number;
          get_image_base?: () => number;
          set_ecx?: (v: number) => void;
          set_eip?: (n: number) => void;
          set_eax?: (v: number) => void;
        })
      | null;
    if (!ex?.get_eip || !wine?.memory) return;
    const base = ex.get_image_base ? ex.get_image_base() >>> 0 : 0;
    if (!base) return;
    const eip = ex.get_eip() >>> 0;
    const fnLo = (base + 0x5afd0) >>> 0;
    const fnHi = (base + 0x5b0ce) >>> 0; // int3 after strncpy ret
    const padLo = (base + 0x5b0b7) >>> 0;
    const epi = (base + 0x5b0c6) >>> 0; // mov eax,[esp+10]; pops; ret
    const MAX = 4096;
    // SplitHeight @0x43c7c7 stores nToCopy before malloc/strncpy. Underflowed
    // end-m_str (~0xFFxxxxxx) or maxLines<=0 makes strncpy hang / smash the
    // heap — abort the split (return NULL) instead of trying to "fix" the copy.
    const splitStore = (base + 0x3c7c7) >>> 0;
    const splitCall = (base + 0x3c7f9) >>> 0;
    const splitRetNull = (base + 0x3c75e) >>> 0; // xor eax,eax; jmp epilogue
    const splitMaxLinesStore = (base + 0x3c748) >>> 0;
    try {
      if (
        typeof (ex as { get_ebp?: () => number }).get_ebp === "function" &&
        wine.memory &&
        typeof ex.set_eip === "function"
      ) {
        const ebp = (ex as unknown as { get_ebp: () => number }).get_ebp() >>> 0;
        const gBase =
          typeof (ex as { get_guest_base?: () => number }).get_guest_base === "function"
            ? (ex as { get_guest_base: () => number }).get_guest_base() >>> 0
            : 0x12000;
        const ebpWa = (ebp - base + gBase) >>> 0;
        const ebpUse = ebpWa < wine.memory.buffer.byteLength ? ebpWa : ebp;
        if (ebpUse >= 0x20 && ebpUse + 4 < wine.memory.buffer.byteLength) {
          const dvEarly = new DataView(wine.memory.buffer);
          // After idiv → [ebp-0x1c] = maxLines. <=0 → starts[maxLines-1] OOB.
          if (eip >= splitMaxLinesStore && eip < splitStore) {
            const maxLines = dvEarly.getInt32(ebpUse - 0x1c, true);
            // cb.wine.treeDebug: tally SplitHeight visits by (eip,maxLines) —
            // a "never fixed" hot pair here means the panel retry loop is
            // stuck recomputing the SAME failing split forever (see
            // panel.cpp AddLine's "discard panel, StartNewPanel, recurse").
            if ((globalThis as { _ccWineDbg?: boolean })._ccWineDbg) {
              const g = globalThis as unknown as { _ccSplitTally?: Map<string, number> };
              g._ccSplitTally ??= new Map();
              const k = `${eip.toString(16)} maxLines=${maxLines} ebp=${ebpUse.toString(16)}`;
              const n = (g._ccSplitTally.get(k) || 0) + 1;
              g._ccSplitTally.set(k, n);
              const total = [...g._ccSplitTally.values()].reduce((a, b) => a + b, 0);
              if (total === 1 || total % 200 === 0) {
                console.log(
                  "[wine-splithit]",
                  total,
                  JSON.stringify(
                    [...g._ccSplitTally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
                  ),
                );
              }
            }
            if (maxLines <= 0) {
              ex.set_eip(splitRetNull);
              if (strncpyClampLogs++ < 16) {
                console.warn(
                  "[wine-sock] SplitHeight maxLines<=0 → return NULL",
                  maxLines,
                  "eip",
                  eip.toString(16),
                );
              }
              return;
            }
          }
          if (eip >= splitStore && eip <= splitCall) {
            const localOff = ebpUse - 8;
            const nToCopy = dvEarly.getUint32(localOff, true);
            const nSigned = dvEarly.getInt32(localOff, true);
            if (nToCopy > MAX || nSigned < 0) {
              ex.set_eip(splitRetNull);
              if (strncpyClampLogs++ < 16) {
                console.warn(
                  "[wine-sock] SplitHeight bad nToCopy → return NULL",
                  nToCopy,
                  "signed",
                  nSigned,
                  "eip",
                  eip.toString(16),
                );
              }
              return;
            }
          }
        }
      }
    } catch {
      /* */
    }
    if (eip < fnLo || eip >= fnHi) return;
    if (typeof ex.get_ecx !== "function" || typeof ex.set_ecx !== "function") return;
    try {
      const esp = ex.get_esp ? ex.get_esp() >>> 0 : 0;
      const edi =
        typeof (ex as { get_edi?: () => number }).get_edi === "function"
          ? (ex as unknown as { get_edi: () => number }).get_edi() >>> 0
          : 0;
      let use = 0;
      let dv: DataView | null = null;
      const gBase =
        typeof (ex as { get_guest_base?: () => number }).get_guest_base === "function"
          ? (ex as { get_guest_base: () => number }).get_guest_base() >>> 0
          : 0x12000;
      if (esp && wine.memory) {
        const wa = (esp - base + gBase) >>> 0;
        use = wa < wine.memory.buffer.byteLength ? wa : esp;
        if (use + 0x20 < wine.memory.buffer.byteLength) {
          dv = new DataView(wine.memory.buffer);
        }
      }
      // Size arg: esp+0xc at entry; after push edi/esi/ebx → esp+0x18.
      if (dv) {
        const afterPushes = eip >= (base + 0x5afdb) >>> 0;
        const sizeOff = use + (afterPushes ? 0x18 : 0xc);
        const size = dv.getUint32(sizeOff, true);
        if (size > MAX) {
          const retAt = afterPushes ? use + 0xc : use;
          const retAddr = dv.getUint32(retAt, true);
          dv.setUint32(sizeOff, MAX, true);
          // Always try to clamp caller's [ebp-8] when ebp is a SplitHeight-like frame.
          if (typeof (ex as { get_ebp?: () => number }).get_ebp === "function") {
            const ebp = (ex as unknown as { get_ebp: () => number }).get_ebp() >>> 0;
            const ebpWa = (ebp - base + gBase) >>> 0;
            const ebpUse = ebpWa < wine.memory.buffer.byteLength ? ebpWa : ebp;
            if (ebpUse >= 8 && ebpUse < wine.memory.buffer.byteLength) {
              const localOff = ebpUse - 8;
              const nLocal = dv.getUint32(localOff, true);
              if (nLocal === size || nLocal > MAX) {
                dv.setUint32(localOff, Math.min(256, MAX), true);
                if (strncpyClampLogs++ < 16) {
                  console.warn(
                    "[wine-sock] clamp caller [ebp-8]",
                    nLocal,
                    "→",
                    256,
                    "ret",
                    retAddr.toString(16),
                  );
                }
              }
            }
          }
          if (strncpyClampLogs++ < 16) {
            console.warn(
              "[wine-sock] clamp CRT strncpy stack size",
              size,
              "→",
              MAX,
              "ret",
              retAddr.toString(16),
              "eip",
              eip.toString(16),
            );
          }
        }
        // SplitHeight keeps nToCopy in [ebp-8]. strncpy does not save ebp, so
        // ebp still names that frame — clamp the local too or strcpy/rest after
        // return still use the underflowed length (malloc of megabytes, hang).
        const retOff = use + (afterPushes ? 0xc : 0);
        const ret = dv.getUint32(retOff, true);
        if (
          (ret === (base + 0x3c7fe) >>> 0 || ret === (base + 0x3ca77) >>> 0) &&
          typeof (ex as { get_ebp?: () => number }).get_ebp === "function"
        ) {
          const ebp = (ex as unknown as { get_ebp: () => number }).get_ebp() >>> 0;
          const ebpWa = (ebp - base + gBase) >>> 0;
          const ebpUse = ebpWa < wine.memory.buffer.byteLength ? ebpWa : ebp;
          if (ebpUse >= 0x20 && ebpUse + 4 < wine.memory.buffer.byteLength) {
            const localOff = ebpUse - 8;
            const nToCopy = dv.getUint32(localOff, true);
            if (nToCopy > MAX) {
              // Prefer strlen(m_str) when readable; else a chat-line cap.
              let safe = 256;
              try {
                const thisPtr = dv.getUint32(ebpUse - 0x20, true);
                const thisWa = (thisPtr - base + gBase) >>> 0;
                const thisUse = thisWa < wine.memory.buffer.byteLength ? thisWa : thisPtr;
                const mStr = dv.getUint32(thisUse + 0x10, true);
                const strWa = (mStr - base + gBase) >>> 0;
                const strUse = strWa < wine.memory.buffer.byteLength ? strWa : mStr;
                const mem = new Uint8Array(wine.memory.buffer);
                let len = 0;
                while (len < MAX && strUse + len < mem.length && mem[strUse + len]) len++;
                safe = len;
              } catch {
                /* */
              }
              dv.setUint32(localOff, safe, true);
              if (size > MAX) dv.setUint32(sizeOff, safe, true);
              if (typeof ex.set_ecx === "function") {
                const ecxNow = ex.get_ecx() >>> 0;
                if (ecxNow > MAX) ex.set_ecx(safe);
              }
              if (strncpyClampLogs++ < 16) {
                console.warn("[wine-sock] clamp SplitHeight nToCopy", nToCopy, "→", safe);
              }
            }
          }
        }
      }
      const ecx = ex.get_ecx() >>> 0;
      if (ecx > MAX) {
        const inPad = eip >= padLo;
        // Mid-pad with a huge count: skip straight to the epilogue so we
        // don't keep zero-stomping past the malloc block.
        if (inPad && typeof ex.set_eip === "function") {
          ex.set_eip(epi);
          if (dv && typeof ex.set_eax === "function") {
            ex.set_eax(dv.getUint32(use + 0x10, true)); // original dst
          }
          if (strncpyClampLogs++ < 16) {
            console.warn(
              "[wine-sock] CRT strncpy pad abort → epi",
              "ecx",
              ecx,
              "edi",
              edi.toString(16),
            );
          }
          return;
        }
        ex.set_ecx(MAX);
        if (strncpyClampLogs++ < 16) {
          console.warn(
            "[wine-sock] clamp CRT strncpy ecx",
            ecx,
            "→",
            MAX,
            "eip",
            eip.toString(16),
            "edi",
            edi.toString(16),
          );
        }
        if (edi < 0x10000 && typeof ex.set_eip === "function") {
          const park =
            typeof (ex as { get_exit_park_thunk?: () => number }).get_exit_park_thunk === "function"
              ? (ex as unknown as { get_exit_park_thunk: () => number }).get_exit_park_thunk() >>> 0
              : 0;
          if (park) {
            console.warn("[wine-sock] CRT strncpy bad EDI — park", park.toString(16));
            ex.set_eip(park);
          }
        }
      }
    } catch {
      /* guest memory may detach on growth */
    }
  }

  /** Gateway/LAN dials that finish via connectLocalService (no ash/Wisp spawn). */
  function isFastLocalDial(host: string): boolean {
    const h = host.trim().toLowerCase();
    if (!h) return false;
    if (h === "localhost" || h.endsWith(".internal") || h.endsWith(".local")) return true;
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    // pc LAN is 10.0.2.0/24 (gateway 10.0.2.1); also loopback.
    return (a === 10 && b === 0 && c === 2) || a === 127;
  }

  function postSockEvent(fd: number, event: number, err = 0): void {
    const reg = asyncSelect.get(fd);
    if (!reg || !(reg.events & event)) return;
    // Real Winsock FD_READ is edge-triggered after unread data arrives.
    // Stale sock-notify (already drained) or a spurious edge with an empty
    // rx buffer must not reach Comic Chat: OnReceive writes startPtr[nRead]
    // without checking SOCKET_ERROR / WSAEWOULDBLOCK, so nRead=-1 corrupts
    // the IRC buffer and later AddLine/STOSD OOBs or hangs the sync park.
    if (event === 1 /* FD_READ */ && sockClient && !err) {
      const ready = sockClient.poll(fd);
      if (ready !== 1) {
        console.log("[wine-sock] skip empty FD_READ", fd, "poll", ready);
        return;
      }
    }
    const ex = exports() as
      | (WineExports & {
          send_message?: (hwnd: number, msg: number, wParam: number, lParam: number) => number;
          get_exit_park_thunk?: () => number;
          get_eip?: () => number;
        })
      | null;
    if (!ex?.post_message_q) return;
    // lParam = (error << 16) | FD_*  (WSAGETSELECTEVENT / WSAGETSELECTERROR)
    const lParam = ((err & 0xffff) << 16) | (event & 0xffff);
    const park = ex.get_exit_park_thunk ? ex.get_exit_park_thunk() >>> 0 : 0;
    const eip = ex.get_eip ? ex.get_eip() >>> 0 : 0;
    const atPark = !!(park && eip === park);
    const qBefore = ex.get_post_queue_count ? ex.get_post_queue_count() >>> 0 : -1;
    // Comic Chat soft-hold: after Chat Room List closes there is no MFC
    // DoModal pump — only ExitProcess-park. Posted FD_READ can sit behind a
    // full 64-slot queue (or never drain before the next edge). Sync-dispatch
    // while parked so OnReceive → recv actually runs. Never double-deliver:
    // Comic Chat's OnReceive writes startPtr[nRead] without checking
    // SOCKET_ERROR, so an empty-buffer FD_READ corrupts memory.
    if (atPark && typeof ex.send_message === "function") {
      console.log(
        "[wine-sock] sync FD notify (park)",
        fd,
        event,
        "hwnd",
        reg.hwnd,
        "msg",
        reg.msg,
        "q",
        qBefore,
      );
      try {
        const eip0 = ex.get_eip ? ex.get_eip() >>> 0 : 0;
        const t0 = Date.now();
        // Heartbeat while sync-dispatching: HostBot Join/Say can run for
        // seconds inside one SendMessage; without this the shell watchdog
        // shows "not responding" and the worker looks wedged.
        const beat = setInterval(() => {
          try {
            clampComicChatStrncpy();
            post({ type: "heartbeat" });
            const eip = ex.get_eip ? ex.get_eip() >>> 0 : 0;
            if (Date.now() - t0 > 800) {
              console.log(
                "[wine-sock] sync FD still running",
                fd,
                event,
                "ms",
                Date.now() - t0,
                "eip",
                eip.toString(16),
              );
            }
          } catch {
            /* */
          }
        }, 50);
        let ret = 0;
        try {
          ret = ex.send_message(reg.hwnd, reg.msg, fd, lParam);
        } finally {
          clearInterval(beat);
        }
        let eip1 = ex.get_eip ? ex.get_eip() >>> 0 : 0;
        const parkNow = ex.get_exit_park_thunk ? ex.get_exit_park_thunk() >>> 0 : 0;
        // AddLine → OnUpdate → UpdateWindow nests OnDraw inside this sync FD.
        // Blind set_eip(park) aborts mid-OnDraw (no mode-6 BitBlt; next paint
        // wedges). Finish the nested guest work with run() first, then park
        // so later FD_READ stays on the sync-at-park path. Re-park ONLY after
        // speech PRIVMSG — forcing park after NOTICE/JOIN aborts CIUserJoin.
        const exRun = ex as WineExports & {
          set_eip?: (eip: number) => void;
          set_ecx?: (v: number) => void;
          run?: (steps: number) => void;
          get_ecx?: () => number;
          get_edi?: () => number;
          get_image_base?: () => number;
        };
        if (reparksAfterSpeechPrivmsg && parkNow && eip1 !== parkNow) {
          const imgBase = exRun.get_image_base ? exRun.get_image_base() >>> 0 : 0x400000;
          // chat.exe CRT strncpy zero-pad loop (image+0x5b0b9). A corrupt
          // count spins here for billions of iters — clamp ECX to finish.
          const strncpyPadEip = (imgBase + 0x5b0b9) >>> 0;
          // Bogus EIP after a smashed strncpy ret — don't spin drain for seconds.
          const eipLooksGuest =
            (eip1 >= imgBase && eip1 < imgBase + 0x200000) || eip1 === strncpyPadEip;
          if (!eipLooksGuest) {
            console.warn(
              "[wine-sock] speech left bogus eip",
              eip1.toString(16),
              "— re-park immediately",
            );
            if (typeof exRun.set_eip === "function") exRun.set_eip(parkNow);
            eip1 = parkNow;
          } else {
            console.log(
              "[wine-sock] speech left non-park eip",
              eip1.toString(16),
              "— draining before re-park",
            );
            const finishT0 = Date.now();
            let slices = 0;
            let clamped = false;
            while (
              eip1 &&
              eip1 !== parkNow &&
              typeof exRun.run === "function" &&
              slices < 120 &&
              Date.now() - finishT0 < 12000
            ) {
              try {
                post({ type: "heartbeat" });
              } catch {
                /* */
              }
              if (eip1 === strncpyPadEip && typeof exRun.get_ecx === "function") {
                const ecx = exRun.get_ecx() >>> 0;
                const edi = exRun.get_edi ? exRun.get_edi() >>> 0 : 0;
                if (ecx > 0x100000 && typeof exRun.set_ecx === "function") {
                  console.warn(
                    "[wine-sock] clamp CRT strncpy pad ecx",
                    ecx,
                    "edi",
                    edi.toString(16),
                  );
                  // dec ecx; jnz — ecx=0 wraps to 0xFFFFFFFF and never exits.
                  // Leave one iteration so the loop falls through to the epilogue.
                  exRun.set_ecx(1);
                  clamped = true;
                }
              }
              exRun.run(250000);
              slices++;
              eip1 = ex.get_eip ? ex.get_eip() >>> 0 : 0;
              if (slices <= 3 || slices % 20 === 0 || clamped) {
                console.log(
                  "[wine-sock] drain slice",
                  slices,
                  "eip",
                  eip1.toString(16),
                  "ms",
                  Date.now() - finishT0,
                  clamped ? "clamped" : "",
                );
                clamped = false;
              }
            }
            if (eip1 !== parkNow && typeof exRun.set_eip === "function") {
              exRun.set_eip(parkNow);
              eip1 = ex.get_eip ? ex.get_eip() >>> 0 : parkNow;
              console.log(
                "[wine-sock] re-parked after speech PRIVMSG (forced)",
                eip1.toString(16),
                "slices",
                slices,
                "ms",
                Date.now() - finishT0,
              );
            } else {
              console.log(
                "[wine-sock] re-parked after speech PRIVMSG",
                eip1.toString(16),
                "slices",
                slices,
                "ms",
                Date.now() - finishT0,
              );
            }
          } // eipLooksGuest drain
        }
        reparksAfterSpeechPrivmsg = false;
        // NOTICE / non-speech FDs often leave EIP in MFC idle (not ExitProcess
        // park). Soft-hold has no pump there, so the next sock-inject falls
        // through to post_message_q and JOIN/353 never sync-dispatches —
        // puiSelf stays null and cooked PRIVMSG returns in ~2ms. Re-park once
        // send_message has returned (safe: CIUserJoin is not in flight).
        if (parkNow && eip1 !== parkNow && typeof exRun.set_eip === "function") {
          console.log(
            "[wine-sock] re-park after non-speech FD",
            eip1.toString(16),
            "→",
            parkNow.toString(16),
          );
          exRun.set_eip(parkNow);
          eip1 = parkNow;
        }
        console.log(
          "[wine-sock] sync FD notify done",
          fd,
          event,
          "ret",
          ret | 0,
          "eip",
          eip0.toString(16),
          "→",
          eip1.toString(16),
          "park",
          eip1 === parkNow,
          "ms",
          Date.now() - t0,
        );
        // Cooked SAY only InvalidateRects — OnDraw never nests under park.
        // Heartbeat-sync WM_PAINT PageViews so BitBlt mode 6 can run with
        // speech content (an earlier empty mode-6 blit must not skip this).
        // Cap nested send_message via _ccPaintChunkCap so soft-hold cannot
        // burn 64k+ chunks near the park thunk.
        const gFill = globalThis as typeof globalThis & { __comicPanesFilled?: boolean };
        const gCap = globalThis as typeof globalThis & { _ccPaintChunkCap?: number };
        if (
          gFill.__comicPanesFilled &&
          Date.now() - t0 < 500 &&
          (ret | 0) === 1 &&
          renderer &&
          typeof (ex as WineExports & { send_message?: Function }).send_message === "function"
        ) {
          gCap._ccPaintChunkCap = 800;
          (gCap as { _ccPaintChunkBase?: number })._ccPaintChunkBase =
            (globalThis as { _ccPaintChunks?: number })._ccPaintChunks || 0;
          (gCap as { _ccPaintCapLogged?: number })._ccPaintCapLogged = 0;
          try {
            const sendMsg = (
              ex as WineExports & {
                send_message: (h: number, m: number, w: number, l: number) => number;
                host_invalidate_hwnd?: (h: number) => void;
              }
            ).send_message;
            const invHwnd = (ex as WineExports & { host_invalidate_hwnd?: (h: number) => void })
              .host_invalidate_hwnd;
            const wins = Object.values(
              (
                renderer as {
                  windows?: Record<
                    string,
                    { hwnd?: number; className?: string; w?: number; h?: number; isChild?: boolean }
                  >;
                }
              ).windows || {},
            );
            const pageViews = wins
              .filter(
                (w) =>
                  w &&
                  w.isChild &&
                  /AfxFrameOrView/i.test(w.className || "") &&
                  (w.w || 0) >= 160 &&
                  (w.h || 0) >= 80,
              )
              .sort((a, b) => b.w! * b.h! - a.w! * a.h!);
            for (const pv of pageViews.slice(0, 2)) {
              const hw = (pv.hwnd || 0) >>> 0;
              if (!hw) continue;
              if (typeof invHwnd === "function") invHwnd(hw);
              const paintT0 = Date.now();
              let slices = 0;
              const beat = setInterval(() => {
                try {
                  post({ type: "heartbeat" });
                } catch {
                  /* */
                }
              }, 50);
              try {
                console.log("[wine-sock] sync PageView WM_PAINT after SAY", hw, `${pv.w}x${pv.h}`);
                sendMsg(hw, 0x000f, 0, 0);
                // Finish nested OnDraw if it left park — short budget.
                let eipP = ex.get_eip ? ex.get_eip() >>> 0 : 0;
                while (
                  parkNow &&
                  eipP &&
                  eipP !== parkNow &&
                  typeof exRun.run === "function" &&
                  slices < 20 &&
                  Date.now() - paintT0 < 2500
                ) {
                  exRun.run(50000);
                  slices++;
                  eipP = ex.get_eip ? ex.get_eip() >>> 0 : 0;
                }
                if (parkNow && eipP !== parkNow && typeof exRun.set_eip === "function") {
                  exRun.set_eip(parkNow);
                }
                console.log(
                  "[wine-sock] PageView paint done",
                  hw,
                  "slices",
                  slices,
                  "ms",
                  Date.now() - paintT0,
                  "blt6",
                  !!(globalThis as { _ccGotBlt6?: boolean })._ccGotBlt6,
                );
              } finally {
                clearInterval(beat);
              }
            }
          } catch (ePaint) {
            console.warn("[wine-sock] PageView paint after SAY failed", ePaint);
          } finally {
            gCap._ccPaintChunkCap = 0;
          }
        }
      } catch (e) {
        console.warn("[wine-sock] sync FD notify failed", e);
      }
      return;
    }
    const pushed = ex.post_message_q(reg.hwnd, reg.msg, fd, lParam) | 0;
    if (!pushed) {
      console.warn(
        "[wine-sock] FD notify DROPPED (post queue full)",
        fd,
        event,
        "hwnd",
        reg.hwnd,
        "q",
        qBefore,
      );
      if (typeof ex.send_message === "function") {
        try {
          ex.send_message(reg.hwnd, reg.msg, fd, lParam);
          console.log("[wine-sock] sync FD notify (queue-full fallback)", fd, event);
        } catch (e) {
          console.warn("[wine-sock] queue-full sync notify failed", e);
        }
      }
    } else if (event === 1 /* FD_READ */) {
      // Always log FD_READ posts (Comic Chat soft-hold diagnosis). Avoid
      // sockDbg() here — that helper is closed over installWinsockHosts below.
      console.log(
        "[wine-sock] post FD notify",
        fd,
        event,
        "hwnd",
        reg.hwnd,
        "msg",
        reg.msg,
        "q",
        qBefore,
        "→",
        qBefore >= 0 ? qBefore + 1 : "?",
      );
    }
  }

  const exports = (): WineExports | null => wine?.instance?.exports ?? null;

  // Clipboard bridge (worker half). The system EDIT control keeps ONE in-guest
  // plaintext buffer (patches/clipboard-exports.patch exposes it) shared by
  // Ctrl+C/X/V and the Edit menu's WM_COPY/WM_CUT/WM_PASTE — so syncing that
  // buffer, not the stubbed Win32 clipboard API, covers every editor
  // (notepad/wordpad/write/calc/…). A guest copy is posted out
  // (clipboard-copy → js/clipboard.ts on main); a pc copy the shell forwarded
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

  // localStorage["cb.wine.cursorDebug"]="1" (rides BootMessage): narrate the
  // whole cursor pipeline. `q` in the lines below is the guest post-queue
  // depth out of its hard 64-slot cap — at 64, posts (incl. WM_SETCURSOR)
  // are silently DROPPED.
  let cursorDebug = false;
  const cdbg = (...args: unknown[]): void => {
    if (cursorDebug) console.log("[wine-cursor:worker]", ...args);
  };

  // Comic Chat winsock flags — ALSO ride BootMessage (settings.ts
  // wineSockDebug/wineComicFakeJoin), same as cursorDebug above. A dedicated
  // Worker has no `globalThis.localStorage` (only Window does), so a direct
  // read inside this module always misses and silently falls back — that bug
  // meant comicFakeJoin was permanently stuck at its "true" default no matter
  // what localStorage["cb.wine.comicFakeJoin"] said, so the real-JOIN path
  // was never actually exercised by a flag flip. Set from msg in bootGuest.
  let sockDebugFlag = false;
  let comicFakeJoinFlag = true;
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

  const applyEffectiveCursor = (): void => postCursor(overrideCursor ?? baseCursor);

  // A guest SetCursor (app custom cursor, hourglass — or a WM_SETCURSOR echo
  // from defwndproc). Host-side hover already owns the frame/class cursors,
  // so echoes of those are dropped; anything else overrides the hover cursor
  // until the pointer reaches a region with a different one.
  function onGuestSetCursor(hcur: number): void {
    const name = cursorTokenForHandle(hcur);
    cdbg(`guest set_cursor(0x${(hcur >>> 0).toString(16)}) → ${name} q=${qDepth()}`);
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
        `hit ${lastHit} → ${hit} hwnd=0x${hitHwnd.toString(16)} ctrlClass=${ctrlClass} at (${gx},${gy}) q=${qDepth()}`,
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

  /** Frontmost visible top-level hwnd by guest zOrder (0 if none). */
  function frontTopLevelHwnd(): number {
    const r = renderer;
    if (!r) return 0;
    let best = 0;
    let bestZ = -1;
    for (const k of Object.keys(r.windows)) {
      const w = r.windows[k];
      if (!w || w.isChild || w.visible === false || w._minimized) continue;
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
      const w = r.windows[k];
      if (!w || w.isChild || w.visible === false) continue;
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
  }

  // ── Live filesystem (#660) ──────────────────────────────────────────────────

  /** Wire the guest's two live drives to pc's VFS. `exeSab` (when the exe folder
   *  is writable) backs C:\ write-through; `hostSab` backs the Z:\ → /Home live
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

  // ── Winsock → Wisp host imports ─────────────────────────────────────────────

  /** Install the ws2_32 host functions the patched WAT winsock handlers call
   *  (patches/winsock-wisp.patch). They always exist so the module instantiates;
   *  each fails cleanly (INVALID_SOCKET / SOCKET_ERROR) when no uplink is wired
   *  (`sockClient` null). Buffer args are `$g2w`-converted wasm offsets into the
   *  shared guest memory; we read/write it fresh each call (memory.grow detaches
   *  a cached view). See winsock.ts for the blocking-recv/heartbeat contract. */
  function installSocketImports(im: HostImports): void {
    const u8 = (): Uint8Array => new Uint8Array(wine!.memory!.buffer);
    const dv = (): DataView => new DataView(wine!.memory!.buffer);
    // Read a NUL-terminated ASCII string from a wasm offset. `.slice` (a copy),
    // NOT `.subarray`: guest memory is a SharedArrayBuffer and TextDecoder
    // rejects a shared-backed view ("must not be shared") — so a real EXE
    // calling inet_addr/gethostbyname would otherwise fail to start (#711; the
    // winsock WAN half was only ever proven at the servicer level, so no real
    // guest string ever reached this decode before).
    const cstr = (wa: number): string => {
      const mem = u8();
      let end = wa;
      while (end < mem.length && mem[end] !== 0) end++;
      return new TextDecoder().decode(mem.slice(wa, end));
    };

    im.host.sock_socket = (af: number, type: number, proto: number): number =>
      sockClient ? sockClient.socket(af, type, proto) : INVALID_SOCKET;

    im.host.sock_connect = (fd: number, sockaddrWa: number, _namelen: number): number => {
      if (!sockClient) return SOCKET_ERROR;
      const mem = u8();
      // sockaddr_in: sin_port @2 (network order / big-endian), sin_addr @4.
      const port = (mem[sockaddrWa + 2] << 8) | mem[sockaddrWa + 3];
      const sAddr =
        (mem[sockaddrWa + 4] |
          (mem[sockaddrWa + 5] << 8) |
          (mem[sockaddrWa + 6] << 16) |
          (mem[sockaddrWa + 7] << 24)) >>>
        0;
      const host = sockClient.hostForAddr(sAddr);
      console.log("[wine-sock] connect", fd, host, port, "addr", sAddr >>> 0);
      // Win32: WSAAsyncSelect puts the socket in non-blocking mode; connect()
      // normally returns WSAEWOULDBLOCK with completion via FD_CONNECT. Comic
      // Chat (and some Win16-era clients) treat ANY connect() SOCKET_ERROR as
      // "Cannot find a server named …" without checking WSAGetLastError — so
      // we always complete synchronously here. handle_connect posts FD_CONNECT
      // on success (PuTTY still needs that). The SAB CONNECT round is deferred
      // + heartbeated, so ash/Wisp spawn won't trip the freeze watchdog.
      const reg = asyncSelect.get(fd);
      if (reg && reg.events & FD.CONNECT) {
        console.log(
          "[wine-sock] connect sync (async-select)",
          host,
          port,
          "local",
          isFastLocalDial(host),
        );
      }
      return sockClient.connect(fd, host, port);
    };

    // Worker has no `localStorage` — sockDebugFlag rides BootMessage (set in
    // bootGuest from settings.ts wineSockDebug on the main thread).
    const sockDbg = (): boolean => sockDebugFlag;

    im.host.sock_send = (fd: number, bufWa: number, len: number): number => {
      if (!sockClient) return SOCKET_ERROR;
      const bytes = u8().slice(bufWa, bufWa + len);
      const n = sockClient.send(fd, bytes);
      try {
        const previewRaw = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 120)));
        const preview = previewRaw.replace(/\r/g, "\\r").replace(/\n/g, "\\n");
        if (sockDbg()) console.log("[wine-sock] send", fd, n, JSON.stringify(preview));
        // Comic Chat: after LIST (Chat Room List), inject a client-side JOIN
        // for the Connect dialog's channel. A server-pushed JOIN aborts the
        // debug build; sending JOIN as the guest keeps the state machine happy.
        // Delay past Go To (~2–3s) so JOIN does not race the room-list dialog.
        // Match on raw bytes — escaped preview lets \S+ swallow "\\r\\n" into
        // the nick (→ CIUserJoin peer path, puiSelf null, waf.avb).
        const nickSent = previewRaw.match(/^NICK\s+([^\s\r\n]+)/i);
        if (nickSent?.[1]) {
          comicIrcNick = nickSent[1].replace(/[^\w[\]\\`^{|}-]/g, "").slice(0, 32);
          if (comicIrcNick) console.log("[wine-sock] tracked NICK", JSON.stringify(comicIrcNick));
        }
        if (/^LIST\b/i.test(previewRaw) && sockClient) {
          const joinFd = fd;
          const enc = new TextEncoder();
          // Synthetic JOIN/353/366 + a cooked self-SAY used to stand in for a
          // real channel join, back when the Chat Room List's Go To button
          // could not be pressed. The client then believed it was in #lobby
          // while the Buzz proxy had never seen a JOIN from it — every real
          // PRIVMSG fanned out to "delivered 0" and the comic page could only
          // show the title panel. Go To is pressed for real now (see host.js)
          // and AddToMembersList's PE ret-patch is reverted (see
          // vendor/wine-demos/comic-chat/README.md), so the guest's own JOIN
          // path can run. comicFakeJoinFlag rides BootMessage (worker has no
          // localStorage — see the comment by its declaration above); default
          // true unless settings.ts wineComicFakeJoin() reads "0".
          const fakeJoin = comicFakeJoinFlag;
          comicCookedSayArmed = fakeJoin;
          comicCookedSayFd = joinFd;
          // Soft-hold often drops Buzz's real 322 before Chat Room List inserts
          // it — seed #lobby so host tryJoin sees GETITEMCOUNT>0 and can fill.
          setTimeout(() => {
            const nick = comicIrcNick || "ComicGuest";
            const list322 = enc.encode(
              `:buzz.internal 322 ${nick} #lobby 1 :Buzz lobby\r\n` +
                `:buzz.internal 323 ${nick} :End of /LIST\r\n`,
            );
            post({ type: "sock-inject-rx", fd: joinFd, bytes: list322 });
            console.log("[wine-sock] scheduled LIST-322 injectRecv", joinFd);
          }, 400);
          setTimeout(() => {
            // Do NOT client-JOIN Buzz here: its JOIN/353 fan-out races a second
            // 353 inject and re-enters CIUserJoin (ASSERT puiSelf==NULL → OOB).
            // Handshake only — cooked SAY is injected AFTER this FD returns.
            // Bundling SAY in the same OnReceive loses it when AddToMembersList
            // SEH-aborts the static recvBuff parse loop mid-353.
            const nick = comicIrcNick || "ComicGuest";
            const chan = "#lobby";
            const handshake = enc.encode(
              `:${nick}!${nick}@buzz.internal JOIN :${chan}\r\n` +
                `:buzz.internal 332 ${nick} ${chan} :Buzz room lobby\r\n` +
                `:buzz.internal 353 ${nick} = ${chan} :${nick}\r\n` +
                `:buzz.internal 366 ${nick} ${chan} :End of /NAMES list.\r\n`,
            );
            const injectWhenParked = (attempts: number, bytes: Uint8Array, tag: string) => {
              const ex = exports() as
                | (WineExports & {
                    get_exit_park_thunk?: () => number;
                    get_eip?: () => number;
                    set_eip?: (eip: number) => void;
                  })
                | null;
              const park = ex?.get_exit_park_thunk ? ex.get_exit_park_thunk() >>> 0 : 0;
              const eip = ex?.get_eip ? ex.get_eip() >>> 0 : 0;
              if (park && eip && eip !== park && typeof ex?.set_eip === "function") {
                if (attempts === 0 || attempts % 8 === 0) {
                  console.log(
                    "[wine-sock] park before inject",
                    tag,
                    eip.toString(16),
                    "attempt",
                    attempts,
                  );
                  ex.set_eip(park);
                }
              }
              const eip2 = ex?.get_eip ? ex.get_eip() >>> 0 : 0;
              if (!park || eip2 === park || attempts >= 30) {
                post({ type: "sock-inject-rx", fd: joinFd, bytes });
                console.log(
                  "[wine-sock] scheduled",
                  tag,
                  "injectRecv",
                  joinFd,
                  "eip",
                  (eip2 || 0).toString(16),
                  "park",
                  eip2 === park,
                  "attempts",
                  attempts,
                  "nick",
                  nick,
                );
                return;
              }
              setTimeout(() => injectWhenParked(attempts + 1, bytes, tag), 100);
            };
            if (fakeJoin) injectWhenParked(0, handshake, "join-echo+353");
          }, 4500);
        }
      } catch {
        /* ignore decode */
      }
      return n;
    };

    im.host.sock_recv = (fd: number, bufWa: number, len: number): number => {
      if (!sockClient) return SOCKET_ERROR;
      const { status, bytes } = sockClient.recv(fd, len);
      if (status < 0) {
        if (sockDbg())
          console.log("[wine-sock] recv", fd, "err", status, "nb", sockClient.isNonblocking(fd));
        return SOCKET_ERROR;
      }
      if (bytes.length) u8().set(bytes, bufWa);
      // Always log IRC traffic (Comic Chat soft-hold FD_READ diagnosis).
      // Worker has no localStorage — sockDbg() alone stays dark.
      try {
        const full = new TextDecoder().decode(bytes);
        const preview = full.slice(0, 160).replace(/\r/g, "\\r").replace(/\n/g, "\\n");
        if (sockDbg() || /PRIVMSG|JOIN|353|366/i.test(full)) {
          console.log("[wine-sock] recv", fd, status, JSON.stringify(preview));
        }
        // Real IRC speech only — Buzz NOTICE prose contains the word "PRIVMSG"
        // and must not arm speech re-park. Control comments are `:#…`; cooked
        // say is `:(#G…)` (paren before hash).
        if (/(?:^|[\r\n]):\S+!\S+@\S+\s+PRIVMSG\s+\S+\s+:(?!#)/i.test(full)) {
          reparksAfterSpeechPrivmsg = true;
        }
        // 353/AddToMembersList often SEH-aborts OnReceive before a bundled
        // PRIVMSG. Fire cooked SAY on a fresh FD after this sync dispatch.
        if (comicCookedSayArmed && /\b366\b/.test(full)) {
          comicCookedSayArmed = false;
          const sayFd = comicCookedSayFd || fd;
          const nick = comicIrcNick || "ComicGuest";
          const chan = "#lobby";
          const enc = new TextEncoder();
          const say = enc.encode(
            `:${nick}!${nick}@buzz.internal PRIVMSG ${chan} :` +
              "(#G000E000M1) hello from ComicGuest - chat lives!\r\n",
          );
          // After current send_message returns + re-parks (see non-speech path).
          const injectCookedSay = (attempts: number) => {
            const g = globalThis as typeof globalThis & { __comicPanesFilled?: boolean };
            if (!g.__comicPanesFilled && attempts < 80) {
              if (attempts === 0 || attempts % 10 === 0) {
                console.log("[wine-sock] waiting for pane fill before cooked SAY", "try", attempts);
              }
              setTimeout(() => injectCookedSay(attempts + 1), 250);
              return;
            }
            const ex = exports() as
              | (WineExports & {
                  get_exit_park_thunk?: () => number;
                  get_eip?: () => number;
                  set_eip?: (eip: number) => void;
                })
              | null;
            const park = ex?.get_exit_park_thunk ? ex.get_exit_park_thunk() >>> 0 : 0;
            const eip = ex?.get_eip ? ex.get_eip() >>> 0 : 0;
            if (park && eip !== park && typeof ex?.set_eip === "function") {
              console.log("[wine-sock] park before post-366 SAY", eip.toString(16));
              ex.set_eip(park);
            }
            post({ type: "sock-inject-rx", fd: sayFd, bytes: say });
            console.log(
              "[wine-sock] scheduled cooked self SAY injectRecv",
              sayFd,
              "after-366",
              "filled",
              !!g.__comicPanesFilled,
            );
          };
          setTimeout(() => injectCookedSay(0), 150);
        }
      } catch {
        if (sockDbg()) console.log("[wine-sock] recv", fd, status);
      }
      return status; // byte count, 0 = graceful EOF
    };

    im.host.sock_close = (fd: number): number => {
      sockClient?.close(fd);
      asyncSelect.delete(fd);
      return 0;
    };

    // gethostbyname: JS assigns a synthetic address and fills the hostent the
    // WAT pre-allocated (bufGuest = its guest address, bufWa = the same as a
    // wasm offset). Internal pointers are guest addresses (bufGuest + offset);
    // the struct writer is shared with gethostbyaddr (see ws2-api.ts).
    im.host.sock_gethostbyname = (nameWa: number, bufWa: number, bufGuest: number): number => {
      const name = cstr(nameWa);
      console.log(
        "[wine-sock] gethostbyname",
        JSON.stringify(name),
        "wa",
        nameWa,
        "client",
        !!sockClient,
      );
      if (!sockClient) return 0;
      // Dotted IPv4: return a real in_addr (not a synthetic 10.255.x.y) so
      // apps that compare inet_addr / gethostbyname results agree. Comic Chat
      // looks up the Connect server string and errors as "Cannot find a
      // server named …" on NULL.
      const dotted = dottedToAddr(name);
      const sAddr = dotted !== INADDR_NONE ? dotted : sockClient.assignAddr(name);
      if (!sAddr) return 0;
      writeHostent(wine!.memory!.buffer, bufWa, bufGuest, name, sAddr);
      return 1;
    };

    // Everything else in ws2_32 (issue #798) — gethostname, getsockopt,
    // FD_ISSET, getservby*/getprotoby*, gethostbyaddr, getaddrinfo, sendto/
    // recvfrom, the byte-order and last-error helpers — arrives through ONE
    // op-coded import so the hand-written WAT stays mechanical. All of the
    // logic (and its tests) live in ws2-api.ts.
    const ws2 = createWs2Api({
      mem: () => wine!.memory!.buffer,
      sock: () => sockClient,
      hostname: () => hostname,
    });
    im.host.sock_api = (
      op: number,
      a0: number,
      a1: number,
      a2: number,
      a3: number,
      a4: number,
    ): number => ws2(op, a0, a1, a2, a3, a4);

    im.host.sock_inet_addr = (cpWa: number): number => dottedToAddr(cstr(cpWa));

    im.host.sock_ioctl = (fd: number, cmd: number, argpWa: number): number => {
      if (!sockClient) return SOCKET_ERROR;
      // FIONBIO: *argp != 0 → non-blocking. Other commands accepted (no-op).
      if (cmd >>> 0 === FIONBIO >>> 0)
        sockClient.setNonblocking(fd, dv().getUint32(argpWa, true) !== 0);
      return 0;
    };

    im.host.sock_last_error = (): number => (sockClient ? sockClient.lastError() : 0);

    // WSAAsyncSelect(s, hWnd, wMsg, lEvent) — register interest; events=0 clears.
    // Real Winsock also forces non-blocking mode (PuTTY's FD_READ recv path
    // expects WSAEWOULDBLOCK when the buffer is empty).
    im.host.sock_async_select = (fd: number, hwnd: number, msg: number, events: number): number => {
      console.log(
        "[wine-sock] WSAAsyncSelect",
        fd,
        hwnd >>> 0,
        msg >>> 0,
        events >>> 0,
        "client",
        !!sockClient,
      );
      if (!sockClient) return SOCKET_ERROR;
      if (!events) {
        asyncSelect.delete(fd);
        return 0;
      }
      asyncSelect.set(fd, { hwnd: hwnd >>> 0, msg: msg >>> 0, events: events >>> 0 });
      sockClient.setNonblocking(fd, true);
      return 0;
    };

    // Post FD_* after a sync connect (called from WAT handle_connect).
    im.host.sock_post_event = (fd: number, event: number, err: number): void => {
      postSockEvent(fd, event >>> 0, err >>> 0);
    };

    // select: poll each readfd (a closed socket counts readable so recv returns
    // EOF); writable sockets are always ready. Blocks up to the timeval (NULL =
    // forever), yielding without CPU spin via the client's heartbeated idleWait.
    im.host.sock_select = (
      readWa: number,
      writeWa: number,
      exceptWa: number,
      timevalWa: number,
    ): number => {
      if (!sockClient) return SOCKET_ERROR;
      const readFds = readWa ? readFdSet(readWa) : [];
      const writeFds = writeWa ? readFdSet(writeWa) : [];
      let deadline = Infinity;
      if (timevalWa) {
        const t = dv();
        deadline =
          performance.now() +
          t.getInt32(timevalWa, true) * 1000 +
          t.getInt32(timevalWa + 4, true) / 1000;
      }
      for (;;) {
        const readReady = readFds.filter((fd) => sockClient!.poll(fd) !== 0);
        if (readReady.length || writeFds.length || performance.now() >= deadline) {
          if (readWa) writeFdSet(readWa, readReady);
          if (exceptWa) writeFdSet(exceptWa, []);
          return readReady.length + writeFds.length;
        }
        sockClient.idleWait(50);
      }
    };

    function readFdSet(wa: number): number[] {
      const t = dv();
      const count = Math.min(t.getUint32(wa, true), 64);
      const fds: number[] = [];
      for (let i = 0; i < count; i++) fds.push(t.getUint32(wa + 4 + i * 4, true));
      return fds;
    }
    function writeFdSet(wa: number, fds: number[]): void {
      const t = dv();
      t.setUint32(wa, fds.length, true);
      for (let i = 0; i < fds.length; i++) t.setUint32(wa + 4 + i * 4, fds[i], true);
    }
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
  // cb-windows it narrates view-open/geom/title/position/close and paints
  // into the transferred canvases.

  function compose(r: Renderer): void {
    const wins = Object.values(r.windows)
      .filter((w) => w.visible && !w.isChild && w.w > 0 && w.h > 0)
      .sort((a, b) => (a.zOrder || 0) - (b.zOrder || 0));

    const live = new Set<number>(wins.map((w) => w.hwnd));
    for (const win of wins) {
      r._syncWindowStyle(win);
      let view = views.get(win.hwnd);
      if (!view) {
        // If the primary's guest window just died (PuTTY config → terminal),
        // rebind it onto this hwnd instead of spawning a secondary pc window
        // that we'd immediately close. Avoids a mount race where the
        // secondary's async toolkit window survives the close/rebind.
        const zombiePrimary = [...views.values()].find(
          (v) => v.primary && !live.has(v.hwnd) && !r.windows[v.hwnd]?._minimized,
        );
        if (zombiePrimary) {
          const from = zombiePrimary.hwnd;
          views.delete(from);
          zombiePrimary.hwnd = win.hwnd;
          zombiePrimary.sized = false;
          zombiePrimary.lastTitle = null;
          zombiePrimary.lastX = null;
          zombiePrimary.lastY = null;
          zombiePrimary.crop = contentCrop(win, mode);
          views.set(win.hwnd, zombiePrimary);
          post({ type: "view-rebind", from, to: win.hwnd });
          view = zombiePrimary;
        } else {
          // First-ever window adopts the shell's boot panel (primary); later
          // ones get sibling pc windows. Painting starts once the shell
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
            lastX: null,
            lastY: null,
            minimized: false,
          };
          primaryAssigned = true;
          views.set(win.hwnd, view);
          post({
            type: "view-open",
            hwnd: win.hwnd,
            primary: view.primary,
            w: crop.w,
            h: crop.h,
            x: win.x,
            y: win.y,
            title: win.title || exeName,
          });
        }
      }
      // This window is visible again: if it was minimized, tell the shell to
      // restore its pc window (guest-initiated restore, or the follow-up to a
      // taskbar restore-request). Narrated once per minimize/restore edge.
      if (view.minimized) {
        view.minimized = false;
        post({ type: "view-restore", hwnd: win.hwnd });
      }
      if (!view.canvas || !view.ctx) continue; // canvas transfer still in flight

      // Geometry: crop (content-only managed, whole-window native) → resize
      // the transferred bitmap here, tell the shell to refit CSS/pc window.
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

      // Native: guest coords ARE pc-desktop coords — land the pc window on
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

      // Paint: context-switch the renderer to this window's owner instance,
      // let drawWindow refresh the WAT-owned menu bar into the back-canvas,
      // then blit the crop. (imageSmoothingEnabled is reset by any bitmap
      // resize, so re-pin it per paint.)
      r.wasm = win.wasm || wine?.instance || null;
      r.wasmMemory = win.wasmMemory || wine?.memory;
      r.drawWindow(win);
      if (win._backCanvas) {
        view.ctx.imageSmoothingEnabled = false;
        view.ctx.drawImage(win._backCanvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
        if (win._dxFrameLayer?.canvas) {
          view.ctx.drawImage(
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

    // Views whose guest window dropped out of the visible set. A MINIMIZED
    // window (still in r.windows, hidden by SC_MINIMIZE) is not gone: keep the
    // view and minimize the pc window instead of closing/freezing it. A truly
    // gone (destroyed or SW_HIDE) window closes its pc window — except the
    // primary frame, which the app session owns until the program exits.
    // When the primary guest window dies while a sibling still lives (PuTTY's
    // config dialog → terminal), rebind the primary view onto that sibling so
    // the boot panel shows the new window instead of a stale config corpse.
    for (const view of Array.from(views.values())) {
      if (live.has(view.hwnd)) continue;
      const gwin = r.windows[view.hwnd];
      if (gwin?._minimized) {
        if (!view.minimized) {
          view.minimized = true;
          post({ type: "view-minimize", hwnd: view.hwnd });
        }
        continue;
      }
      if (view.primary && !exited) {
        const successor = wins[wins.length - 1];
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
          view.lastX = null;
          view.lastY = null;
          views.set(view.hwnd, view);
          post({ type: "view-rebind", from, to: view.hwnd });
          continue;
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
      if (prev && r.windows[prev]) r.invalidate(prev);
      if (front && r.windows[front]) r.invalidate(front);
    }

    composeDropdown(r);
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
  function composeDropdown(r: Renderer): void {
    const ex = exports();
    if (!ex?.menu_open_hwnd || !ex.menu_paint_dropdown || !ex.menu_bar_item_x) {
      return hideDropdown();
    }
    const hwnd = ex.menu_open_hwnd() | 0;
    if (!hwnd) return hideDropdown();
    const win = r.windows[hwnd];
    const ownerHwnd = topLevelOf(hwnd);
    const view = views.get(ownerHwnd);
    const owner = view ? r.windows[ownerHwnd] : undefined;
    if (!win || !view?.canvas || !owner || !dropdownCanvas || !dropdownCtx) {
      return hideDropdown();
    }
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
    if (dropdownCanvas.width !== dw) dropdownCanvas.width = dw;
    if (dropdownCanvas.height !== dh) dropdownCanvas.height = dh;

    // Paint at the float's own origin (anchor 0,0, no child offset).
    dropdownCtx.clearRect(0, 0, dw, dh);
    r.wasm = win.wasm || wine?.instance || null;
    r.wasmMemory = win.wasmMemory || wine?.memory;
    r._activeChildDraw = { canvas: dropdownCanvas, ctx: dropdownCtx, ox: 0, oy: 0, hwnd };
    try {
      ex.menu_paint_dropdown(hwnd, top, 0, 0, hover);
    } finally {
      r._activeChildDraw = null;
    }

    dropdown.anchorX = gx;
    dropdown.anchorY = gy;
    const dx = gx - (owner.x + view.crop.x);
    const dy = gy - (owner.y + view.crop.y);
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
      const owner = r.windows[msg.hwnd];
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
        const owner = r.windows[msg.hwnd];
        const prevFront = frontTopLevelHwnd();
        if (owner) owner.zOrder = ++r._nextZ;
        const nextFront = frontTopLevelHwnd();
        if (prevFront && prevFront !== nextFront) {
          if (r.windows[prevFront]) r.invalidate(prevFront);
          if (nextFront && r.windows[nextFront]) r.invalidate(nextFront);
        }
        r.handleMouseDown(gx, gy, msg.button ?? 0, { doubleClick: msg.dbl });
        break;
      }
      case "up":
        r.handleMouseUp(gx, gy, msg.button ?? 0);
        break;
      case "move": {
        if (!isDropdown) trackHoverHit(r, gx, gy);
        // Menu hover/bar-switch lives inside the vendored handleMouseMove
        // (menu mode owns moves when a popup is open — see renderer-input.js).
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
        r.handleKeyDown(msg.vk ?? 0);
        break;
      case "keyup":
        r.handleKeyUp(msg.vk ?? 0);
        break;
      case "keypress":
        r.handleKeyPress(msg.ch ?? 0);
        break;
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
      ws.importScripts(
        ...WORKER_RUNTIME_SCRIPTS.map((f) => `${msg.vendorBase}${f}?v=pc-comic-chat-243`),
      );

      const W = WineAssembly;
      if (msg.wasmModule) {
        // Session-cached on main from a previous boot's `compiled` message.
        W._wasmModulePromise = Promise.resolve(msg.wasmModule);
      } else {
        // Cold cache: compile the WAT here (same flow as wat-worker.js — we
        // ARE off the main thread already) and post the module back so the
        // shell caches it for the session.
        post({ type: "status", text: "Compiling x86 interpreter…" });
        ws.importScripts(msg.vendorBase + "lib/compile-wat.js");
        // Bump when WAT patches must invalidate the session-cached module.
        // Also cache-bust each src/*.wat fetch — the page SW can otherwise
        // serve a stale copy while compileWat keys only on sourceVersion.
        const sourceVersion = "pc-comic-chat-243";
        const loadSource = (f: string): Promise<string> =>
          fetch(`${msg.vendorBase}src/${f}?v=${sourceVersion}`, { cache: "no-store" }).then((r) => {
            if (!r.ok) throw new Error("fetch src/" + f + ": HTTP " + r.status);
            return r.text();
          });
        const bytes = await compileWat(loadSource, {
          tailCalls: W.supportsWasmTailCalls(),
          sourceVersion,
        });
        const module = await WebAssembly.compile(bytes);
        post({ type: "compiled", module });
        W._wasmModulePromise = Promise.resolve(module);
      }

      dropdownCanvas = msg.dropdownCanvas;
      dropdownCtx = dropdownCanvas.getContext("2d");

      // The renderer's canvas is the guest's virtual screen (nothing
      // composites to it — compose() replaces _repaintOnce wholesale). Its
      // SIZE is the guest screen: fixed 640×480 managed, the pc desktop in
      // native (screen-resize keeps it current).
      const screen = new OffscreenCanvas(msg.screen.w, msg.screen.h);
      const r = new Win98Renderer(screen);
      r.transparentDesktop = true;
      r._repaintOnce = () => compose(r);
      renderer = r;

      // Bridge the guest Open/Save dialog's Upload/Download buttons to the
      // main thread (host.js's own overrides use document.createElement —
      // dead behind the shim). has_dom → 1 keeps the buttons rendered; the
      // replacements round-trip through the shell's pc file picker / VFS.
      // Runtime override of vendored behavior — same spirit as the
      // _repaintOnce/logToUI replacements; the vendored file is untouched.
      const origGetImports = W.prototype.getImports;
      W.prototype.getImports = function (this: unknown, opts?: unknown): HostImports {
        const im = origGetImports.call(this, opts);
        im.host.has_dom = () => 1;
        // Upload: ask the shell to pick a pc file; picked-file writes it into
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
        // IDC_SIZE* over resize borders, apps' own SetCursor) to a pc cursor
        // theme token and let the shell style the view canvases (deduped —
        // the guest re-posts WM_SETCURSOR on every mouse move).
        im.host.set_cursor = (hcur: number) => onGuestSetCursor(hcur);
        // Caption active bit: host-app focused AND this hwnd is the guest's
        // frontmost top-level. Vendored default only checks zOrder; we also
        // gate on hostAppActive so another pc app unhilites every Wine window.
        im.host.is_window_active = (hwnd: number): number => {
          if (!hostAppActive) return 0;
          const top = topLevelOf(hwnd >>> 0);
          const front = frontTopLevelHwnd();
          if (!front) return 1;
          return front === top ? 1 : 0;
        };
        // Download: read the guest file and hand the bytes to the shell,
        // which asks for a pc folder and writes it there.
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
        installSocketImports(im);
        return im;
      };

      const w = new W();
      wine = w;
      w.verbose = !!msg.verbose;
      if (msg.treeDebug) w.armWindowTreeDump?.();
      cursorDebug = !!msg.cursorDebug;
      cdbg("cursor debug ON (worker runner)");
      sockDebugFlag = !!msg.sockDebug;
      comicFakeJoinFlag = msg.comicFakeJoin !== false;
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

      post({ type: "status", text: "Loading PE…" });
      loadExeBytes(w, msg.bytes, msg.name);
      importSiblings(w, msg.siblings);

      // #660: the exe's folder IS the guest C:\ (importSiblings bulk-seeds it as
      // a one-shot RO import; the fragile vendored read path — findFirstFile
      // fallbacks, MapViewOfFile — runs on identical data). Wrap the guest FS so
      // every C:\ WRITE persists straight through to pc's VFS (when the folder is
      // writable, msg.sab present), and mount the Z:\ live drive onto /Home
      // (msg.hostSab, always present) so guests can browse the host in place.
      if (w.hostCtx?.vfs && (msg.sab || msg.hostSab)) {
        setupLiveDrives(w.hostCtx.vfs, {
          exeSab: msg.mirror ? msg.sab : undefined,
          hostSab: msg.hostSab,
        });
      }
      // Wine usermode socket egress: wire the winsock→Wisp client when the
      // Internet uplink was enabled at launch (the shell only sends netSab then).
      if (msg.netSab) {
        sockClient = new SyncSockClient(msg.netSab, {
          onGo: () => post({ type: "go", drive: "net" }),
          heartbeat: () => post({ type: "heartbeat" }),
        });
      }

      const ex = w.instance!.exports;
      if (msg.winver && ex.set_winver) ex.set_winver(msg.winver);
      if (msg.args && ex.set_extra_cmdline) {
        w._extraArgs = msg.args;
        const argBytes = new TextEncoder().encode(msg.args);
        const stagingPtr = ex.get_staging();
        new Uint8Array(w.memory!.buffer).set(argBytes, stagingPtr);
        ex.set_extra_cmdline(stagingPtr, argBytes.length);
      }

      // DLLs: union of the import table's needs and the caller's list, from
      // sibling files + the bundled VC6/MFC4.2 runtime fallback (recursing
      // through each DLL's own imports), dependency-ordered.
      const wanted = new Set((msg.dlls ?? []).map((n) => n.toLowerCase()));
      try {
        for (const n of DllLoader.detectRequiredDlls(msg.bytes) || []) {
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
      const detect = (b: Uint8Array): string[] => DllLoader.detectRequiredDlls(b) || [];
      const resolved = await resolveDllSet({
        wanted,
        byBase,
        detect,
        runtimeDllBase: msg.runtimeDllBase,
      });
      const dllConfigs = orderDllsByDeps(resolved, detect);
      // Non-system DLLs the program imports but we couldn't supply — kept for
      // the exit reason (the most common startup death).
      const provided = new Set(dllConfigs.map((d) => d.name));
      missingDlls = Array.from(wanted).filter((n) => NEEDS_DLL_FILE.has(n) && !provided.has(n));
      if (dllConfigs.length) post({ type: "status", text: `Loading ${dllConfigs.length} DLL(s)…` });
      await w.loadDlls(dllConfigs);

      // host.js budgets each step to ~100ms (z-run-slice-budget); also pulse a
      // heartbeat between inner chunks so a single TextOut-heavy WM_PAINT can't
      // starve the shell's freeze watchdog under software GL. host_yield from
      // chunked wnd_send_message also lands here — clamp CRT strncpy then.
      // Throttled: the chunked $wnd_send_message beats once per 1024 guest
      // steps, so an app that paints for seconds (Comic Chat's OnDraw) posted
      // half a million heartbeats. That backlog is itself what tripped the
      // watchdog — main drains the queue in order, so its 1s timer fires with
      // a `lastBeat` that is minutes of messages behind. One beat per 50ms is
      // plenty for a 5s deadline.
      let lastBeatPost = 0;
      w.onSliceHeartbeat = () => {
        clampComicChatStrncpy();
        const now = Date.now();
        if (now - lastBeatPost < 50) return;
        lastBeatPost = now;
        post({ type: "heartbeat" });
      };
      w.run();
      post({ type: "running" });
      post({ type: "status", text: `Starting ${msg.name}…` });

      // Freeze signal: the run loop yields per slice via setTimeout, so this
      // interval only fires while the event loop is breathing — a wedged
      // slice (infinite guest loop, stuck wasm) stops the beats, and THAT is
      // the shell's watchdog signal. Don't try to be cleverer.
      heartbeat = setInterval(() => post({ type: "heartbeat" }), HEARTBEAT_MS);
      // Clipboard bridge poll: 250ms is imperceptible for copy→paste and cheap.
      clipWatch = setInterval(syncClipboardOnce, 250);

      exitWatch = setInterval(() => {
        if (!wine) return;
        if (!wine.running || renderer?._exited) {
          exited = true;
          stopIntervals();
          // Persist any file the program left open the moment it exits.
          liveFs?.flush();
          post({ type: "exited", reason: buildExitReason(), sawWindow: primaryAssigned });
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
    console.log(
      "[wine-canvas:worker] attach hwnd",
      (msg.hwnd >>> 0).toString(16),
      view ? "bound" : "DROPPED (no view)",
      `${msg.canvas.width}x${msg.canvas.height}`,
    );
    if (!view) return; // guest window died while the canvas was in flight
    view.canvas = msg.canvas;
    view.ctx = msg.canvas.getContext("2d");
    if (view.ctx) view.ctx.imageSmoothingEnabled = false;
  }

  // picked-file reply: write the chosen pc file into the guest C:\ at the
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
    if (wine) wine.running = false; // stops the setTimeout run loop
    liveFs?.flush();
    post({ type: "shutdown-done" });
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
        // Native mode: the guest screen follows the pc desktop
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
        // pc's clipboard changed; remember it and reconcile now so a paste
        // right after a cross-app copy sees the text without waiting a tick.
        clipHostText = normalizeNewlines(msg.text);
        syncClipboardOnce();
        break;
      case "sock-notify":
        // Main-thread stream got data/close — deliver WM_NETEVENT to the guest.
        postSockEvent(msg.fd, msg.event, msg.err ?? 0);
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
