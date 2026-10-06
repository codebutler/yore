import { expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";

const library = process.env.YORE_ANGLE_SKIA_LIBRARY;
const angle = process.env.YORE_ANGLE_DIRECTORY;
const gpuTest = library && angle && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpuTest(
  "ANGLE worker textures preserve Teapot pixels, resize, retirement and exact cleanup",
  async () => {
    const bridge = dlopen(library!, {
      yw_create: { args: ["cstring"], returns: "u32" },
      yw_error: { args: [], returns: "cstring" },
      yw_drop: { args: ["u32"], returns: "i32" },
      yw_live: { args: [], returns: "u32" },
    });
    expect(bridge.symbols.yw_create(new TextEncoder().encode(angle! + "\0"))).toBe(0);
    expect(String(bridge.symbols.yw_error())).toContain("worker");
    const worker = new Worker(new URL("./teapot-prototype-worker.ts", import.meta.url).href);
    const closed = new Promise<void>((resolve) =>
      worker.addEventListener("close", () => resolve()),
    );
    function request(message: object) {
      return new Promise<{ type: string; token: number }>((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          if (data.type === "error") reject(new Error(data.message));
          else resolve(data);
        };
        worker.onerror = (error) => reject(new Error(error.message));
        worker.postMessage(message);
      });
    }
    const owner = createNativeSkia(library!);
    const window = owner.createWindow(320, 240);
    let retired = false;
    try {
      await request({ type: "init", library, angle });
      let invalid: unknown;
      try {
        await request({ type: "draw", width: 0, height: 100, spin: 0, yaw: 0, pitch: 0.35 });
      } catch (error) {
        invalid = error;
      }
      expect(String(invalid)).toContain("dimensions");
      const held: number[] = [];
      try {
        for (let i = 0; i < 3; i++)
          held.push(
            (await request({ type: "draw", width: 32, height: 32, spin: 0, yaw: 0, pitch: 0.35 }))
              .token,
          );
        let budgetError: unknown;
        try {
          await request({ type: "draw", width: 32, height: 32, spin: 0, yaw: 0, pitch: 0.35 });
        } catch (error) {
          budgetError = error;
        }
        expect(String(budgetError)).toContain("budget exceeded");
      } finally {
        for (const token of held) expect(bridge.symbols.yw_drop(token)).toBe(1);
      }
      expect(bridge.symbols.yw_drop(held[0])).toBe(0);
      expect(String(bridge.symbols.yw_error())).toContain("Stale");
      const samples: Uint8Array[] = [];
      for (const [width, height, yaw] of [
        [640, 480, 0],
        [320, 240, 1],
        [640, 480, 0],
      ]) {
        const result = await request({ type: "draw", width, height, spin: 0, yaw, pitch: 0.35 });
        if (samples.length === 2) {
          await request({ type: "dispose" });
          await closed;
          retired = true;
        }
        const image = window.importWorkerFrame(result.token);
        expect(image.width()).toBe(width);
        expect(image.height()).toBe(height);
        expect(() => window.importWorkerFrame(result.token)).toThrow("Stale");
        const frame = window.acquireFrame(window.poll().geometry);
        try {
          const canvas = frame.surface.getCanvas();
          canvas.clear(owner.kit.BLACK);
          canvas.drawImage(image, 0, 0);
          image.delete();
          // Diagnostic readback is confined to this test, never frame transport.
          const bytes = canvas.readPixels(0, 0, {
            width: 640,
            height: 480,
            alphaType: owner.kit.AlphaType.Unpremul,
            colorType: owner.kit.ColorType.RGBA_8888,
            colorSpace: owner.kit.ColorSpace.SRGB,
          })!;
          samples.push(new Uint8Array(bytes));
          const center = (240 * 640 + 320) * 4;
          if (width === 640) {
            expect(bytes[center]).toBeGreaterThan(80);
            expect(bytes[center]).toBeGreaterThan(bytes[center + 1]);
          }
          frame.present();
        } finally {
          frame.release();
        }
      }
      expect(samples[0]).toEqual(samples[2]);
      expect(samples[0]).not.toEqual(samples[1]);
    } finally {
      if (!retired) {
        await request({ type: "dispose" });
        await closed;
      }
      window.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
      expect(bridge.symbols.yw_live()).toBe(0);
      bridge.close();
    }
  },
);
