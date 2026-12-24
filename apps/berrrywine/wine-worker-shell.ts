import { environmentOf } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// wine-worker-shell.ts — the MAIN-THREAD side of Wine's worker runner (issue
// #594). The whole vendored berrry-wine interpreter stack — wasm run loop,
// renderer, managed compositor, guest-coordinate input mapping, guest VFS —
// lives in ONE dedicated Worker (./worker/guest-worker.js); this driver is a
// thin shell implementing the WineDriver surface (wine-common.ts) that:
//
//   - mounts/adopts a Yore window per guest top-level window and hands each
//     one's canvas to the worker via transferControlToOffscreen — the worker
//     owns the bitmap from then on. After the transfer, reading OR writing
//     canvas.width/height on the placeholder element THROWS, so the shell
//     tracks each view's logical size itself (lastW/lastH, fed by view-open /
//     view-geom) and only ever touches style.width/height (CSS px).
//   - forwards DOM input as canvas-local device px (or absolute Yore-desktop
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
// Browser realization is isolated to platform capabilities; this app-side
// shell carries only semantic toolkit values and closed worker messages.

import {
  Canvas,
  Surface,
  type Box,
  type CanvasPixels,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { onWindowResize } from "../../sdk/system/environment/host.ts";
import { openWebUrl } from "../../sdk/system/urls.ts";
import {
  readLocalStorage,
  readLocalStoragePrefix,
  removeLocalStorage,
  writeLocalStorage,
} from "../../sdk/system/prefs/storage.ts";
import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import {
  closeWindow,
  hideSingleWindow,
  minimizeWindow,
  restoreWindow,
  showSingleWindow,
  showWindowGroup,
} from "../../sdk/system/windows.ts";
import { activeWindowGroup, bringToFront, workingArea } from "../../sdk/system/windows/state.ts";
import {
  alertDialog,
  confirmDialog,
  messageDialog,
  openFileDialog,
  openFolderDialog,
} from "../../sdk/system/dialog.ts";
import { createWineAudioBridge } from "../../sdk/system/audio/device.ts";
import { postCanvasBindingsToWorker, postCanvasToWorker } from "../../sdk/lib/engine-worker.ts";
import type { CanvasWorkerTransfer } from "../../sdk/gui/canvas.ts";
import { readBlob, write as vfsWrite } from "../../sdk/system/files.ts";
import * as vfs from "../../sdk/system/files.ts";
import { createSab, createServicer, type ReplaceAnswer } from "../../sdk/system/kernel/futex.ts";
import { vfsSyncBacking } from "../../sdk/lib/wasm-fs.ts";
import { lastSaves } from "./last-saves.ts";
import type { UplinkRequest } from "./worker/uplink.ts";
import { copyText, getClipboardText } from "../../sdk/system/clipboard.ts";
import {
  OwnClipboard,
  refuseNetwork,
  programView,
  throwAway,
  type EmulatedAccess,
} from "../../sdk/system/emulated.ts";
import { keepFiles } from "../../sdk/system/emulated/keep.ts";
import { getIdentitySync } from "../../sdk/system/neighbors/identity.ts";
import { buildGuestFrame } from "./view.ts";
import * as tray from "../../sdk/system/tray.ts";
import {
  wineCursorDebug,
  wineFocusDebug,
  wineKeyDebug,
  winePerfDebug,
  wineUserTrace,
  type WineDecorations,
} from "./settings.ts";
import {
  CURSOR_TOKENS,
  GUEST_W,
  GUEST_H,
  normalizeNewlines,
  unimplementedApiMessage,
  type WineBootInput,
  type WineCallbacks,
  type WineDriver,
} from "./wine-common.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import type * as VirtualNetwork from "../../sdk/system/vnet.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../sdk/system/windows/state.ts";
import {
  WATCHDOG_TIMEOUT_MS,
  SHUTDOWN_GRACE_MS,
  type BootMessage,
  type DropdownMessage,
  type ExitedMessage,
  type InputKind,
  type MainToWorker,
  type TrayIconState,
  type ViewOpenMessage,
  type WorkerToMain,
  type UnsavedFile,
} from "./worker/protocol.ts";
import { commitCanvasWorkerFrame, transferCanvasToWorker } from "../../sdk/gui/canvas-surface.ts";

/** Where a pointer event on a guest surface landed, and which button. */
interface GuestPointer {
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  /** The click count (2 for a double-click), where the platform has one. */
  readonly detail?: number;
}

// Each guest's tray ids are "berrrywine:<driver>:<hwnd>:<id>" — the app-id prefix
// makes them Berrrywine's icons in the process registry.
let nextTrayDriver = 1;

// Keys the browser/OS keeps even while the guest has focus (close tab, reload,
// devtools, zoom, PrintScreen) — trimmed port of upstream's keepForBrowser.
function keepForBrowser(e: {
  keyCode: number;
  key: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}): boolean {
  const vk = e.keyCode;
  if (e.meta) return true;
  if (vk === 44 || vk === 116 || vk === 122 || vk === 123) return true; // PrtScr F5 F11 F12
  if (e.ctrl && (vk === 82 || vk === 87 || vk === 84 || vk === 9)) return true; // R W T Tab
  if (e.ctrl && e.shift && (vk === 73 || vk === 74 || vk === 67)) return true; // devtools
  if (e.ctrl && (vk === 187 || vk === 189 || vk === 48)) return true; // zoom
  if (e.alt && vk === 115) return true; // Alt+F4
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
    const p = fetch(new URL("../../vendor/berrry-wine/src/api_table.json", import.meta.url)).then(
      (r) => {
        if (!r.ok) throw new Error("api_table.json: HTTP " + String(r.status));
        return r.json();
      },
    );
    apiTablePromise = p;
    // Allow a retry after a failed fetch instead of caching the rejection.
    p.catch(() => {
      if (apiTablePromise === p) apiTablePromise = null;
    });
  }
  return apiTablePromise;
}

// The usable Yore desktop (#content is fixed inset:0, so its origin is the
// viewport; subtract the taskbar so a maximized guest window doesn't hide under
// it). This is the guest's screen size in native mode. (Replicates the
// unexported helper in wine-window.ts — both files are DOM drivers.)
function desktopSize(): { w: number; h: number } {
  const area = workingArea();
  return {
    w: Math.max(320, area.width),
    h: Math.max(240, area.height),
  };
}

