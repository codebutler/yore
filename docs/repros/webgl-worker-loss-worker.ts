// Repro worker for sdk/lib/webgl.ts context loss. Post it
// `{ canvas }` (an OffscreenCanvas, or a native surface descriptor); it draws
// a red frame, loses the context with WEBGL_lose_context, restores it, draws
// green, and reports each step. Used by the browser check in docs/native-webgl.md.
import { openWorkerWebGL, type WorkerSurface } from "../../sdk/lib/webgl.ts";

const report = (step: string, extra: object = {}) => postMessage({ step, ...extra });

self.onmessage = async ({ data }: MessageEvent<{ canvas: WorkerSurface }>) => {
  try {
    const view = await openWorkerWebGL(data.canvas, { alpha: false, antialias: false });
    if (!view) return report("no-webgl");
    const { gl } = view;
    const fill = (r: number, g: number, b: number) => {
      gl.clearColor(r, g, b, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pixel = new Uint8Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      view.commit();
      return [...pixel];
    };
    report("red", { pixel: fill(1, 0, 0) });
    const lose = gl.getExtension("WEBGL_lose_context");
    if (!lose) return report("no-lose-context");
    view.onContextLost(() => {
      report("lost", { lost: gl.isContextLost(), error: gl.getError() });
      setTimeout(() => lose.restoreContext(), 0);
    });
    view.onContextRestored(() => {
      report("restored", { lost: gl.isContextLost(), pixel: fill(0, 1, 0) });
    });
    lose.loseContext();
  } catch (error) {
    report("error", { message: String(error) });
  }
};
