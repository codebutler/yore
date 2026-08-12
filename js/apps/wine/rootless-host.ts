// rootless-host.ts — shared Wine rootless compositor (docs/boxedwine-integration-
// report.md §4.6). One product surface for:
//
//   framed (Phase 0 spike) — single SDL/OffscreenCanvas desktop; not this file.
//   rootless (shipping)    — each top-level HWND → a real `.yore-window`.
//
// wine-assembly paints via transferred OffscreenCanvas in the worker
// (wine-worker-shell.ts). BoxedWine `/dev/pcwm` delivers SURFACE_FLUSH pixels
// on the MAIN thread (SAB / copy-out) — so this host keeps a regular
// <canvas> + 2d context per hwnd and NEVER calls transferControlToOffscreen.
// BGRA dirty rects are converted to RGBA and putImageData'd here.
//
// DOM-typed, zero `any`, registered in tsconfig.drivers.json (exempt from the
// no-DOM gate). Assembly protocol adapter comes later; BoxedWine pcwm is first.

import {
  closeWindow,
  maximizeWindow,
  showWindowGroup,
  unmaximizeWindow,
} from "../../window-actions.ts";
import {
  encodeChrome,
  encodeClipboard,
  encodeInput,
  type DecodedPcwmMessage,
  type PcwmInputKind,
  PCWM_FMT,
} from "./winepc-abi.ts";
import { blitBgraToRgba } from "./pcwm-blit.ts";
import { acceptGuestCreate, isTransientPopup } from "./rootless-create-filter.ts";
import { clearWindowOwner, setWindowOwner } from "../../window-manager/index.ts";

export type WineRootlessMode = "native" | "managed";

export interface WineRootlessHostOpts {
  mode: WineRootlessMode;
  onStatus?: (s: string) => void;
  /** First CREATE adopted the primary boot panel. */
  onAdopted?: () => void;
  /** Deliver a host→guest frame (INPUT / CHROME) the host already encoded. */
  onHostToGuest: (bytes: Uint8Array) => void;
  /** Boot panel host element for the primary hwnd. */
  getPrimaryHostEl: () => HTMLElement | null;
  /**
   * Primary `.yore-window` (light DOM). Required for native/CSD sizing — the
   * host element lives in a shadow root so parentElement walks can't reach
   * the window (Assembly uses the same callback).
   */
  getPrimaryWin?: () => HTMLElement | null;
  /** Registry / mount app id (default "wine"). */
  appId?: string;
}

export interface WineRootlessHost {
  handleGuestMessage(msg: DecodedPcwmMessage): void;
  /** Push host clipboard text into the guest (H2G CLIPBOARD). */
  pushClipboard(text: string): void;
  dispose(): void;
}

/** Win32 cursor name → css/cursors.css var suffix (unknown → default). */
const CURSOR_ALIASES: Record<string, string> = {
  default: "default",
  arrow: "default",
  text: "text",
  ibeam: "text",
  wait: "wait",
  progress: "progress",
  crosshair: "crosshair",
  pointer: "pointer",
  hand: "pointer",
  move: "move",
  "col-resize": "col-resize",
  "row-resize": "row-resize",
  "not-allowed": "not-allowed",
  help: "help",
  grab: "grab",
  grabbing: "grabbing",
};

interface HostView {
  hwnd: number;
  /** Guest owner HWND (0 = none) — a dialog's owner, not its parent. */
  owner: number;
  primary: boolean;
  canvas: HTMLCanvasElement | null;
  ctx: CanvasRenderingContext2D | null;
  image: ImageData | null;
  host: HTMLElement | null;
  winEl: HTMLElement | null;
  setTitle: (t: string) => void;
  lastW: number;
  lastH: number;
  lastX: number;
  lastY: number;
  title: string;
  unwire: (() => void) | null;
  /** Secondary still mounting — drop on settle if destroyed meantime. */
  dead: boolean;
  /** Owned popup / dialog / menu at mount time (the guest reported an owner). */
  owned: boolean;
  /**
   * This window carries no pc titlebar — the guest paints its own frame. Fixed
   * at mount, because chrome can't be grown onto a live window: everything that
   * asks "does this have a frame?" (sizing, the host-driven caption band) must
   * read THIS and not `owned`, which tracks a relation the guest can change
   * later.
   */
  chromeless: boolean;
  /** Transient popup (menu / tooltip): a window, but never a taskbar entry. */
  transient: boolean;
  /**
   * Flushes that arrived while the window was still mounting. A secondary
   * window is materialized BY its first SURFACE_FLUSH, and mounting is async
   * (dynamic imports + mountToolkitWindow), so that flush — and any that
   * follow before the canvas exists — would otherwise be dropped on the floor.
   * A window that keeps repainting never noticed; a Win32 menu, which paints
   * exactly once and then waits for the user, came up blank white forever.
   */
  queuedFlush: Extract<DecodedPcwmMessage, { type: "SURFACE_FLUSH" }>[];
  /** Pending dirty rect for the deferred putImageData (see blitFlush). */
  dirty: { x0: number; y0: number; x1: number; y1: number } | null;
  /** A deferred putImageData is scheduled for this view. */
  blitScheduled: boolean;
}

