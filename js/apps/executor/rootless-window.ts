// rootless-window.ts — the Yore-side compositor for Executor's rootless
// (frameless) window mode. The engine's `yorebridge` patch (see
// vendor/executor SOURCE.md) gives every Mac window a PRIVATE 32bpp
// backing buffer and publishes a seqlock'd snapshot table + per-window
// dirty rects into wasm memory; input flows back through an SPSC ring.
// This driver polls the table each rAF and keeps one Yore window per
// visible Mac window: mounts on create, closes on dispose, follows
// move/resize/retitle, and blits dirty buffer regions into each window's
// canvas. Guest global coordinates are identity-mapped to Yore desktop
// coordinates (#content is inset:0), so a Mac window at (gx,gy) IS the
// Yore window at left:gx top:gy.
//
// Mount vs blit (#734): toolkit setup creates the canvas before winEl is
// assigned. Dirty must not be acked until the host window is shown, and a
// new mount flushes immediately — draw-once modals (SFGetFile/SFPutFile)
// publish one dirty then idle in ModalDialog, so a missed first frame stays
// blank under idle/headless rAF throttling.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Everything element/canvas-DOM lives behind
// `sdk/platform/dom.ts` (`HTMLElement`, `Host`, typed events, `onWindowResize`,
// `mountToDocumentBody`) and `sdk/platform/canvas.ts` (`CanvasEl`,
// `createCanvas`, `dataUrlFromImageData`) — this file never names a DOM type
// or touches `.raw`.

import { mountToolkitWindow } from "../../gui-app.ts";
import { closeWindow, showWindowGroup } from "../../window-actions.ts";
import { activeWindowGroup, workingArea } from "../../window-manager/index.ts";
import { toMacKeyCode } from "../../wasm-worker/keymap.ts";
import { buildExecutorView } from "./view.ts";
import {
  mountToDocumentBody,
  onWindowResize,
  type PointerSample,
  type Dispose,
  onElementPointerStream,
  onElementDrag,
  onElementKeys,
} from "../../../sdk/platform/dom.ts";
import { windowHandle } from "../../../sdk/platform/window.ts";
import { createCanvas, dataUrlFromImageData, type CanvasEl } from "../../../sdk/platform/canvas.ts";

// ── wasm ABI (byte-for-byte sync with vendor/executor yorebridge.cpp) ──────

const YORE_MAGIC = 0x45524f59; // 'YORE'
const YORE_VERSION = 4;
const HDR_WORDS = 16;
const SLOT_WORDS = 32;
const MAX_WINS = 64;
const TITLE_BYTES = 48;
const RING_HDR_WORDS = 4;
const RING_CAP = 256;
const RING_REC_WORDS = 4;

// Header word offsets
const H_MAGIC = 0,
  H_VERSION = 1,
  H_SEQ = 2,
  H_SCREENW = 4,
  H_SCREENH = 5,
  H_BPP = 6,
  H_MBAR = 7,
  H_FRONT = 8,
  H_SCREENBUF = 9,
  H_SCREENRB = 10,
  H_MENUCOUNT = 11;
// Open-menu rects live after the slot array: 8 × (l,t,r,b) words.
const MENUS_OFF = 16 + 64 * 32;
const MAX_MENUS = 8;
// Cursor block after the menu rects: seq, visible, hotX, hotY, 16×16 ARGB.
const CUR_OFF = MENUS_OFF + MAX_MENUS * 4;
const C_SEQ = CUR_OFF,
  C_VISIBLE = CUR_OFF + 1,
  C_HOTX = CUR_OFF + 2,
  C_HOTY = CUR_OFF + 3,
  C_PIXELS = CUR_OFF + 4;
const IN_RESIZE_SCREEN = 5;
const IN_RAISE = 6;
// Host app focus → MultiFinder suspend/resume (mirrors SDL FOCUS_LOST/
// FOCUS_GAINED and Wayland xdg_toplevel activated). Rootless has no SDL
// window that receives those, so the page drives them from .active.
const IN_SUSPEND = 7;
const IN_RESUME = 8;
// Slot word offsets
const S_HWND = 0,
  S_FLAGS = 1,
  // words 3..6 are the CONTENT rect (gx,gy,w,h) — unused here; the
  // compositor deals in the struct rect below.
  S_BUF = 7,
  S_ROWBYTES = 8,
  S_DIRTYSEQ = 9,
  S_DIRTYACK = 10,
  S_DL = 11,
  S_DT = 12,
  S_DR = 13,
  S_DB = 14,
  S_TITLESEQ = 15,
  // struct rect = the backing buffer's rect (frame + content, CSD)
  S_SX = 16,
  S_SY = 17,
  S_SW = 18,
  S_SH = 19,
  S_TITLE = 20;
// Input record types
const IN_MOVE = 0,
  IN_DOWN = 1,
  IN_UP = 2,
  IN_KEYDOWN = 3,
  IN_KEYUP = 4;

interface RootlessModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _yore_rootless_table(): number;
  _yore_rootless_ring(): number;
}

// NOTE: view.gx/gy/w/h are the STRUCT (buffer) rect — frame + content.
interface GuestView {
  hwnd: number;
  /** Opaque window handle (mountToolkitWindow's `win`) — passed straight
   *  through to closeWindow/showWindowGroup, never touched directly. */
  win: unknown;
  winEl: HTMLElement | null;
  canvas: CanvasEl | null;
  image: ImageData | null;
  w: number;
  h: number;
  gx: number;
  gy: number;
  // Pixels of the buffer cropped off the top/left so content under the
  // Platinum menubar (or off the top/left of the Mac screen) isn't shown
  // on the host. Canvas is offset by (-cropLeft,-cropTop) inside an
  // overflow:hidden host; input mapping still uses struct origin + the
  // canvas's measure() (which follows the offset).
  cropTop: number;
  cropLeft: number;
  lastDirtySeq: number;
  lastTitleSeq: number;
  setTitle: (t: string) => void;
  unwire: (() => void) | null;
  dead: boolean;
  // Shell strip (bridge flag bit 2): the Browser's launcher band. System
  // chrome, not a document window — no taskbar button, menubar-style
  // focus gating, and exempt from the guest→Yore raise mirror.
  shell: boolean;
}

