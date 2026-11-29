function isReply(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import { verifyAngleArtifacts } from "../../sdk/platform/native/webgl/artifacts.ts";
import { createNativeWorkerSurfaces } from "../../sdk/platform/native/webgl/worker-surfaces.ts";
import { postCanvasBindingsToWorker } from "../../sdk/platform/canvas-worker-bridge.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const angleCache = process.env.YORE_ANGLE_CACHE;
const gpuTest = library && angleCache && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

// The one preset the test draws, by its folder and name in the vendored pack:
// bright from its first frames. (Geiss's Kaleidoscope 1 stays black on a lone
// sine for hundreds of frames, which proves nothing either way.)
// Its warp pass renders into an RG16F texture, so this also covers
// EXT_color_buffer_float: without it every frame is GL_INVALID_FRAMEBUFFER_OPERATION.
const PRESET = { folder: "Dancer/Blobby", preset: "shifter + Geiss - molten glass wrap" };
const SIZE = 64;
const FRAMES = 60;

gpuTest(
  "projectM draws a preset on a native WebGL2 surface without a GL error",
  async () => {
    const angleDirectory = await verifyAngleArtifacts(
      required(angleCache, "scripts/native/milkdrop-gpu.test.ts:23"),
    );
    const owner = createNativeSkia(required(library, "scripts/native/milkdrop-gpu.test.ts:24"));
    const window = owner.createWindow(SIZE, SIZE);
    const surfaces = createNativeWorkerSurfaces({
      library: required(library, "scripts/native/milkdrop-gpu.test.ts:26"),
      angleDirectory,
      window,
    });
    const lease = surfaces.open(SIZE, SIZE, "webgl2", () => {});
    const worker = new Worker(new URL("./fixtures/milkdrop-gpu-worker.ts", import.meta.url).href);
    const exited = new Promise<void>((resolve) => {
      worker.addEventListener("close", () => {
        resolve();
      });
    });
    try {
      const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (!isReply(data)) {
            reject(new TypeError("Native GL worker reply is not a record"));
            return;
          }
          resolve(data);
        };
        worker.onerror = (event) => {
          reject(new Error(event.message));
        };
        postCanvasBindingsToWorker(
          worker,
          { width: SIZE, height: SIZE, frames: FRAMES, ...PRESET },
          { canvas: lease.transfer },
        );
      });
      if (typeof result.error === "string") throw new Error(result.error);
      if (process.env.YORE_FIXTURE_TRACE) console.error(JSON.stringify(result));
      expect(result.events).toEqual([`loaded ${String(result.index)}`]);
      expect(result.committed).toBe(FRAMES);
      expect(result.pixels).toBe(SIZE * SIZE);
      expect(result.lit).toBeGreaterThan(0);
      expect(result.firstError).toBeNull();
      expect(result.glError).toBe(0);
      // More than one colour: the preset's own picture, not a flat clear.
      expect(result.colors).toBeGreaterThan(1);
      const frame = lease.take();
      expect(frame).not.toBeNull();
      frame?.delete();
    } finally {
      worker.terminate();
      await exited;
      lease.close();
      for (let i = 0; i < 100 && surfaces.live() !== 0; i++) await Bun.sleep(10);
      expect(surfaces.live()).toBe(0);
      surfaces.dispose();
      window.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
  60_000,
);
