// The bitmap belongs to Greenfield's wl_buffer. It stays in this worker.
// The shell returns a window canvas once mounting completes.
import { workerFramePublisher } from "../../worker-frame-publisher.ts";
import {
  surfaceKey,
  type GreenfieldCommand,
  type WaylandSurfaceRef,
} from "./greenfield-protocol.ts";

type Binding = Extract<GreenfieldCommand, { type: "bind-canvas" }>;
type Rect = { x0: number; y0: number; x1: number; y1: number };
interface Frame {
  bitmap: ImageBitmap;
  retain?: () => () => void;
  commit: number;
  commitStarted?: number;
  damage?: readonly Rect[];
}
interface Target {
  binding: Binding;
  context: OffscreenCanvasRenderingContext2D;
  publish: (() => void) | null;
  waiting: boolean;
  submittedAt?: number;
  commit?: number;
}
export function surfaceFrames(
  drawn: (surface: WaylandSurfaceRef) => void,
  trace?: (text: string) => void,
) {
  const frames = new Map<string, { frame: Frame; release?: () => void }>();
  const targets = new Map<string, Target>();
  function paint(surface: WaylandSurfaceRef) {
    const key = surfaceKey(surface);
    const target = targets.get(key);
    const frame = frames.get(key)?.frame;
    if (!target || !frame || target.waiting || target.commit === frame.commit) return;
    const { bitmap } = frame;
    if (!bitmap.width || !bitmap.height) return;
    const { binding, context } = target;
    const { canvas, scale } = binding;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const resized = width !== canvas.width || height !== canvas.height;
    if (resized) {
      canvas.width = width;
      canvas.height = height;
    }
    // A resized or skipped frame needs the entire latest bitmap. Fractional
    // resampling also needs neighboring source pixels at the damage boundary.
    const partial =
      !resized && scale === 1 && target.commit === frame.commit - 1 && frame.damage?.length;
    let drawnBytes = 0;
    if (partial && frame.damage) {
      for (const rect of frame.damage) {
        const x = Math.max(0, rect.x0);
        const y = Math.max(0, rect.y0);
        const w = Math.min(width, rect.x1) - x;
        const h = Math.min(height, rect.y1) - y;
        if (w <= 0 || h <= 0) continue;
        context.clearRect(x, y, w, h);
        context.drawImage(bitmap, x, y, w, h, x, y, w, h);
        drawnBytes += w * h * 4;
      }
    } else {
      context.clearRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      drawnBytes = bitmap.width * bitmap.height * 4;
    }
    target.commit = frame.commit;
    if (trace)
      trace(
        JSON.stringify({
          surface: key,
          commit: frame.commit,
          width: bitmap.width,
          height: bitmap.height,
          drawnBytes,
          commitToDrawMs:
            frame.commitStarted === undefined ? undefined : performance.now() - frame.commitStarted,
        }),
      );
    if (binding.displayPaced) {
      target.waiting = true;
      target.submittedAt = frame.commitStarted;
      target.publish?.();
      drawn(surface);
    }
  }
  function forget(key: string) {
    frames.get(key)?.release?.();
    frames.delete(key);
    targets.delete(key);
  }
  return {
    update(surface: WaylandSurfaceRef, frame: Frame) {
      const key = surfaceKey(surface);
      const previous = frames.get(key);
      if (previous?.frame.bitmap === frame.bitmap) previous.frame = frame;
      else {
        // Hold the snapshot across an asynchronous mount or display callback,
        // even if the guest reattaches or destroys its wl_buffer first.
        const release = frame.retain?.();
        previous?.release?.();
        frames.set(key, { frame, release });
      }
      paint(surface);
    },
    bind(binding: Binding) {
      if (!frames.has(surfaceKey(binding.surface))) return;
      const context = binding.canvas.getContext("2d");
      if (!context) throw new Error("Wayland window canvas requires a 2D context");
      targets.set(surfaceKey(binding.surface), {
        binding,
        context,
        publish: workerFramePublisher(binding, "canvas", binding.canvas),
        waiting: false,
      });
      paint(binding.surface);
    },
    scale(surface: WaylandSurfaceRef, scale: number) {
      const target = targets.get(surfaceKey(surface));
      if (!target) return;
      target.binding = { ...target.binding, scale };
      target.commit = undefined;
      paint(surface);
    },
    due(surface: WaylandSurfaceRef) {
      const target = targets.get(surfaceKey(surface));
      if (target) {
        if (trace && target.waiting && target.submittedAt !== undefined) {
          trace(
            JSON.stringify({
              surface: surfaceKey(surface),
              commit: target.commit,
              commitToFrameCallbackMs: performance.now() - target.submittedAt,
            }),
          );
        }
        target.waiting = false;
      }
      paint(surface);
    },
    destroy(surface: WaylandSurfaceRef) {
      forget(surfaceKey(surface));
    },
    closeClient(client: string) {
      for (const key of frames.keys()) if (key.startsWith(client + ":")) forget(key);
    },
  };
}