export interface RootlessCompositor {
  start(): void;
  dispose(): void;
  /** Bring this instance's menubar + windows to the front (taskbar click /
   *  relaunch). Raises the group-lead strip, which raises the whole group. */
  raise(): void;
}

/** Per-instance identity for the compositor (docs/executor-per-instance-plan.md):
 *  every window this compositor mounts shares `group` so it forms ONE taskbar
 *  entry (the menubar strip is the group-lead), labelled `appLabel` with glyph
 *  `appIcon` (the running Mac app's name + icon). */
export interface CompositorOpts {
  group: string;
  appLabel: string;
  appIcon: string;
}

// Convert guest 32bpp pixels ([X,R,G,B] big-endian XRGB bytes) from a wasm
// buffer region into an RGBA ImageData region (same-size rect).
function convertRect(
  B: Uint8Array,
  buf: number,
  rowBytes: number,
  srcX: number,
  srcY: number,
  image: ImageData,
  dstX: number,
  dstY: number,
  w: number,
  h: number,
): void {
  const out = image.data;
  for (let y = 0; y < h; y++) {
    let src = buf + (srcY + y) * rowBytes + srcX * 4;
    let dst = ((dstY + y) * image.width + dstX) * 4;
    for (let x = 0; x < w; x++) {
      out[dst] = B[src + 1];
      out[dst + 1] = B[src + 2];
      out[dst + 2] = B[src + 3];
      out[dst + 3] = 255;
      src += 4;
      dst += 4;
    }
  }
}

// 1-bit Mac screenBits → RGBA. Used for the menubar strip / menu overlay
// when rootless runs at bpp 1 (private winbufs stay 32bpp and still use
// convertRect). Classic convention: set bit = black.
function convertRect1bit(
  B: Uint8Array,
  buf: number,
  rowBytes: number,
  srcX: number,
  srcY: number,
  image: ImageData,
  dstX: number,
  dstY: number,
  w: number,
  h: number,
): void {
  const out = image.data;
  for (let y = 0; y < h; y++) {
    const srcRow = buf + (srcY + y) * rowBytes;
    let dst = ((dstY + y) * image.width + dstX) * 4;
    for (let x = 0; x < w; x++) {
      const sx = srcX + x;
      const byte = B[srcRow + (sx >> 3)] ?? 0;
      const black = (byte & (0x80 >> (sx & 7))) !== 0;
      const v = black ? 0 : 255;
      out[dst] = v;
      out[dst + 1] = v;
      out[dst + 2] = v;
      out[dst + 3] = 255;
      dst += 4;
    }
  }
}

/** Blit from the published screenBuf, honoring table.bpp (1 or 32). */
function convertScreenRect(
  B: Uint8Array,
  buf: number,
  rowBytes: number,
  bpp: number,
  srcX: number,
  srcY: number,
  image: ImageData,
  dstX: number,
  dstY: number,
  w: number,
  h: number,
): void {
  if (bpp === 1) {
    convertRect1bit(B, buf, rowBytes, srcX, srcY, image, dstX, dstY, w, h);
  } else {
    convertRect(B, buf, rowBytes, srcX, srcY, image, dstX, dstY, w, h);
  }
}

