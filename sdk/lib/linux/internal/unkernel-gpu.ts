import {
  canvasWorkerBitmapSink,
  canvasWorkerPresented,
} from "../../../platform/canvas-worker-bridge.ts";
import { waylandWindowHost as host } from "./wayland-window-host.ts";
import type {
  WaylandMountedWindow,
  WaylandSurfaceView,
} from "../../../platform/vendors/wayland/contract.ts";

import type { GpuMessage } from "../../../platform/vendors/unkernel/gpu-bridge.ts";

export function attachGpuWindow(port: MessagePort) {
  let mounted: WaylandMountedWindow | undefined;
  let token: ReturnType<WaylandSurfaceView["transfer"]> | undefined;
  let present: ((bitmap: ImageBitmap) => void) | undefined;
  let cancel: (() => void) | undefined;
  let closed = false;
  let due = true;
  let width = 0;
  let height = 0;
  function stop() {
    closed = true;
    cancel?.();
    port.close();
    if (mounted) {
      host.setCloseAction(mounted.window, null);
      mounted.surface.dispose();
      host.close(mounted.window);
      mounted = undefined;
    }
  }
  function draw() {
    if (!mounted || !token || closed) return;
    if (
      (!token.displayPaced || due) &&
      (canvasWorkerPresented(token) ?? host.isPresented(mounted.window))
    )
      port.postMessage({ gpu: "draw" });
    else cancel = host.presentationFrame(draw);
  }
  port.onmessage = async ({ data }: MessageEvent<GpuMessage>) => {
    try {
      if (data.gpu === "frame") {
        if (present) {
          due = false;
          present(data.bitmap);
          mounted?.surface.committed();
        } else data.bitmap.close();
        return;
      }
      if (!mounted) {
        const item = await host.mountToplevel({
          app: "linux",
          instanceKey: "debian-gpu",
          title: "Linux GPU",
          clientDecorated: false,
          hideFromTaskbar: false,
        });
        if (closed) {
          item.surface.dispose();
          host.close(item.window);
          return;
        }
        mounted = item;
        host.setCloseAction(item.window, stop);
        token = item.surface.transfer(data.width, data.height, () => {
          due = true;
        });
        present = canvasWorkerBitmapSink(token);
      }
      if (width !== data.width || height !== data.height) {
        width = data.width;
        height = data.height;
        host.setBodySize(mounted.window, width, height);
      }
      cancel = host.presentationFrame(draw);
    } catch (error) {
      console.warn("[linux] Debian GPU presentation failed", error);
      stop();
    }
  };
  return stop;
}
