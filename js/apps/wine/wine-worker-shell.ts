// wine-worker-shell.ts — the MAIN-THREAD side of Wine's worker runner (issue
// #594). The whole vendored wine-assembly interpreter stack — wasm run loop,
// renderer, managed compositor, guest-coordinate input mapping, guest VFS —
// lives in ONE dedicated Worker (./worker/guest-worker.js); this driver is a
// thin shell implementing the WineDriver surface (wine-common.ts) that:
//
//   - mounts/adopts a pc window per guest top-level window and hands each
//     one's canvas to the worker via transferControlToOffscreen — the worker
//     owns the bitmap from then on. After the transfer, reading OR writing
//     canvas.width/height on the placeholder element THROWS, so the shell
//     tracks each view's logical size itself (lastW/lastH, fed by view-open /
//     view-geom) and only ever touches style.width/height (CSS px).
//   - forwards DOM input as canvas-local device px (or absolute pc-desktop
//     coords in native mode, whose mapping is window-independent) — the guest
//     mapping, Win32 modal blocking, and z-raise all live worker-side.
//   - services the worker's synchronous guest-C:\ write-through (#660: the "go"
//     futex wake → the async-VFS servicer) and registry/INI write-throughs
//     (storage-set).
//   - watchdogs the worker's heartbeat — the actual deliverable of #594: a
//     wedged guest program freezes ITS worker, never the tab, and the shell
//     offers "End Program" / "Wait" instead of the desktop dying with it.
//
// Message contract: ./worker/protocol.ts (frozen, imported by both sides).
// DOM-typed, zero `any`, registered in tsconfig.drivers.json (which also
// exempts it from the no-DOM gate).

import { mountToolkitWindow } from "../../gui-app.ts";
import {
  closeWindow,
  minimizeWindow,
  restoreWindow,
  showWindowGroup,
  TOPIC_WINDOW_CLOSED,
} from "../../window-actions.ts";
import { bringToFront, removeFromActiveStack } from "../../window-manager/index.ts";
import { alertDialog, confirmDialog } from "../../dialog.ts";
import { pickPath } from "../../file-picker.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.ts";
import { readBlob, write as vfsWrite } from "../../vfs/index.ts";
import * as vfs from "../../vfs/index.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import {
  createSockServicer,
  createSockSab,
  type SockServicer,
  type NetBackend,
} from "./worker/winsock.ts";
import { copyText, getClipboardText } from "../../clipboard.ts";
import { getIdentitySync } from "../../net-fs/identity.ts";
import { buildGuestFrame } from "./view.ts";
import {
  wineCursorDebug,
  wineFocusDebug,
  wineTreeDebug,
  wineSockDebug,
  wineComicFakeJoin,
  type WineDecorations,
} from "./settings.ts";
import {
  CURSOR_TOKENS,
  VENDOR_BASE,
  GUEST_W,
  GUEST_H,
  normalizeNewlines,
  unimplementedApiMessage,
  type WineBootInput,
  type WineCallbacks,
  type WineDriver,
} from "./wine-common.ts";
import { on as busOn, emit as busEmit } from "../../bus.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../window-manager/index.ts";
import {
  WATCHDOG_TIMEOUT_MS,
  SHUTDOWN_GRACE_MS,
  type AudioOp,
  type BootMessage,
  type DropdownMessage,
  type ExitedMessage,
  type InputKind,
  type MainToWorker,
  type ViewOpenMessage,
  type WorkerToMain,
} from "./worker/protocol.ts";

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

// ── Session caches (module-level: paid once per page, not per launch) ──────

/** The compiled x86-interpreter module, posted back by the worker's first-boot
 *  WAT compile (`compiled`) and handed into every subsequent boot so relaunch
 *  never recompiles (the worker-side analog of WineAssembly._wasmModulePromise). */
let cachedWasmModule: WebAssembly.Module | null = null;

/** Session cache for src/api_table.json (the shell pre-fetches it so the
 *  worker's init never does a relative fetch that would 404 off our layout —
 *  same reasoning as wine-window.ts's ensureApiTable). */
let apiTablePromise: Promise<unknown> | null = null;

/** TEST-ONLY (scripts/e2e/wine-worker.mjs): live drivers' hang-posters. The
 *  e2e freeze test needs a real wedged worker; `debugHangGuests()` sends every
 *  running guest the protocol's debug-hang (an infinite loop in the worker) so
 *  the watchdog path is proven end-to-end without a wedging guest program. */
const hangHooks = new Set<() => void>();

export function debugHangGuests(): number {
  for (const hang of hangHooks) hang();
  return hangHooks.size;
}

function ensureApiTable(): Promise<unknown> {
  if (!apiTablePromise) {
    const p = fetch(VENDOR_BASE + "src/api_table.json").then((r) => {
      if (!r.ok) throw new Error("api_table.json: HTTP " + r.status);
      return r.json();
    });
    apiTablePromise = p;
    // Allow a retry after a failed fetch instead of caching the rejection.
    p.catch(() => {
      if (apiTablePromise === p) apiTablePromise = null;
    });
  }
  return apiTablePromise;
}

// The usable pc desktop (#content is fixed inset:0, so its origin is the
// viewport; subtract the taskbar so a maximized guest window doesn't hide under
// it). This is the guest's screen size in native mode. (Replicates the
// unexported helper in wine-window.ts — both files are DOM drivers.)
function desktopSize(): { w: number; h: number } {
  const taskbar = document.querySelector("cb-taskbar");
  const taskH = taskbar instanceof HTMLElement ? taskbar.offsetHeight : 40;
  return {
    w: Math.max(320, window.innerWidth),
    h: Math.max(240, window.innerHeight - taskH),
  };
}

// One pc cb-window presenting one guest top-level window. lastW/lastH are the
// tracked logical (device-px) canvas size — the ONLY size source after the
// canvas transfers its control (the element's width/height attrs are frozen
// and throw on access). lastX/lastY are guest-desktop coords (native-mode
// window position); `title` buffers the latest caption so a secondary mounting
// asynchronously picks it up.
interface ShellView {
  hwnd: number;
  primary: boolean;
  canvasEl: HTMLCanvasElement | null;
  host: HTMLElement | null;
  winEl: HTMLElement | null;
  setTitle: (t: string) => void;
  lastW: number;
  lastH: number;
  lastX: number;
  lastY: number;
  title: string;
  fitted: boolean;
  unwire: (() => void) | null;
  /** The guest minimized this window: its pc window is in the taskbar. */
  minimized: boolean;
  /** Watches the pc window's `.minimized` class so a user taskbar restore is
   *  relayed to the guest (restore-request). Live only while minimized. */
  restoreObserver: MutationObserver | null;
}

