// A window's children (popup menus, tooltips, parented utility windows) die
// with it: SDL3 destroys them with their parent, so the host closes their
// handles first and nothing can reach a freed SDL window through them.
// Needs YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1.
import { expect, test } from "bun:test";
import { dlopen, FFIType } from "bun:ffi";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type { NativeSkiaWindow } from "../../sdk/platform/native/skia/objects.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

type Owner = ReturnType<typeof createNativeSkia>;

async function presentColor(owner: Owner, window: NativeSkiaWindow, color: number[]) {
  const frame = window.acquireFrame(window.poll().geometry);
  frame.surface.getCanvas().clear(owner.kit.Color(color[0], color[1], color[2]));
  expect(frame.present()).toBe(true);
  frame.release();
  const deadline = performance.now() + 3000;
  while (window.poll().inFlight > 0 && performance.now() < deadline) await Bun.sleep(2);
}

gpuTest("closing a parent closes its popup and utility children first", async () => {
  const owner = createNativeSkia(required(library, "window-children-gpu: library"));
  try {
    const app = owner.createApp(5);
    try {
      const parent = app.createWindow({ width: 240, height: 180 });
      const menu = app.createWindow({
        width: 80,
        height: 60,
        kind: "menu",
        parent,
        offset: { x: 10, y: 10 },
      });
      const utility = app.createWindow({ width: 90, height: 70, kind: "utility", parent });
      // A grandchild, and a window parented later.
      const tooltip = app.createWindow({
        width: 40,
        height: 20,
        kind: "tooltip",
        parent: menu,
        offset: { x: 4, y: 4 },
      });
      const adopted = app.createWindow({ width: 60, height: 50 });
      adopted.setParent(parent, false);
      for (const window of [parent, menu, utility, tooltip, adopted]) {
        await presentColor(owner, window, [10, 20, 30]);
        window.resize(window.poll().geometry.geometry.width + 2, 50);
        window.poll(); // their events into the app's queue
      }
      parent.dispose();
      for (const child of [menu, utility, tooltip, adopted]) {
        expect(() => child.poll()).toThrow("disposed");
        expect(() => {
          child.minimize();
        }).toThrow("disposed");
        child.dispose(); // already closed: nothing to do
      }
      const dead = new Set([menu, utility, tooltip, adopted, parent]);
      expect(app.events().every((event) => event.window === null || !dead.has(event.window))).toBe(
        true,
      );

      // A window made afterwards is its own, whatever memory it reuses.
      const fresh = app.createWindow({ width: 120, height: 90 });
      await presentColor(owner, fresh, [0, 0, 200]);
      expect(required(fresh.testHooks, "hooks").drawablePixel(5, 5)).toEqual([0, 0, 200, 255]);
      fresh.dispose();

      // A child that cannot close itself (a frame out) closes with its
      // parent all the same; its frame then finds the window closed.
      const host = app.createWindow({ width: 100, height: 80 });
      const busy = app.createWindow({ width: 50, height: 40, kind: "menu", parent: host });
      const frame = busy.acquireFrame(busy.poll().geometry);
      expect(() => {
        host.dispose();
      }).toThrow("Native child window cleanup failed");
      expect(() => busy.poll()).toThrow("disposed");
      expect(() => frame.present()).toThrow("window closed");
      frame.release();

      // app.dispose() with a child still open.
      const second = app.createWindow({ width: 100, height: 80 });
      app.createWindow({ width: 50, height: 40, kind: "menu", parent: second });
      app.createWindow({ width: 50, height: 40, kind: "utility", parent: second });
    } finally {
      app.dispose();
    }
    owner.createApp().dispose(); // every window and the app are gone
  } finally {
    owner.dispose();
  }
});

gpuTest("the native host closes a parent's children itself", () => {
  const lib = dlopen(required(library, "window-children-gpu: library"), {
    ys_app_create: { args: [FFIType.i32, FFIType.i32], returns: FFIType.u32 },
    ys_app_close: { args: [FFIType.u32], returns: FFIType.i32 },
    ys_window_create: {
      args: [
        FFIType.u32,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.u32,
        FFIType.i32,
        FFIType.i32,
      ],
      returns: FFIType.u32,
    },
    ys_window_destroy: { args: [FFIType.u32], returns: FFIType.i32 },
    ys_window_op: { args: [FFIType.u32, FFIType.i32], returns: FFIType.i32 },
    ys_error: { args: [], returns: FFIType.cstring },
  });
  const s = lib.symbols;
  try {
    const app = s.ys_app_create(0, 0);
    expect(app).not.toBe(0);
    const parent = s.ys_window_create(app, 200, 150, 0, 0, 0, 0);
    const menu = s.ys_window_create(app, 60, 40, 8, parent, 5, 5); // popup menu
    const utility = s.ys_window_create(app, 70, 50, 4, parent, 0, 0); // parented utility
    expect([parent, menu, utility].every((handle) => handle !== 0)).toBe(true);
    expect(s.ys_window_destroy(parent)).toBe(1);
    for (const child of [menu, utility]) {
      expect(s.ys_window_op(child, 3)).toBe(-1);
      expect(String(s.ys_error())).toContain("stale");
      expect(s.ys_window_destroy(child)).toBe(-1);
    }
    const fresh = s.ys_window_create(app, 90, 70, 0, 0, 0, 0);
    expect(fresh).not.toBe(0);
    expect([parent, menu, utility]).not.toContain(fresh);
    expect(s.ys_window_op(fresh, 3)).toBe(1);
    expect(s.ys_window_destroy(fresh)).toBe(1);
    // Closing the app handle with a parent and child still open.
    const last = s.ys_window_create(app, 90, 70, 0, 0, 0, 0);
    s.ys_window_create(app, 30, 20, 8, last, 2, 2);
    expect(s.ys_window_destroy(last)).toBe(1);
    expect(s.ys_app_close(app)).toBe(1);
    const again = s.ys_app_create(0, 0);
    expect(again).not.toBe(0); // the app (and SDL) really ended
    expect(s.ys_app_close(again)).toBe(1);
  } finally {
    lib.close();
  }
});
