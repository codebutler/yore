// Native Skia's worker-owned RGBA surfaces. The worker receives a cloneable
// descriptor and a private frame port; the desktop imports only the newest
// complete pixel frame when its compositor is ready to draw.
import { registerNativeWorkerSurface } from "../canvas-worker-transfer.ts";
import type { SkiaApi } from "../../renderer/skia-api.ts";
import type { SkiaWorkerSurfaces } from "../../renderer/skia-renderer.ts";

const MAX_PIXELS = 16_777_216;

/** A frame message that carries pixels (the worker's
 *  `WorkerPixelFrameMessage`), its fields not yet checked. */
interface PixelFrameCandidate {
  readonly type: "frame";
  readonly width?: unknown;
  readonly height?: unknown;
  readonly pixels: unknown;
}

function isPixelFrame(data: unknown): data is PixelFrameCandidate {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    data.type === "frame" &&
    "pixels" in data
  );
}

export interface NativePixelWorkerSurfaces extends SkiaWorkerSurfaces {
  dispose(): void;
}

export function createNativePixelWorkerSurfaces(kit: SkiaApi): NativePixelWorkerSurfaces {
  const leases = new Set<() => void>();
  let disposed = false;
  return {
    open(width, height, context, onFrame) {
      if (disposed) throw new Error("Native pixel worker surfaces are disposed");
      // A pixel surface is a software canvas: what an `offscreen` request
      // binds, and what a `webgl-or-software` request accepts in place of the
      // worker WebGL this host has none of. A plain WebGL request is refused.
      if (context !== "offscreen" && context !== "webgl-or-software")
        throw new Error(`This host has no worker WebGL: a ${context} canvas cannot be drawn here`);
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        width * height > MAX_PIXELS
      )
        throw new Error("Worker canvas dimensions exceed the native pixel budget");
      const channel = new MessageChannel();
      const transfer = {
        type: "canvas-worker-transfer" as const,
        width,
        height,
        displayPaced: true,
      };
      registerNativeWorkerSurface(
        transfer,
        { type: "native-pixel-surface", width, height },
        channel.port2,
      );
      let open = true;
      let pending: { width: number; height: number; pixels: Uint8ClampedArray } | null = null;
      channel.port1.onmessage = (event: MessageEvent<unknown>) => {
        const message = event.data;
        if (!isPixelFrame(message)) return;
        const { width: frameWidth, height: frameHeight, pixels } = message;
        if (
          open &&
          typeof frameWidth === "number" &&
          typeof frameHeight === "number" &&
          Number.isSafeInteger(frameWidth) &&
          typeof frameHeight === "number" &&
          Number.isSafeInteger(frameHeight) &&
          frameWidth > 0 &&
          frameHeight > 0 &&
          frameWidth * frameHeight <= MAX_PIXELS &&
          pixels instanceof Uint8ClampedArray &&
          pixels.byteLength === frameWidth * frameHeight * 4
        ) {
          pending = { width: frameWidth, height: frameHeight, pixels };
          try {
            onFrame();
          } catch (error) {
            console.error("[worker-frame] native pixel import failed", error);
          }
        }
        if (open) channel.port1.postMessage({ type: "ack" });
      };
      channel.port1.start();
      const close = () => {
        if (!open) return;
        open = false;
        leases.delete(close);
        pending = null;
        channel.port1.postMessage({ type: "stop" });
        channel.port1.close();
        channel.port2.close();
      };
      leases.add(close);
      return {
        transfer,
        take() {
          if (!open || !pending) return null;
          const frame = pending;
          pending = null;
          return kit.MakeImage(
            {
              width: frame.width,
              height: frame.height,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            },
            frame.pixels,
            frame.width * 4,
          );
        },
        close,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const close of leases) close();
    },
  };
}
