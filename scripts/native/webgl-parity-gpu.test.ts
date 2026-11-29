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

// Recorded from the same worker in Chromium (agent-browser, the browser's own
// WebGL on an OffscreenCanvas) — see docs/native-webgl.md. Every value is
// exact on a conformant implementation.
const BROWSER = {
  uniforms: [255, 255, 0, 255, 3, 1],
  texture: [255, 0, 0, 255, 128, 128, 128, 128, 0, 255, 0, 255, 0, 0, 255, 255],
  blend: [128, 255, 255, 191, 255, 255, 255, 255, 0, 0, 0, 8, 16],
  framebuffer: [36053, 255, 128, 0, 255, 1, 1, 255, 128, 0, 255],
  depth: [0, 255, 0, 255, 0],
  errors: [0, 1280, 1281, 1, 1282],
};

async function run(url: string, surfaces: ReturnType<typeof createNativeWorkerSurfaces>) {
  const lease = surfaces.open(16, 16, "webgl", () => {});
  const worker = new Worker(new URL(url, import.meta.url).href);
  const exited = new Promise<void>((resolve) => {
    worker.addEventListener("close", () => {
      resolve();
    });
  });
  const messages: Array<Record<string, unknown>> = [];
  try {
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!isReply(data)) {
          reject(new TypeError("Native GL worker reply is not a record"));
          return;
        }
        messages.push(data);
        const done = data.step
          ? data.step === "restored" || data.step === "error"
          : "results" in data || "error" in data;
        if (done) resolve();
      };
      worker.onerror = (event) => {
        reject(new Error(event.message));
      };
      postCanvasBindingsToWorker(worker, {}, { canvas: lease.transfer });
    });
    const frame = lease.take();
    frame?.delete();
    return { messages, presented: !!frame };
  } finally {
    worker.terminate();
    await exited;
    lease.close();
  }
}

gpuTest(
  "native WebGL 1 matches the browser on the parity scenes and survives context loss",
  async () => {
    const angleDirectory = await verifyAngleArtifacts(
      required(angleCache, "scripts/native/webgl-parity-gpu.test.ts:53"),
    );
    const owner = createNativeSkia(required(library, "scripts/native/webgl-parity-gpu.test.ts:54"));
    const window = owner.createWindow(64, 64);
    const surfaces = createNativeWorkerSurfaces({
      library: required(library, "scripts/native/webgl-parity-gpu.test.ts:56"),
      angleDirectory,
      window,
    });
    try {
      const parity = await run("../../docs/repros/webgl-parity-worker.ts", surfaces);
      expect(parity.messages.at(-1)).toEqual({ results: BROWSER });
      expect(parity.presented).toBe(true);

      const loss = await run("../../docs/repros/webgl-worker-loss-worker.ts", surfaces);
      expect(loss.messages).toEqual([
        { step: "red", pixel: [255, 0, 0, 255] },
        { step: "lost", lost: true, error: 37442 },
        { step: "restored", lost: false, pixel: [0, 255, 0, 255] },
      ]);
      expect(loss.presented).toBe(true);
      for (let i = 0; i < 100 && surfaces.live() !== 0; i++) await Bun.sleep(10);
      expect(surfaces.live()).toBe(0);
    } finally {
      surfaces.dispose();
      window.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
  30_000,
);
