import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { openPlatformWorkerWebGL } from "./webgl-worker.ts";

test("browser worker WebGL owns its context, loss listeners and disposal", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  const listeners = new Map<string, (event: Event) => void>();
  const gl = { isContextLost: () => false } as WebGLRenderingContext;
  class FakeCanvas {
    width = 2;
    height = 3;
    getContext(kind: string) {
      return kind === "webgl" ? gl : null;
    }
    addEventListener(name: string, listener: (event: Event) => void) {
      listeners.set(name, listener);
    }
    removeEventListener(name: string) {
      listeners.delete(name);
    }
  }
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: FakeCanvas });
  try {
    const canvas = new FakeCanvas();
    const webgl = await openPlatformWorkerWebGL(canvas as OffscreenCanvas, {});
    expect(webgl).not.toBeNull();
    expect(requireFixture(webgl, "webgl-worker.test.ts:26: expected webgl").width).toBe(2);
    expect(requireFixture(webgl, "webgl-worker.test.ts:27: expected webgl").height).toBe(3);
    expect(requireFixture(webgl, "webgl-worker.test.ts:28: expected webgl").commit()).toBe(true);
    let lost = 0;
    requireFixture(webgl, "webgl-worker.test.ts:30: expected webgl").onContextLost(() => lost++);
    let prevented = false;
    requireFixture(
      listeners.get("webglcontextlost"),
      'webgl-worker.test.ts:33: expected listeners.get("webglcontextlost")',
    )({ preventDefault: () => (prevented = true) } as Event);
    expect(prevented).toBe(true);
    expect(lost).toBe(1);
    requireFixture(webgl, "webgl-worker.test.ts:35: expected webgl").resize(4, 5);
    expect([canvas.width, canvas.height]).toEqual([4, 5]);
    requireFixture(webgl, "webgl-worker.test.ts:37: expected webgl").dispose();
    expect(listeners.size).toBe(0);
  } finally {
    if (previous) Object.defineProperty(globalThis, "OffscreenCanvas", previous);
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  }
});
