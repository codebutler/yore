import { joinWindowGroup, leaveWindowGroup } from "../../../system/windows/cluster.ts";
import { environmentOf } from "../../../gui/environment.ts";
import { mountWindow } from "../../../system/windows/mount.ts";
import { Canvas, Color, Surface, px, windowColor, type Window } from "../../../gui/toolkit.ts";
import {
  closeWindow,
  minimizeWindow,
  showOwners,
  maximizeWindow,
  unmaximizeWindow,
  requestAttention,
} from "../../../system/windows.ts";
import { appWindows } from "../../../system/apps.ts";
import {
  activeSemanticWindow,
  workingArea,
  TOPIC_WINDOWS_CHANGED,
} from "../../../system/windows/internal/index.ts";
import { emit as busEmit, on as busOn } from "../../../system/bus.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { sheetIsReachableOn } from "../../../system/windows/internal/sheet-reachability.ts";
import { windowAnimationState } from "../../../system/windows/internal/window-state.ts";
import {
  closeWindowPresentation,
  hasWindowPresentation,
} from "../../../system/windows/internal/window-presentation-state.ts";
import { windowDesktop } from "../../../system/desktops.ts";
import { follow } from "../../../system/windows/internal/owned-windows.ts";
import { windowDeparture } from "../../../system/windows/internal/window-departures.ts";
import { setWindowCloseAction } from "../../../system/windows/internal/window-policy-state.ts";
import { setWaylandWindowBodySize } from "./wayland-window-body-size.ts";
import { displayPixelRatio, waylandSurfaceBacking } from "./wayland-surface-backing.ts";
import { dataUrlFromPixels } from "../../../platform/canvas.ts";
import { frontmostWindowAt } from "../../../platform/window-stack.ts";
import { copyText, getClipboardText, readSystemClipboard } from "../../../system/clipboard.ts";
import {
  lastCopiedData,
  rememberCopiedData,
} from "../../../system/clipboard/internal/clipboard.ts";
import {
  prepareCopiedRichText,
  prepareCopiedText,
  clipboardHoldsSecret,
  readClipboardData,
  writeClipboardData,
} from "../../../platform/clipboard.ts";
import {
  sanitizeClipboardData,
  type WaylandClipboardData,
} from "../../../platform/vendors/wayland/clipboard.ts";
import type {
  WaylandCursor,
  WaylandKeySample,
  WaylandMountedWindow,
  WaylandPointerSample,
  WaylandPopupView,
  WaylandSurfaceView,
  WaylandWindow,
  WaylandWindowHost,
} from "../../../platform/vendors/wayland/contract.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { desktopEnvironment } from "../../../system/environment/internal/ui-environment.ts";
import {
  transferCanvasToWorker,
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  canvasBlitTarget,
  type CanvasBlitTarget,
} from "../../../gui/canvas-surface.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { systemLayer } from "../../../gui/internal/system-layer.ts";
import { computed, effect, untrack } from "../../../std/signal.ts";

/** The toolkit's shapes, by the CSS cursor names guests ask for. A name the
 *  toolkit has no shape for shows the default arrow. */
const CURSOR_NAMES = new Set([
  "default",
  "pointer",
  "text",
  "grab",
  "grabbing",
  "move",
  "cell",
  "copy",
  "crosshair",
  "not-allowed",
  "none",
  "zoom-in",
  "col-resize",
  "row-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
]);
const CURSOR_ALIASES: Record<string, string> = {
  auto: "default",
  "e-resize": "ew-resize",
  "w-resize": "ew-resize",
  "n-resize": "ns-resize",
  "s-resize": "ns-resize",
  "ne-resize": "nesw-resize",
  "sw-resize": "nesw-resize",
  "nw-resize": "nwse-resize",
  "se-resize": "nwse-resize",
  "all-scroll": "move",
  "no-drop": "not-allowed",
  "vertical-text": "text",
};

type CanvasCursorName = Parameters<Canvas["cursor"]>[0];

/** Show a guest's cursor over the canvas its surface draws in. */
function applyCursor(canvas: Canvas, cursor: WaylandCursor): void {
  if ("image" in cursor) {
    canvas.cursorImage(dataUrlFromPixels(cursor.image), cursor.hotspotX, cursor.hotspotY);
    return;
  }
  const name = CURSOR_ALIASES[cursor.name] ?? cursor.name;
  canvas.cursor((CURSOR_NAMES.has(name) ? name : "default") as CanvasCursorName);
}

