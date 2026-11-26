// Window operations and hit-testing on a native app window (metal.mm
// ys_window_*). Needs YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1.
import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type { NativeSkiaApp, NativeSkiaWindow } from "../../sdk/platform/native/skia/objects.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

/** Window operations are asynchronous on macOS: wait for `ready`. */
async function until(ready: () => boolean, what: string, ms = 3000) {
  const deadline = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

/** The kinds of every event the app has queued for `window`. */
function kindsFor(app: NativeSkiaApp, window: NativeSkiaWindow, seen: number[]) {
  for (const event of app.events()) if (event.window === window) seen.push(event.values[0]);
  return seen;
}

gpuTest("a borderless window answers hit tests and window operations", async () => {
  const owner = createNativeSkia(required(library, "window-ops-gpu: library"));
  try {
    const app = owner.createApp(5);
    try {
      const window = app.createWindow({ width: 300, height: 200, borderless: true });
      const hooks = required(window.testHooks, "stage-5 app windows have test hooks");

      // Hit regions: first match wins, the rest is normal.
      expect(hooks.hitTest(150, 10)).toBe("normal");
      window.setHitRegions([
        { x: 280, y: 0, width: 20, height: 20, kind: "normal" },
        { x: 0, y: 0, width: 300, height: 20, kind: "drag" },
        { x: 290, y: 190, width: 10, height: 10, kind: "bottom-right" },
        { x: 0, y: 30, width: 4, height: 160, kind: "left" },
      ]);
      expect(hooks.hitTest(150, 10)).toBe("drag");
      expect(hooks.hitTest(285, 10)).toBe("normal"); // a caption button over the band
      expect(hooks.hitTest(295, 195)).toBe("bottom-right");
      expect(hooks.hitTest(2, 100)).toBe("left");
      expect(hooks.hitTest(150, 100)).toBe("normal");
      expect(() => {
        window.setHitRegions([{ x: 0, y: 0, width: -1, height: 5, kind: "drag" }]);
      }).toThrow();
      window.setHitRegions([]);
      expect(hooks.hitTest(150, 10)).toBe("normal");

      // The title is the OS window's.
      window.setTitle("Probe");
      expect(window.windowInfo().title).toBe("Probe");

      // Geometry, in screen points.
      const display = window.displayBounds();
      expect(display.scale).toBeGreaterThan(0);
      expect(display.usable.width).toBeGreaterThan(0);
      expect(display.usable.width).toBeLessThanOrEqual(display.bounds.width);
      const target = {
        x: display.usable.x + 40,
        y: display.usable.y + 60,
        width: 320,
        height: 220,
      };
      window.setRect(target);
      await until(() => {
        const rect = window.screenRect();
        return (
          rect.x === target.x &&
          rect.y === target.y &&
          rect.width === target.width &&
          rect.height === target.height
        );
      }, "setRect");
      expect(window.screenRect()).toEqual(target);

      // Minimize hides it (status and an event); restore brings it back.
      const kinds: number[] = [];
      kindsFor(app, window, kinds);
      window.minimize();
      await until(() => window.poll().hidden, "minimize");
      await until(() => kindsFor(app, window, kinds).includes(29), "minimized event");
      window.restore();
      await until(() => !window.poll().hidden, "restore");
      await until(() => kindsFor(app, window, kinds).includes(31), "restored event");

      // Hide and show.
      window.hide();
      await until(() => window.poll().hidden, "hide");
      window.show();
      await until(() => !window.poll().hidden, "show");
      window.raise();
      window.focus();

      // A child window stays with its parent; modal needs a parent.
      const child = app.createWindow({ width: 120, height: 80, borderless: true });
      child.setParent(window, true);
      child.setParent(null, false);
      expect(() => {
        child.setParent(null, true);
      }).toThrow();
      child.dispose();
      window.dispose();
    } finally {
      app.dispose();
    }
  } finally {
    owner.dispose();
  }
});
