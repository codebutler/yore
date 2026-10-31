import { expect, test } from "bun:test";
import { captureBrowserPerformance } from "./browser-performance.ts";
import { skiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";

test("idle captures complete warmup without a step and restore state after errors", async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let callbacks = 0;
  const globals = {
    window: { setTimeout, clearTimeout },
    document: {
      visibilityState: "visible",
      hasFocus: () => true,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: () => [],
    },
    PerformanceObserver: class {
      static supportedEntryTypes: string[] = [];
    },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    requestAnimationFrame: (callback: (time: number) => void) =>
      setTimeout(() => {
        callbacks++;
        callback(performance.now());
      }, 1),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const enabled = skiaFrameProfiler.enabled;
  skiaFrameProfiler.enabled = false;
  try {
    const idle = await captureBrowserPerformance({ frames: 3, warmup: 2 });
    expect(callbacks).toBe(6); // two warmups, three samples, one trailing heartbeat
    expect(idle.timestamps).toHaveLength(4);
    expect(idle.updates).toHaveLength(3);
    expect(idle.cpuDraw).toBeNull();
    expect(skiaFrameProfiler.enabled).toBe(false);
    await expect(
      captureBrowserPerformance({
        frames: 3,
        step: () => {
          throw new Error("step failed");
        },
      }),
    ).rejects.toThrow("step failed");
    expect(skiaFrameProfiler.enabled).toBe(false);
    const steps: number[] = [];
    await captureBrowserPerformance({ frames: 3, warmup: 2, step: (frame) => steps.push(frame) });
    expect(steps).toEqual([0, 1, 2, 3, 4]);
  } finally {
    skiaFrameProfiler.enabled = enabled;
    skiaFrameProfiler.reset();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