function workerView(canvas: Canvas, scale: () => number) {
  return {
    scale,
    onWheel(handler: (dx: number, dy: number, x: number, y: number) => void) {
      canvas.onWheel((event) => {
        handler(event.deltaX, event.deltaY, event.clientX, event.clientY);
      });
    },
    transfer(width: number, height: number, due: () => void) {
      const ratio = scale();
      const size = waylandSurfaceBacking(width, height, ratio);
      const transfer = transferCanvasToWorker(canvas, size.width, size.height);
      if (transfer.displayPaced) onCanvasWorkerFrameDue(canvas, due);
      return transfer;
    },
    committed: () => {
      commitCanvasWorkerFrame(canvas);
    },
  };
}

export function surfaceFor(canvas: Canvas): WaylandSurfaceView {
  let logicalWidth = 1;
  let logicalHeight = 1;
  let blit: CanvasBlitTarget | null = null;
  return {
    ...workerView(canvas, displayPixelRatio),
    clientRect: () => canvas.measure(),
    backingSize: () => ({ width: logicalWidth, height: logicalHeight }),
    setBacking(width, height) {
      logicalWidth = width;
      logicalHeight = height;
    },
    hold(picture) {
      if (!picture) {
        widgetKernel(canvas).layout({
          position: undefined,
          left: undefined,
          right: undefined,
          top: undefined,
          bottom: undefined,
        });
        canvas.wFull().hFull();
        return;
      }
      const { width, height, side, end } = picture;
      const edge = px(0);
      widgetKernel(canvas).layout({
        position: "absolute",
        width: px(width),
        height: px(height),
        left: side === "left" ? edge : undefined,
        right: side === "right" ? edge : undefined,
        top: end === "top" ? edge : undefined,
        bottom: end === "bottom" ? edge : undefined,
      });
      // A new picture shows with the next frame, which may be this turn's:
      // its size goes with it.
      canvas.flush();
    },
    blitPixels(pixels, x, y) {
      if (x !== undefined && y !== undefined) {
        canvas.backing(logicalWidth, logicalHeight);
        (blit ??= canvasBlitTarget(canvas)).blitPixels(pixels, x, y);
        return;
      }
      const dest = waylandSurfaceBacking(logicalWidth, logicalHeight, displayPixelRatio());
      canvas.backing(dest.width, dest.height);
      (blit ??= canvasBlitTarget(canvas)).blitPixels(pixels, 0, 0, undefined, dest);
    },
    onPointer(handler: (sample: WaylandPointerSample) => void) {
      canvas.onPointer((event) => {
        handler({
          phase: event.phase,
          pointerId: event.pointerId,
          button: event.button,
          clientX: event.clientX,
          clientY: event.clientY,
        });
      });
    },
    onKey(handler: (sample: WaylandKeySample) => boolean) {
      widgetKernel(canvas).onKeyEvent((event) =>
        handler({
          kind: event.kind,
          key: event.key,
          code: event.code,
          location: event.location ?? 0,
          repeat: event.repeat,
          modifiers: event.modifiers,
        })
          ? { type: "consume" }
          : undefined,
      );
    },
    focus: () => canvas.focus(),
    capturePointer: (pointerId) => canvas.capturePointer(pointerId),
    releasePointer: (pointerId) => canvas.releasePointer(pointerId),
    setDragBlocked: (blocked) => {
      if (blocked) canvas.noDrag();
      else widgetKernel(canvas).interactions({ dragBlock: undefined });
    },
    setCursor: (cursor) => {
      applyCursor(canvas, cursor);
    },
    dispose: () => {},
  };
}

/** Guest popups sit above every window (always-on-top ones count up to the
 *  dock guide) and below modal sheets, the taskbar and dialogs. */
const POPUP_Z = Z_LAYERS.dockGuide + 1;

/** Each guest window, by the semantic window it is. */
const semanticOf = new WeakMap<WaylandWindow, Window>();

function windowOf(guest: WaylandWindow): Window {
  const semantic = semanticOf.get(guest);
  if (!semantic) throw new Error("Wayland window is not a desktop window");
  return semantic;
}

