// Test worker for native drawing buffers: raw GLES, no WebGL layer, so the
// surface/commit/sync/loss machinery is exercised on its own.
import { dlopen, ptr } from "bun:ffi";
import {
  openDrawingBuffer,
  type NativeDrawingBuffer,
} from "../../../sdk/platform/native/webgl/drawing-buffer.ts";
import type { NativeWorkerSurface } from "../../../sdk/platform/renderer/worker-surface-contract.ts";

let buffer: NativeDrawingBuffer | null = null;
let gl: ReturnType<typeof openGles> | null = null;

function openGles(path: string) {
  return dlopen(path, {
    glClearColor: { args: ["f32", "f32", "f32", "f32"], returns: "void" },
    glClear: { args: ["u32"], returns: "void" },
    glBindFramebuffer: { args: ["u32", "u32"], returns: "void" },
    glReadPixels: { args: ["i32", "i32", "i32", "i32", "u32", "u32", "ptr"], returns: "void" },
    glGetError: { args: [], returns: "u32" },
  });
}

self.onmessage = ({ data }) => {
  try {
    switch (data.type) {
      case "init": {
        const surface = data.surface as NativeWorkerSurface;
        buffer = openDrawingBuffer({
          library: surface.library,
          angleDirectory: surface.angleDirectory,
          surface: surface.surface,
          width: surface.width,
          height: surface.height,
          attributes: {
            alpha: false,
            depth: true,
            stencil: false,
            antialias: data.antialias ?? true,
            premultipliedAlpha: true,
            preserveDrawingBuffer: data.preserve ?? false,
          },
        });
        gl = openGles(buffer.glesLibrary);
        postMessage({ type: "ready", width: buffer.width, height: buffer.height });
        break;
      }
      case "clear": {
        const g = gl!.symbols;
        g.glBindFramebuffer(0x8d40, buffer!.defaultFramebuffer());
        g.glClearColor(data.r, data.g, data.b, 1);
        g.glClear(0x4000 | 0x100);
        const committed = data.commit === false ? true : buffer!.commit();
        postMessage({ type: "cleared", committed, error: g.glGetError() });
        break;
      }
      case "read": {
        const g = gl!.symbols;
        const out = new Uint8Array(4);
        g.glBindFramebuffer(0x8d40, buffer!.defaultFramebuffer());
        buffer!.readBegin();
        try {
          g.glReadPixels(data.x, data.y, 1, 1, 0x1908, 0x1401, ptr(out));
        } finally {
          buffer!.readEnd();
        }
        postMessage({ type: "pixel", pixel: [...out], error: g.glGetError() });
        break;
      }
      case "resize":
        buffer!.resize(data.width, data.height);
        postMessage({ type: "resized" });
        break;
      case "lose":
        buffer!.lose();
        postMessage({ type: "lost", lost: buffer!.isLost() });
        break;
      case "restore":
        buffer!.restore();
        postMessage({ type: "restored", lost: buffer!.isLost() });
        break;
      case "dispose":
        if (process.env.YORE_FIXTURE_TRACE) console.error("closing gles");
        gl?.close();
        gl = null;
        if (process.env.YORE_FIXTURE_TRACE) console.error("disposing buffer");
        buffer?.dispose();
        if (process.env.YORE_FIXTURE_TRACE) console.error("disposed buffer");
        buffer = null;
        postMessage({ type: "disposed" });
        break;
      case "abandon":
        // Leave the context open; the test terminates this worker.
        postMessage({ type: "abandoned" });
        break;
    }
  } catch (error) {
    postMessage({ type: "error", message: String(error) });
  }
};