/** Cap the pre-mount flush queue (~480KB a frame) — a menu needs one. */
const MAX_QUEUED_FLUSH = 16;

/**
 * Input pipeline tracing — `localStorage["yore.wine.bwInputDebug"] = "1"`.
 * Prints every host→guest INPUT frame with the hwnd it targets, so a dead
 * click can be told apart from a click that was never encoded (the driver
 * pairs this with the /dev/pcwm READ counters — see wm-servicer's stats()).
 */
function inputDebug(): boolean {
  try {
    return (
      (globalThis as { localStorage?: Storage }).localStorage?.getItem("yore.wine.bwInputDebug") ===
      "1"
    );
  } catch {
    return false;
  }
}

/** Diagnostic: drop the GPU upload only — see the call site in blitFlush. */
function skipBlitUpload(): boolean {
  try {
    return (
      (globalThis as { localStorage?: Storage }).localStorage?.getItem(
        "yore.wine.skipBlitUpload",
      ) === "1"
    );
  } catch {
    return false;
  }
}

function keepForBrowser(e: KeyboardEvent): boolean {
  const vk = e.keyCode;
  if (e.metaKey) return true;
  if (vk === 44 || vk === 116 || vk === 122 || vk === 123) return true;
  if (e.ctrlKey && (vk === 82 || vk === 87 || vk === 84 || vk === 9)) return true;
  if (e.ctrlKey && e.shiftKey && (vk === 73 || vk === 74 || vk === 67)) return true;
  if (e.ctrlKey && (vk === 187 || vk === 189 || vk === 48)) return true;
  if (e.altKey && vk === 115) return true;
  return false;
}