/** Windows whose frame the user is resizing right now (its grip or an edge),
 *  from the frame's own resize-start/resize-end events. */
const resizingWindows = new WeakSet<Window>();

/** The compositor's view of a desktop window: the window system's own
 *  operations, so every renderer realizes them. */
function waylandWindowFor(appWindow: Window): WaylandWindow {
  windowSystem(appWindow).onFrameEvent((event) => {
    if (event.type === "resize-start") resizingWindows.add(appWindow);
    else if (event.type === "resize-end") resizingWindows.delete(appWindow);
  });
  const guest: WaylandWindow = {
    label: () => appWindow.label(),
    setTitle: (title) => void appWindow.title(title),
    frame() {
      const { left, top, width, height } = appWindow.rect();
      return { left, top, width, height };
    },
    setFrame: (geometry) => void appWindow.setGeometry(geometry),
    activate: () => {
      showOwners(appWindow);
      appWindow.activate();
    },
    setClientDecorated: (on) => void appWindow.appearance({ clientDecorated: on }),
    setBacked: (on) => void appWindow.background(on ? windowColor() : null),
    setContentSizeLimits: (limits) => void appWindow.appearance({ contentSizeLimits: limits }),
    setPacer: (pacer) => void windowSystem(appWindow).setPacer(pacer),
    setInputMargins: (margins) => void appWindow.appearance({ inputMargins: margins }),
    onActiveChange: (fn) => {
      appWindow.onActiveChange(fn);
    },
    onGeometrySettled: (fn) => {
      appWindow.onGeometryChange(() => {
        fn();
      });
    },
    onContentResize: (fn) =>
      void appWindow.onResize((sample) => {
        if (sample.id === appWindow.id) fn(sample.width, sample.height);
      }),
  };
  semanticOf.set(guest, appWindow);
  return guest;
}

function layerView(z: number, input = true, covers = false): WaylandPopupView {
  const canvas = new Canvas().backing(1, 1).pixelated().wFull().hFull().noOutline().opaque(covers);
  const surface = systemLayer(new Surface({ shadow: false }), z)
    .fixed()
    .pointerEvents(input ? null : "none")
    .left(0)
    .top(0)
    .w(1)
    .h(1)
    .child(canvas)
    .open(desktopEnvironment());
  if (covers) surface.background(Color.hex("#000000"));
  let blit: CanvasBlitTarget | null = null;
  let width = 1,
    height = 1;
  return {
    ...workerView(canvas, () => 1),
    onOutsidePress(handler) {
      surface.outsidePress(true).onOutsidePress((e) => {
        handler(e.x, e.y);
      });
    },
    place(rect) {
      width = rect.width;
      height = rect.height;
      surface.left(rect.left).top(rect.top).w(rect.width).h(rect.height);
    },
    setZ(next) {
      systemLayer(surface, next);
    },
    blitPixels(pixels, x, y) {
      canvas.backing(
        x === undefined ? pixels.width : width,
        y === undefined ? pixels.height : height,
      );
      (blit ??= canvasBlitTarget(canvas)).blitPixels(pixels, x ?? 0, y ?? 0);
    },
    onPointer(handler) {
      canvas.onPointer((event) => {
        handler({
          phase: event.phase,
          pointerId: event.pointerId,
          button: event.button,
          clientX: event.clientX,
          clientY: event.clientY,
        });
      });
    },
    capturePointer: (pointerId) => void canvas.capturePointer(pointerId),
    releasePointer: (pointerId) => void canvas.releasePointer(pointerId),
    setCursor: (cursor) => {
      applyCursor(canvas, cursor);
    },
    dispose: () => {
      surface.close();
    },
  };
}

/** Whether anything of what a program draws can be seen. */
export const windowPresented = (win: Window): boolean =>
  !win.isSuspended() && !windowSystem(win).frameState().collapsed;

/** Runs `fn` when a window is rolled up or down, however that came: by key, a
 *  menu or a script there is no frame event. */
export function onRolledUpChange(win: Window, fn: () => void): () => void {
  const rolled = computed(() => windowSystem(win).watchFrameState()?.collapsed ?? false);
  let was = untrack(() => rolled.get());
  return effect(() => {
    const now = rolled.get();
    if (now === was) return;
    was = now;
    untrack(fn);
  });
}

