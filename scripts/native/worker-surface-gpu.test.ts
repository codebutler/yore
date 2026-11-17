import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import { verifyAngleArtifacts } from "../../sdk/platform/native/webgl/artifacts.ts";
import { createNativeWorkerSurfaces } from "../../sdk/platform/native/webgl/worker-surfaces.ts";
import { postCanvasBindingsToWorker } from "../../sdk/platform/canvas-worker-bridge.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const angleCache = process.env.YORE_ANGLE_CACHE;
const gpuTest = library && angleCache && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

type Reply = { type: string; [key: string]: unknown };

function isReply(value: unknown): value is Reply {
  return (
    value !== null && typeof value === "object" && "type" in value && typeof value.type === "string"
  );
}
function spawn() {
  const worker = new Worker(new URL("./fixtures/drawing-buffer-worker.ts", import.meta.url).href);
  const exited = new Promise<void>((resolve) => {
    worker.addEventListener("close", () => {
      resolve();
    });
  });
  const request = (message: object, transfer?: () => void) =>
    new Promise<Reply>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!isReply(data)) {
          reject(new TypeError("Drawing worker reply has no message type"));
          return;
        }
        if (data.type === "error") {
          if (typeof data.message !== "string")
            reject(new TypeError("Drawing worker error has no message"));
          else reject(new Error(data.message));
        } else resolve(data);
      };
      worker.onerror = (event) => {
        reject(new Error(event.message));
      };
      if (transfer) transfer();
      else worker.postMessage(message);
    });
  return { worker, exited, request };
}