// One Yore window presenting one guest top-level window. lastW/lastH are the
// tracked logical (device-px) canvas size — the ONLY size source after the
// canvas transfers its control (the element's width/height attrs are frozen
// and throw on access). lastX/lastY are guest-desktop coords (native-mode
// window position); `title` buffers the latest caption so a secondary mounting
// asynchronously picks it up.
interface ShellView {
  hwnd: number;
  primary: boolean;
  canvas: Canvas | null;
  host: Box | null;
  window: Window | null;
  setTitle: (t: string) => void;
  /** The guest window's own icon, buffered like `title` (null: the app's glyph). */
  icon: CanvasPixels | null;
  lastW: number;
  lastH: number;
  lastX: number;
  lastY: number;
  title: string;
  fitted: boolean;
  unwire: (() => void) | null;
  /** The guest minimized this window: its Yore window is in the taskbar. */
  minimized: boolean;
  /** Watches the Yore window's `.minimized` class so a user taskbar restore is
   *  relayed to the guest (restore-request). Live only while minimized. */
  restoreObserver: (() => void) | null;
  /** The primary outlived its guest window with no other window to show
   *  (view-hide): its Yore window is hidden until the next view-rebind. */
  hidden?: boolean;
}

export function createWineWorkerDriver(
  hostWidget: Box,
  cb: WineCallbacks,
  mode: WineDecorations = "managed",
  /** Per-instance WM group (taskbar cluster + independent-stack siblings). */
  group = "berrrywine",
  /** Whose windows they are. */
  app = "berrrywine",
): WineDriver {
  const host = hostWidget;
  const retirement = environmentOf(hostWidget).retirement;
  const native = mode === "native";
  const focusDebug = wineFocusDebug();

  let worker: Worker | null = null;
  let booted = false;
  let running = false;
  let exited = false;
  let tornDown = false;
  let exeName = "program.exe";
  let programFolder = ""; // what C:\ is on the desktop, where it is kept
  // What the program may have. "own" until boot() says otherwise.
  let access: EmulatedAccess = "own";
  // The names its registry and INI values are kept under in localStorage.
  let registryPrefix = "";
  const ownClipboard = new OwnClipboard();
  // #660: the FS servicers the worker's SyncVfsClients block on. `servicer`
  // (C:\) persists guest writes against the exe's folder — null for a read-only
  // location (transient C:\, no persist). `hostServicer` (Z:\) serves live
  // reads+writes against /Home so the guest can browse the host in place; it's
  // always present. A `go` message names which drive's SAB has the pending op.
  let servicer: { service: () => Promise<void> } | null = null;
  let hostServicer: { service: () => Promise<void> } | null = null;
  let serving = 0; // requests of its drives that are being answered
  const closing = new AbortController(); // a question to the user ends with the window
  // Unsubscribe the servicers' read-caches from external VFS changes (a file
  // edited in another app) — called at teardown so the closures don't leak.
  let unsubExeCache: vfs.FileWatch | null = null;
  let unsubHostCache: vfs.FileWatch | null = null;
  // Streams the guest opened out of its virtual LAN room (worker/uplink.ts),
  // each one a connection through Yore's shared vnet / Wisp seam.
  type UplinkStream = Awaited<ReturnType<typeof VirtualNetwork.hostConnect>>;
  const uplinkStreams = new Map<number, UplinkStream | null>();
  // The guest's Shell_NotifyIcon icons, mirrored into Yore's tray.
  const trayPrefix = `berrrywine:${String(nextTrayDriver++)}:`;
  const trayIds = new Set<string>();

  function onTrayIcons(icons: readonly TrayIconState[]): void {
    const live = new Set<string>();
    for (const icon of icons) {
      const id = trayPrefix + icon.key;
      live.add(id);
      const sendMouse = (msg: number, x: number, y: number): void => {
        post({ type: "tray-mouse", key: icon.key, msg, x, y });
      };
      tray.add({ id, label: icon.tip || exeName, icon: icon.rgba ? null : "px-wine" });
      tray.setPixels(
        id,
        icon.width,
        icon.height,
        icon.rgba ? new Uint8Array(icon.rgba) : new Uint8Array(),
      );
      // Win98's shell reports the button transitions a click is made of;
      // guests act on the up (mIRC restores on WM_LBUTTONDBLCLK).
      tray.onClick(id, (sample) => {
        if (sample.clickCount >= 2) {
          sendMouse(0x0203, sample.x, sample.y); // WM_LBUTTONDBLCLK
          sendMouse(0x0202, sample.x, sample.y);
          return;
        }
        sendMouse(0x0201, sample.x, sample.y); // WM_LBUTTONDOWN
        sendMouse(0x0202, sample.x, sample.y); // WM_LBUTTONUP
      });
      tray.onContextMenu(id, (sample) => {
        sendMouse(0x0204, sample.x, sample.y); // WM_RBUTTONDOWN
        sendMouse(0x0205, sample.x, sample.y); // WM_RBUTTONUP
      });
      trayIds.add(id);
    }
    for (const id of Array.from(trayIds)) {
      if (live.has(id)) continue;
      tray.remove(id);
      trayIds.delete(id);
    }
  }
  let primaryAssigned = false;
  const views = new Map<number, ShellView>();
  let bootSettle: { resolve: () => void; reject: (err: Error) => void } | null = null;
  let onResize: (() => void) | null = null;
  let disposeResize: (() => void) | null = null;

  // The dropdown-menu float: a fixed body-mounted canvas the WORKER paints
  // into (its control transfers with the boot message). The shell only
  // positions/sizes it; w/h track the last dropdown message's logical size —
  // like the views, the element's own width/height are stale after transfer.
  let dropdown: { host: Surface; canvas: Canvas; w: number; h: number; unwire: () => void } | null =
    null;

  // Watchdog state (armed on "running"): the worker heartbeats every
  // HEARTBEAT_MS while its run loop is alive; a gap over WATCHDOG_TIMEOUT_MS
  // means the guest wedged its worker (an infinite message loop, a spinning
  // program) and we offer End Program / Wait.
  let lastBeat = 0;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogPrompting = false;

  let shutdownTimer: ReturnType<typeof setTimeout> | null = null;
  let shutdownReceipt: Promise<void> | null = null;
  let resolveShutdown: (() => void) | null = null;

  function finishShutdown(): void {
    if (shutdownTimer) clearTimeout(shutdownTimer);
    shutdownTimer = null;
    worker?.terminate();
    resolveShutdown?.();
    resolveShutdown = null;
  }

  // Clipboard bridge (shell half): Yore's clipboard lives on the main thread, the
  // guest EDIT buffer in the worker. We forward Yore→worker on change
  // (clipboard-host) and apply the worker's guest-copies (clipboard-copy). The
  // worker owns the sync decision (it holds the guest buffer). `clipHostSent`
  // is the last text we forwarded, so applying a guest-copy doesn't echo back.
  let clipHostWatch: ReturnType<typeof setInterval> | null = null;
  let clipHostSent = "";
  const pushHostClipboard = (): void => {
    if (access === "files") sendHostClipboard();
  };
  const sendHostClipboard = (): void => {
    const h = normalizeNewlines(getClipboardText());
    if (h === clipHostSent) return;
    clipHostSent = h;
    post({ type: "clipboard-host", text: h });
  };

  const post = (m: MainToWorker, transfer?: Transferable[]): void => {
    worker?.postMessage(m, transfer ?? []);
  };

  // TEST-ONLY freeze injection (see debugHangGuests above).
  const hangHook = (): void => {
    post({ type: "debug-hang" });
  };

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
  // Yore's cursor theme vars so guest cursors (frame resize arrows included)
  // match the desktop's pixelart set. `name` is guest-driven: validate against
  // the fixed token set before it touches style.
  let guestCursor = "default";
  const cursorDebug = wineCursorDebug();
  const cdbg = (...args: unknown[]): void => {
    if (cursorDebug) console.log("[wine-cursor:shell]", ...args);
  };

  function onCursor(name: string): void {
    if (!CURSOR_TOKENS.has(name)) {
      cdbg(`REJECTED unknown token "${name}"`);
      return;
    }
    if (name === guestCursor) {
      cdbg(`cursor ${name} (already applied)`);
      return;
    }
    cdbg(`cursor ${guestCursor} → ${name}, styling ${String(views.size)} view canvas(es)`);
    guestCursor = name;
    for (const v of views.values()) {
      if (v.canvas) v.canvas.cursor(name as Parameters<Canvas["cursor"]>[0]);
    }
  }

  // ── View lifecycle (port of wine-window.ts's managed window manager) ─────

  // Build a view canvas at the CURRENT tracked size, then transfer control to
  // the worker. Attribute size must be set BEFORE the transfer (it throws
  // after); the worker resizes the OffscreenCanvas itself on geometry changes,
  // main only ever adjusts the CSS box from then on.
  function makeViewCanvas(view: ShellView): Canvas {
    const canvas = new Canvas()
      .absolute()
      .left(0)
      .top(0)
      .display("block")
      .noOutline()
      .noSelect()
      .tabIndex(0)
      .w(view.lastW)
      .h(view.lastH)
      .cursor(guestCursor as Parameters<Canvas["cursor"]>[0]);
    // Native (CSD): the guest's own titlebar handles dragging — mark the canvas
    // [data-no-drag] so Yore's whole-window drag never hijacks a guest click
    // (same seam the Wayland compositor uses for CSD clients).
    if (native) canvas.noDrag();
    return canvas;
  }

  function transferCanvas(view: ShellView, canvas: Canvas): void {
    const transfer = transferCanvasToWorker(canvas, view.lastW, view.lastH);
    if (!worker) throw new Error("Wine worker is not running");
    postCanvasToWorker(worker, transfer, {
      type: "canvas",
      hwnd: view.hwnd,
      displayPaced: transfer.displayPaced,
    });
  }

  // Click-to-raise among sibling Wine windows (WM group stacking otherwise
  // freezes z by shadow/position — Amp wants that; Wine windows don't).
  function stampStackPolicy(window: Window, primary: boolean): void {
    window.appearance({
      group,
      independentStack: true,
      groupLead: primary,
      // Guest windows are free-floating: the guest owns their position. Left
      // attached, the window manager docks every group member under the lead
      // (the Amp cluster layout), so mIRC's About box painted below the main
      // window while the guest hit-tested it where it really was.
      detached: !primary,
    });
  }

  // Guest caption hilite rides Yore activation of this instance's group.
  // Edges post host-focus so DefWindowProc NC paint unhilites when another
  // Yore app (or another Wine instance) is frontmost.
  let hostFocused: boolean | null = null;
  function syncHostFocus(): void {
    const activeGroup = activeWindowGroup();
    const focused = activeGroup === group;
    if (hostFocused === focused) return;
    const prev = hostFocused;
    hostFocused = focused;
    if (focusDebug) {
      console.log(
        `[wine-focus] hostFocus ${String(prev)}→${String(focused)}` +
          (prev === null ? " (initial)" : ` → ${focused ? "RESUME" : "SUSPEND"}`) +
          ` activeGroup=${String(activeGroup)}`,
      );
    }
    if (prev === null) return; // initial sample — don't suspend a fresh boot
    post({ type: "host-focus", focused });
  }
  const unsubFocus = busOn(TOPIC_WINDOWS_CHANGED, () => {
    syncHostFocus();
  });

  // Win32 gives the keyboard to the window holding focus. When the guest's
  // keyboard window changes (Notepad opens Save As, the dialog closes again),
  // move keyboard focus to that view's canvas, or typed keys reach no canvas at all
  // until the user clicks: a dialog is a Yore window of its own, and opening it
  // left focus on the page. Only while this program's windows are the active
  // ones, so it never takes the keyboard from another app.
  let keyboardHwnd = 0;
  function focusKeyboardView(): void {
    if (!hostFocused) return;
    const canvas = views.get(keyboardHwnd)?.canvas;
    if (focusDebug)
      console.log(`[wine-focus] keyboard ${keyboardHwnd.toString(16)} canvas=${String(!!canvas)}`);
    canvas?.focus();
  }

  function adoptPrimary(view: ShellView): void {
    primaryAssigned = true;
    const canvas = makeViewCanvas(view);
    host.child(canvas);
    view.canvas = canvas;
    view.host = host;
    view.window = cb.getPrimaryWin();
    // Native (CSD) mode paints the caption in the guest, but the task button
    // still reads the Yore window's title — keep it in sync with WM_SETTEXT.
    view.setTitle = cb.setTitle;
    transferCanvas(view, canvas);
    view.unwire = wireViewInput(view);
    cb.onAdopted();
    view.setTitle(view.title || exeName);
    view.window?.setIconPixels(view.icon);
    // Native: strip Yore's own frame (background/border/shadow) so only the
    // guest's Win98 decoration shows.
    view.window?.appearance({ clientDecorated: native });
    if (view.window) stampStackPolicy(view.window, true);
    fitView(view);
    positionNative(view);
    syncHostFocus();
  }

  function spawnSecondary(view: ShellView, owner: number): void {
    const hwnd = view.hwnd;
    void mountToolkitWindow(
      {
        app,
        group,
        // `title` is the yore-window's unique `name` attribute — keep it
        // internal-unique; the visible label is set via window.setTitle.
        title: `${exeName} · ${hwnd.toString(16)}`,
        label: view.title || exeName,
        width: view.lastW + (native ? 0 : 8),
        height: view.lastH + (native ? 0 : 30),
        noResize: true,
        noMaximize: true,
        minimized: true,
        // Native (CSD): no Yore frame — the guest's Win98 titlebar is the frame,
        // and its own × posts WM_CLOSE. Managed: Yore's × asks the guest to close.
        ...(native
          ? { noTitlebar: true }
          : {
              onClose: () => {
                post({ type: "close-request", hwnd });
              },
            }),
      },
      (window) => {
        view.window = window;
        // Native: the guest paints its caption; the title only feeds the
        // task button. Managed: it is the visible Yore titlebar too.
        window.title(view.title || exeName);
        view.setTitle = (t) => window.title(t);
        window.setIconPixels(view.icon);
        const frame = buildGuestFrame(window, native);
        {
          const hostBox = frame.host;
          const canvas = makeViewCanvas(view);
          hostBox.child(canvas);
          view.host = hostBox;
          view.canvas = canvas;
          // Transfer immediately (inside the synchronous builder) — the worker
          // may already be painting frames for this hwnd; don't gate the
          // canvas reply on the mount settling.
          transferCanvas(view, canvas);
        }
        return frame;
      },
    ).then(({ win: el }) => {
      // Torn down, closed, or rebound onto another ShellView while mounting —
      // drop the orphan. `views.has(hwnd)` alone is not enough: PuTTY's config
      // → terminal path view-closes this secondary then view-rebinds the
      // primary onto the same hwnd, which would re-pass a has() check and
      // leave a second Yore window on screen.
      if (tornDown || views.get(hwnd) !== view) {
        retirement.own(closeWindow(el));
        return;
      }
      // Native: strip Yore's own frame so only the guest's Win98 decoration
      // shows — the compositor's CSD class.
      view.window?.appearance({ clientDecorated: native });
      if (view.window) stampStackPolicy(view.window, false);
      // An owned guest window (a dialog, a tool window) stays above its owner
      // in Win32, so the window manager must not let the owner cover it --
      // mIRC's modal Options dialog went behind mIRC when mIRC was clicked.
      const ownerWindow = views.get(owner)?.window;
      if (view.window && ownerWindow && ownerWindow !== view.window) view.window.owner(ownerWindow);
      view.unwire = wireViewInput(view);
      fitView(view);
      positionNative(view);
      showWindowGroup(el);
      syncHostFocus();
      // The guest may have given this window the keyboard before it mounted.
      if (hwnd === keyboardHwnd) focusKeyboardView();
    });
  }

  function onViewOpen(m: ViewOpenMessage): void {
    if (tornDown || exited) return;
    const view: ShellView = {
      hwnd: m.hwnd,
      primary: m.primary,
      canvas: null,
      host: null,
      window: null,
      setTitle: () => {},
      icon: null,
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
    else spawnSecondary(view, m.owner);
  }

  // ── Minimize / restore ───────────────────────────────────────────────────
  // The guest's own Win98 minimize button (native mode) or an SC_MINIMIZE from
  // the program routes here: minimize the Yore window to the taskbar rather than
  // freezing it (the old behavior — the compositor stopped painting a hidden
  // window but never told the shell, so the Yore window sat dead). Restoring from
  // the taskbar posts restore-request back so the guest un-minimizes and paints.

  function stopRestoreWatch(view: ShellView): void {
    view.restoreObserver?.();
    view.restoreObserver = null;
  }

  function watchRestore(view: ShellView): void {
    const window = view.window;
    if (!window) return;
    stopRestoreWatch(view);
    let wasMin = window.isMinimized();
    const off = busOn(TOPIC_WINDOWS_CHANGED, () => {
      const isMin = window.isMinimized();
      // .minimized present → absent while we still consider it minimized = the
      // user restored it from the taskbar. Ask the guest to un-minimize.
      if (wasMin && !isMin && view.minimized) {
        view.minimized = false;
        stopRestoreWatch(view);
        post({ type: "restore-request", hwnd: view.hwnd });
      }
      wasMin = isMin;
    });
    view.restoreObserver = off;
  }

  function onViewMinimize(hwnd: number): void {
    const view = views.get(hwnd);
    if (!view || view.minimized || !view.window) return;
    view.minimized = true;
    minimizeWindow(view.window);
    watchRestore(view);
  }

  function onViewRestore(hwnd: number): void {
    const view = views.get(hwnd);
    if (!view || !view.minimized) return;
    view.minimized = false;
    // Disconnect first: restoreWindow() removes .minimized, which would
    // otherwise trip the observer into a redundant restore-request.
    stopRestoreWatch(view);
    if (view.window?.isMinimized()) restoreWindow(view.window);
  }

  function destroyView(view: ShellView): void {
    stopRestoreWatch(view);
    view.unwire?.();
    view.unwire = null;
    if (view.canvas && view.host) {
      view.host.remove(view.canvas);
      view.canvas.dispose();
      view.canvas = null;
    }
    if (view.primary) {
      // The primary frame belongs to index.ts's instance window: closing it
      // ends the app session (registry maybeQuit runs teardown).
      if (view.window && exited) retirement.own(closeWindow(view.window));
    } else if (view.window) {
      // Guest hwnd is already gone — remove THIS host only. closeWindow would
      // hideSingleWindow (secondaries lack group-lead): ghost panel, no
      // focusPrevious. destroyWindowGroup would tear down the whole wine-*
      // cluster including Calculator. Hard-remove + raise a survivor so the
      // owner regains host focus (and guest NC paint follows via host-focus /
      // front-hwnd invalidate).
      const window = view.window;
      window.detach();
    }
    views.delete(view.hwnd);
    const survivor = [...views.values()].find(
      (v) => v.window && !v.window.isClosed() && !v.minimized && !v.window.isMinimized(),
    );
    if (survivor?.window) {
      bringToFront(survivor.window);
      syncHostFocus();
    }
  }

  // Size the Yore window so its body exactly fits the view's content region
  // (the tracked lastW/lastH — the canvas attrs are unreadable post-transfer).
  function fitView(view: ShellView): void {
    const { window, host: hostBox, canvas } = view;
    if (!canvas) return;
    canvas.w(view.lastW).h(view.lastH);
    if (!window || !hostBox) return; // secondary still mounting — refit lands then
    const hostRect = hostBox.measure();
    const frame = window.rect();
    const dw = frame.width - hostRect.width;
    const dh = frame.height - hostRect.height;
    if (dw >= 0 && dh >= 0 && frame.width > 0) {
      window.setGeometry({ width: view.lastW + dw, height: view.lastH + dh });
      view.fitted = true;
    }
  }

  // Native (CSD): the guest screen == the Yore desktop, so a guest window at
  // (x, y) sits at exactly that Yore-desktop coordinate — an identity map.
  // (#content is fixed inset:0, so its child windows' left/top ARE viewport
  // coordinates.) The worker streams view-position during caption drags.
  function positionNative(view: ShellView): void {
    if (!native || !view.window) return;
    view.window.setGeometry({ left: view.lastX, top: view.lastY });
  }

  // ── Input forwarding (DOM half of wine-window.ts's wireViewInput) ────────
  // The shell only converts a DOM event to surface-local device px (or
  // absolute desktop coords in native mode); the guest-coordinate mapping,
  // modal blocking, and z-raise live worker-side.

  function wireViewInput(view: ShellView): () => void {
    const cv = view.canvas;
    if (!cv) throw new Error("Wine view has no input canvas");
    if (readLocalStorage("yore.berrrywine.inputDebug") === "1")
      console.log("[wine-input] wire", view.hwnd, cv.measure());

    // Native: window-INDEPENDENT absolute mapping (never reads the moving
    // canvas rect, so live-dragging a window can't feed its own motion back
    // into the pointer). Managed: canvas-local device px via the tracked
    // lastW/lastH — cv.width is stale after transferControlToOffscreen.
    const coords = (clientX: number, clientY: number): { x: number; y: number; abs?: boolean } => {
      if (native) {
        return {
          // The desktop content root is fixed at the viewport origin. Keep
          // this mapping in value space; the DOM geometry belongs to Canvas.
          x: Math.round(clientX),
          y: Math.round(clientY),
          abs: true,
        };
      }
      const rect = cv.measure();
      return {
        x: Math.floor(((clientX - rect.left) * view.lastW) / Math.max(1, rect.width)),
        y: Math.floor(((clientY - rect.top) * view.lastH) / Math.max(1, rect.height)),
      };
    };

    const mouse = (kind: InputKind, e: GuestPointer): void => {
      if (kind !== "move") ownClipboard.touched();
      post({
        type: "input",
        hwnd: view.hwnd,
        kind,
        ...coords(e.clientX, e.clientY),
        button: e.button,
        // detail>=2 marks the 2nd click of a double-click — the worker folds it
        // into WM_LBUTTONDBLCLK (listbox folder navigation, drive [Z:] hop).
        dbl: kind === "down" && (e.detail ?? 1) >= 2,
      });
    };

    // Window-level stream during a button-down drag, exactly like the legacy
    // driver — coords may go negative outside the canvas; the worker copes.
    // Pointer events, not mouse: once any pointerdown handler on the page
    // cancels the default, the browser fires no compatibility mouseup, and a
    // guest button (which acts on WM_LBUTTONUP) never clicked.
    let dragging = false;
    const pointerActions = desktopEnvironment().services.pointerAction;
    if (!pointerActions) throw new Error("Desktop pointer actions are unavailable");
    const offPointer = pointerActions.subscribe((e) => {
      if (!dragging) return;
      if (e.phase === "move") {
        mouse("move", { clientX: e.x, clientY: e.y, button: 0, detail: e.detail });
        return "prevent-default";
      }
      if (e.phase === "up" || e.phase === "cancel") {
        dragging = false;
        mouse("up", { clientX: e.x, clientY: e.y, button: 0, detail: e.detail });
        return "prevent-default";
      }
      return undefined;
    });

    cv.onPointer((e) => {
      if (readLocalStorage("yore.berrrywine.inputDebug") === "1" && e.phase !== "move")
        console.log("[wine-input] canvas pointer", view.hwnd, e.phase, e.clientX, e.clientY);
      if (e.phase === "down") {
        cv.focus();
        mouse("down", e); // worker applies modal blocking + guest z-raise
        dragging = true;
      } else if (e.phase === "move") {
        if (dragging) return; // global stream owns a button-down drag
        mouse("move", e);
      }
    });
    cv.onRightClick(() => ({ type: "prevent-default" }));
    cv.onWheel((e) => {
      post({
        type: "input",
        hwnd: view.hwnd,
        kind: "wheel",
        ...coords(e.clientX, e.clientY),
        deltaY: e.deltaY,
      });
      return { type: "prevent-default" };
    });
    cv.onKeyStroke((e) => {
      if (readLocalStorage("yore.berrrywine.inputDebug") === "1")
        console.log("[wine-input] canvas key", view.hwnd, e.kind, e.key, e.keyCode);
      const vk = e.keyCode;
      const mods = { shift: e.shift, ctrl: e.ctrl, alt: e.alt };
      if (e.kind === "up") {
        post({ type: "input", hwnd: view.hwnd, kind: "keyup", vk, mods });
        if (!keepForBrowser(e)) return { type: "prevent-default" };
        return;
      }
      ownClipboard.touched();
      // Before the key, so that the paste it asks for finds the text.
      if (access === "own" && OwnClipboard.pastes(e)) sendHostClipboard();
      post({ type: "input", hwnd: view.hwnd, kind: "keydown", vk, mods });
      if (keepForBrowser(e)) return;
      // The typed character travels as its own WM_CHAR; the engine delivers
      // it only to a thread that translates (TranslateMessage), so a program
      // that runs ToAsciiEx on WM_KEYDOWN itself (PuTTY) sees each key once.
      const ch =
        !e.ctrl && !e.alt && !e.meta && e.key.length === 1
          ? e.key.charCodeAt(0)
          : e.key === "Enter"
            ? 13
            : 0;
      if (ch) post({ type: "input", hwnd: view.hwnd, kind: "keypress", ch });
      return { type: "consume" };
    });

    return () => {
      dragging = false;
      offPointer();
    };
  }

  // ── Dropdown float ────────────────────────────────────────────────────────
  // Open dropdown menus are TOP-LEVEL surfaces, not window content: the WORKER
  // paints them into this transferred canvas; the shell positions the float at
  // the owner view's screen location. Its pointer events forward as hwnd 0
  // (the protocol's dropdown surface id) in float-local device px — the worker
  // adds its own guest anchor.

  function createDropdownFloat(): CanvasWorkerTransfer {
    const host = new Surface({ shadow: false }).fixed().inset(0).z(800).pointerEvents("none");
    const canvas = new Canvas().absolute().pixelated().pointerEvents("auto").display("none");
    host.child(canvas).open(desktopEnvironment());

    const local = (p: GuestPointer): { x: number; y: number } => {
      const rect = canvas.measure();
      const d = dropdown;
      if (!d) throw new Error("Wine dropdown has no surface");
      return {
        x: Math.round(((p.clientX - rect.left) * d.w) / Math.max(1, rect.width)),
        y: Math.round(((p.clientY - rect.top) * d.h) / Math.max(1, rect.height)),
      };
    };
    canvas.onPointer((p) => {
      if (p.phase === "move") post({ type: "input", hwnd: 0, kind: "move", ...local(p) });
      else if (p.phase === "down" || p.phase === "up") {
        ownClipboard.touched();
        post({ type: "input", hwnd: 0, kind: p.phase, ...local(p), button: p.button });
        return { type: "prevent-default" };
      }
      return undefined;
    });
    canvas.onRightClick(() => ({ type: "prevent-default" }));
    dropdown = {
      host,
      canvas,
      w: 1,
      h: 1,
      unwire: () => {},
    };
    return transferCanvasToWorker(canvas, 1, 1);
  }

  function onDropdown(m: DropdownMessage): void {
    const d = dropdown;
    if (!d) return;
    if (!m.visible) {
      d.canvas.display("none");
      return;
    }
    const view = views.get(m.ownerHwnd ?? 0);
    if (!view?.canvas) {
      d.canvas.display("none");
      return;
    }
    // dx/dy are the dropdown anchor's offset from the OWNER view's canvas
    // origin in guest px — map through that canvas's client rect at ITS
    // device→css scale (rect ÷ tracked lastW; canvas.width is stale).
    const rect = view.canvas.measure();
    const scale = rect.width / Math.max(1, view.lastW);
    d.w = m.w ?? d.w;
    d.h = m.h ?? d.h;
    d.canvas
      .left(rect.left + (m.dx ?? 0) * scale)
      .top(rect.top + (m.dy ?? 0) * scale)
      .w(d.w * scale)
      .h(d.h * scale)
      .display("block");
  }

  function hideDropdownFloat(): void {
    if (dropdown) dropdown.canvas.display("none");
  }

  function removeDropdownFloat(): void {
    if (!dropdown) return;
    dropdown.unwire();
    dropdown.host.close();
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
      if (performance.now() - lastBeat > WATCHDOG_TIMEOUT_MS) void promptFrozen();
    }, 1000);
  }

  // The shell's own question before it replaces a file. The program waits for the
  // answer, so it is not one that does not respond.
  async function askReplace(path: string): Promise<ReplaceAnswer> {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const wasWatched = watchdogTimer !== null;
    disarmWatchdog();
    try {
      const answer = await messageDialog(`“${name}” already exists. Replace it?`, {
        title: "Replace File",
        buttons: ["Cancel", "Replace All", "Replace"],
        parent: cb.getPrimaryWin(),
        signal: closing.signal,
      });
      return answer === "Replace" ? "yes" : answer === "Replace All" ? "all" : "no";
    } finally {
      if (wasWatched && !exited && !tornDown) armWatchdog();
    }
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
      // "Not Responding" is a question about ONE guest window, so it sheets
      // onto that window rather than blocking the whole desktop. The watchdog
      // fires with no user gesture, so that window may be minimized or on
      // another desktop; openDialog then falls back to a screen modal.
      const end = await confirmDialog(
        `End ${exeName}? It is not responding, and unsaved work will be lost.`,
        {
          parent: cb.getPrimaryWin(),
          title: "Berrrywine",
          okLabel: "End Program",
          cancelLabel: "Wait",
          defaultButton: "cancel",
        },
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
    audio.dispose();
    hideDropdownFloat();
    for (const view of Array.from(views.values())) destroyView(view);
    if (!primaryAssigned) failWithoutWindow("The program stopped responding.");
    else cb.onStatus(`${exeName} stopped responding and was ended.`);
    settleBootReject(new Error(`${exeName} stopped responding.`));
  }

  // ── Exit / failure ────────────────────────────────────────────────────────

  // A program is told that a save failed, and may not say so; one that left the
  // file open is gone before the last try.
  function tellUnsaved(files: UnsavedFile[]): void {
    if (!files.length) return;
    const names = files.map(({ drive, path }) => `${drive === "c" ? programFolder : ""}/${path}`);
    void alertDialog(`${exeName} could not save:\n\n${names.join("\n")}`, {
      title: "Changes Not Saved",
    });
  }

  function onExited(m: ExitedMessage): void {
    tellUnsaved(m.unsaved);
    if (tornDown) {
      // Guest exit flushes live files before reporting itself, just like
      // shutdown-done. Its UI windows may already have been retired.
      finishShutdown();
      return;
    }
    exited = true;
    running = false;
    disarmWatchdog();
    hangHooks.delete(hangHook);
    audio.dispose();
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
    if (tornDown) {
      finishShutdown();
      return;
    }
    exited = true;
    running = false;
    disarmWatchdog();
    hangHooks.delete(hangHook);
    audio.dispose();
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
    // The guest window is detached on the line above, so there is nothing left
    // to sheet onto — this one stays a centered screen modal.
    const w = cb.getPrimaryWin();
    if (w) w.detach();
    void alertDialog(`Couldn’t start ${exeName}.\n\n${reason}`, { title: "Berrrywine" });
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
    // Screen modal, NOT a sheet on the guest window: this message arrives just
    // BEFORE the trap that kills the guest, and a sheet is dismissed when its
    // parent window goes away — the `failed` guard then suppresses the
    // follow-on exit alert, so the only notice naming the missing API would
    // vanish before it could be read.
    void alertDialog(unimplementedApiMessage(exeName, api), { title: "Berrrywine" });
  }

  // ── Audio bridge (worker proxy ops → the real shared AudioContext) ───────
  // The worker's audio.ts proxy serializes every WebAudio mutation; this side
  // replays them on Yore's shared context, routed through a per-driver master
  // gain into getMasterGain() so system volume/mute apply and teardown can
  // silence everything with one disconnect.

  // Web Audio is renderer-owned; the app sends only the closed worker protocol.
  const audio = createWineAudioBridge({
    onTime: ({ ctxTime, state }) => {
      post({ type: "audio-time", ctxTime, state });
    },
    onEnded: (node) => {
      post({ type: "audio-ended", node });
    },
  });

  async function handleAudioDecode(id: number, bytes: Uint8Array): Promise<void> {
    const duration = await audio.decode(id, bytes);
    post({ type: "audio-decoded", id, ok: duration !== null, duration: duration ?? 0 });
  }

  // ── File dialog bridges (guest Open/Save Upload/Download buttons) ────────

  async function handlePickFile(reqId: number): Promise<void> {
    let name: string | null = null;
    let bytes: Uint8Array | null = null;
    try {
      const p = await openFileDialog({ title: "Open File", folder: vfs.folder("home") });
      if (p && !tornDown) {
        const blob = await readBlob(p);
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
      const dir = await openFolderDialog({
        title: `Save ${safe} to…`,
        folder: vfs.folder("home"),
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
    // A retiring worker may still send queued UI messages. Only file and
    // settings writes, plus terminal acknowledgements, belong to shutdown.
    if (
      tornDown &&
      m.type !== "go" &&
      m.type !== "storage-set" &&
      m.type !== "shutdown-done" &&
      m.type !== "exited" &&
      m.type !== "fatal"
    )
      return;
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
        // Seed the worker with Yore's current clipboard, then poll for changes
        // (a program with only its own folder gets it as the user pastes).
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
        // logical size and refits the CSS box + Yore window around it.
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
      case "view-icon": {
        // The task button shows the guest window's own icon, as Win98's does.
        const v = views.get(m.hwnd);
        if (v) {
          v.icon = m.rgba
            ? { width: m.width, height: m.height, data: new Uint8ClampedArray(m.rgba) }
            : null;
          v.window?.setIconPixels(v.icon);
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
        if (v.hidden) {
          v.hidden = false;
          if (v.window) showSingleWindow(v.window);
        }
        // The worker rebinds the primary view onto the frontmost surviving
        // guest window (e.g. a splash screen giving way to a modal dialog).
        // Raise it above any older secondary sibling that destroyView(dup)
        // may have brought forward, and restore keyboard focus to its canvas.
        if (v.window && !v.minimized && !v.window.isMinimized()) {
          bringToFront(v.window);
          syncHostFocus();
        }
        if (keyboardHwnd === m.to) focusKeyboardView();
        break;
      }
      case "view-hide": {
        const v = views.get(m.hwnd);
        if (!v || v.hidden || !v.window) break;
        v.hidden = true;
        hideSingleWindow(v.window);
        break;
      }
      case "view-frame": {
        const canvas = views.get(m.hwnd)?.canvas;
        if (canvas) commitCanvasWorkerFrame(canvas);
        break;
      }
      case "dropdown-frame":
        if (dropdown) commitCanvasWorkerFrame(dropdown.canvas);
        break;
      case "view-minimize":
        onViewMinimize(m.hwnd);
        break;
      case "view-restore":
        onViewRestore(m.hwnd);
        break;
      case "view-keyboard":
        keyboardHwnd = m.hwnd;
        focusKeyboardView();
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
        serving++;
        void Promise.resolve((m.drive === "z" ? hostServicer : servicer)?.service()).finally(() => {
          serving--;
          lastBeat = performance.now();
        });
        break;
      case "uplink-open":
      case "uplink-data":
      case "uplink-close":
        onUplinkRequest(m);
        break;
      case "tray-icons":
        if (!tornDown) onTrayIcons(m.icons);
        break;
      case "storage-set":
        // Registry/INI write-through — validate the prefix main-side so a
        // compromised worker can't write arbitrary localStorage keys.
        if (/^(reg:|ini:)/.test(m.key)) {
          if (m.value === null) removeLocalStorage(registryPrefix + m.key);
          else writeLocalStorage(registryPrefix + m.key, m.value);
        }
        break;
      case "open-url":
        // Guest ShellExecute: a web page, never an app's own scheme. An address
        // can carry data out, as a connection can.
        if (access === "files") void openWebUrl(m.url);
        break;
      case "audio-ops":
        audio.apply(m.ops);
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
        // A copy happened in the guest — mirror it to Yore's clipboard. Record it
        // as already-sent so the change-poll doesn't bounce it back to the worker.
        if (access === "own" && !ownClipboard.mayCopy()) break;
        void copyText(m.text);
        clipHostSent = normalizeNewlines(m.text);
        break;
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
        tellUnsaved(m.unsaved);
        finishShutdown();
        break;
    }
  }

  // ── Boot ──────────────────────────────────────────────────────────────────

  async function boot(input: WineBootInput): Promise<void> {
    if (booted) return;
    booted = true;
    exeName = input.name;
    programFolder = input.mirrorDir ?? "";
    access = input.access;
    registryPrefix = input.registry === undefined ? "" : `${access}:${input.registry}:`;
    try {
      cb.onStatus("Starting worker…");
      const apiTable = await ensureApiTable();
      if (tornDown) return;

      const w = new Worker(new URL("./worker/guest-worker.ts", import.meta.url));
      worker = w;
      w.onmessage = (e: MessageEvent<WorkerToMain>) => {
        dispatch(e.data);
      };
      // A worker-script error that escapes the guest-main harness is a crash.
      w.onerror = (e: ErrorEvent) => {
        onFatal(e.message ? `Worker error: ${e.message}` : "Berrrywine crashed.");
      };

      const dropdownTransfer = createDropdownFloat();

      // Seed the worker-local registry store from the persisted reg:/ini:
      // keys; writes stream back via storage-set.
      const storageSeed = Object.fromEntries(
        ["reg:", "ini:"].flatMap((kind) =>
          Object.entries(readLocalStoragePrefix(registryPrefix + kind)).map(([key, value]) => [
            key.slice(registryPrefix.length),
            value,
          ]),
        ),
      );

      // #660 write-through: a writable exe folder gets a live servicer over a
      // shared SAB; the worker persists guest writes synchronously through it
      // instead of the old debounced mirror-ops. A read-only location gets no
      // servicer (transient C:\). SABs are shared by structured clone, not
      // transferred (a SharedArrayBuffer isn't transferable).
      // Both drives: a file may go from one to the other.
      const kept = { ...keepFiles(vfs), throwAway };
      let sab: SharedArrayBuffer | undefined;
      if (input.mirrorDir) {
        sab = createSab();
        const backing = vfsSyncBacking(programView(kept, input.mirrorDir), input.mirrorDir, {
          deferred: true,
        });
        servicer = createServicer(sab, backing, { mayReplace: askReplace });
        // Evict the read-cache when the exe folder changes under us (another app
        // editing the same file); the guest's own writes stay self-consistent.
        const root = input.mirrorDir;
        unsubExeCache = vfs.watch(root, (e) => {
          if (e.path) backing.invalidatePath(e.path);
          for (const path of new Set([e.path, e.from, e.to]))
            if (path === root) post({ type: "files-changed", rel: "" });
            else if (path?.startsWith(`${root}/`))
              post({ type: "files-changed", rel: path.slice(root.length + 1) });
        });
      }
      // The Z:\ drive is a live window onto the user's home folder, by its VFS
      // path (Z:\Home\…), as real Wine's is onto the unix root: a guest can
      // Open and Save there wherever it was started from. Write policy is the
      // VFS's own, which the backing forwards as real errnos. The Library, a
      // neighbor's share or a disc is not on it, and a program with only its own folder has no Z:.
      let hostSab: SharedArrayBuffer | undefined;
      if (access === "files") {
        hostSab = createSab();
        const hostBacking = vfsSyncBacking(programView(kept, vfs.folder("home")), "/", {
          deferred: true,
        });
        hostServicer = createServicer(hostSab, hostBacking, { mayReplace: askReplace });
        unsubHostCache = vfs.watch("/", (e) => {
          if (e.path) hostBacking.invalidatePath(e.path);
        });
      }

      // Native mode: the guest screen == the real Yore desktop, kept in sync
      // across viewport resizes (future maximizes fill the new size).
      const screen = native ? desktopSize() : { w: GUEST_W, h: GUEST_H };
      if (native) {
        onResize = () => {
          post({ type: "screen-resize", ...desktopSize() });
        };
        disposeResize = onWindowResize(onResize);
      }

      // Absolute URL bases: the worker's fetches resolve against ITS script
      // URL (apps/berrrywine/worker/), not the page, so hand it page-anchored
      // absolute bases. This module lives at apps/berrrywine/ → three levels up
      // to the repo root (mirrors wine-window.ts's runtimeDllBase).
      const msg: Omit<BootMessage, "dropdownCanvas"> = {
        type: "boot",
        name: input.name,
        bytes: input.bytes,
        siblings: input.siblings,
        args: input.args,
        winver: input.winver,
        dlls: input.dlls,
        setup: input.setup,
        mirror: !!input.mirrorDir,
        sab,
        hostSab,
        mode,
        // The guest's gethostname() answers with Yore's own machine name (the one
        // net-fs publishes under /Neighbors), not a synthetic one. Sync read: the
        // identity record is loaded during boot, long before a Wine launch.
        hostname: getIdentitySync()?.hostname,
        screen,
        wasmModule: cachedWasmModule,
        apiTable,
        storageSeed,
        vendorBase: new URL("../../vendor/berrry-wine/", import.meta.url).href,
        runtimeDllBase: new URL("../../vendor/wine-runtime/", import.meta.url).href,
        dropdownDisplayPaced: dropdownTransfer.displayPaced,
        // Opt-in guest/host API tracing: localStorage["yore.berrrywine.verbose"]="1"
        verbose: readLocalStorage("yore.berrrywine.verbose") === "1",
        cursorDebug,
        keyDebug: wineKeyDebug(),
        perfDebug: winePerfDebug(),
        userTrace: wineUserTrace(),
      };
      // Transfer the exe + sibling payloads instead of cloning (a game folder
      // can be 100+ MB). Dedupe buffers — siblings may share one — and skip
      // non-ArrayBuffer backings (a SharedArrayBuffer isn't transferable).
      const transfers: Transferable[] = [];
      const seen = new Set<ArrayBufferLike>();
      const addBuf = (b: Uint8Array): void => {
        if (b.buffer instanceof ArrayBuffer && !seen.has(b.buffer)) {
          seen.add(b.buffer);
          transfers.push(b.buffer);
        }
      };
      addBuf(input.bytes);
      for (const s of input.siblings) addBuf(s.bytes);
      postCanvasBindingsToWorker(w, msg, { dropdownCanvas: dropdownTransfer }, transfers);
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

  /** Carry one guest stream out of its virtual LAN room over Yore's shared
   *  vnet host-socket seam (hostConnect). Wine apps are treated as
   *  Yore apps: their sockets originate from Yore's network identity (the
   *  gateway) and route centrally — LAN-local destinations reach other guests
   *  over the bridge, everything else egresses via the SAME Wisp uplink the
   *  Internet control panel configures (shared with every other guest, not a
   *  Wine-private client). The vnet module is dynamic-imported on the first
   *  connect so launching Wine doesn't eagerly pull the whole network stack
   *  into its module graph; a resolve/uplink failure refuses the guest's
   *  connect rather than failing the boot. */
  let vnetSeam: Promise<typeof VirtualNetwork> | null = null;
  function onUplinkRequest(m: UplinkRequest): void {
    const reply = (kind: "open" | "data" | "end" | "error", bytes?: Uint8Array): void => {
      if (bytes) post({ type: "uplink-event", id: m.id, kind, bytes }, [bytes.buffer]);
      else post({ type: "uplink-event", id: m.id, kind });
    };
    switch (m.type) {
      case "uplink-open": {
        uplinkStreams.set(m.id, null);
        const { host, port } = m;
        const connect = async (): Promise<UplinkStream> => {
          if (access !== "files") return refuseNetwork();
          vnetSeam ??= import("../../sdk/system/vnet.ts");
          return (await vnetSeam).hostConnect(host, port, "emulated");
        };
        void connect().then(
          (stream) => {
            if (!uplinkStreams.has(m.id) || tornDown) {
              stream.close(); // the guest gave up while this was connecting
              return;
            }
            uplinkStreams.set(m.id, stream);
            // First: what the server has said already comes with the handlers.
            reply("open");
            stream.onData = (bytes) => {
              reply("data", bytes.slice());
            };
            stream.onClose = (error) => {
              // A close of our own (uplink-close, teardown) is not news to the guest.
              if (tornDown || !uplinkStreams.delete(m.id)) return;
              reply(error ? "error" : "end");
            };
          },
          (err: unknown) => {
            if (!uplinkStreams.delete(m.id)) return;
            console.warn(`[wine] connect ${m.host}:${String(m.port)} failed:`, err);
            reply("error");
          },
        );
        break;
      }
      case "uplink-data":
        uplinkStreams.get(m.id)?.send(m.bytes);
        break;
      case "uplink-close": {
        const stream = uplinkStreams.get(m.id);
        uplinkStreams.delete(m.id);
        stream?.close();
        break;
      }
    }
  }

  function teardown(): Promise<void> {
    if (shutdownReceipt) return shutdownReceipt;
    shutdownReceipt = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });
    tornDown = true;
    closing.abort();
    disarmWatchdog();
    unsubFocus();
    // Close this guest's own streams (each closes just its Wisp stream); the
    // shared vnet uplink itself is owned by sdk/system/vnet and must NOT be torn down
    // here — other guests multiplex over it.
    for (const stream of uplinkStreams.values()) stream?.close();
    uplinkStreams.clear();
    for (const id of trayIds) tray.remove(id);
    trayIds.clear();
    if (clipHostWatch) {
      clearInterval(clipHostWatch);
      clipHostWatch = null;
    }
    unsubExeCache?.cancel();
    unsubExeCache = null;
    unsubHostCache?.cancel();
    unsubHostCache = null;
    hangHooks.delete(hangHook);
    audio.dispose();
    if (disposeResize) {
      // The resize capability is owned by the boot lifecycle; its disposer is
      // retained below when the native screen is active.
      disposeResize();
      disposeResize = null;
      onResize = null;
    }
    removeDropdownFloat();
    for (const view of Array.from(views.values())) {
      stopRestoreWatch(view);
      view.unwire?.();
      view.unwire = null;
      if (!view.primary && view.window) retirement.own(closeWindow(view.window));
      views.delete(view.hwnd);
    }
    running = false;
    settleBootResolve(); // never leave a caller awaiting a torn-down boot
    if (worker && !exited) {
      // Graceful: let the worker flush any still-open files through the
      // write-through servicer (its "go" wakes keep dispatching — onmessage
      // stays wired) and reply shutdown-done. One that says nothing for
      // SHUTDOWN_GRACE_MS hangs; one that is still saving gets longer.
      post({ type: "shutdown" });
      const askedAt = performance.now();
      const check = (): void => {
        const next = lastSaves(performance.now(), askedAt, lastBeat, serving);
        if (next === "wait") {
          shutdownTimer = setTimeout(check, SHUTDOWN_GRACE_MS / 3);
          return;
        }
        finishShutdown();
        if (next === "cut-off")
          void alertDialog(`${exeName} did not finish saving.\n\nCheck the files it had open.`, {
            title: "Changes Not Saved",
          });
      };
      shutdownTimer = setTimeout(check, SHUTDOWN_GRACE_MS);
    } else {
      finishShutdown();
    }
    return shutdownReceipt;
  }

  return {
    boot,
    requestClose,
    teardown,
    isRunning: () => running && !exited,
  };
}