export const waylandWindowHost: WaylandWindowHost = {
  presentationFrame: (callback) => desktopEnvironment().services.scheduler.frame(callback),
  isPresented: (frame) => windowPresented(windowOf(frame)),
  rootOf: (frame) => windowSystem(windowOf(frame)).frameId(),
  isFrontmostAt: (frame, x, y) =>
    frontmostWindowAt(x, y) === String(windowSystem(windowOf(frame)).frameId()),
  onPresentationChange(frame, fn) {
    const target = windowOf(frame);
    let live = true;
    const changed = () => {
      if (live) fn();
    };
    target.onSuspendedChange(changed);
    const offRolled = onRolledUpChange(target, changed);
    const offFrame = windowSystem(target).onFrameEvent(changed);
    const off = busOn(TOPIC_WINDOWS_CHANGED, changed);
    return () => {
      live = false;
      offRolled();
      offFrame();
      off();
    };
  },
  async mountToplevel(options): Promise<WaylandMountedWindow> {
    const canvas = new Canvas()
      .backing(1, 1)
      .display("block")
      .pixelated()
      .wFull()
      .hFull()
      .tabIndex(-1)
      .noOutline();
    if (options.clientDecorated) canvas.noDrag();
    const surface = surfaceFor(canvas);
    const look = {
      clientDecorated: options.clientDecorated,
      ...(options.icon ? { icon: options.icon } : {}),
    };
    const { sheet } = options;
    const under = sheet ? windowOf(sheet.on) : null;
    if (sheet && under) windowAnimationState(under).client = { titlebar: sheet.titlebar };
    let mounted: WaylandMountedWindow | null = null;
    let slidesOut = (_sheet: WaylandMountedWindow) => {};
    const currentMount = (): WaylandMountedWindow | null => mounted;
    const mounting = mountWindow({
      app: options.app ?? "linux",
      instanceKey: options.instanceKey,
      title: options.title,
      ...(options.bodySize
        ? {
            contentWidth: options.bodySize.width,
            contentHeight: options.bodySize.height,
            rememberGeom: false,
          }
        : { width: 320, height: 240 }),
      noTitlebar: options.clientDecorated !== false,
      noResize: options.clientDecorated !== false,
      noTaskButton: options.hideFromTaskbar,
      body: canvas,
      // Only its program closes it: a press beside it is no answer to it.
      ...(under ? { sheet: under, noClose: true } : {}),
      prepare(appWindow) {
        // Before it is placed: whether it can be maximized comes from them.
        if (options.limits) appWindow.appearance({ contentSizeLimits: options.limits });
        if (!sheet) return;
        appWindow.appearance(look);
        mounted = { window: waylandWindowFor(appWindow), surface };
        slidesOut(mounted);
      },
      setup(appWindow) {
        if (mounted) return;
        appWindow.appearance(look);
        mounted = { window: waylandWindowFor(appWindow), surface };
      },
    });
    if (sheet)
      return new Promise((resolve, reject) => {
        slidesOut = resolve;
        mounting.catch((error: unknown) => {
          if (mounted) sheet.failed(error);
          else reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
    const mountedWindow = await mounting;
    return currentMount() ?? { window: waylandWindowFor(mountedWindow), surface };
  },
  takesSheet: (frame) => sheetIsReachableOn(windowOf(frame)),
  beginDrag(frame, pointerId, x, y) {
    windowSystem(windowOf(frame)).beginDrag(pointerId, x, y);
  },
  joinGroup(frame, place, covered) {
    joinWindowGroup(windowOf(frame), place, covered);
    busEmit(TOPIC_WINDOWS_CHANGED);
  },
  mountPopup: ({ stack }) => layerView(Math.min(POPUP_Z + stack, Z_LAYERS.modal - 1)),
  mountLayer: ({ z, input, covers }) => layerView(z, input, covers),
  maximize: (frame) => {
    maximizeWindow(windowOf(frame));
  },
  unmaximize: (frame) => {
    unmaximizeWindow(windowOf(frame));
  },
  minimize: (frame) => {
    minimizeWindow(windowOf(frame));
  },
  close: (frame) => {
    const win = windowOf(frame);
    leaveWindowGroup(win);
    const { retirement } = environmentOf(win);
    // A sheet goes back under its titlebar.
    if (hasWindowPresentation(win)) {
      retirement.own(
        closeWindowPresentation(win).catch(() => {
          win.dispose();
        }),
      );
      return;
    }
    retirement.own(
      closeWindow(win).then((closed) => {
        // Refused in the middle of a minimize or a restore. Its program is
        // gone: nothing would ask again.
        if (closed || win.lifecycle !== "mounted") return;
        if (!windowSystem(win).frameState().closed && !windowDeparture(win)) win.dispose();
      }),
    );
  },
  setCloseAction: (frame, action) => {
    setWindowCloseAction(
      windowOf(frame),
      action
        ? () => {
            action();
          }
        : null,
    );
  },
  setBodySize: (frame, width, height) => setWaylandWindowBodySize(windowOf(frame), width, height),
  setCoversScreen: (frame, on) => {
    windowAnimationState(windowOf(frame)).coversScreen = on;
  },
  setOwner: (frame, owner) => {
    const over = owner ? windowOf(owner) : null;
    // It stays on the desktop its last owner took it to.
    windowDesktop(windowOf(frame));
    windowOf(frame).owner(over);
    follow(windowOf(frame), over);
  },
  setTaskButtonHidden: (frame, hidden) => {
    windowSystem(windowOf(frame)).applyFrameState({ taskButtonHidden: hidden });
    // The taskbar lists windows anew only when it is told.
    busEmit(TOPIC_WINDOWS_CHANGED);
  },
  setAttention: (frame, requested) => {
    const appWindow = windowOf(frame);
    if (requested) requestAttention(appWindow);
    else windowSystem(appWindow).applyFrameState({ attention: false });
  },
  frameState: (frame) => {
    const state = windowSystem(windowOf(frame)).frameState();
    return { active: state.active, maximized: state.maximized };
  },
  isResizing: (frame) => resizingWindows.has(windowOf(frame)),
  isMorphing: (frame) => windowAnimationState(windowOf(frame)).morphing,
  workingArea: (frame) => {
    const area = workingArea(frame && windowOf(frame).frame());
    return { width: area.width, height: area.height };
  },
  // A paste into the guest reads the system clipboard, or, where the host will
  // not give it up (no permission yet), what this desktop last copied.
  readClipboard: async () =>
    (await readSystemClipboard().catch(() => null)) ?? (getClipboardText() || null),
  writeClipboard: (text) => copyText(text),
  readClipboardData: readHostWaylandClipboard,
  writeClipboardData: writeHostWaylandClipboard,
  isLinuxSessionActive: () => {
    const active = activeSemanticWindow();
    if (!active) return false;
    return appWindows("linux").includes(active) || appWindows("terminal").includes(active);
  },
};

/** Reads the desktop's multi-MIME clipboard snapshot for a focused Linux guest,
 *  falling back to the desktop's last copied snapshot when system read fails. */
export async function readHostWaylandClipboard(): Promise<WaylandClipboardData | null> {
  // The guest is given it by itself, as its window comes to the front.
  const secret = () => clipboardHoldsSecret().catch(() => false);
  if (await secret()) return null;
  const fromSystem = sanitizeClipboardData(await readClipboardData().catch(() => null));
  // One may have been copied while it was read.
  if (await secret()) return null;
  if (fromSystem) return fromSystem;
  return sanitizeClipboardData(lastCopiedData());
}

/** Writes a focused Linux guest's multi-MIME clipboard snapshot to the desktop
 *  clipboard, preserving portable-link rewrites and updating the desktop mirror. */
export async function writeHostWaylandClipboard(data: WaylandClipboardData): Promise<void> {
  const clean = sanitizeClipboardData(data);
  if (!clean) return;
  let text = clean.text;
  let html = clean.html;
  let textNotified = false;
  if (text !== undefined && html !== undefined) {
    const prepared = prepareCopiedRichText(text, html);
    text = prepared.text;
    html = prepared.html;
    textNotified = true;
  } else if (text !== undefined) {
    text = prepareCopiedText(text);
    textNotified = true;
  }
  const outgoing: WaylandClipboardData = {
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(clean.mimes ? { mimes: clean.mimes } : {}),
  };
  rememberCopiedData(clean, { notifyText: !textNotified });
  if (!(await writeClipboardData(outgoing))) {
    console.warn("[wayland] clipboard writeData failed");
  }
}