export function createWineWorkerDriver(
  hostEl: unknown,
  cb: WineCallbacks,
  mode: WineDecorations = "managed",
  /** Per-instance WM group (taskbar cluster + independent-stack siblings). */
  group = "wine",
): WineDriver {
  const host = hostEl as HTMLElement;
  const native = mode === "native";
  const focusDebug = wineFocusDebug();

  let worker: Worker | null = null;
  let booted = false;
  let running = false;
  let exited = false;
  let tornDown = false;
  let exeName = "program.exe";
  // #660: the FS servicers the worker's SyncVfsClients block on. `servicer`
  // (C:\) persists guest writes against the exe's folder — null for a read-only
  // location (transient C:\, no persist). `hostServicer` (Z:\) serves live
  // reads+writes against /Home so the guest can browse the host in place; it's
  // always present. A `go` message names which drive's SAB has the pending op.
  let servicer: { service: () => Promise<void> } | null = null;
  let hostServicer: { service: () => Promise<void> } | null = null;
  // Unsubscribe the servicers' read-caches from external VFS changes (a file
  // edited in another app) — called at teardown so the closures don't leak.
  let unsubExeCache: (() => void) | null = null;
  let unsubHostCache: (() => void) | null = null;
  // Wine usermode socket egress: the servicer the worker's SyncSockClient blocks
  // on, driven against pc's shared vnet host-socket seam. Null unless the
  // Internet uplink was enabled when this guest launched.
  let netServicer: SockServicer | null = null;
  let primaryAssigned = false;
  const views = new Map<number, ShellView>();
  let bootSettle: { resolve: () => void; reject: (err: Error) => void } | null = null;
  let onResize: (() => void) | null = null;

  // The dropdown-menu float: a fixed body-mounted canvas the WORKER paints
  // into (its control transfers with the boot message). The shell only
  // positions/sizes it; w/h track the last dropdown message's logical size —
  // like the views, the element's own width/height are stale after transfer.
  let dropdown: { el: HTMLCanvasElement; w: number; h: number; unwire: () => void } | null = null;

  // Watchdog state (armed on "running"): the worker heartbeats every
  // HEARTBEAT_MS while its run loop is alive; a gap over WATCHDOG_TIMEOUT_MS
  // means the guest wedged its worker (an infinite message loop, a spinning
  // program) and we offer End Program / Wait.
  let lastBeat = 0;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogPrompting = false;

  let shutdownTimer: ReturnType<typeof setTimeout> | null = null;

  // Clipboard bridge (shell half): pc's clipboard lives on the main thread, the
  // guest EDIT buffer in the worker. We forward pc→worker on change
  // (clipboard-host) and apply the worker's guest-copies (clipboard-copy). The
  // worker owns the sync decision (it holds the guest buffer). `clipHostSent`
  // is the last text we forwarded, so applying a guest-copy doesn't echo back.
  let clipHostWatch: ReturnType<typeof setInterval> | null = null;
  let clipHostSent = "";
  const pushHostClipboard = (): void => {
    const h = normalizeNewlines(getClipboardText());
    if (h === clipHostSent) return;
    clipHostSent = h;
    post({ type: "clipboard-host", text: h });
  };

  const post = (m: MainToWorker, transfer?: Transferable[]): void => {
    worker?.postMessage(m, transfer ?? []);
  };

  // TEST-ONLY freeze injection (see debugHangGuests above).
  const hangHook = (): void => post({ type: "debug-hang" });

  function settleBootResolve(): void {
    const s = bootSettle;
    bootSettle = null;
    s?.resolve();
  }

  function settleBootReject(err: Error): void {
    const s = bootSettle;
    bootSettle = null;
    s?.reject(err);
  }

  // ── Guest cursor (worker `cursor` messages) ──────────────────────────────
  // Win32 has ONE screen cursor, so apply the guest's choice to every view
  // canvas — only the one under the pointer shows it. Tokens resolve through
  // pc's cursor theme vars so guest cursors (frame resize arrows included)
  // match the desktop's pixelart set. `name` is guest-driven: validate against
  // the fixed token set before it touches style.
  let guestCursor = "default";
  const cursorDebug = wineCursorDebug();
  const cdbg = (...args: unknown[]): void => {
    if (cursorDebug) console.log("[wine-cursor:shell]", ...args);
  };

  function cursorCss(name: string): string {
    return `var(--cursor-${name})`;
  }

  function onCursor(name: string): void {
    if (!CURSOR_TOKENS.has(name)) {
      cdbg(`REJECTED unknown token "${name}"`);
      return;
    }
    if (name === guestCursor) {
      cdbg(`cursor ${name} (already applied)`);
      return;
    }
    cdbg(`cursor ${guestCursor} → ${name}, styling ${views.size} view canvas(es)`);
    guestCursor = name;
    for (const v of views.values()) {
      if (v.canvasEl) v.canvasEl.style.cursor = cursorCss(name);
    }
  }

  // ── View lifecycle (port of wine-window.ts's managed window manager) ─────

  // Build a view canvas at the CURRENT tracked size, then transfer control to
  // the worker. Attribute size must be set BEFORE the transfer (it throws
  // after); the worker resizes the OffscreenCanvas itself on geometry changes,
  // main only ever adjusts the CSS box from then on.
  function makeViewCanvas(view: ShellView): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = view.lastW;
    canvas.height = view.lastH;
    canvas.tabIndex = 0;
    canvas.style.cssText = "position:absolute;left:0;top:0;display:block;outline:none;";
    canvas.style.cursor = cursorCss(guestCursor);
    canvas.style.width = view.lastW + "px";
    canvas.style.height = view.lastH + "px";
    // Native (CSD): the guest's own titlebar handles dragging — mark the canvas
    // [data-no-drag] so pc's whole-window drag never hijacks a guest click
    // (same seam the Wayland compositor uses for CSD clients).
    if (native) canvas.setAttribute("data-no-drag", "");
    return canvas;
  }

  function transferCanvas(view: ShellView, canvas: HTMLCanvasElement): void {
    const off = canvas.transferControlToOffscreen();
    if (wineTreeDebug()) {
      console.log(
        "[wine-canvas:shell] transfer hwnd",
        (view.hwnd >>> 0).toString(16),
        `${canvas.width}x${canvas.height}`,
      );
    }
    post({ type: "canvas", hwnd: view.hwnd, canvas: off }, [off]);
  }

  // Click-to-raise among sibling Wine windows (WM group stacking otherwise
  // freezes z by shadow/position — Amp wants that; Wine windows don't).
  function stampStackAttrs(winEl: HTMLElement, primary: boolean): void {
    winEl.setAttribute("group", group);
    winEl.setAttribute("independent-stack", "");
    if (primary) winEl.setAttribute("group-lead", "");
  }

  // Guest caption hilite rides pc activation of this instance's group.
  // Edges post host-focus so DefWindowProc NC paint unhilites when another
  // pc app (or another Wine instance) is frontmost.
  let hostFocused: boolean | null = null;
  function syncHostFocus(): void {
    const active = document.querySelector(".tk-window.active");
    const focused = active?.getAttribute("group") === group;
    if (hostFocused === focused) return;
    const prev = hostFocused;
    hostFocused = focused;
    if (focusDebug) {
      console.log(
        `[wine-focus] hostFocus ${prev}→${focused}` +
          (prev === null ? " (initial)" : ` → ${focused ? "RESUME" : "SUSPEND"}`) +
          ` active=${active?.getAttribute("app")}/${active?.getAttribute("group")}`,
      );
    }
    if (prev === null) return; // initial sample — don't suspend a fresh boot
    post({ type: "host-focus", focused });
  }
  const unsubFocus = busOn(TOPIC_WINDOWS_CHANGED, () => syncHostFocus());

  function adoptPrimary(view: ShellView): void {
    primaryAssigned = true;
    const canvas = makeViewCanvas(view);
    host.appendChild(canvas);
    view.canvasEl = canvas;
    view.host = host;
    view.winEl = (cb.getPrimaryWin() as HTMLElement) ?? null;
    view.setTitle = native ? () => {} : cb.setTitle;
    transferCanvas(view, canvas);
    view.unwire = wireViewInput(view);
    cb.onAdopted();
    if (!native) view.setTitle(view.title || exeName);
    // Native: strip pc's own frame (background/border/shadow) so only the
    // guest's Win98 decoration shows.
    if (view.winEl) {
      if (native) view.winEl.classList.add("wl-csd");
      stampStackAttrs(view.winEl, true);
    }
    fitView(view);
    positionNative(view);
    syncHostFocus();
  }

  function spawnSecondary(view: ShellView): void {
    const hwnd = view.hwnd;
    void mountToolkitWindow(
      {
        app: "wine",
        group,
        // `title` is the cb-window's unique `name` attribute — keep it
        // internal-unique; the visible label is set via chrome.setTitle.
        title: `${exeName} · ${hwnd.toString(16)}`,
        label: view.title || exeName,
        width: view.lastW + (native ? 0 : 8),
        height: view.lastH + (native ? 0 : 30),
        noResize: true,
        noMaximize: true,
        minimized: true,
        // Native (CSD): no pc frame — the guest's Win98 titlebar is the frame,
        // and its own × posts WM_CLOSE. Managed: pc's × asks the guest to close.
        ...(native
          ? { noTitlebar: true }
          : { onClose: () => post({ type: "close-request", hwnd }) }),
      },
      (chrome) => {
        if (!native) {
          chrome.setTitle(view.title || exeName);
          view.setTitle = (t) => chrome.setTitle(t);
        }
        const frame = buildGuestFrame(chrome, native);
        frame.withHost((el) => {
          const hostBox = el as HTMLElement;
          const canvas = makeViewCanvas(view);
          hostBox.appendChild(canvas);
          view.host = hostBox;
          view.canvasEl = canvas;
          // Transfer immediately (inside the synchronous builder) — the worker
          // may already be painting frames for this hwnd; don't gate the
          // canvas reply on the mount settling.
          transferCanvas(view, canvas);
        });
        return frame;
      },
    ).then(({ win: el }) => {
      // Torn down, closed, or rebound onto another ShellView while mounting —
      // drop the orphan. `views.has(hwnd)` alone is not enough: PuTTY's config
      // → terminal path view-closes this secondary then view-rebinds the
      // primary onto the same hwnd, which would re-pass a has() check and
      // leave a second pc window on screen.
      if (tornDown || views.get(hwnd) !== view) {
        closeWindow(el);
        return;
      }
      const winEl = el as HTMLElement;
      view.winEl = winEl;
      // Native: strip pc's own frame so only the guest's Win98 decoration
      // shows — the compositor's CSD class.
      if (native) winEl.classList.add("wl-csd");
      stampStackAttrs(winEl, false);
      view.unwire = wireViewInput(view);
      fitView(view);
      positionNative(view);
      showWindowGroup(el);
      syncHostFocus();
    });
  }

  function onViewOpen(m: ViewOpenMessage): void {
    if (tornDown || exited) return;
    const view: ShellView = {
      hwnd: m.hwnd,
      primary: m.primary,
      canvasEl: null,
      host: null,
      winEl: null,
      setTitle: () => {},
      lastW: m.w,
      lastH: m.h,
      lastX: m.x,
      lastY: m.y,
      title: m.title,
      fitted: false,
      unwire: null,
      minimized: false,
      restoreObserver: null,
    };
    views.set(m.hwnd, view);
    if (m.primary) adoptPrimary(view);
    else spawnSecondary(view);
  }

  // ── Minimize / restore ───────────────────────────────────────────────────
  // The guest's own Win98 minimize button (native mode) or an SC_MINIMIZE from
  // the program routes here: minimize the pc window to the taskbar rather than
  // freezing it (the old behavior — the compositor stopped painting a hidden
  // window but never told the shell, so the pc window sat dead). Restoring from
  // the taskbar posts restore-request back so the guest un-minimizes and paints.

  function stopRestoreWatch(view: ShellView): void {
    view.restoreObserver?.disconnect();
    view.restoreObserver = null;
  }

  function watchRestore(view: ShellView): void {
    const winEl = view.winEl;
    if (!winEl) return;
    stopRestoreWatch(view);
    let wasMin = winEl.classList.contains("minimized");
    const obs = new MutationObserver(() => {
      const isMin = winEl.classList.contains("minimized");
      // .minimized present → absent while we still consider it minimized = the
      // user restored it from the taskbar. Ask the guest to un-minimize.
      if (wasMin && !isMin && view.minimized) {
        view.minimized = false;
        stopRestoreWatch(view);
        post({ type: "restore-request", hwnd: view.hwnd });
      }
      wasMin = isMin;
    });
    obs.observe(winEl, { attributes: true, attributeFilter: ["class"] });
    view.restoreObserver = obs;
  }

  function onViewMinimize(hwnd: number): void {
    const view = views.get(hwnd);
    if (!view || view.minimized || !view.winEl) return;
    view.minimized = true;
    minimizeWindow(view.winEl);
    watchRestore(view);
  }

  function onViewRestore(hwnd: number): void {
    const view = views.get(hwnd);
    if (!view || !view.minimized) return;
    view.minimized = false;
    // Disconnect first: restoreWindow() removes .minimized, which would
    // otherwise trip the observer into a redundant restore-request.
    stopRestoreWatch(view);
    if (view.winEl?.classList.contains("minimized")) restoreWindow(view.winEl);
  }

  function destroyView(view: ShellView): void {
    stopRestoreWatch(view);
    view.unwire?.();
    view.unwire = null;
    if (view.primary) {
      // The primary frame belongs to index.ts's instance window: closing it
      // ends the app session (registry maybeQuit runs teardown).
      view.canvasEl?.remove();
      view.canvasEl = null;
      if (view.winEl && exited) closeWindow(view.winEl);
    } else if (view.winEl) {
      // Guest hwnd is already gone — remove THIS host only. closeWindow would
      // hideSingleWindow (secondaries lack group-lead): ghost panel, no
      // focusPrevious. destroyWindowGroup would tear down the whole wine-*
      // cluster including Calculator. Hard-remove + raise a survivor so the
      // owner regains host focus (and guest NC paint follows via host-focus /
      // front-hwnd invalidate).
      const win = view.winEl;
      win.classList.remove("visible", "active");
      removeFromActiveStack(win);
      win.remove();
      busEmit(TOPIC_WINDOW_CLOSED, win);
    }
    views.delete(view.hwnd);
    const survivor = [...views.values()].find(
      (v) =>
        v.winEl?.isConnected &&
        !v.minimized &&
        !v.winEl.classList.contains("minimized") &&
        !v.winEl.dataset.closed,
    );
    if (survivor?.winEl) {
      bringToFront(survivor.winEl);
      syncHostFocus();
    }
  }

  // Size the pc window so its body exactly fits the view's content region
  // (the tracked lastW/lastH — the canvas attrs are unreadable post-transfer).
  function fitView(view: ShellView): void {
    const { winEl, host: hostBox, canvasEl } = view;
    if (!canvasEl) return;
    canvasEl.style.width = view.lastW + "px";
    canvasEl.style.height = view.lastH + "px";
    if (!winEl || !hostBox) return; // secondary still mounting — refit lands then
    const dw = winEl.offsetWidth - hostBox.clientWidth;
    const dh = winEl.offsetHeight - hostBox.clientHeight;
    if (dw >= 0 && dh >= 0 && winEl.offsetWidth > 0) {
      winEl.style.width = view.lastW + dw + "px";
      winEl.style.height = view.lastH + dh + "px";
      view.fitted = true;
    }
  }

  // Native (CSD): the guest screen == the pc desktop, so a guest window at
  // (x, y) sits at exactly that pc-desktop coordinate — an identity map.
  // (#content is fixed inset:0, so its child windows' left/top ARE viewport
  // coordinates.) The worker streams view-position during caption drags.
  function positionNative(view: ShellView): void {
    if (!native || !view.winEl) return;
    view.winEl.style.left = view.lastX + "px";
    view.winEl.style.top = view.lastY + "px";
  }

  // ── Input forwarding (DOM half of wine-window.ts's wireViewInput) ────────
  // The shell only converts a DOM event to surface-local device px (or
  // absolute desktop coords in native mode); the guest-coordinate mapping,
  // modal blocking, and z-raise live worker-side.

  function wireViewInput(view: ShellView): () => void {
    const cv = view.canvasEl!;
    const hwnd = view.hwnd;

    // Native: window-INDEPENDENT absolute mapping (never reads the moving
    // canvas rect, so live-dragging a window can't feed its own motion back
    // into the pointer). Managed: canvas-local device px via the tracked
    // lastW/lastH — cv.width is stale after transferControlToOffscreen.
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

    const mouse = (kind: InputKind, e: MouseEvent): void => {
      post({
        type: "input",
        hwnd,
        kind,
        ...coords(e.clientX, e.clientY),
        button: e.button,
        // detail>=2 marks the 2nd click of a double-click — the worker folds it
        // into WM_LBUTTONDBLCLK (listbox folder navigation, drive [Z:] hop).
        dbl: kind === "down" && e.detail >= 2,
      });
    };

    // Window-level capture during a button-down drag, exactly like the legacy
    // driver — coords may go negative outside the canvas; the worker copes.
    let dragging = false;
    const windowMouseMove = (e: MouseEvent): void => {
      if (!dragging) return;
      e.preventDefault();
      mouse("move", e);
    };
    const windowMouseUp = (e: MouseEvent): void => {
      if (!dragging) return;
      dragging = false;
      e.preventDefault();
      mouse("up", e);
      window.removeEventListener("mousemove", windowMouseMove, true);
      window.removeEventListener("mouseup", windowMouseUp, true);
    };

    const onMouseDown = (e: MouseEvent): void => {
      e.preventDefault();
      cv.focus();
      mouse("down", e); // worker applies modal blocking + guest z-raise
      dragging = true;
      window.addEventListener("mousemove", windowMouseMove, true);
      window.addEventListener("mouseup", windowMouseUp, true);
    };
    const onMouseMove = (e: MouseEvent): void => {
      if (dragging) return; // window-capture handler owns it
      mouse("move", e);
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      post({
        type: "input",
        hwnd,
        kind: "wheel",
        ...coords(e.clientX, e.clientY),
        deltaY: e.deltaY,
      });
    };
    const onContextMenu = (e: Event): void => e.preventDefault();
    const onKeyDown = (e: KeyboardEvent): void => {
      post({ type: "input", hwnd, kind: "keydown", vk: e.keyCode });
      if (keepForBrowser(e)) return;
      // keypress → worker handleKeyPress delivers WM_CHAR only to WAT EDIT
      // controls (config dialogs). Non-edit windows (PuTTY terminal) ignore it
      // so ToAsciiEx-on-KEYDOWN stays single-char.
      const ch =
        !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1
          ? e.key.charCodeAt(0)
          : e.key === "Enter"
            ? 13
            : 0;
      if (ch) post({ type: "input", hwnd, kind: "keypress", ch });
      e.preventDefault();
      e.stopPropagation();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      post({ type: "input", hwnd, kind: "keyup", vk: e.keyCode });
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

  // ── Dropdown float ────────────────────────────────────────────────────────
  // Open dropdown menus are TOP-LEVEL surfaces, not window content: the WORKER
  // paints them into this transferred canvas; the shell positions the float at
  // the owner view's screen location. Its pointer events forward as hwnd 0
  // (the protocol's dropdown surface id) in float-local device px — the worker
  // adds its own guest anchor.

  function createDropdownFloat(): OffscreenCanvas {
    const el = document.createElement("canvas");
    // Menu z-band (cb-window scheme: windows 100–700, modal/menus 800) so the
    // dropdown floats above its own window and any sibling. pixelated keeps
    // the Win98 bitmap crisp when the surface is scaled.
    el.style.cssText =
      "position:fixed;z-index:800;image-rendering:pixelated;" +
      "box-shadow:2px 2px 5px rgb(0 0 0 / 0.35);display:none;";
    document.body.appendChild(el);

    // Float-local device px via the TRACKED logical size (the element's own
    // width/height are stale after the transfer, same as the views).
    const local = (e: MouseEvent): { x: number; y: number } => {
      const rect = el.getBoundingClientRect();
      const d = dropdown!;
      return {
        x: Math.round(((e.clientX - rect.left) * d.w) / Math.max(1, rect.width)),
        y: Math.round(((e.clientY - rect.top) * d.h) / Math.max(1, rect.height)),
      };
    };
    const onMove = (e: MouseEvent): void => {
      post({ type: "input", hwnd: 0, kind: "move", ...local(e) });
    };
    const onDown = (e: MouseEvent): void => {
      e.preventDefault();
      post({ type: "input", hwnd: 0, kind: "down", ...local(e), button: e.button });
    };
    const onUp = (e: MouseEvent): void => {
      e.preventDefault();
      post({ type: "input", hwnd: 0, kind: "up", ...local(e), button: e.button });
    };
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mousedown", onDown);
    el.addEventListener("mouseup", onUp);
    dropdown = {
      el,
      w: 1,
      h: 1,
      unwire: () => {
        el.removeEventListener("mousemove", onMove);
        el.removeEventListener("mousedown", onDown);
        el.removeEventListener("mouseup", onUp);
      },
    };
    return el.transferControlToOffscreen();
  }

  function onDropdown(m: DropdownMessage): void {
    const d = dropdown;
    if (!d) return;
    if (!m.visible) {
      d.el.style.display = "none";
      return;
    }
    const view = views.get(m.ownerHwnd ?? 0);
    if (!view?.canvasEl) {
      d.el.style.display = "none";
      return;
    }
    // dx/dy are the dropdown anchor's offset from the OWNER view's canvas
    // origin in guest px — map through that canvas's client rect at ITS
    // device→css scale (rect ÷ tracked lastW; canvas.width is stale).
    const rect = view.canvasEl.getBoundingClientRect();
    const scale = rect.width / Math.max(1, view.lastW);
    d.w = m.w ?? d.w;
    d.h = m.h ?? d.h;
    d.el.style.left = rect.left + (m.dx ?? 0) * scale + "px";
    d.el.style.top = rect.top + (m.dy ?? 0) * scale + "px";
    d.el.style.width = d.w * scale + "px";
    d.el.style.height = d.h * scale + "px";
    d.el.style.display = "block";
  }

  function hideDropdownFloat(): void {
    if (dropdown) dropdown.el.style.display = "none";
  }

  function removeDropdownFloat(): void {
    if (!dropdown) return;
    dropdown.unwire();
    dropdown.el.remove();
    dropdown = null;
  }

  // ── Watchdog (armed on "running") ────────────────────────────────────────

  function disarmWatchdog(): void {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function armWatchdog(): void {
    lastBeat = performance.now();
    disarmWatchdog();
    watchdogTimer = setInterval(() => {
      if (exited || tornDown) {
        disarmWatchdog();
        return;
      }
      const gap = performance.now() - lastBeat;
      if (gap > WATCHDOG_TIMEOUT_MS) {
        if (wineTreeDebug()) console.warn("[wine-watchdog] trip, gap ms", Math.round(gap));
        void promptFrozen();
      }
    }, 1000);
  }

  // The guest missed its heartbeat: pause the watchdog (no stacked prompts)
  // and ask. "End Program" terminates the frozen worker — the one thing a
  // main-thread runner could never do; "Wait" re-arms with a fresh deadline
  // (long installers/loads legitimately starve the loop).
  async function promptFrozen(): Promise<void> {
    if (watchdogPrompting) return;
    watchdogPrompting = true;
    disarmWatchdog();
    try {
      const end = await confirmDialog(
        `${exeName} is not responding. End the program? Unsaved work will be lost.`,
        { title: "Wine", okLabel: "End Program", cancelLabel: "Wait" },
      );
      if (exited || tornDown) return; // resolved itself / closed while asking
      if (end) terminateFrozen();
      else armWatchdog(); // resets lastBeat — a fresh WATCHDOG_TIMEOUT_MS grace
    } finally {
      watchdogPrompting = false;
    }
  }

  // Hard-kill a wedged worker. Pending worker-side mirror ops are lost — the
  // worker is frozen and can't flush; that's inherent to ending it.
  function terminateFrozen(): void {
    disarmWatchdog();
    hangHooks.delete(hangHook);
    worker?.terminate();
    exited = true;
    running = false;
    releaseAudio();
    hideDropdownFloat();
    for (const view of Array.from(views.values())) destroyView(view);
    if (!primaryAssigned) failWithoutWindow("The program stopped responding.");
    else cb.onStatus(`${exeName} stopped responding and was ended.`);
    settleBootReject(new Error(`${exeName} stopped responding.`));
  }

  // ── Exit / failure ────────────────────────────────────────────────────────

  function onExited(m: ExitedMessage): void {
    exited = true;
    running = false;
    disarmWatchdog();
    hangHooks.delete(hangHook);
    releaseAudio();
    hideDropdownFloat();
    // A program that never opened a window (failed to load or exited
    // immediately) leaves the primary window orphaned — and in native mode it
    // has no titlebar to close it. Close it and explain why.
    if (!m.sawWindow) {
      failWithoutWindow(m.reason ?? "The program exited before opening a window.");
    }
    for (const view of Array.from(views.values())) destroyView(view);
    // The worker already flushed its mirror before posting `exited`.
    worker?.terminate();
    settleBootResolve(); // it ran (boot succeeded), then exited
  }

  function onFatal(message: string): void {
    exited = true;
    running = false;
    disarmWatchdog();
    hangHooks.delete(hangHook);
    releaseAudio();
    hideDropdownFloat();
    failWithoutWindow(message);
    for (const view of Array.from(views.values())) destroyView(view);
    worker?.terminate();
    settleBootReject(new Error(message));
  }

  // The primary window never adopted a guest window (load failure / instant
  // exit / crash): close the orphaned boot window (native mode has no titlebar
  // to dismiss it), and explain why in a standard OK alert. Once-guarded —
  // `failed` covers every path that reports the death to the user, so the
  // missing-API dialog below and this one can never stack.
  let failed = false;
  function failWithoutWindow(reason: string): void {
    if (failed) return;
    failed = true;
    const w = cb.getPrimaryWin();
    if (w) closeWindow(w as Element);
    void alertDialog(`Couldn’t start ${exeName}.\n\n${reason}`, { title: "Wine" });
  }

  // The guest hit an unimplemented Win32 entry point (issue #797). This message
  // always arrives just BEFORE the trap that kills the guest, and it is the only
  // place the API's name is known — so report it here rather than waiting for
  // `exited`, whose generic reason is dropped entirely once a window has shown
  // (the failure then looks exactly like a hang). Claims the `failed` guard so
  // the follow-on exit doesn't also alert.
  function onUnimplemented(api: string): void {
    if (failed) return;
    failed = true;
    void alertDialog(unimplementedApiMessage(exeName, api), { title: "Wine" });
  }

  // ── Audio bridge (worker proxy ops → the real shared AudioContext) ───────
  // The worker's audio.ts proxy serializes every WebAudio mutation; this side
  // replays them on pc's shared context, routed through a per-driver master
  // gain into getMasterGain() so system volume/mute apply and teardown can
  // silence everything with one disconnect.

  const audioNodes = new Map<number, AudioNode>();
  const audioBuffers = new Map<number, AudioBuffer>();
  /** Source ids whose worker proxy asked for an ended notification. */
  const audioWatched = new Set<number>();
  /** source id → buffer id, so a finished source releases its buffer (the
   *  vendored code creates one buffer per source — streamed PCM otherwise
   *  accumulates decoded chunks forever). */
  const audioSrcBuf = new Map<number, number>();
  let wineMaster: GainNode | null = null;
  let audioTimeTimer: ReturnType<typeof setInterval> | null = null;
  let audioUnlockWired = false;

  function postAudioTime(): void {
    const ctx = getAudioCtx() as AudioContext | null;
    if (!ctx) return;
    post({
      type: "audio-time",
      ctxTime: ctx.currentTime,
      state: ctx.state === "running" ? "running" : "suspended",
    });
  }

  function audioCtxReady(): AudioContext | null {
    ensureAudio();
    const ctx = getAudioCtx() as AudioContext | null;
    if (!ctx) return null;
    if (!wineMaster) {
      wineMaster = ctx.createGain();
      const master = getMasterGain() as GainNode | null;
      wineMaster.connect(master ?? ctx.destination);
      audioTimeTimer = setInterval(postAudioTime, 1000);
    }
    // Autoplay policy: a suspended context resumes on the next real gesture
    // (guest audio calls arrive async, outside any user-activation window).
    if (ctx.state === "suspended" && !audioUnlockWired) {
      audioUnlockWired = true;
      const unlock = (): void => {
        void ctx.resume().then(postAudioTime);
        window.removeEventListener("pointerdown", unlock, true);
        window.removeEventListener("keydown", unlock, true);
      };
      window.addEventListener("pointerdown", unlock, true);
      window.addEventListener("keydown", unlock, true);
    }
    return ctx;
  }

  function releaseAudio(): void {
    if (audioTimeTimer) {
      clearInterval(audioTimeTimer);
      audioTimeTimer = null;
    }
    try {
      wineMaster?.disconnect();
    } catch {
      /* already disconnected */
    }
    wineMaster = null;
    audioNodes.clear();
    audioBuffers.clear();
    audioWatched.clear();
    audioSrcBuf.clear();
  }

  function applyAudioOps(ops: AudioOp[]): void {
    const ctx = audioCtxReady();
    if (!ctx || !wineMaster) return;
    for (const o of ops) {
      try {
        switch (o.op) {
          case "node": {
            const node =
              o.kind === "gain"
                ? ctx.createGain()
                : o.kind === "osc"
                  ? ctx.createOscillator()
                  : o.kind === "src"
                    ? ctx.createBufferSource()
                    : typeof ctx.createStereoPanner === "function"
                      ? ctx.createStereoPanner()
                      : ctx.createGain(); // no panner support — pan sets no-op
            audioNodes.set(o.id, node);
            // Every source self-releases when it finishes (streaming PCM
            // creates one source per chunk — without this they'd pile up in
            // the map forever); watched ones also notify the worker proxy.
            if (node instanceof AudioScheduledSourceNode) {
              const id = o.id;
              node.onended = () => {
                audioNodes.delete(id);
                const bufId = audioSrcBuf.get(id);
                audioSrcBuf.delete(id);
                if (bufId !== undefined) audioBuffers.delete(bufId);
                if (audioWatched.delete(id)) post({ type: "audio-ended", node: id });
              };
            }
            break;
          }
          case "buffer": {
            if (!o.channels.length || !o.channels[0].length) break;
            const buf = ctx.createBuffer(o.channels.length, o.channels[0].length, o.rate);
            o.channels.forEach((ch, i) => buf.copyToChannel(ch, i));
            audioBuffers.set(o.id, buf);
            break;
          }
          case "srcbuf": {
            const src = audioNodes.get(o.id);
            const buf = audioBuffers.get(o.buf);
            if (src instanceof AudioBufferSourceNode && buf) {
              src.buffer = buf;
              audioSrcBuf.set(o.id, o.buf);
            }
            break;
          }
          case "prop": {
            const node = audioNodes.get(o.id);
            if (node instanceof OscillatorNode && o.prop === "type") {
              node.type = o.value as OscillatorType;
            } else if (node instanceof AudioBufferSourceNode && o.prop === "loop") {
              node.loop = !!o.value;
            }
            break;
          }
          case "param": {
            const node = audioNodes.get(o.id) as unknown as Record<string, AudioParam> | undefined;
            const p = node?.[o.param];
            if (!(p instanceof AudioParam)) break;
            if (o.method === "value") p.value = o.args[0];
            else if (o.method === "setValueAtTime") p.setValueAtTime(o.args[0], o.args[1]);
            else if (o.method === "linearRampToValueAtTime") {
              p.linearRampToValueAtTime(o.args[0], o.args[1]);
            } else if (o.method === "exponentialRampToValueAtTime") {
              p.exponentialRampToValueAtTime(Math.max(1e-4, o.args[0]), o.args[1]);
            } else if (o.method === "cancelScheduledValues") p.cancelScheduledValues(o.args[0]);
            break;
          }
          case "connect": {
            const from = audioNodes.get(o.id);
            const to = o.target === 0 ? wineMaster : audioNodes.get(o.target);
            if (from && to) from.connect(to);
            break;
          }
          case "disconnect":
            // Disconnect is terminal in the vendored code (dead MIDI note
            // nodes, closed device masters) — drop the ref so a long session
            // doesn't accumulate thousands of per-note nodes.
            audioNodes.get(o.id)?.disconnect();
            audioNodes.delete(o.id);
            break;
          case "start": {
            const node = audioNodes.get(o.id);
            if (node instanceof AudioScheduledSourceNode) {
              if (o.when === null) node.start();
              else node.start(Math.max(0, o.when));
            }
            break;
          }
          case "stop": {
            const node = audioNodes.get(o.id);
            if (node instanceof AudioScheduledSourceNode) {
              if (o.when === null) node.stop();
              else node.stop(Math.max(0, o.when));
            }
            break;
          }
          case "watch-ended":
            audioWatched.add(o.id);
            break;
          case "resume":
            void ctx.resume();
            break;
        }
      } catch (e) {
        console.warn("[wine] audio op failed:", o.op, e);
      }
    }
    postAudioTime();
  }

  async function handleAudioDecode(id: number, bytes: Uint8Array): Promise<void> {
    const ctx = audioCtxReady();
    if (!ctx) {
      post({ type: "audio-decoded", id, ok: false, duration: 0 });
      return;
    }
    try {
      const copy = bytes.slice(); // decodeAudioData detaches its input
      const buf = await ctx.decodeAudioData(copy.buffer);
      audioBuffers.set(id, buf);
      post({ type: "audio-decoded", id, ok: true, duration: buf.duration });
    } catch {
      post({ type: "audio-decoded", id, ok: false, duration: 0 });
    }
  }

  // ── File dialog bridges (guest Open/Save Upload/Download buttons) ────────

  async function handlePickFile(reqId: number): Promise<void> {
    let name: string | null = null;
    let bytes: Uint8Array | null = null;
    try {
      const p = await pickPath({ title: "Open File", mode: "file", startPath: "/Home" });
      if (p && !tornDown) {
        const blob = (await readBlob(p)) as Blob;
        bytes = new Uint8Array(await blob.arrayBuffer());
        name = p.split("/").pop() || "file";
      }
    } catch (e) {
      console.warn("[wine] upload pick failed:", e);
    }
    post(
      { type: "picked-file", reqId, name, bytes },
      bytes && bytes.buffer instanceof ArrayBuffer ? [bytes.buffer] : [],
    );
  }

  async function handleFileDownload(name: string, bytes: Uint8Array): Promise<void> {
    // The name comes from the worker (guest-controlled) — keep it a plain
    // basename before it becomes a VFS path segment.
    const safe = name.replace(/[\\/:]/g, "_").trim() || "file";
    try {
      const dir = await pickPath({
        title: `Save ${safe} to…`,
        mode: "directory",
        startPath: "/Home",
        okLabel: "Save",
      });
      if (!dir) return;
      const blob = new Blob([bytes.slice()], { type: "application/octet-stream" });
      await vfsWrite(dir.replace(/\/$/, "") + "/" + safe, {
        type: "file",
        blob,
        mime: "application/octet-stream",
        size: blob.size,
        origName: safe,
      });
    } catch (e) {
      console.warn("[wine] save failed:", e);
    }
  }

  // ── Message dispatch ──────────────────────────────────────────────────────

  function dispatch(m: WorkerToMain): void {
    switch (m.type) {
      case "status":
        cb.onStatus(m.text);
        break;
      case "compiled":
        cachedWasmModule = m.module;
        break;
      case "running":
        armWatchdog();
        settleBootResolve();
        // Seed the worker with pc's current clipboard, then poll for changes.
        pushHostClipboard();
        clipHostWatch ??= setInterval(pushHostClipboard, 250);
        break;
      case "heartbeat":
        lastBeat = performance.now();
        break;
      case "view-open":
        onViewOpen(m);
        break;
      case "view-geom": {
        // The worker already resized the transferred bitmap; main tracks the
        // logical size and refits the CSS box + pc window around it.
        const v = views.get(m.hwnd);
        if (v) {
          v.lastW = m.w;
          v.lastH = m.h;
          fitView(v);
        }
        break;
      }
      case "view-title": {
        // The legacy lastTitle diff lives worker-side — every message here is
        // a genuine change. Buffer it so a still-mounting secondary catches up.
        const v = views.get(m.hwnd);
        if (v) {
          v.title = m.title;
          v.setTitle(m.title);
        }
        break;
      }
      case "view-position": {
        const v = views.get(m.hwnd);
        if (v) {
          v.lastX = m.x;
          v.lastY = m.y;
          positionNative(v);
        }
        break;
      }
      case "view-close": {
        const v = views.get(m.hwnd);
        if (v) destroyView(v);
        break;
      }
      case "view-rebind": {
        const v = views.get(m.from);
        if (!v) break;
        views.delete(m.from);
        const dup = views.get(m.to);
        if (dup && dup !== v) destroyView(dup);
        v.hwnd = m.to;
        views.set(m.to, v);
        break;
      }
      case "view-minimize":
        onViewMinimize(m.hwnd);
        break;
      case "view-restore":
        onViewRestore(m.hwnd);
        break;
      case "cursor":
        onCursor(m.name);
        break;
      case "dropdown":
        onDropdown(m);
        break;
      case "go":
        // #660: a worker SyncVfsClient is parked on Atomics.wait for an FS op —
        // service the matching drive's SAB against the async VFS and notify
        // back. Servicing IS liveness: a worker blocked on FS I/O is making
        // progress, so reset the watchdog beat so a slow op never looks like a
        // hang. Stays wired after teardown so the shutdown flush drains.
        lastBeat = performance.now();
        void (
          m.drive === "z" ? hostServicer : m.drive === "net" ? netServicer : servicer
        )?.service();
        break;
      case "sock-connect-async":
        // WSAAsyncSelect connect: worker already returned WSAEWOULDBLOCK.
        // Open the stream without parking the guest; FD_* arrives via sock-notify.
        lastBeat = performance.now();
        console.log("[wine-sock] connectAsync", m.fd, m.host, m.port);
        void netServicer
          ?.connectAsync(m.fd, m.host, m.port)
          .then(() => console.log("[wine-sock] connectAsync ok", m.fd, m.host, m.port))
          .catch((err: unknown) =>
            console.warn("[wine-sock] connectAsync fail", m.fd, m.host, m.port, err),
          )
          .finally(() => {
            lastBeat = performance.now();
          });
        break;
      case "sock-inject-rx": {
        lastBeat = performance.now();
        const ok = netServicer?.injectRecv(m.fd, m.bytes) ?? false;
        console.log("[wine-sock] injectRecv", m.fd, m.bytes.length, ok);
        break;
      }
      case "storage-set":
        // Registry/INI write-through — validate the prefix main-side so a
        // compromised worker can't write arbitrary localStorage keys.
        if (/^(reg:|ini:)/.test(m.key)) {
          try {
            if (m.value === null) window.localStorage.removeItem(m.key);
            else window.localStorage.setItem(m.key, m.value);
          } catch {
            /* quota / disabled storage — the guest registry just won't persist */
          }
        }
        break;
      case "open-url": {
        // Guest ShellExecute — http(s) only, never a javascript:/data: URL.
        let proto = "";
        try {
          proto = new URL(m.url).protocol;
        } catch {
          /* malformed — ignore */
        }
        if (proto === "http:" || proto === "https:") window.open(m.url, "_blank", "noopener");
        break;
      }
      case "audio-ops":
        applyAudioOps(m.ops);
        break;
      case "audio-decode":
        void handleAudioDecode(m.id, m.bytes);
        break;
      case "pick-file":
        void handlePickFile(m.reqId);
        break;
      case "file-download":
        void handleFileDownload(m.name, m.bytes);
        break;
      case "clipboard-copy":
        // A copy happened in the guest — mirror it to pc's clipboard. Record it
        // as already-sent so the change-poll doesn't bounce it back to the worker.
        void copyText(m.text);
        clipHostSent = normalizeNewlines(m.text);
        break;
      case "debug-frame": {
        // #region agent log
        try {
          let bin = "";
          const u8 = m.png;
          const chunk = 0x8000;
          for (let i = 0; i < u8.length; i += chunk) {
            bin += String.fromCharCode(...u8.subarray(i, i + chunk));
          }
          const b64 = btoa(bin);
          (
            window as unknown as { __cbWineDebugFrame?: { hwnd: number; b64: string } }
          ).__cbWineDebugFrame = {
            hwnd: m.hwnd,
            b64,
          };
          console.log("[wine-shell] debug-frame stored", (m.hwnd >>> 0).toString(16), u8.length);
        } catch (e) {
          console.warn("[wine-shell] debug-frame store fail", e);
        }
        // #endregion
        break;
      }
      case "exited":
        onExited(m);
        break;
      case "fatal":
        onFatal(m.message);
        break;
      case "unimplemented":
        onUnimplemented(m.api);
        break;
      case "shutdown-done":
        // Graceful shutdown completed (mirror flushed) — skip the grace timer.
        if (shutdownTimer) {
          clearTimeout(shutdownTimer);
          shutdownTimer = null;
        }
        worker?.terminate();
        break;
    }
  }

  // ── Boot ──────────────────────────────────────────────────────────────────

  async function boot(input: WineBootInput): Promise<void> {
    if (booted) return;
    booted = true;
    exeName = input.name;
    try {
      cb.onStatus("Starting worker…");
      const apiTable = await ensureApiTable();
      if (tornDown) return;

      const w = new Worker(new URL("./worker/guest-worker.ts", import.meta.url));
      worker = w;
      w.onmessage = (e: MessageEvent<WorkerToMain>) => dispatch(e.data);
      // A worker-script error that escapes the guest-main harness is a crash.
      w.onerror = (e: ErrorEvent) => {
        onFatal(e.message ? `Worker error: ${e.message}` : "The Wine worker crashed.");
      };

      const dropdownOffscreen = createDropdownFloat();

      // Seed the worker-local registry store from the persisted reg:/ini:
      // keys; writes stream back via storage-set.
      const storageSeed: Record<string, string> = {};
      try {
        const ls = window.localStorage;
        for (let i = 0; i < ls.length; i++) {
          const key = ls.key(i);
          if (!key || !/^(reg:|ini:)/.test(key)) continue;
          const value = ls.getItem(key);
          if (value !== null) storageSeed[key] = value;
        }
      } catch {
        /* disabled storage — boot with an empty registry */
      }

      // #660 write-through: a writable exe folder gets a live servicer over a
      // shared SAB; the worker persists guest writes synchronously through it
      // instead of the old debounced mirror-ops. A read-only location gets no
      // servicer (transient C:\). SABs are shared by structured clone, not
      // transferred (a SharedArrayBuffer isn't transferable).
      let sab: SharedArrayBuffer | undefined;
      if (input.mirrorDir) {
        sab = createSab();
        const backing = vfsSyncBacking(vfs, input.mirrorDir);
        servicer = createServicer(sab, backing);
        // Evict the read-cache when the exe folder changes under us (another app
        // editing the same file); the guest's own writes stay self-consistent.
        unsubExeCache = vfs.subscribe(input.mirrorDir, (e) => {
          if (e.path) backing.invalidatePath(e.path);
        });
      }
      // The Z:\ drive is a live window onto pc's WHOLE VFS (like real Wine's
      // Z: → the unix root) — always available, even from a read-only exe
      // location, so a guest can Open/Save anywhere a native pc app could.
      // No keyhole: write policy is the VFS's own (EROFS outside /Home + its
      // carve-outs), which the backing forwards as real errnos.
      const hostSab = createSab();
      const hostBacking = vfsSyncBacking(vfs, "/");
      hostServicer = createServicer(hostSab, hostBacking);
      unsubHostCache = vfs.subscribe("/", (e) => {
        if (e.path) hostBacking.invalidatePath(e.path);
      });

      // Wine usermode socket egress (winsock → pc's vnet seam). Always wire
      // netSab: hostConnect routes LAN-local destinations (shell-server on
      // 10.0.2.1 / 127.0.0.1) over the bridge without needing the Internet
      // uplink, and WAN destinations use the same Wisp path the control panel
      // configures. Previously we only created netSab when WAN was enabled, so
      // PuTTY Open to a loopback host failed with "Unknown network error"
      // whenever the uplink was off.
      const netSab = createSockSab();
      netServicer = createSockServicer(netSab, makeHostBackend(), (fd, event, err) => {
        // FD_READ / FD_CLOSE from the async stream → guest WSAAsyncSelect.
        post({ type: "sock-notify", fd, event, err });
      });

      // Native mode: the guest screen == the real pc desktop, kept in sync
      // across viewport resizes (future maximizes fill the new size).
      const screen = native ? desktopSize() : { w: GUEST_W, h: GUEST_H };
      if (native) {
        onResize = () => post({ type: "screen-resize", ...desktopSize() });
        window.addEventListener("resize", onResize);
      }

      // Absolute URL bases: the worker's fetches resolve against ITS script
      // URL (js/apps/wine/worker/), not the page, so hand it page-anchored
      // absolute bases. This module lives at js/apps/wine/ → three levels up
      // to the repo root (mirrors wine-window.ts's runtimeDllBase).
      const msg: BootMessage = {
        type: "boot",
        name: input.name,
        bytes: input.bytes,
        siblings: input.siblings,
        args: input.args,
        winver: input.winver,
        dlls: input.dlls,
        mirror: !!input.mirrorDir,
        sab,
        hostSab,
        netSab,
        mode,
        // The guest's gethostname() answers with pc's own machine name (the one
        // net-fs publishes under /Network), not a synthetic one. Sync read: the
        // identity record is loaded during boot, long before a Wine launch.
        hostname: getIdentitySync()?.hostname,
        screen,
        wasmModule: cachedWasmModule,
        apiTable,
        storageSeed,
        vendorBase: new URL("../../../vendor/wine-assembly/", import.meta.url).href,
        runtimeDllBase: new URL("../../../vendor/wine-runtime/", import.meta.url).href,
        dropdownCanvas: dropdownOffscreen,
        // Opt-in guest/host API tracing: localStorage["cb.wine.verbose"]="1"
        verbose: (() => {
          try {
            return localStorage.getItem("cb.wine.verbose") === "1";
          } catch {
            return false;
          }
        })(),
        cursorDebug,
        treeDebug: wineTreeDebug(),
        sockDebug: wineSockDebug(),
        comicFakeJoin: wineComicFakeJoin(),
      };
      // Transfer the exe + sibling payloads instead of cloning (a game folder
      // can be 100+ MB). Dedupe buffers — siblings may share one — and skip
      // non-ArrayBuffer backings (a SharedArrayBuffer isn't transferable).
      const transfers: Transferable[] = [dropdownOffscreen];
      const seen = new Set<ArrayBufferLike>();
      const addBuf = (b: Uint8Array): void => {
        if (b.buffer instanceof ArrayBuffer && !seen.has(b.buffer)) {
          seen.add(b.buffer);
          transfers.push(b.buffer);
        }
      };
      addBuf(input.bytes);
      for (const s of input.siblings) addBuf(s.bytes);
      w.postMessage(msg, transfers);
      running = true;
      hangHooks.add(hangHook);

      // Resolve on "running" (the guest loop started); reject on "fatal"
      // before that — the legacy boot's error surface.
      await new Promise<void>((resolve, reject) => {
        bootSettle = { resolve, reject };
      });
    } catch (err) {
      const msgText = err instanceof Error ? err.message : String(err);
      console.error("[wine] worker boot failed:", err);
      // Boot failed before any window could appear — dismiss the orphan + alert.
      if (!primaryAssigned) failWithoutWindow(msgText);
      throw err;
    }
  }

  // ── Public surface ────────────────────────────────────────────────────────

  function requestClose(): boolean {
    if (exited || !running) return false;
    const primary = Array.from(views.values()).find((v) => v.primary);
    if (!primary) return false;
    post({ type: "close-request", hwnd: primary.hwnd });
    return true;
  }

  /** A NetBackend backed by pc's shared vnet host-socket seam (js/vnet's
   *  hostConnect). Wine apps are treated as pc apps: their sockets originate
   *  from pc's network identity (the gateway) and route centrally — LAN-local
   *  destinations reach other guests over the bridge, everything else egresses
   *  via the SAME Wisp uplink the Internet control panel configures (shared
   *  with every other guest, not a Wine-private client). The vnet module is
   *  dynamic-imported on the first connect so launching Wine doesn't eagerly
   *  pull the whole network stack into its module graph; a resolve/uplink
   *  failure surfaces as a connect error (the servicer maps it to
   *  WSAECONNREFUSED), not a boot failure. */
  function makeHostBackend(): NetBackend {
    let seam: Promise<typeof import("../../vnet/index.ts")> | null = null;
    return {
      async connect(host, port) {
        seam ??= import("../../vnet/index.ts");
        const { hostConnect } = await seam;
        return hostConnect(host, port);
      },
    };
  }

  function teardown(): void {
    if (tornDown) return;
    tornDown = true;
    disarmWatchdog();
    unsubFocus();
    // closeAll() closes this guest's own HostSockets (each closes just its Wisp
    // stream); the shared vnet uplink itself is owned by js/vnet and must NOT
    // be torn down here — other guests multiplex over it.
    netServicer?.closeAll();
    netServicer = null;
    if (clipHostWatch) {
      clearInterval(clipHostWatch);
      clipHostWatch = null;
    }
    unsubExeCache?.();
    unsubExeCache = null;
    unsubHostCache?.();
    unsubHostCache = null;
    hangHooks.delete(hangHook);
    releaseAudio();
    if (onResize) {
      window.removeEventListener("resize", onResize);
      onResize = null;
    }
    removeDropdownFloat();
    for (const view of Array.from(views.values())) {
      stopRestoreWatch(view);
      view.unwire?.();
      view.unwire = null;
      if (!view.primary && view.winEl) closeWindow(view.winEl);
      views.delete(view.hwnd);
    }
    running = false;
    settleBootResolve(); // never leave a caller awaiting a torn-down boot
    if (worker && !exited) {
      // Graceful: let the worker flush any still-open files through the
      // write-through servicer (its "go" wakes keep dispatching — onmessage
      // stays wired) and reply shutdown-done; terminate after
      // SHUTDOWN_GRACE_MS either way.
      post({ type: "shutdown" });
      shutdownTimer = setTimeout(() => {
        shutdownTimer = null;
        worker?.terminate();
      }, SHUTDOWN_GRACE_MS);
    } else {
      worker?.terminate();
    }
  }

  return {
    boot,
    requestClose,
    teardown,
    isRunning: () => running && !exited,
  };
}
