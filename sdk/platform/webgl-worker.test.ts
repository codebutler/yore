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
    expect(webgl!.width).toBe(2);
    expect(webgl!.height).toBe(3);
    expect(webgl!.commit()).toBe(true);
    let lost = 0;
    webgl!.onContextLost(() => lost++);
    let prevented = false;
    listeners.get("webglcontextlost")!({ preventDefault: () => (prevented = true) } as Event);
    expect(prevented).toBe(true);
    expect(lost).toBe(1);
    webgl!.resize(4, 5);
    expect([canvas.width, canvas.height]).toEqual([4, 5]);
    webgl!.dispose();
    expect(listeners.size).toBe(0);
  } finally {
    if (previous) Object.defineProperty(globalThis, "OffscreenCanvas", previous);
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  }
});