gpuTest(
  "worker drawing buffers publish GPU-synchronised frames, survive loss and clean up on exit",
  async () => {
    const angleDirectory = await verifyAngleArtifacts(
      required(angleCache, "scripts/native/worker-surface-gpu.test.ts:30"),
    );
    const owner = createNativeSkia(
      required(library, "scripts/native/worker-surface-gpu.test.ts:31"),
    );
    const window = owner.createWindow(320, 240);
    const surfaces = createNativeWorkerSurfaces({
      library: required(library, "scripts/native/worker-surface-gpu.test.ts:33"),
      angleDirectory,
      window,
    });
    const sample = (image: ReturnType<typeof window.importWorkerSurface>) => {
      const frame = window.acquireFrame(window.poll().geometry);
      try {
        const canvas = frame.surface.getCanvas();
        canvas.clear(owner.kit.WHITE);
        canvas.drawImage(required(image, "scripts/native/worker-surface-gpu.test.ts:39"), 0, 0);
        // Diagnostic readback confined to the test, never frame transport.
        const bytes = required(
          canvas.readPixels(4, 4, {
            width: 1,
            height: 1,
            alphaType: owner.kit.AlphaType.Unpremul,
            colorType: owner.kit.ColorType.RGBA_8888,
            colorSpace: owner.kit.ColorSpace.SRGB,
          }),
          "scripts/native/worker-surface-gpu.test.ts:41",
        );
        frame.present();
        return [...bytes].slice(0, 3);
      } finally {
        frame.release();
      }
    };
    try {
      const lease = surfaces.open(64, 48, "webgl", () => {});
      expect(lease.transfer.displayPaced).toBe(true);
      expect(lease.take()).toBeNull();
      const a = spawn();
      expect(
        await a.request({}, () => {
          postCanvasBindingsToWorker(a.worker, { type: "init" }, { surface: lease.transfer });
        }),
      ).toMatchObject({ type: "ready", width: 64, height: 48 });

      // 60 frames without the CPU waiting: every imported frame shows its own
      // colour, so the GPU wait orders ANGLE's writes before Skia's reads.
      for (let i = 0; i < 60; i++) {
        const red = (i % 2) * 1;
        expect(await a.request({ type: "clear", r: red, g: 0, b: 1 - red })).toMatchObject({
          committed: true,
          error: 0,
        });
        const image = lease.take();
        expect(image).not.toBeNull();
        expect(required(image, "scripts/native/worker-surface-gpu.test.ts:75").width()).toBe(64);
        const [r, , b] = sample(image);
        required(image, "scripts/native/worker-surface-gpu.test.ts:77").delete();
        expect(r).toBe(red ? 255 : 0);
        expect(b).toBe(red ? 0 : 255);
      }
      // Unconsumed frames are replaced, never queued.
      for (const g of [0, 1]) await a.request({ type: "clear", r: 0, g, b: 0 });
      const newest = lease.take();
      expect(sample(newest)).toEqual([0, 255, 0]);
      required(newest, "scripts/native/worker-surface-gpu.test.ts:85").delete();
      expect(lease.take()).toBeNull();

      // Reads from the antialiased default framebuffer resolve first.
      await a.request({ type: "clear", r: 1, g: 1, b: 0, commit: false });
      expect(await a.request({ type: "read", x: 2, y: 2 })).toMatchObject({
        pixel: [255, 255, 0, 255],
        error: 0,
      });
      // preserveDrawingBuffer: false clears after each commit.
      await a.request({ type: "clear", r: 1, g: 1, b: 0 });
      expect(await a.request({ type: "read", x: 2, y: 2 })).toMatchObject({ pixel: [0, 0, 0, 0] });
      lease.take()?.delete();

      // Resize keeps the default framebuffer working at the new size.
      await a.request({ type: "resize", width: 32, height: 16 });
      await a.request({ type: "clear", r: 0, g: 0, b: 1 });
      const resized = lease.take();
      expect([
        required(resized, "scripts/native/worker-surface-gpu.test.ts:103").width(),
        required(resized, "scripts/native/worker-surface-gpu.test.ts:103").height(),
      ]).toEqual([32, 16]);
      required(resized, "scripts/native/worker-surface-gpu.test.ts:104").delete();

      // Simulated loss: nothing publishes until restored, then drawing resumes.
      expect(await a.request({ type: "lose" })).toMatchObject({ lost: true });
      expect(await a.request({ type: "clear", r: 1, g: 0, b: 0 })).toMatchObject({
        committed: false,
      });
      expect(lease.take()).toBeNull();
      expect(await a.request({ type: "restore" })).toMatchObject({ lost: false });
      await a.request({ type: "clear", r: 1, g: 0, b: 0 });
      const after = lease.take();
      expect(sample(after)).toEqual([255, 0, 0]);
      required(after, "scripts/native/worker-surface-gpu.test.ts:116").delete();

      // A surface accepts one context at a time.
      const b = spawn();
      let second: unknown;
      try {
        await b.request({}, () => {
          postCanvasBindingsToWorker(b.worker, { type: "init" }, { surface: lease.transfer });
        });
      } catch (error) {
        second = error;
      }
      expect(String(second)).toContain("already has a context");
      b.worker.terminate();
      await b.exited;

      // A worker that exits without disposing still releases its context,
      // on its own thread; closing the lease then frees the surface.
      await a.request({ type: "abandon" });
      a.worker.terminate();
      await a.exited;
      for (let i = 0; i < 50 && surfaces.live() !== 1; i++) await Bun.sleep(20);
      expect(surfaces.live()).toBe(1); // only the still-open surface
      lease.close();
      expect(surfaces.live()).toBe(0);

      // Closing a surface under a live context fails the context's next
      // commit; the worker's dispose then releases both.
      const lease2 = surfaces.open(16, 16, "webgl", () => {});
      const c = spawn();
      await c.request({}, () => {
        postCanvasBindingsToWorker(c.worker, { type: "init" }, { surface: lease2.transfer });
      });
      lease2.close();
      let closedError: unknown;
      try {
        await c.request({ type: "clear", r: 0, g: 0, b: 0 });
      } catch (error) {
        closedError = error;
      }
      expect(String(closedError)).toContain("closed");
      await c.request({ type: "dispose" });
      c.worker.terminate();
      await c.exited;
      expect(surfaces.live()).toBe(0);
    } finally {
      surfaces.dispose();
      window.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
  60_000,
);
