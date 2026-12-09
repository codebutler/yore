import {
  canvasWorkerBitmapSink,
  canvasWorkerPresented,
} from "../../../platform/canvas-worker-bridge.ts";
import { waylandWindowHost } from "./wayland-window-host.ts";
import type {
  WaylandMountedWindow,
  WaylandSurfaceView,
} from "../../../platform/vendors/wayland/contract.ts";

import type { GpuMessage } from "../../../platform/vendors/unkernel/gpu-bridge.ts";

export function attachGpuWindow(port: MessagePort, host = waylandWindowHost) {
  let mounted: WaylandMountedWindow | undefined;
  let token: ReturnType<WaylandSurfaceView["transfer"]> | undefined;
  let sink: ReturnType<typeof canvasWorkerBitmapSink> | undefined;
  let cancel: (() => void) | undefined;
  let closed = false;
  const isClosed = () => closed;
  let due = true;
  let width = 0;
  let height = 0;
  function hide() {
    if (cancel) {
      cancel();
      cancel = undefined;
      // Release the worker's outstanding dirty notice without drawing the hidden view.
      if (!closed) port.postMessage({ gpu: "skip" });
    }
    sink?.stop();
    sink = undefined;
    token = undefined;
    due = true;
    width = 0;
    height = 0;
    if (mounted) {
      host.setCloseAction(mounted.window, null);
      mounted.surface.dispose();
      host.close(mounted.window);
      mounted = undefined;
    }
  }
  function stop() {
    closed = true;
    hide();
    port.close();
  }
  function resize(w: number, h: number) {
    if (mounted && (width !== w || height !== h)) {
      width = w;
      height = h;
      mounted.surface.setBacking(w, h);
      host.setBodySize(mounted.window, w, h);
    }
  }
  function draw() {
    cancel = undefined;
    if (!mounted || !token || closed) return;
    if (
      (!token.displayPaced || due) &&
      (canvasWorkerPresented(token) ?? host.isPresented(mounted.window))
    ) {
      if (token.displayPaced) due = false;
      port.postMessage({ gpu: "draw" });
    } else cancel ??= host.presentationFrame(draw);
  }
  port.onmessageerror = () => {
    console.warn("[linux] Debian GPU page port messageerror");
    stop();
  };
  port.onmessage = async ({ data }: MessageEvent<GpuMessage>) => {
    try {
      if (data.gpu === "frame") {
        if (sink) {
          sink.present(data.bitmap);
          resize(data.width, data.height);
          mounted?.surface.committed();
        } else data.bitmap.close();
        return;
      }
      if (closed) return;
      if (!mounted) {
        const item = await host.mountToplevel({
          app: "linux",
          instanceKey: "debian-gpu",
          title: "Linux GPU",
          clientDecorated: false,
          hideFromTaskbar: false,
        });
        if (isClosed()) {
          item.surface.dispose();
          host.close(item.window);
          return;
        }
        mounted = item;
        host.setCloseAction(item.window, hide);
        token = item.surface.transfer(data.width, data.height, () => {
          due = true;
        });
        sink = canvasWorkerBitmapSink(token);
      }
      resize(data.width, data.height);
      cancel ??= host.presentationFrame(draw);
    } catch (error) {
      console.warn("[linux] Debian GPU presentation failed", error);
      stop();
    }
  };
  return stop;
}
