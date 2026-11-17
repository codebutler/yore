// Native implementation of sdk/lib/webgl.ts: a WebGL 1 context over
// ANGLE/Metal bound to a desktop-opened surface. Loaded only in a worker on
// the native desktop (dynamic import), never in a browser.
import type { NativeWorkerWebGLModule } from "../../webgl-worker.ts";
import type {
  NativeWebGLWorkerSurface,
  WorkerWebGL,
  WorkerWebGLOptions,
} from "../../renderer/worker-surface-contract.ts";
import { openDrawingBuffer, type NativeDrawingBuffer } from "./drawing-buffer.ts";
import { createNativeWebGL, restoreNativeWebGL, setNativeWebGLRestoreHandler } from "./webgl1.ts";

export const openNativeWorkerWebGL: NativeWorkerWebGLModule["openNativeWorkerWebGL"] = function (
  surface: NativeWebGLWorkerSurface,
  attributes: WebGLContextAttributes,
  options: WorkerWebGLOptions = {},
): WorkerWebGL | null {
  // The surface was opened for one version; it cannot be upgraded here. Check
  // before any FFI is touched.
  if (options.version === 2 && surface.version !== 2) return null;
  const lost = new Set<() => void>();
  const restored = new Set<() => void>();
  // WebGL's lost → restored state machine, as a browser drives it:
  // "lost" is reported once, after the task that lost the context; a real
  // GPU reset is restored automatically afterwards, a simulated loss
  // (WEBGL_lose_context.loseContext) only when restoreContext() asks.
  let state: "live" | "lost" | "restoring" = "live";
  let disposed = false;
  const announceLoss = (automatic: boolean) => {
    if (state !== "live") return;
    state = "lost";
    queueMicrotask(() => {
      if (disposed) return;
      for (const handler of lost) handler();
      if (automatic) setTimeout(restore, 0);
    });
  };
  const restore = () => {
    if (disposed || state !== "lost") return;
    state = "restoring";
    try {
      restoreNativeWebGL(gl);
    } catch (error) {
      state = "lost";
      throw error;
    }
    state = "live";
    for (const handler of restored) handler();
  };
  let drawing: NativeDrawingBuffer;
  try {
    drawing = openDrawingBuffer({
      library: surface.library,
      angleDirectory: surface.angleDirectory,
      surface: surface.surface,
      width: surface.width,
      height: surface.height,
      attributes: {
        alpha: attributes.alpha ?? true,
        depth: attributes.depth ?? true,
        stencil: attributes.stencil ?? false,
        antialias: attributes.antialias ?? true,
        premultipliedAlpha: attributes.premultipliedAlpha ?? true,
        preserveDrawingBuffer: attributes.preserveDrawingBuffer ?? false,
      },
      es3: surface.version === 2,
    });
  } catch (error) {
    if (attributes.failIfMajorPerformanceCaveat) return null;
    throw error;
  }
  // A simulated loss is reported like a real one, but waits for restoreContext().
  const buffer = Object.create(drawing, {
    lose: {
      value() {
        drawing.lose();
        announceLoss(false);
      },
    },
  }) as NativeDrawingBuffer; // Same drawing-buffer prototype; only loss notification is wrapped.
  const version = surface.version ?? 1;
  const gl = createNativeWebGL(buffer, undefined, version);
  setNativeWebGLRestoreHandler(gl, () => setTimeout(restore, 0));
  return {
    gl,
    version,
    get width() {
      return drawing.width;
    },
    get height() {
      return drawing.height;
    },
    resize(width, height) {
      if (disposed) throw new Error("WebGL context is disposed");
      if (width === drawing.width && height === drawing.height) return;
      if (state === "live" && drawing.isLost()) announceLoss(true);
      if (state !== "live") return;
      drawing.resize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
    },
    commit() {
      if (disposed || state !== "live") return false;
      if (drawing.commit()) return true;
      announceLoss(true);
      return false;
    },
    isContextLost: () => state !== "live" || (!disposed && drawing.isLost()),
    onContextLost: (handler) => void lost.add(handler),
    onContextRestored: (handler) => void restored.add(handler),
    dispose() {
      if (disposed) return;
      disposed = true;
      lost.clear();
      restored.clear();
      drawing.dispose();
    },
  };
};
