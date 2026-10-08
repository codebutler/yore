import { mountWindow } from "../../../system/windows/mount.ts";
import { Canvas } from "../../../gui/toolkit.ts";
import {
  closeWindow,
  minimizeWindow,
  maximizeWindow,
  unmaximizeWindow,
} from "../../../system/windows.ts";
import { workingArea } from "../../../system/windows/internal/index.ts";
import {
  semanticWindowForHandle,
  semanticWindowHandle,
  requireSemanticWindow,
} from "../../../system/windows/internal/semantic-window.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { getResizingWindow } from "../../../system/windows/internal/state.ts";
import { setWindowCloseAction } from "../../../system/windows/internal/window-policy-state.ts";
import { setWaylandWindowBodySize } from "./wayland-window-body-size.ts";
import { displayPixelRatio, waylandSurfaceBacking } from "./wayland-surface-backing.ts";
import type {
  WaylandKeySample,
  WaylandMountedWindow,
  WaylandPointerSample,
  WaylandSurfaceView,
  WaylandWindowHost,
} from "../../../platform/vendors/wayland/contract.ts";
import { canvasBlitTarget, type CanvasBlitTarget } from "../../../gui/canvas-surface.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";

function surfaceFor(canvas: Canvas): WaylandSurfaceView {
  let logicalWidth = 1;
  let logicalHeight = 1;
  let blit: CanvasBlitTarget | null = null;
  return {
    clientRect: () => canvas.measure(),
    backingSize: () => ({ width: logicalWidth, height: logicalHeight }),
    setBacking(width, height) {
      logicalWidth = width;
      logicalHeight = height;
      const dest = waylandSurfaceBacking(width, height, displayPixelRatio());
      canvas.backing(dest.width, dest.height);
    },
    blitPixels(pixels) {
      const dest = waylandSurfaceBacking(logicalWidth, logicalHeight, displayPixelRatio());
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
    onKey(handler: (sample: WaylandKeySample) => void) {
      widgetKernel(canvas).onKeyEvent((event) => {
        handler({
          kind: event.kind,
          key: event.key,
          code: event.code,
          location: event.location ?? 0,
          repeat: event.repeat,
          modifiers: event.modifiers,
        });
      });
    },
    focus: () => canvas.focus(),
    capturePointer: (pointerId) => canvas.capturePointer(pointerId),
    releasePointer: (pointerId) => canvas.releasePointer(pointerId),
    setDragBlocked: (blocked) => {
      if (blocked) canvas.noDrag();
      else widgetKernel(canvas).interactions({ dragBlock: undefined });
    },
    dispose: () => {},
  };
}

export const waylandWindowHost: WaylandWindowHost = {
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
    let mounted: WaylandMountedWindow | null = null;
    const mountedWindow = await mountWindow({
      app: "linux",
      instanceKey: options.instanceKey,
      title: options.title,
      width: 320,
      height: 240,
      noTitlebar: options.clientDecorated,
      noResize: options.clientDecorated,
      noTaskButton: options.hideFromTaskbar,
      body: canvas,
      setup(appWindow) {
        const win = semanticWindowHandle(appWindow);
        if (!win) throw new Error("Wayland window has no native host peer");
        win.setClientDecorated(options.clientDecorated);
        mounted = { window: win, surface };
      },
    });
    const nativeWindow = semanticWindowHandle(mountedWindow);
    if (!nativeWindow) throw new Error("Wayland window has no native host peer");
    return mounted ?? { window: nativeWindow, surface };
  },
  maximize: (frame) => maximizeWindow(requireSemanticWindow(frame)),
  unmaximize: (frame) => unmaximizeWindow(requireSemanticWindow(frame)),
  minimize: (frame) => minimizeWindow(requireSemanticWindow(frame)),
  close: (frame) => closeWindow(requireSemanticWindow(frame)),
  setCloseAction: (frame, action) =>
    setWindowCloseAction(requireSemanticWindow(frame), action ? () => action() : null),
  setBodySize: setWaylandWindowBodySize,
  setTaskButtonHidden: (handle, hidden) => {
    windowSystem(requireSemanticWindow(handle)).applyFrameState({ taskButtonHidden: hidden });
  },
  frameState: (handle) => {
    const state = windowSystem(requireSemanticWindow(handle)).frameState();
    return { active: state.active, maximized: state.maximized };
  },
  isResizing: (handle) => {
    const resizing = getResizingWindow();
    return resizing !== null && resizing === semanticWindowForHandle(handle);
  },
  workingArea: () => {
    const area = workingArea();
    return { width: area.width, height: area.height };
  },
};
