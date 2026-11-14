// Test worker for native drawing buffers: raw GLES, no WebGL layer, so the
// surface/commit/sync/loss machinery is exercised on its own.
import { z } from "zod";
import { dlopen, ptr } from "bun:ffi";
import {
  openDrawingBuffer,
  type NativeDrawingBuffer,
} from "../../../sdk/platform/native/webgl/drawing-buffer.ts";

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

const surfaceSchema = z.looseObject({
  type: z.literal("native-webgl-surface"),
  library: z.string(),
  angleDirectory: z.string(),
  surface: z.number(),
  width: z.number(),
  height: z.number(),
});
const messageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("init"),
    surface: surfaceSchema,
    antialias: z.boolean().nullish(),
    preserve: z.boolean().nullish(),
  }),
  z.object({
    type: z.literal("clear"),
    r: z.number(),
    g: z.number(),
    b: z.number(),
    commit: z.boolean().optional(),
  }),
  z.object({ type: z.literal("read"), x: z.number(), y: z.number() }),
  z.object({ type: z.literal("resize"), width: z.number(), height: z.number() }),
  z.object({ type: z.literal("lose") }),
  z.object({ type: z.literal("restore") }),
  z.object({ type: z.literal("dispose") }),
  z.object({ type: z.literal("abandon") }),
]);
const knownMessages = new Set([
  "init",
  "clear",
  "read",
  "resize",
  "lose",
  "restore",
  "dispose",
  "abandon",
]);
function currentBuffer() {
  if (!buffer) throw new Error("Drawing buffer is not initialized");
  return buffer;
}
function currentGl() {
  if (!gl) throw new Error("GLES is not initialized");
  return gl;
}

self.onmessage = ({ data: input }: MessageEvent<unknown>) => {
  try {
    if (!knownMessages.has(z.object({ type: z.string() }).parse(input).type)) return;
    const data = messageSchema.parse(input);
    switch (data.type) {
      case "init": {
        const surface = data.surface;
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
        const g = currentGl().symbols;
        g.glBindFramebuffer(0x8d40, currentBuffer().defaultFramebuffer());
        g.glClearColor(data.r, data.g, data.b, 1);
        g.glClear(0x4000 | 0x100);
        const committed = data.commit === false ? true : currentBuffer().commit();
        postMessage({ type: "cleared", committed, error: g.glGetError() });
        break;
      }
      case "read": {
        const g = currentGl().symbols;
        const out = new Uint8Array(4);
        g.glBindFramebuffer(0x8d40, currentBuffer().defaultFramebuffer());
        currentBuffer().readBegin();
        try {
          g.glReadPixels(data.x, data.y, 1, 1, 0x1908, 0x1401, ptr(out));
        } finally {
          currentBuffer().readEnd();
        }
        postMessage({ type: "pixel", pixel: [...out], error: g.glGetError() });
        break;
      }
      case "resize":
        currentBuffer().resize(data.width, data.height);
        postMessage({ type: "resized" });
        break;
      case "lose":
        currentBuffer().lose();
        postMessage({ type: "lost", lost: currentBuffer().isLost() });
        break;
      case "restore":
        currentBuffer().restore();
        postMessage({ type: "restored", lost: currentBuffer().isLost() });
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