function closestTkWindow(el: HTMLElement | null): HTMLElement | null {
  // Walk light DOM + shadow hosts (composed tree). A bare parentElement walk
  // stops at the shadow root and never sees `.yore-window`.
  let cur: Element | null = el;
  while (cur) {
    if (cur instanceof HTMLElement && cur.classList.contains("yore-window")) return cur;
    if (cur.parentElement) {
      cur = cur.parentElement;
      continue;
    }
    const root = cur.getRootNode();
    cur = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

function winSetTitle(winEl: HTMLElement | null, title: string): void {
  const w = winEl as (HTMLElement & { setTitle?: (t: string) => void }) | null;
  w?.setTitle?.(title);
}

/** Taskbar button text (js/taskbar/task-buttons.ts reads `label`). */
function setWindowLabel(winEl: HTMLElement | null, title: string): void {
  if (winEl && title) winEl.setAttribute("label", title);
}

const DEFAULT_W = 320;
const DEFAULT_H = 240;

export function createWineRootlessHost(opts: WineRootlessHostOpts): WineRootlessHost {
  const native = opts.mode === "native";
  const appId = opts.appId ?? "wine";
  const views = new Map<number, HostView>();
  /** CREATE seen but not yet painted — avoids white ghost shells for IME/OLE/etc. */
  const pending = new Map<number, Extract<DecodedPcwmMessage, { type: "CREATE" }>>();
  let primaryAssigned = false;
  let disposed = false;

  function sendInput(partial: {
    hwnd: number;
    kind: PcwmInputKind;
    x?: number;
    y?: number;
    abs?: boolean;
    button?: number;
    deltaY?: number;
    vk?: number;
    ch?: number;
    dbl?: boolean;
  }): void {
    if (disposed) return;
    if (inputDebug() && partial.kind !== "move") {
      console.log(
        `[wine-input] send ${partial.kind} hwnd=${partial.hwnd.toString(16)} ` +
          `x=${partial.x ?? "-"} y=${partial.y ?? "-"} abs=${partial.abs ? 1 : 0} ` +
          `btn=${partial.button ?? "-"} vk=${partial.vk ?? "-"}`,
      );
    }
    opts.onHostToGuest(encodeInput(partial));
  }

  function sendChromeClose(hwnd: number): void {
    if (disposed) return;
    opts.onHostToGuest(encodeChrome({ hwnd, action: "close" }));
  }

  function makeCanvas(view: HostView): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = view.lastW;
    canvas.height = view.lastH;
    canvas.tabIndex = 0;
    canvas.style.cssText =
      "position:absolute;left:0;top:0;display:block;outline:none;" +
      "image-rendering:pixelated;cursor:var(--cursor-default);";
    canvas.style.width = view.lastW + "px";
    canvas.style.height = view.lastH + "px";
    if (native) canvas.setAttribute("data-no-drag", "");
    return canvas;
  }

  function bindCanvas(view: HostView, canvas: HTMLCanvasElement): void {
    view.canvas = canvas;
    view.ctx = canvas.getContext("2d", { alpha: false });
    // Opaque white clear — unflushed regions must not show desktop through
    // (XRGB guests leave alpha 0; alpha:false alone isn't enough after resize).
    if (view.ctx) {
      view.ctx.fillStyle = "#ffffff";
      view.ctx.fillRect(0, 0, view.lastW, view.lastH);
    }
    // Seed the backing ImageData by CONSTRUCTION, never by canvas readback:
    // its contents are known (the opaque white just painted), and
    // ctx.getImageData here is a GPU sync+readback on the first frame of
    // EVERY guest window — measured at 31.9s(!) under a software-GL pipeline
    // (#859's headline freeze) and a needless pipeline stall on any GPU.
    // Same recipe as ensureBuffer below.
    view.image = new ImageData(view.lastW, view.lastH);
    view.image.data.fill(255);
    view.unwire = wireViewInput(view);
    // Replay whatever painted while we were mounting (see queuedFlush) —
    // starting from the LAST full-surface flush: everything before it is
    // superseded, and replaying every stale frame enqueues one giant GPU
    // upload sequence (measured 26-30s of software-GL raster behind which a
    // renderer sync IPC — and so the whole desktop — sat blocked, #859).
    const queued = view.queuedFlush;
    view.queuedFlush = [];
    let start = 0;
    for (let i = queued.length - 1; i >= 0; i--) {
      const q = queued[i]!;
      if (q.x === 0 && q.y === 0 && q.w >= view.lastW && q.h >= view.lastH) {
        start = i;
        break;
      }
    }
    for (let i = start; i < queued.length; i++) blitFlush(view, queued[i]!);
  }

  function ensureBuffer(view: HostView, w: number, h: number): void {
    if (w <= 0 || h <= 0) return;
    if (view.lastW === w && view.lastH === h && view.canvas && view.image) return;
    const old = view.image;
    const oldW = view.lastW;
    const oldH = view.lastH;
    view.lastW = w;
    view.lastH = h;
    const cv = view.canvas;
    if (!cv) return;
    // Main-thread 2d canvas: width/height attrs are writable (unlike post-transfer).
    // Resetting width/height drops the 2d context state — reacquire opaque.
    cv.width = w;
    cv.height = h;
    cv.style.width = w + "px";
    cv.style.height = h + "px";
    view.ctx = cv.getContext("2d", { alpha: false });
    const next = new ImageData(w, h);
    // Opaque white fill, then restore prior pixels on grow/shrink.
    next.data.fill(255);
    if (old && oldW > 0 && oldH > 0) {
      const copyW = Math.min(oldW, w);
      const copyH = Math.min(oldH, h);
      const src = old.data;
      const dst = next.data;
      for (let row = 0; row < copyH; row++) {
        const s = row * oldW * 4;
        const d = row * w * 4;
        dst.set(src.subarray(s, s + copyW * 4), d);
      }
    }
    view.image = next;
    view.ctx?.putImageData(next, 0, 0);
  }

  function fitView(view: HostView): void {
    const { winEl, host: hostBox, canvas } = view;
    if (!canvas) return;
    canvas.style.width = view.lastW + "px";
    canvas.style.height = view.lastH + "px";
    if (!winEl || !hostBox) return;
    // Native/CSD: the guest bitmap IS the frame — size the chromeless pc
    // window to the HWND exactly. Measuring titlebar/border deltas here left
    // grey gutters (boot size 820×660 vs SkiFree 800×800).
    if (view.chromeless) {
      winEl.style.width = view.lastW + "px";
      winEl.style.height = view.lastH + "px";
      hostBox.style.width = view.lastW + "px";
      hostBox.style.height = view.lastH + "px";
      return;
    }
    const dw = winEl.offsetWidth - hostBox.clientWidth;
    const dh = winEl.offsetHeight - hostBox.clientHeight;
    if (dw >= 0 && dh >= 0 && winEl.offsetWidth > 0) {
      winEl.style.width = view.lastW + dw + "px";
      winEl.style.height = view.lastH + dh + "px";
    } else {
      winEl.style.width = view.lastW + "px";
      winEl.style.height = view.lastH + "px";
    }
  }

  function positionNative(view: HostView): void {
    if (!native || !view.winEl) return;
    view.winEl.style.left = view.lastX + "px";
    view.winEl.style.top = view.lastY + "px";
  }

  function wireViewInput(view: HostView): () => void {
    const cv = view.canvas!;
    const hwnd = view.hwnd;
    /** Win98-ish caption band for host-driven native drag (guest modal move
     *  loops don't wake reliably on the shared /dev/pcwm SAB). */
    const NATIVE_CAPTION_H = 28;

    const coords = (clientX: number, clientY: number): { x: number; y: number; abs?: boolean } => {
      if (native) {
        const content = document.getElementById("content");
        const origin = content?.getBoundingClientRect();
        return {
          x: Math.round(clientX - (origin?.left ?? 0)),
          y: Math.round(clientY - (origin?.top ?? 0)),
          abs: true,
        };
      }
      const rect = cv.getBoundingClientRect();
      return {
        x: Math.floor(((clientX - rect.left) * view.lastW) / Math.max(1, rect.width)),
        y: Math.floor(((clientY - rect.top) * view.lastH) / Math.max(1, rect.height)),
      };
    };

    const mouse = (kind: PcwmInputKind, e: MouseEvent): void => {
      sendInput({
        hwnd,
        kind,
        ...coords(e.clientX, e.clientY),
        button: e.button,
        dbl: kind === "down" && e.detail >= 2,
      });
    };

    let dragging = false;
    let captionDrag: { grabX: number; grabY: number; origX: number; origY: number } | null = null;

    const windowMouseMove = (e: MouseEvent): void => {
      if (!dragging) return;
      e.preventDefault();
      if (captionDrag && view.winEl) {
        const nx = Math.round(captionDrag.origX + (e.clientX - captionDrag.grabX));
        const ny = Math.round(captionDrag.origY + (e.clientY - captionDrag.grabY));
        view.lastX = nx;
        view.lastY = ny;
        view.winEl.style.left = nx + "px";
        view.winEl.style.top = ny + "px";
        if (inputDebug())
          console.log(`[wine-input] chrome move hwnd=${hwnd.toString(16)} ${nx},${ny}`);
        opts.onHostToGuest(encodeChrome({ hwnd, action: "move", x: nx, y: ny }));
        return;
      }
      mouse("move", e);
    };
    const windowMouseUp = (e: MouseEvent): void => {
      if (!dragging) return;
      dragging = false;
      e.preventDefault();
      if (captionDrag) {
        captionDrag = null;
        // Final move already streamed; still deliver up for guest state.
        mouse("up", e);
      } else {
        mouse("up", e);
      }
      window.removeEventListener("mousemove", windowMouseMove, true);
      window.removeEventListener("mouseup", windowMouseUp, true);
    };

    const onMouseDown = (e: MouseEvent): void => {
      e.preventDefault();
      cv.focus();
      const local = coords(e.clientX, e.clientY);
      // Native CSD: host owns caption drag so the window moves even when the
      // guest move-loop can't wake on /dev/pcwm mid-gesture.
      // `owned` (mount-time), NOT `chromeless`: in native mode every window is
      // chromeless, so testing that here would disable the caption band on the
      // very windows it exists for. What's excluded is owned popups/menus,
      // which have no caption to grab.
      if (native && e.button === 0 && !view.owned) {
        const canvasY = native
          ? (() => {
              const rect = cv.getBoundingClientRect();
              return Math.floor(((e.clientY - rect.top) * view.lastH) / Math.max(1, rect.height));
            })()
          : local.y;
        const canvasX = (() => {
          const rect = cv.getBoundingClientRect();
          return Math.floor(((e.clientX - rect.left) * view.lastW) / Math.max(1, rect.width));
        })();
        // Leave the close/min/max buttons (right ~50px) to the guest.
        if (canvasY >= 0 && canvasY < NATIVE_CAPTION_H && canvasX < view.lastW - 50) {
          captionDrag = {
            grabX: e.clientX,
            grabY: e.clientY,
            origX: view.lastX,
            origY: view.lastY,
          };
          dragging = true;
          window.addEventListener("mousemove", windowMouseMove, true);
          window.addEventListener("mouseup", windowMouseUp, true);
          return;
        }
      }
      mouse("down", e);
      dragging = true;
      window.addEventListener("mousemove", windowMouseMove, true);
      window.addEventListener("mouseup", windowMouseUp, true);
    };
    const onMouseMove = (e: MouseEvent): void => {
      if (dragging) return;
      mouse("move", e);
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      sendInput({
        hwnd,
        kind: "wheel",
        ...coords(e.clientX, e.clientY),
        deltaY: e.deltaY,
      });
    };
    const onContextMenu = (e: Event): void => e.preventDefault();
    const onKeyDown = (e: KeyboardEvent): void => {
      sendInput({ hwnd, kind: "keydown", vk: e.keyCode });
      if (keepForBrowser(e)) return;
      const ch =
        !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1
          ? e.key.charCodeAt(0)
          : e.key === "Enter"
            ? 13
            : 0;
      if (ch) sendInput({ hwnd, kind: "keypress", ch });
      e.preventDefault();
      e.stopPropagation();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      sendInput({ hwnd, kind: "keyup", vk: e.keyCode });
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

  function adoptPrimary(view: HostView): void {
    const host = opts.getPrimaryHostEl();
    if (!host) {
      opts.onStatus?.("rootless: no primary host element");
      return;
    }
    primaryAssigned = true;
    const canvas = makeCanvas(view);
    host.replaceChildren();
    host.appendChild(canvas);
    view.host = host;
    view.winEl = (opts.getPrimaryWin?.() as HTMLElement | null) || closestTkWindow(host);
    if (!native) {
      view.setTitle = (t) => winSetTitle(view.winEl, t);
      if (view.title) view.setTitle(view.title);
    }
    if (native && view.winEl) view.winEl.classList.add("wl-csd");
    bindCanvas(view, canvas);
    fitView(view);
    positionNative(view);
    opts.onAdopted?.();
    // Re-fit after the window is shown — minimized offsetWidth was 0 and some
    // toolkit layout only settles post-reveal.
    requestAnimationFrame(() => {
      if (!disposed && views.get(view.hwnd) === view) {
        fitView(view);
        positionNative(view);
      }
    });
  }

  function spawnSecondary(view: HostView): void {
    const hwnd = view.hwnd;
    void (async () => {
      const [{ mountToolkitWindow }, { buildGuestFrame }] = await Promise.all([
        import("../../gui-app.ts"),
        import("./view.ts"),
      ]);
      if (disposed || view.dead || !views.has(hwnd)) return;

      // Owned popups/menus: chromeless always (the owner HWND owns the chrome).
      const chromeless = view.chromeless;
      // No `group`: a group makes every guest window a subordinate of one
      // cluster lead, and the taskbar only builds a button for a lead (see
      // js/taskbar/task-buttons.ts isLead) — so a whole app's worth of guest
      // windows collapsed into a single button. Guest top-levels aren't docked
      // panels; each one is its own window, with its own task button.
      const { win: el } = await mountToolkitWindow(
        {
          app: appId,
          title: `${appId} · ${hwnd.toString(16)}`,
          label: view.title || appId,
          width: view.lastW + (chromeless ? 0 : 8),
          height: view.lastH + (chromeless ? 0 : 30),
          noResize: true,
          noMaximize: true,
          minimized: true,
          // Menus / tooltips are windows, not taskbar entries (see
          // isTransientPopup — this is Win32's own rule).
          ...(view.transient ? { noTaskButton: true } : {}),
          ...(chromeless ? { noTitlebar: true } : { onClose: () => sendChromeClose(hwnd) }),
        },
        (chrome) => {
          if (!chromeless) {
            chrome.setTitle(view.title || appId);
            view.setTitle = (t) => {
              chrome.setTitle(t);
              setWindowLabel(view.winEl, t);
            };
          } else {
            // Chromeless/CSD: the guest paints its own caption, but the task
            // button still reads the `label` attribute — keep it in sync so a
            // retitle (WM_SETTEXT) shows up in the taskbar.
            view.setTitle = (t) => setWindowLabel(view.winEl, t);
          }
          const frame = buildGuestFrame(chrome, chromeless);
          frame.withHost((hostEl) => {
            const hostBox = hostEl as HTMLElement;
            const canvas = makeCanvas(view);
            hostBox.appendChild(canvas);
            view.host = hostBox;
            bindCanvas(view, canvas);
          });
          return frame;
        },
      );

      if (disposed || view.dead || !views.has(hwnd)) {
        closeWindow(el);
        return;
      }
      const winEl = el as HTMLElement;
      view.winEl = winEl;
      if (chromeless) winEl.classList.add("wl-csd");
      // Guest ownership (dialogs, menus, popups) becomes a real WM relation:
      // the owned window stacks above its owner and stays there through every
      // later activation. A one-shot zIndex bump here was not enough — the WM
      // hands out a fresh z on each raise, so clicking the owner buried its own
      // modal dialog and the app went silent while the dialog was invisible.
      linkOwner(view);
      // …and adopt any window that named THIS one as its owner while it was
      // still mounting: both ends mount asynchronously, so a submenu can beat
      // the menu that owns it (mIRC's "Recent Servers ▸" is exactly that).
      for (const other of views.values()) {
        if (other !== view && other.owner === hwnd) linkOwner(other);
      }
      fitView(view);
      positionNative(view);
      showWindowGroup(el);
    })();
  }

  /**
   * Hand the guest's owner relation to the window manager, once both ends have
   * a mounted `.yore-window`. Idempotent and safe to call repeatedly: mounting
   * is async at both ends, so whichever settles second is the one that
   * completes the link.
   */
  function linkOwner(view: HostView): void {
    if (!view.winEl) return;
    if (!view.owner) {
      // Win32 dropped ownership (or never had it) — the WM must forget too,
      // or a window keeps being pinned above one it no longer belongs to.
      clearWindowOwner(view.winEl);
      return;
    }
    const ownerWin = views.get(view.owner)?.winEl;
    if (ownerWin) setWindowOwner(view.winEl, ownerWin);
  }

  function destroyView(view: HostView): void {
    view.dead = true;
    view.unwire?.();
    view.unwire = null;
    if (view.primary) {
      // Primary stays for the session — only drop the canvas.
      view.canvas?.remove();
      view.canvas = null;
      view.ctx = null;
      view.image = null;
      view.host = null;
    } else if (view.winEl) {
      closeWindow(view.winEl);
      view.winEl = null;
    }
    views.delete(view.hwnd);
  }

  function blitFlush(
    view: HostView,
    msg: Extract<DecodedPcwmMessage, { type: "SURFACE_FLUSH" }>,
  ): void {
    if (msg.format !== PCWM_FMT.BGRA32) return;
    if (!view.ctx || !view.image || !view.canvas) {
      // Still mounting — hold the pixels for bindCanvas to replay. COPY the
      // pixels: the servicer reuses one scratch buffer across rounds (GC
      // churn fix, #859), so a held view would be clobbered by the next
      // frame. This queue branch is the ONE place a frame outlives dispatch.
      if (!view.dead && view.queuedFlush.length < MAX_QUEUED_FLUSH) {
        view.queuedFlush.push({ ...msg, pixels: msg.pixels.slice() });
      }
      return;
    }
    let { x, y, w, h, pitch, pixels } = msg;
    if (w <= 0 || h <= 0) return;
    // Grow the backing store if the dirty rect extends past the current size.
    const needW = Math.max(view.lastW, x + w);
    const needH = Math.max(view.lastH, y + h);
    if (needW !== view.lastW || needH !== view.lastH) {
      ensureBuffer(view, needW, needH);
      fitView(view);
    }
    if (!view.image || !view.ctx) return;

    x = Math.max(0, Math.min(x, view.lastW));
    y = Math.max(0, Math.min(y, view.lastH));
    w = Math.min(w, view.lastW - x);
    h = Math.min(h, view.lastH - y);
    if (w <= 0 || h <= 0) return;
    if (pitch < w * 4) pitch = w * 4;

    // Pixel conversion is a bun-tested pure leaf (pcwm-blit.ts) with a
    // word-at-a-time fast path: this runs on the main thread inside the pcwm
    // dispatch, and the guest's next SAB round queues behind it, so the scalar
    // byte loop this replaced cost ~63ms per flush and starved guest input.
    const tConv = performance.now();
    blitBgraToRgba(pixels, pitch, x, y, w, h, view.image.data, view.image.width);
    const tDone = performance.now();
    if (tDone - tConv > 250) {
      console.warn(
        `[bw-pcwm] SLOW blit conv=${Math.round(tDone - tConv)}ms ` +
          `${w}x${h}@${x},${y} img=${view.image.width}x${view.image.height}`,
      );
    }
    // Defer the GPU-touching putImageData and coalesce to ONE upload per
    // ~frame: a busy guest flushes far faster than the display can show, and
    // every upload is real GPU raster work (under software GL a stream of
    // full-canvas uploads monopolized the GPU process for 26-30s while a
    // renderer sync IPC blocked behind it — #859 mechanism 3). The pixels are
    // already in view.image; only the upload waits. setTimeout over rAF: rAF
    // starves in hidden/occluded pages and the upload must still happen.
    const d = view.dirty;
    if (d) {
      d.x0 = Math.min(d.x0, x);
      d.y0 = Math.min(d.y0, y);
      d.x1 = Math.max(d.x1, x + w);
      d.y1 = Math.max(d.y1, y + h);
    } else {
      view.dirty = { x0: x, y0: y, x1: x + w, y1: y + h };
    }
    if (!view.blitScheduled) {
      view.blitScheduled = true;
      setTimeout(() => {
        view.blitScheduled = false;
        const r = view.dirty;
        view.dirty = null;
        if (!r || view.dead || !view.ctx || !view.image) return;
        // Diagnostic A/B (#859): `localStorage["yore.wine.skipBlitUpload"]="1"`
        // keeps every other step — window mount, canvas alloc, pixel
        // conversion — and drops ONLY the GPU-touching upload. The #859 boot
        // stall is ~29s of NATIVE main-thread time with ~0 JS samples, so the
        // cost is not the JS that queues the work; this isolates whether it is
        // the upload itself or window/canvas creation. Guest windows stay blank
        // while it's on — that's the point, not a bug.
        if (skipBlitUpload()) return;
        view.ctx.putImageData(view.image, 0, 0, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
      }, 16);
    }
  }

  function materialize(msg: Extract<DecodedPcwmMessage, { type: "CREATE" }>): HostView | null {
    if (views.has(msg.hwnd)) return views.get(msg.hwnd) ?? null;
    if (!acceptGuestCreate(msg)) return null;

    const w = msg.w > 0 ? msg.w : DEFAULT_W;
    const h = msg.h > 0 ? msg.h : DEFAULT_H;
    // `msg.parent` carries the guest OWNER hwnd (GA_ROOTOWNER), not the
    // window parent — an owned dialog's parent is the desktop, which is why
    // this used to be 0 for every dialog Wine ever opened.
    const owned = msg.parent !== 0 && (views.has(msg.parent) || pending.has(msg.parent));
    // Don't adopt the boot panel for shell chrome (app bars, placeholders) —
    // wait for a real client window (SkiFree 800×800, PuTTY config, etc.).
    // Measured against the size the guest REPORTED, not the DEFAULT_W/H
    // fallback: a menu popup is created 0×0 and must never claim the primary
    // slot just because the fallback happens to clear the threshold.
    const canBePrimary = !primaryAssigned && !owned && msg.w >= 200 && msg.h >= 200;
    const view: HostView = {
      hwnd: msg.hwnd,
      owner: msg.parent | 0,
      primary: canBePrimary,
      canvas: null,
      ctx: null,
      image: null,
      host: null,
      winEl: null,
      setTitle: () => {},
      lastW: w,
      lastH: h,
      lastX: msg.x,
      lastY: msg.y,
      title: msg.title || "",
      unwire: null,
      dead: false,
      queuedFlush: [],
      owned,
      chromeless: native || owned,
      transient: isTransientPopup(msg.style, msg.exstyle),
      dirty: null,
      blitScheduled: false,
    };
    if (inputDebug()) {
      console.log(
        `[wine-input] materialize hwnd=${msg.hwnd.toString(16)} owner=${view.owner.toString(16)} ` +
          `${w}x${h} @${msg.x},${msg.y} primary=${view.primary ? 1 : 0} owned=${view.owned ? 1 : 0} ` +
          `style=${(msg.style >>> 0).toString(16)} ex=${(msg.exstyle >>> 0).toString(16)} ` +
          `"${view.title}"`,
      );
    }
    views.set(msg.hwnd, view);
    pending.delete(msg.hwnd);
    if (view.primary) adoptPrimary(view);
    else spawnSecondary(view);
    return view;
  }

  function onCreate(msg: Extract<DecodedPcwmMessage, { type: "CREATE" }>): void {
    if (views.has(msg.hwnd) || pending.has(msg.hwnd)) return;
    if (!acceptGuestCreate(msg)) return;
    // Defer host yore-window until first SURFACE_FLUSH. Wine creates many
    // top-level helpers at boot; materializing them eagerly painted opaque
    // white canvases in the top-left with no pixels ever arriving.
    pending.set(msg.hwnd, msg);
  }

  function applyFullscreen(hwnd: number, enter: boolean): void {
    const v = views.get(hwnd);
    if (!v?.winEl) return;
    // Phase 3 DirectDraw policy: one maximized pc window (still a real
    // .yore-window), not a nested multi-app desktop.
    if (enter) maximizeWindow(v.winEl);
    else unmaximizeWindow(v.winEl);
  }

  function applyCursor(name: string): void {
    const key = CURSOR_ALIASES[name] || CURSOR_ALIASES[name.toLowerCase()] || "default";
    const css = `var(--cursor-${key})`;
    for (const v of views.values()) {
      if (v.canvas) v.canvas.style.cursor = css;
    }
  }

  function handleGuestMessage(msg: DecodedPcwmMessage): void {
    if (disposed) return;
    try {
      const ls = (globalThis as { localStorage?: Storage }).localStorage;
      if (ls?.getItem("yore.wine.bwWmDebug") === "1") {
        if (msg.type === "CREATE") {
          console.log(`pcwm: CREATE id=${msg.hwnd} ${msg.w}x${msg.h} "${msg.title || ""}"`);
        } else if (msg.type === "SURFACE_FLUSH") {
          console.log(
            `pcwm: FLUSH id=${msg.hwnd} ${msg.w}x${msg.h} @${msg.x},${msg.y} bytes=${msg.pixels?.byteLength ?? 0}`,
          );
        }
      }
    } catch {
      /* ignore */
    }
    switch (msg.type) {
      case "CREATE":
        onCreate(msg);
        break;
      case "DESTROY": {
        if (inputDebug()) console.log(`[wine-input] destroy hwnd=${msg.hwnd.toString(16)}`);
        pending.delete(msg.hwnd);
        const v = views.get(msg.hwnd);
        if (v) destroyView(v);
        break;
      }
      case "POS": {
        if (inputDebug()) {
          console.log(
            `[wine-input] pos hwnd=${msg.hwnd.toString(16)} @${msg.x},${msg.y} ` +
              `${msg.w}x${msg.h} owner=${(msg.owner ?? 0).toString(16)} flags=${msg.flags.toString(16)}`,
          );
        }
        // POS carries win32u's `owner_hint`, and a window is always positioned
        // before it can paint — so a still-pending CREATE has the ownership by
        // the time the first SURFACE_FLUSH materializes it. Stash it on the
        // pending frame's `parent` slot, which materialize() reads.
        const owner = msg.owner ?? 0;
        const pend = pending.get(msg.hwnd);
        if (pend) {
          pending.set(msg.hwnd, {
            ...pend,
            parent: owner,
            x: msg.x,
            y: msg.y,
            w: msg.w > 0 ? msg.w : pend.w,
            h: msg.h > 0 ? msg.h : pend.h,
          });
          break;
        }
        const v = views.get(msg.hwnd);
        if (!v) break;
        // Ownership can change over a window's life, including being dropped,
        // so POS is authoritative. Re-link on every one, not only when the
        // hwnd changes — the owner may have finished mounting since the last
        // attempt.
        v.owner = owner;
        linkOwner(v);
        v.lastX = msg.x;
        v.lastY = msg.y;
        if (msg.w > 0 && msg.h > 0) ensureBuffer(v, msg.w, msg.h);
        if (native) positionNative(v);
        else fitView(v);
        // Native still needs the CSS box sized to the guest client.
        if (native) fitView(v);
        break;
      }
      case "TITLE": {
        const pend = pending.get(msg.hwnd);
        if (pend) {
          pending.set(msg.hwnd, { ...pend, title: msg.title });
          break;
        }
        const v = views.get(msg.hwnd);
        if (!v) break;
        v.title = msg.title;
        v.setTitle(msg.title);
        break;
      }
      case "SURFACE_FLUSH": {
        // Phase timing (#859): one SURFACE_FLUSH dispatch measured 30.7s of
        // synchronous main-thread time — name the phase before fixing it.
        const tFlush = performance.now();
        let v = views.get(msg.hwnd);
        let tMat = tFlush;
        if (!v) {
          const pend = pending.get(msg.hwnd);
          if (pend) {
            v = materialize(pend) ?? undefined;
            tMat = performance.now();
          }
        }
        if (v) blitFlush(v, msg);
        const tEnd = performance.now();
        if (tEnd - tFlush > 250) {
          console.warn(
            `[bw-pcwm] SLOW flush hwnd=${msg.hwnd.toString(16)} total=${Math.round(tEnd - tFlush)}ms ` +
              `materialize=${Math.round(tMat - tFlush)}ms blit=${Math.round(tEnd - tMat)}ms ` +
              `rect=${msg.w}x${msg.h}@${msg.x},${msg.y}`,
          );
        }
        break;
      }
      case "CURSOR":
        applyCursor(msg.name);
        break;
      case "ICON":
        // Titlebar icons: store for a future paintGlyph path; no emoji fallback.
        void msg.png;
        break;
      case "CLIPBOARD_SET":
        void import("../../clipboard.ts").then(({ copyText }) => copyText(msg.text));
        break;
      case "FULLSCREEN":
        applyFullscreen(msg.hwnd, msg.enter);
        break;
      case "QUIT":
        opts.onStatus?.(msg.reason || "guest quit");
        break;
    }
  }

  function pushClipboard(text: string): void {
    if (disposed) return;
    opts.onHostToGuest(encodeClipboard(text));
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    pending.clear();
    for (const view of Array.from(views.values())) {
      view.dead = true;
      view.unwire?.();
      view.unwire = null;
      if (view.primary) {
        view.canvas?.remove();
      } else if (view.winEl) {
        closeWindow(view.winEl);
      }
      views.delete(view.hwnd);
    }
  }

  return { handleGuestMessage, pushClipboard, dispose };
}