// Mac Roman ≈ latin1 for the ASCII range titles are mostly in; decode
// pascal-string bytes permissively.
function decodeTitle(bytes: Uint8Array): string {
  const len = Math.min(bytes[0], TITLE_BYTES - 1);
  let s = "";
  for (let i = 1; i <= len; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

export function createRootlessCompositor(
  mod: RootlessModule,
  opts: CompositorOpts,
): RootlessCompositor {
  const { group, appLabel, appIcon } = opts;
  const tableByte = mod._yore_rootless_table();
  const ringByte = mod._yore_rootless_ring();
  const tableW = tableByte >> 2;
  const ringW = ringByte >> 2;

  const views = new Map<number, GuestView>();
  let raf = 0;
  let disposed = false;
  let cursorCss = "var(--cursor-default)";
  let lastCursorSeq = 0;
  let lastFrontHwnd = 0;
  // After an async mount, SFGetFile/SFPutFile (and other draw-once modals)
  // may paint their first updateEvt AFTER winEl is shown. Idle/headless rAF
  // can starve that follow-up blit (#734) — pulse briefly so pending dirty
  // is consumed without waiting on the next user gesture.
  let mountCatchupUntil = 0;
  let mountCatchupTimer = 0;
  let disposeResize: Dispose | null = null;

  // Heap views are re-fetched every use: memory growth replaces them.
  const u32 = () => mod.HEAPU32;
  const u8 = () => mod.HEAPU8;

  // Gated diagnostics (CLAUDE.md's instrument-before-theorizing rule):
  // localStorage["yore.executor.rootlessDebug"]="1" makes the poll loop narrate
  // what the guest's window-snapshot table publishes each ~second — the
  // magic/ABI handshake, the menubar height, and how many VISIBLE windows the
  // guest reports vs how many Yore windows the compositor has mounted. Left
  // in-tree so a "nothing appears / black screen" report can be diagnosed from
  // a real session (flip the flag, relaunch, paste the [executor-rootless]
  // lines): the loop runs on the page rAF, so it ticks even when the guest's
  // screen blit isn't painting — separating "guest opened no window (app never
  // launched)" from "compositor isn't mirroring a window the guest did open".
  const rootlessDebug = (() => {
    try {
      // localStorage via a structural cast — the no-DOM gate's webworker
      // lib has no localStorage on globalThis, same posture as settings.ts.
      type MaybeStorage = { localStorage?: { getItem(k: string): string | null } };
      return (
        (globalThis as MaybeStorage).localStorage?.getItem("yore.executor.rootlessDebug") === "1"
      );
    } catch {
      return false;
    }
  })();
  let dbgTicks = 0;
  if (rootlessDebug) {
    // Debug-only escape hatch: let the console/probes read the snapshot
    // table + window buffers directly (heap views re-fetched per access).
    (globalThis as unknown as Record<string, unknown>).__executorRootless = {
      mod,
      tableByte,
    };
  }

  // ── input ring (SPSC: we write head, engine reads tail) ────────────────

  function pushInput(type: number, x: number, y: number, aux: number): void {
    const U = u32();
    const head = Atomics.load(U, ringW + 0);
    const tail = Atomics.load(U, ringW + 1);
    if (head - tail >= RING_CAP) return; // full — drop (engine is wedged)
    const rec = ringW + RING_HDR_WORDS + (head % RING_CAP) * RING_REC_WORDS;
    U[rec + 0] = type;
    U[rec + 1] = x | 0;
    U[rec + 2] = y | 0;
    U[rec + 3] = aux | 0;
    Atomics.store(U, ringW + 0, head + 1);
  }

  // ── per-window input wiring: canvas-local → guest-global coords ───────

  function wireInput(view: GuestView): () => void {
    const cv = view.canvas!.el;
    const toGuest = (p: PointerSample) => {
      const rect = cv.getBoundingClientRect();
      return {
        x: Math.round(view.gx + (p.clientX - rect.left)),
        y: Math.round(view.gy + (p.clientY - rect.top)),
      };
    };
    // Hover moves (only while NOT dragging — the drag gesture below covers
    // move while the button is held, even off-canvas, via pointer capture)
    // + contextmenu suppression share one stream registration on the canvas.
    let dragging = false;
    const disposeHover = onElementPointerStream(cv, {
      onMove: (p) => {
        if (dragging) return;
        const { x, y } = toGuest(p);
        pushInput(IN_MOVE, x, y, 0);
      },
      onContextMenu: (p) => p.preventDefault(),
    });
    const disposeDrag = onElementDrag(cv, {
      onStart(p) {
        cv.focus();
        // Host activation → guest activation: raise this window in the
        // guest BEFORE the click is processed, so FindWindow hit-tests
        // against the stacking the user sees (overlap clicks route to the
        // visually-top window). The engine applies it in doevent, ahead of
        // dequeuing this mousedown.
        if (view.hwnd && Atomics.load(u32(), tableW + H_FRONT) !== view.hwnd) {
          pushInput(IN_RAISE, 0, 0, view.hwnd | 0);
        }
        const { x, y } = toGuest(p);
        pushInput(IN_DOWN, x, y, 0);
        dragging = true;
      },
      onMove(p) {
        const { x, y } = toGuest(p);
        pushInput(IN_MOVE, x, y, 0);
      },
      onEnd(p) {
        dragging = false;
        const { x, y } = toGuest(p);
        pushInput(IN_UP, x, y, 0);
      },
    });
    const disposeKeys = onElementKeys(cv, (k) => {
      const mac = toMacKeyCode(k.code);
      if (mac == null) return;
      // Leave browser-critical chords alone (reload, devtools, paste into
      // other apps is not a thing here — the Mac has focus).
      if (k.meta && (k.code === "KeyR" || k.code === "KeyW")) return;
      k.consume();
      pushInput(k.kind === "down" ? IN_KEYDOWN : IN_KEYUP, 0, 0, mac);
    });
    return () => {
      disposeHover();
      disposeDrag();
      disposeKeys();
    };
  }

  // ── window lifecycle ───────────────────────────────────────────────────

  function mountView(hwnd: number, title: string, w: number, h: number, shell: boolean): GuestView {
    const view: GuestView = {
      hwnd,
      win: null,
      winEl: null,
      canvas: null,
      image: null,
      w,
      h,
      gx: 0,
      gy: 0,
      cropTop: 0,
      cropLeft: 0,
      lastDirtySeq: 0,
      lastTitleSeq: 0,
      setTitle: () => {},
      unwire: null,
      dead: false,
      shell,
    };
    void mountToolkitWindow(
      {
        app: "executor",
        // Per-instance: content windows are SUBORDINATE members of this app's
        // group (no `group-lead`), so they fold into the app's single taskbar
        // entry (the menubar strip is the lead) instead of each getting its
        // own button. Unique internal window name (per group + hwnd).
        group,
        title: `mac-${group}-${hwnd.toString(16)}`,
        label: title || "Mac",
        width: w,
        height: h,
        noResize: true,
        noMaximize: true,
        minimized: true,
        // CSD: no Yore frame — the window's own Platinum chrome is the frame
        // and its close box posts through the normal guest event path.
        noTitlebar: true,
        // The Browser's launcher band is system chrome, like the menubar
        // strip — keep it off the taskbar. (It's still a group member.)
        ...(shell ? { noTaskButton: true, noMinimize: true } : null),
      },
      (chrome) => {
        view.setTitle = (t) => chrome.setTitle(t);
        const frame = buildExecutorView(chrome);
        frame.withHost((el) => {
          // Clip the buffer to the visible desktop (below the menubar /
          // on-screen); the canvas may be larger and offset negatively.
          el.style("overflow", "hidden");
          const canvas = el.canvas();
          canvas.setBacking(w, h);
          // data-no-drag: the guest's own titlebar handles dragging (same
          // seam as the Wayland compositor's CSD clients / Wine native).
          canvas.el.dataset["noDrag"] = "";
          // tabindex=0: a bare <canvas> is not focusable, so without this
          // `cv.focus()` in wireInput's drag-start is a no-op and the
          // canvas-scoped keydown/keyup listeners never fire (dead keyboard).
          canvas.el.setAttribute("tabindex", "0");
          canvas.style("position", "absolute");
          canvas.style("left", "0");
          canvas.style("top", "0");
          canvas.style("display", "block");
          canvas.style("outline", "none");
          canvas.style("cursor", cursorCss);
          view.canvas = canvas;
          view.image = new ImageData(w, h);
        });
        return frame;
      },
    ).then(({ win }) => {
      if (disposed || view.dead) {
        closeWindow(win);
        return;
      }
      view.win = win;
      const winEl = windowHandle(win).node();
      view.winEl = winEl;
      // Strip Yore's frame (background/border/shadow): Platinum IS the frame.
      winEl.classList.add("wl-csd");
      // Click-to-raise among sibling Mac windows (WM group stacking otherwise
      // freezes z by shadow/position — Amp wants that; Mac windows don't).
      winEl.setAttribute("independent-stack", "");
      // Opt out of Amp-style cluster docking. We share `group` so N Mac
      // windows fold into ONE taskbar button (menubar strip = group-lead),
      // but showWindowGroup → reflowCluster → ensureDefaultDocks would
      // otherwise bottom-chain them under the strip (desk at y=mbarH,
      // untitled below the desk — identity-mapped guest coords lost).
      winEl.dataset["detached"] = "1";
      view.unwire = wireInput(view);
      // Show FIRST, then fit: windows mount minimized (display:none), and
      // measuring a hidden window reads 0 — the fit would silently skip
      // and the body inset would clip the canvas at the right/bottom.
      // Detached MUST be set before showWindowGroup (it async-reflows the
      // cluster); position/fit after so geometry wins over any cascade seed.
      showWindowGroup(win);
      positionView(view);
      fitView(view);
      // Mount order is not guest z-order: a later showWindowGroup(desk) can
      // bury the frontmost untitled. Force the tick loop to re-raise whoever
      // the guest currently has frontmost once this winEl exists.
      lastFrontHwnd = 0;
      // First frame must not wait on the next rAF: Standard File dialogs
      // (SFGetFile/SFPutFile) draw once then idle in ModalDialog — if the
      // initial dirty was deferred while winEl was null, an idle-throttled
      // rAF may never pick it up (#734). Flush now + catch up briefly.
      flushBlit(view);
      armMountCatchup();
    });
    return view;
  }

  function mbarHeight(): number {
    return u32()[tableW + H_MBAR] | 0;
  }

  function screenSize(): { w: number; h: number } {
    const U = u32();
    return { w: U[tableW + H_SCREENW] | 0, h: U[tableW + H_SCREENH] | 0 };
  }

  // Visible host rect: intersection of the guest struct rect with the
  // desktop below the Platinum menubar (and inside the Mac screen). A
  // documentProc desk whose titlebar sits at sy=-19 and whose content
  // covers y=0..screenH would otherwise paint a white/garbage strip
  // (unpainted frame + menubar rows smashed into screenBits) between
  // the host menubar strip and the tools.
  function visibleHostSize(view: GuestView): { x: number; y: number; w: number; h: number } {
    const mbar = mbarHeight();
    const { w: scrW, h: scrH } = screenSize();
    const x0 = Math.max(0, view.gx);
    const y0 = Math.max(mbar, view.gy);
    const x1 = Math.min(scrW || view.gx + view.w, view.gx + view.w);
    const y1 = Math.min(scrH || view.gy + view.h, view.gy + view.h);
    return {
      x: x0,
      y: y0,
      w: Math.max(1, x1 - x0),
      h: Math.max(1, y1 - y0),
    };
  }

  // Size the Yore window to the VISIBLE (cropped) buffer — residual chrome
  // inset (dw/dh) is added to the frame, never clipped off the canvas.
  // Always write style width/height (even before the window is measurable):
  // mountToolkitWindow keeps the INITIAL mount size, and a guest struct-rect
  // shrink after async mount (Flynn's Connect dialog goes 1100→343) used to
  // leave a full-desktop-wide black host behind the canvas.
  function fitView(view: GuestView): void {
    const winEl = view.winEl;
    const canvas = view.canvas;
    if (!winEl || !canvas) return;
    const vis = visibleHostSize(view);
    view.cropLeft = Math.max(0, vis.x - view.gx);
    view.cropTop = Math.max(0, vis.y - view.gy);
    canvas.style("width", view.w + "px");
    canvas.style("height", view.h + "px");
    canvas.style("left", -view.cropLeft + "px");
    canvas.style("top", -view.cropTop + "px");
    const host = canvas.el.parentElement;
    host?.style.setProperty("overflow", "hidden");
    let dw = 0;
    let dh = 0;
    if (host && winEl.offsetWidth > 0) {
      dw = Math.max(0, winEl.offsetWidth - host.clientWidth);
      dh = Math.max(0, winEl.offsetHeight - host.clientHeight);
    }
    winEl.style.setProperty("width", vis.w + dw + "px");
    winEl.style.setProperty("height", vis.h + dh + "px");
  }

  function positionView(view: GuestView): void {
    const winEl = view.winEl;
    if (!winEl) return;
    // Identity map clipped to the desktop below the menubar: guest global
    // == Yore desktop, CSD frame IS the struct rect — but rows under the
    // Platinum bar (or off the top of the Mac screen) stay hidden.
    const vis = visibleHostSize(view);
    view.cropLeft = Math.max(0, vis.x - view.gx);
    view.cropTop = Math.max(0, vis.y - view.gy);
    winEl.style.setProperty("left", vis.x + "px");
    winEl.style.setProperty("top", vis.y + "px");
    if (view.canvas) {
      view.canvas.style("left", -view.cropLeft + "px");
      view.canvas.style("top", -view.cropTop + "px");
    }
  }

  function destroyView(view: GuestView): void {
    view.dead = true;
    view.unwire?.();
    view.unwire = null;
    if (view.win) closeWindow(view.win);
    views.delete(view.hwnd);
  }

  // ── dirty blit: guest 32bpp big-endian XRGB → canvas RGBA ─────────────

  function slotWordFor(hwnd: number): number {
    const U = u32();
    for (let i = 0; i < MAX_WINS; i++) {
      const sw = tableW + HDR_WORDS + i * SLOT_WORDS;
      if ((U[sw + S_HWND] | 0) === (hwnd | 0)) return sw;
    }
    return -1;
  }

  function blit(view: GuestView, slotW: number): void {
    const U = u32();
    const dirtySeq = Atomics.load(U, slotW + S_DIRTYSEQ);
    if (dirtySeq === view.lastDirtySeq) return;
    // Defer until the host window is mounted+shown. Canvas is created in the
    // toolkit setup callback (before winEl), and acking dirty into a still-
    // minimized host races showWindowGroup — under idle rAF throttling there
    // may be no later tick to retry, so draw-once modals stay blank (#734).
    if (!view.winEl || !view.canvas || !view.image) return;
    const B = u8();
    const buf = U[slotW + S_BUF];
    const rowBytes = U[slotW + S_ROWBYTES];
    let dl = U[slotW + S_DL] | 0;
    let dt = U[slotW + S_DT] | 0;
    let dr = U[slotW + S_DR] | 0;
    let db = U[slotW + S_DB] | 0;
    dl = Math.max(0, Math.min(dl, view.w));
    dr = Math.max(dl, Math.min(dr, view.w));
    dt = Math.max(0, Math.min(dt, view.h));
    db = Math.max(dt, Math.min(db, view.h));
    if (dr > dl && db > dt) {
      convertRect(B, buf, rowBytes, dl, dt, view.image, dl, dt, dr - dl, db - dt);
      view.canvas.ctx().putImageData(view.image, 0, 0, dl, dt, dr - dl, db - dt);
    }
    view.lastDirtySeq = dirtySeq;
    Atomics.store(U, slotW + S_DIRTYACK, dirtySeq);
  }

  /** Force a blit of whatever dirty seq the guest currently has published. */
  function flushBlit(view: GuestView): void {
    if (view.dead || !view.winEl || !view.canvas) return;
    view.lastDirtySeq = 0;
    const slotW = slotWordFor(view.hwnd);
    if (slotW < 0) return;
    blit(view, slotW);
  }

  function armMountCatchup(): void {
    mountCatchupUntil = performance.now() + 1000;
    if (mountCatchupTimer || disposed) return;
    const pulse = (): void => {
      mountCatchupTimer = 0;
      if (disposed) return;
      const U = u32();
      for (const view of views.values()) {
        if (view.dead || !view.winEl || !view.canvas) continue;
        const slotW = slotWordFor(view.hwnd);
        if (slotW < 0) continue;
        if (Atomics.load(U, slotW + S_DIRTYSEQ) !== view.lastDirtySeq) {
          blit(view, slotW);
        }
      }
      // Keep the rAF pump alive too — headless Chromium can pause rAF while
      // timers still fire (blog/2026-07-22-run-from-nowhere.md).
      if (!raf && !disposed) raf = requestAnimationFrame(tick);
      if (performance.now() < mountCatchupUntil) {
        mountCatchupTimer = setTimeout(pulse, 32);
      }
    };
    mountCatchupTimer = setTimeout(pulse, 0);
  }

  // ── the Platinum menu bar strip (top of the Yore desktop, on focus) ──────

  let strip: {
    win: unknown;
    winEl: HTMLElement | null;
    canvas: CanvasEl | null;
    image: ImageData | null;
    unwire: (() => void) | null;
    w: number;
    h: number;
    dead: boolean;
  } | null = null;

  function mountStrip(w: number, h: number): void {
    const st = {
      win: null as unknown,
      winEl: null as HTMLElement | null,
      canvas: null as CanvasEl | null,
      image: null as ImageData | null,
      unwire: null as (() => void) | null,
      w,
      h,
      dead: false,
    };
    strip = st;
    void mountToolkitWindow(
      {
        app: "executor",
        // The menubar strip is this app instance's PRIMARY window: the
        // group-lead (so it carries the app's single taskbar entry, labelled
        // with the Mac app's name + icon) and the liveness anchor (a live
        // window keeps the instance running even with zero content windows —
        // the menubar-only state). See docs/executor-per-instance-plan.md.
        group,
        groupLead: true,
        title: `mac-menubar-${group}`,
        label: appLabel,
        width: w,
        height: h,
        noResize: true,
        noMaximize: true,
        noMinimize: true,
        minimized: true,
        noTitlebar: true,
      },
      (chrome) => {
        const frame = buildExecutorView(chrome);
        frame.withHost((el) => {
          const canvas = el.canvas();
          canvas.setBacking(w, h);
          canvas.el.dataset["noDrag"] = "";
          // tabindex=0 — see the content-window mount above; the strip canvas
          // goes through the same wireInput()/cv.focus()/cv.onKeys() path.
          canvas.el.setAttribute("tabindex", "0");
          canvas.style("position", "absolute");
          canvas.style("left", "0");
          canvas.style("top", "0");
          canvas.style("display", "block");
          canvas.style("outline", "none");
          st.canvas = canvas;
          st.image = new ImageData(w, h);
        });
        return frame;
      },
    ).then(({ win }) => {
      if (disposed || st.dead) {
        closeWindow(win);
        return;
      }
      st.win = win;
      const winEl = windowHandle(win).node();
      st.winEl = winEl;
      winEl.classList.add("wl-csd");
      // Same click-to-raise policy as content windows (see mountView).
      winEl.setAttribute("independent-stack", "");
      // The app's taskbar glyph (read by the taskbar's glyphForWindow): a real
      // extracted Mac icon rides `data-icon-img` (raster), a px-* class rides
      // the `icon` attribute.
      if (appIcon.startsWith("data:")) winEl.dataset["iconImg"] = appIcon;
      else winEl.setAttribute("icon", appIcon);
      winEl.style.setProperty("left", "0px");
      winEl.style.setProperty("top", "0px");
      if (st.canvas) {
        // Same click-to-raise/keyboard wiring as a content window, over a
        // hand-shaped GuestView carrying only what wireInput reads.
        st.unwire = wireInput({ hwnd: 0, canvas: st.canvas, gx: 0, gy: 0 } as unknown as GuestView);
      }
      // Show FIRST (mounted minimized → unmeasurable), then size the frame
      // so any body chrome inset lands on the frame, not clipped canvas.
      showWindowGroup(win);
      if (st.canvas) {
        st.canvas.style("width", w + "px");
        st.canvas.style("height", h + "px");
        const host = st.canvas.el.parentElement;
        const dw = host ? winEl.offsetWidth - host.clientWidth : 0;
        const dh = host ? winEl.offsetHeight - host.clientHeight : 0;
        winEl.style.setProperty("width", w + Math.max(0, dw) + "px");
        winEl.style.setProperty("height", h + Math.max(0, dh) + "px");
      }
    });
  }

  function dropStrip(): void {
    if (!strip) return;
    strip.dead = true;
    strip.unwire?.();
    if (strip.win) closeWindow(strip.win);
    strip = null;
  }

  function blitStrip(): void {
    if (!strip?.canvas || !strip.image) return;
    const U = u32();
    const buf = U[tableW + H_SCREENBUF];
    const rowBytes = U[tableW + H_SCREENRB];
    if (!buf || !rowBytes) return;
    const bpp = U[tableW + H_BPP] | 0;
    convertScreenRect(u8(), buf, rowBytes, bpp, 0, 0, strip.image, 0, 0, strip.w, strip.h);
    strip.canvas.ctx().putImageData(strip.image, 0, 0);
  }

  // Focus gating (the Classic behavior): THIS instance's Platinum bar is
  // present only while one of ITS OWN windows is active (its strip or a
  // content window in its group) — or while it's tracking a menu. Keying on
  // the group (not app="executor") is what lets N instances coexist: each
  // app's menubar shows only when that app is frontmost, exactly like a real
  // Mac. The strip is always mounted (the app's primary window), so a
  // windowless app is still reachable via its taskbar entry — no need to
  // force-show when views is empty.
  function stripVisible(menusOpen: boolean): boolean {
    if (menusOpen) return true;
    return activeWindowGroup() === group;
  }

  // Guest suspend/resume rides the same chrome gate (a tracked menu counts
  // as focused — the Mac still has the user). Transitions push IN_SUSPEND /
  // IN_RESUME so FrontWindow unhilites and MultiFinder-aware apps get the
  // osEvt — matching SDL FOCUS_LOST / Wayland deactivated. Start null so
  // the first sample is silent (engine boots hilited; we only notify on
  // leave/return edges).
  let hostFocused: boolean | null = null;
  function syncHostFocus(focused: boolean): void {
    if (hostFocused === focused) return;
    const prev = hostFocused;
    hostFocused = focused;
    if (rootlessDebug) {
      console.log(
        `[executor-rootless] hostFocus ${prev}→${focused}` +
          (prev === null ? " (initial)" : ` → ${focused ? "RESUME" : "SUSPEND"}`) +
          ` activeGroup=${activeWindowGroup()}`,
      );
    }
    if (prev === null) return; // initial sample — don't suspend a fresh boot
    pushInput(focused ? IN_RESUME : IN_SUSPEND, 0, 0, 0);
  }

  // ── the dropdown-menu overlay (full-desktop, while a menu is down) ─────

  let overlay: {
    el: HTMLElement;
    detach: Dispose;
    canvases: { canvas: CanvasEl; l: number; t: number; w: number; h: number }[];
    unwire: () => void;
  } | null = null;

  function ensureOverlay(): void {
    if (overlay) return;
    const el = document.createElement("div");
    // Above every Yore window (the documented full-desktop overlay band) and
    // capturing ALL pointer input while a menu is tracked — MenuSelect owns
    // the mouse, exactly like the real Mac.
    el.style.setProperty("position", "fixed");
    el.style.setProperty("inset", "0");
    el.style.setProperty("z-index", "10000");
    el.style.setProperty("cursor", "var(--cursor-default)");
    const fwd = (type: number) => (p: PointerSample) => {
      p.preventDefault();
      pushInput(type, Math.round(p.clientX), Math.round(p.clientY), 0);
    };
    const disposeStream = onElementPointerStream(el, {
      onDown: fwd(IN_DOWN),
      onMove: fwd(IN_MOVE),
      onUp: fwd(IN_UP),
      onContextMenu: (p) => p.preventDefault(),
    });
    const detach = mountToDocumentBody(el);
    overlay = {
      el,
      detach,
      canvases: [],
      unwire: disposeStream,
    };
  }

  function dropOverlay(): void {
    if (!overlay) return;
    overlay.unwire();
    overlay.detach();
    overlay = null;
  }

  function syncMenus(menuCount: number): void {
    if (!menuCount) {
      dropOverlay();
      return;
    }
    ensureOverlay();
    if (!overlay) return;
    const U = u32();
    const B = u8();
    const buf = U[tableW + H_SCREENBUF];
    const rowBytes = U[tableW + H_SCREENRB];
    if (!buf || !rowBytes) return;
    const bpp = U[tableW + H_BPP] | 0;
    // Rebuild canvas set when the rect list changes; reblit every frame
    // (menus animate hover state).
    for (let i = 0; i < menuCount && i < MAX_MENUS; i++) {
      const m = tableW + MENUS_OFF + i * 4;
      const l = U[m] | 0,
        t = U[m + 1] | 0,
        r = U[m + 2] | 0,
        b = U[m + 3] | 0;
      const w = r - l,
        h = b - t;
      if (w <= 0 || h <= 0) continue;
      let c = overlay.canvases[i];
      if (!c || c.l !== l || c.t !== t || c.w !== w || c.h !== h) {
        if (c) c.canvas.el.remove();
        const canvas = createCanvas();
        canvas.setBacking(w, h);
        canvas.style("position", "absolute");
        canvas.style("left", l + "px");
        canvas.style("top", t + "px");
        canvas.style("width", w + "px");
        canvas.style("height", h + "px");
        overlay.el.append(canvas.el);
        c = { canvas, l, t, w, h };
        overlay.canvases[i] = c;
      }
      const img = new ImageData(c.w, c.h);
      convertScreenRect(B, buf, rowBytes, bpp, c.l, c.t, img, 0, 0, c.w, c.h);
      c.canvas.ctx().putImageData(img, 0, 0);
    }
    while (overlay.canvases.length > menuCount) {
      overlay.canvases.pop()?.canvas.el.remove();
    }
  }

  // ── cursor bridge: classic 16×16 cursor → CSS cursor on our surfaces ──

  function applyCursor(css: string): void {
    cursorCss = css;
    for (const v of views.values()) v.canvas?.style("cursor", css);
    strip?.canvas?.style("cursor", css);
    if (overlay) overlay.el.style.setProperty("cursor", css);
  }

  function syncCursor(): void {
    const U = u32();
    const seq = Atomics.load(U, tableW + C_SEQ);
    if (seq === lastCursorSeq) return;
    lastCursorSeq = seq;
    if (!U[tableW + C_VISIBLE]) {
      applyCursor("none");
      return;
    }
    const img = new ImageData(16, 16);
    for (let i = 0; i < 256; i++) {
      const v = U[tableW + C_PIXELS + i];
      img.data[i * 4] = (v >>> 16) & 255;
      img.data[i * 4 + 1] = (v >>> 8) & 255;
      img.data[i * 4 + 2] = v & 255;
      img.data[i * 4 + 3] = v >>> 24;
    }
    const hx = U[tableW + C_HOTX] | 0;
    const hy = U[tableW + C_HOTY] | 0;
    applyCursor(`url(${dataUrlFromImageData(img)}) ${hx} ${hy}, default`);
  }

  // ── desktop-resize → guest screen follows (debounced) ─────────────────
  // The guest screen tracks the Yore viewport so whole-screen apps keep
  // filling it as the window resizes.

  let resizeTimer = 0;
  const onDesktopResize = (): void => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (disposed) return;
      const U = u32();
      const curW = U[tableW + H_SCREENW] | 0;
      const curH = U[tableW + H_SCREENH] | 0;
      const wa = workingArea();
      const w = Math.max(640, wa.width);
      const h = Math.max(480, wa.height);
      if (w === curW && h === curH) return;
      pushInput(IN_RESIZE_SCREEN, w, h, 0);
    }, 300);
  };

  // ── the poll loop ──────────────────────────────────────────────────────

  function tick(): void {
    if (disposed) return;
    raf = requestAnimationFrame(tick);
    const U = u32();
    if (rootlessDebug && ++dbgTicks % 60 === 0) {
      const magicOk = U[tableW + H_MAGIC] === YORE_MAGIC;
      const verOk = U[tableW + H_VERSION] === YORE_VERSION;
      let vis = 0;
      if (magicOk && verOk) {
        for (let i = 0; i < MAX_WINS; i++) {
          const sw = tableW + HDR_WORDS + i * SLOT_WORDS;
          if (U[sw + S_HWND] && U[sw + S_FLAGS] & 1) vis++;
        }
      }
      console.log(
        `[executor-rootless] tick#${dbgTicks} magic=${magicOk} ver=${verOk} ` +
          `mbarH=${U[tableW + H_MBAR] | 0} menus=${U[tableW + H_MENUCOUNT] | 0} ` +
          `front=${U[tableW + H_FRONT]} guestVisibleWindows=${vis} yoreWindows=${views.size}`,
      );
    }
    if (U[tableW + H_MAGIC] !== YORE_MAGIC) return; // engine not up yet
    if (U[tableW + H_VERSION] !== YORE_VERSION) return; // ABI mismatch

    // Menu bar strip + dropdown overlay (the Classic-style global bar).
    const mbarH = U[tableW + H_MBAR] | 0;
    const screenW = U[tableW + H_SCREENW] | 0;
    if (strip && strip.winEl && screenW > 0 && strip.w !== screenW) {
      dropStrip(); // guest screen resized — remount at the new width
    }
    if (!strip && mbarH > 0 && screenW > 0) mountStrip(screenW, mbarH);
    syncCursor();
    const menuCount = U[tableW + H_MENUCOUNT] | 0;
    syncMenus(menuCount);
    // One gate for all Classic system chrome: the Platinum menubar strip
    // AND the Browser's launcher band (shell views below) show only while
    // an Executor window is focused (or a menu is down).
    const chromeShown = stripVisible(menuCount > 0);
    // Tell the guest when THIS instance is no longer the active Yore app
    // (desktop click / another Yore window) — and when it becomes active
    // again. Menus-open counts as focused (chromeShown already includes
    // that); without this, Mac windows stay hilited after the host leaves.
    syncHostFocus(chromeShown);
    if (strip?.winEl) {
      // visibility, not display: the window's flex layout (display:flex,
      // set by showWindowGroup) must survive the toggle or yore-body
      // collapses to 0 height and the canvas becomes unhittable.
      strip.winEl.style.setProperty("visibility", chromeShown ? "" : "hidden");
      if (chromeShown) blitStrip();
    }

    const seqBefore = Atomics.load(U, tableW + H_SEQ);
    if (seqBefore & 1) return; // writer active — try next frame

    const live = new Set<number>();
    for (let i = 0; i < MAX_WINS; i++) {
      const slotW = tableW + HDR_WORDS + i * SLOT_WORDS;
      const hwnd = U[slotW + S_HWND];
      if (!hwnd) continue;
      const flags = U[slotW + S_FLAGS];
      const visible = (flags & 1) !== 0;
      if (!visible) continue;
      live.add(hwnd);

      const gx = U[slotW + S_SX] | 0;
      const gy = U[slotW + S_SY] | 0;
      const w = U[slotW + S_SW] | 0;
      const h = U[slotW + S_SH] | 0;
      if (w <= 0 || h <= 0) continue;

      let view = views.get(hwnd);
      if (!view) {
        const titleBytes = u8().subarray(
          (slotW + S_TITLE) * 4,
          (slotW + S_TITLE) * 4 + TITLE_BYTES,
        );
        view = mountView(hwnd, decodeTitle(titleBytes), w, h, (flags & 4) !== 0);
        view.gx = gx;
        view.gy = gy;
        view.lastTitleSeq = U[slotW + S_TITLESEQ];
        views.set(hwnd, view);
        continue; // still mounting; blit after winEl + flushBlit
      }
      if (!view.canvas || !view.winEl) {
        // Keep guest geometry fresh while async mount runs so .then's
        // positionView/fitView see the post-wCalcRgns struct rect (not the
        // content-only rect from WindowCreated). Do not blit/ack yet —
        // canvas can exist before winEl (toolkit setup vs .then).
        view.gx = gx;
        view.gy = gy;
        view.w = w;
        view.h = h;
        continue;
      }

      // Shell strip: same focus gate as the menubar (see chromeShown).
      if (view.shell && view.winEl) {
        view.winEl.style.setProperty("visibility", chromeShown ? "" : "hidden");
        if (!chromeShown) continue; // skip blits while hidden
      }

      // Geometry follow (resize = slice 2 territory, but stay correct).
      if (w !== view.w || h !== view.h) {
        view.w = w;
        view.h = h;
        view.canvas.setBacking(w, h);
        view.canvas.style("width", w + "px");
        view.canvas.style("height", h + "px");
        view.image = new ImageData(w, h);
        view.lastDirtySeq = 0; // force full reblit
        fitView(view);
      } else if (view.winEl) {
        // Self-heal: async mount's first fitView can race a later guest
        // shrink, or run while offsetWidth is still 0 and skip — leave the
        // frame at the stale mount size. Also re-assert position: cluster
        // reflow used to overwrite identity-mapped tops before we marked
        // these windows data-detached. Compare left/top exactly; size allows
        // a few px of chrome inset from fitView's dw/dh.
        const vis = visibleHostSize(view);
        const sw = parseFloat(view.winEl.style.getPropertyValue("width")) || 0;
        const sh = parseFloat(view.winEl.style.getPropertyValue("height")) || 0;
        if (
          view.winEl.style.getPropertyValue("left") !== vis.x + "px" ||
          view.winEl.style.getPropertyValue("top") !== vis.y + "px" ||
          Math.abs(sw - vis.w) > 4 ||
          Math.abs(sh - vis.h) > 4
        ) {
          positionView(view);
          fitView(view);
        }
      }
      if (gx !== view.gx || gy !== view.gy) {
        view.gx = gx;
        view.gy = gy;
        positionView(view);
        fitView(view);
      }

      const titleSeq = U[slotW + S_TITLESEQ];
      if (titleSeq !== view.lastTitleSeq) {
        view.lastTitleSeq = titleSeq;
        const titleBytes = u8().subarray(
          (slotW + S_TITLE) * 4,
          (slotW + S_TITLE) * 4 + TITLE_BYTES,
        );
        const t = decodeTitle(titleBytes) || "Mac";
        view.setTitle(t);
        view.winEl.setAttribute("label", t);
      }

      blit(view, slotW);
    }

    // Guest → Yore raise: when the GUEST brings a window forward (an app's
    // own SelectWindow), the Yore window follows. Host pointerdown already
    // activate()s; with independent-stack that puts the clicked window on
    // top of its siblings. This path covers guest-initiated raises too —
    // showWindowGroup → bringToFront is idempotent when already frontmost
    // as a cluster, and still re-orders siblings under independent-stack.
    const frontHwnd = U[tableW + H_FRONT];
    if (frontHwnd !== lastFrontHwnd) {
      lastFrontHwnd = frontHwnd;
      const fv = views.get(frontHwnd);
      // Shell strip exemption: the Browser re-fronts its launcher band
      // after every close/launch (in its native single-screen world that
      // was invisible — nothing could overlap the band). Mirroring that as
      // a Yore raise trampled unrelated Yore apps and stole focus, so system
      // chrome never rides the raise mirror.
      if (fv?.win && !fv.shell) {
        showWindowGroup(fv.win);
      }
    }

    // Torn snapshot? Skip destructive cleanup this frame.
    const seqAfter = Atomics.load(U, tableW + H_SEQ);
    if (seqAfter !== seqBefore) return;

    for (const view of Array.from(views.values())) {
      if (!live.has(view.hwnd)) destroyView(view);
    }
  }

  return {
    start() {
      if (!raf && !disposed) raf = requestAnimationFrame(tick);
      disposeResize = onWindowResize(onDesktopResize);
    },
    raise() {
      // Raise the group-lead strip → shows the menubar and (via the group)
      // the app's frontmost content window. Before the strip mounts, fall
      // back to any content window so an early raise still surfaces something.
      if (strip?.win) {
        showWindowGroup(strip.win);
        return;
      }
      for (const v of views.values()) {
        if (v.win) {
          showWindowGroup(v.win);
          return;
        }
      }
    },
    dispose() {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (mountCatchupTimer) clearTimeout(mountCatchupTimer);
      mountCatchupTimer = 0;
      mountCatchupUntil = 0;
      disposeResize?.();
      disposeResize = null;
      clearTimeout(resizeTimer);
      dropOverlay();
      dropStrip();
      for (const view of Array.from(views.values())) destroyView(view);
    },
  };
}
