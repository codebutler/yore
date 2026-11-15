import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { captureBrowserPerformance } from "./browser-performance.ts";
import { skiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";
import {
  beginInteractionCapture,
  finishInteractionCapture,
  cancelInteractionCapture,
  markInteractionPhase,
} from "./browser-interaction.ts";

test("idle captures complete warmup without a step and restore state after errors", async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let callbacks = 0;
  const listeners = new Map<string, (event: Event) => void>();
  const globals = {
    window: { setTimeout, clearTimeout },
    document: {
      visibilityState: "visible",
      hasFocus: () => true,
      addEventListener(type: string, listener: (event: Event) => void) {
        listeners.set(type, listener);
      },
      removeEventListener(type: string) {
        listeners.delete(type);
      },
      querySelectorAll: () => [],
    },
    PerformanceObserver: Object.assign(
      function UnsupportedPerformanceObserver() {
        throw new Error("This fixture advertises no supported PerformanceObserver entry types");
      },
      { supportedEntryTypes: [] },
    ),
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    requestAnimationFrame: (callback: (time: number) => void) =>
      setTimeout(() => {
        callbacks++;
        callback(performance.now());
      }, 1),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => {
      clearTimeout(id);
    },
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
    const beforePassive = callbacks;
    beginInteractionCapture("idle");
    expect(captureBrowserPerformance({ frames: 2 })).rejects.toThrow("already active");
    await Promise.resolve();
    const passive = finishInteractionCapture();
    expect(callbacks).toBe(beforePassive);
    expect(passive.rendererFrames).toEqual([]);
    expect(passive.cpuDraw).toBeNull();
    expect(passive.ended).toBeGreaterThanOrEqual(passive.started);
    expect(skiaFrameProfiler.enabled).toBe(false);
    beginInteractionCapture("phases");
    markInteractionPhase("typing");
    requirePresent(
      listeners.get("keydown"),
      'listeners.get("keydown")',
    )(Object.assign(new Event("keydown"), { key: "a", code: "KeyA" }));
    skiaFrameProfiler.record({
      start: performance.now(),
      duration: 1,
      roots: 1,
      outcome: "presented",
      phases: {},
      pictures: {},
      pictureRoots: {},
    });
    markInteractionPhase("idle");
    const phases = finishInteractionCapture();
    const anyTimestamp: unknown = expect.any(Number);
    expect(phases.perPhase.find((p) => p.label === "typing")).toMatchObject({
      rendererFrames: 1,
      inputs: [{ type: "keydown", key: "a", code: "KeyA", at: anyTimestamp }],
    });
    expect(
      requirePresent(
        phases.perPhase.find((p) => p.label === "idle"),
        'phases.perPhase.find((p) => p.label === "idle")',
      ).cpuDraw,
    ).toBeNull();
    expect(listeners.size).toBe(0);
    const heartbeat = captureBrowserPerformance({ frames: 2 });
    expect(() => beginInteractionCapture()).toThrow("already active");
    await heartbeat;
    expect(() => beginInteractionCapture("bad", 0)).toThrow("capacity");
    beginInteractionCapture("cancel");
    cancelInteractionCapture();
    expect(skiaFrameProfiler.enabled).toBe(false);
    expect(
      captureBrowserPerformance({
        frames: 3,
        step: () => {
          throw new Error("step failed");
        },
      }),
    ).rejects.toThrow("step failed");
    await Promise.resolve();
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
