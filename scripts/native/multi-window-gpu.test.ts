// One native app with several OS windows (metal.mm MetalApp): each window
// presents its own frames from the shared Skia context, and events name the
// window they belong to. Needs YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1.
import { expect, test } from "bun:test";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type { NativeScreenRect, NativeSkiaWindow } from "../../sdk/platform/native/skia/objects.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

type Owner = ReturnType<typeof createNativeSkia>;

/** Presents one frame cleared to `color` and waits for its present buffer. */
async function presentColor(owner: Owner, window: NativeSkiaWindow, color: number[]) {
  const frame = window.acquireFrame(window.poll().geometry);
  frame.surface.getCanvas().clear(owner.kit.Color(color[0], color[1], color[2]));
  expect(frame.present()).toBe(true);
  frame.release();
  const deadline = performance.now() + 3000;
  while (window.poll().inFlight > 0 && performance.now() < deadline) await Bun.sleep(2);
  expect(window.poll().inFlight).toBe(0);
}

gpuTest("an app presents to two windows and routes events by window", async () => {
  const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
  try {
    const app = owner.createApp(5);
    try {
      const red = app.createWindow({ width: 200, height: 150 });
      const blue = app.createWindow({ width: 220, height: 160, borderless: true });
      const redHooks = required(red.testHooks, "stage-5 app windows have test hooks");
      const blueHooks = required(blue.testHooks, "stage-5 app windows have test hooks");
      await presentColor(owner, red, [255, 0, 0]);
      await presentColor(owner, blue, [0, 0, 255]);
      expect([red.poll().displaySync, blue.poll().displaySync]).toEqual([true, true]);
      expect(redHooks.drawablePixel(10, 10)).toEqual([255, 0, 0, 255]);
      expect(blueHooks.drawablePixel(10, 10)).toEqual([0, 0, 255, 255]);
      // Each window keeps its own frame: presenting blue did not touch red.
      expect(redHooks.drawablePixel(100, 70)).toEqual([255, 0, 0, 255]);

      // A resize is reported on the window that changed.
      app.events();
      red.resize(240, 170);
      const resized = [...app.events()];
      expect(resized.some((event) => event.window === red && event.values[0] === 12)).toBe(true);
      expect(resized.every((event) => event.window !== blue)).toBe(true);

      // Events still queued for a window are gone once it is destroyed:
      // polling moves blue's resize into the app's queue before it closes.
      blue.resize(260, 180);
      blue.poll();
      blue.dispose();
      const after = [...app.events()];
      expect(after.every((event) => event.window !== blue)).toBe(true);
      expect(after.every((event) => event.values[15] === 0 || event.window !== null)).toBe(true);

      // Popup and owned windows: a menu child of red at an offset draws its
      // own frame; a utility window can be parented; a hidden one says so.
      const menu = app.createWindow({
        width: 80,
        height: 60,
        kind: "menu",
        parent: red,
        offset: { x: 10, y: 10 },
      });
      await presentColor(owner, menu, [0, 160, 0]);
      expect(required(menu.testHooks, "menu hooks").drawablePixel(5, 5)).toEqual([0, 160, 0, 255]);
      expect(() => app.createWindow({ width: 40, height: 30, kind: "tooltip" })).toThrow();
      const utility = app.createWindow({ width: 90, height: 70, kind: "utility", parent: red });
      const hidden = app.createWindow({ width: 50, height: 40, hidden: true });
      expect(hidden.poll().hidden).toBe(true);
      menu.dispose();
      utility.dispose();
      hidden.dispose();

      const status = app.status();
      expect(typeof status.dark).toBe("boolean");
      expect(typeof status.reducedMotion).toBe("boolean");
      expect(typeof status.active).toBe("boolean");
      red.dispose();
    } finally {
      app.dispose();
    }
    // The app is gone: a second one can start.
    const again = owner.createApp();
    again.dispose();
  } finally {
    owner.dispose();
  }
});

gpuTest("the one-window createWindow still works beside no app", async () => {
  const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
  try {
    const window = owner.createWindow(160, 120, 5);
    try {
      await presentColor(owner, window, [0, 200, 0]);
      expect(required(window.testHooks, "hooks").drawablePixel(5, 5)).toEqual([0, 200, 0, 255]);
      // Presents wait for the display's refresh: no frame tears.
      expect(window.poll().displaySync).toBe(true);
      expect(() => owner.createApp()).toThrow();
    } finally {
      window.dispose();
    }
  } finally {
    owner.dispose();
  }
});

gpuTest("an app made with YORE_SKIA_GPU_TIME=1 times its windows' frames", async () => {
  const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
  const previous = process.env.YORE_SKIA_GPU_TIME;
  try {
    for (const timed of [true, false]) {
      if (timed) process.env.YORE_SKIA_GPU_TIME = "1";
      else delete process.env.YORE_SKIA_GPU_TIME;
      const app = owner.createApp();
      try {
        const window = app.createWindow({ width: 200, height: 150 });
        await presentColor(owner, window, [40, 80, 120]);
        // The present's completion lands the timing; poll until it does.
        const deadline = performance.now() + 3000;
        while (timed && !(window.poll().gpuFrameMs ?? 0) && performance.now() < deadline)
          await Bun.sleep(2);
        const status = window.poll();
        if (timed) {
          expect(status.gpuFrameMs).toBeGreaterThan(0);
          expect(status.gpuTimedFrames).toBeGreaterThan(0);
        } else {
          expect([status.gpuTimedFrames, status.gpuFrameMs]).toEqual([0, 0]);
        }
        window.dispose();
      } finally {
        app.dispose();
      }
    }
  } finally {
    if (previous === undefined) delete process.env.YORE_SKIA_GPU_TIME;
    else process.env.YORE_SKIA_GPU_TIME = previous;
    owner.dispose();
  }
});

gpuTest("a resize the app asks for presents with its new-size frame, or lets go", async () => {
  // metal.mm MetalApp::holdResize: the new bounds wait in a Core Animation
  // transaction for the window's next present, at most 100 ms.
  const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
  try {
    const app = owner.createApp(5);
    try {
      const window = app.createWindow({ width: 200, height: 150 });
      const hooks = required(window.testHooks, "stage-5 app windows have test hooks");
      await presentColor(owner, window, [255, 0, 0]);
      // Resized, then presented at the new size: the hold ends with it.
      window.resize(240, 170);
      await presentColor(owner, window, [0, 0, 255]);
      expect(hooks.drawablePixel(230, 160)).toEqual([0, 0, 255, 255]);
      // Resized and never presented: a later poll lets the bounds go, and
      // the next frame presents as usual.
      window.resize(260, 180);
      await Bun.sleep(150);
      window.poll();
      await presentColor(owner, window, [0, 160, 0]);
      expect(hooks.drawablePixel(250, 170)).toEqual([0, 160, 0, 255]);
      // A window closed while its resize is held leaves the hold.
      const other = app.createWindow({ width: 120, height: 90 });
      await presentColor(owner, other, [10, 10, 10]);
      other.resize(140, 100);
      other.dispose();
      window.resize(280, 190);
      await presentColor(owner, window, [200, 200, 0]);
      expect(hooks.drawablePixel(270, 185)).toEqual([200, 200, 0, 255]);
      // A present inside a held resize keeps display sync on as well.
      expect(window.poll().displaySync).toBe(true);
      expect(hooks.resizeHold()).toEqual({ waiting: false, open: false });

      // A held present that finds no drawable gives the hold up at once,
      // rather than keeping the bounds (and every other held window's)
      // until the hold expires.
      window.resize(300, 200);
      expect(hooks.resizeHold()).toEqual({ waiting: true, open: true });
      hooks.dropNextDrawable();
      const skipped = window.acquireFrame(window.poll().geometry);
      skipped.surface.getCanvas().clear(owner.kit.Color(0, 0, 0));
      expect(skipped.present()).toBe(false);
      skipped.release();
      expect(hooks.resizeHold()).toEqual({ waiting: false, open: false });
      await presentColor(owner, window, [0, 200, 200]);
      expect(hooks.drawablePixel(290, 195)).toEqual([0, 200, 200, 255]);

      // A hold nothing presents for ends when it expires even if nothing
      // pumps or polls: AppKit's tracking loops (a live resize, an open
      // menu) run the run loop and no JavaScript.
      window.resize(320, 210);
      expect(hooks.resizeHold().open).toBe(true);
      hooks.runTrackingLoop(250);
      expect(hooks.resizeHold()).toEqual({ waiting: false, open: false });
      await presentColor(owner, window, [90, 0, 90]);
      expect(hooks.drawablePixel(310, 205)).toEqual([90, 0, 90, 255]);
      window.dispose();
    } finally {
      app.dispose();
    }
  } finally {
    owner.dispose();
  }
});

/** Takes turns of the app's own pump until `done`, or fails after `ms`. */
async function pumpUntil(app: { events(): unknown }, done: () => boolean, ms: number) {
  const deadline = performance.now() + ms;
  while (!done()) {
    if (performance.now() > deadline) throw new Error("timed out");
    app.events();
    await Bun.sleep(4);
  }
}

gpuTest(
  "while a window owes the frame of an animated step, no window or app call applies the next",
  async () => {
    // metal.rs MetalApp::pump: AppKit steps an animated rect from its run
    // loop. Between a step and the frame drawn at its size, nothing turns
    // that run loop, whichever window or app call would.
    const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
    try {
      const app = owner.createApp(5);
      try {
        const red = app.createWindow({ width: 300, height: 200, borderless: true });
        const blue = app.createWindow({ width: 200, height: 150, borderless: true });
        const hooks = required(red.testHooks, "stage-5 app windows have test hooks");
        await presentColor(owner, red, [255, 0, 0]);
        await presentColor(owner, blue, [0, 0, 255]);
        const start = red.screenRect();
        const target = {
          x: start.x,
          y: start.y,
          width: start.width + 400,
          height: start.height + 300,
        };
        red.animateRect(target);
        await pumpUntil(app, () => hooks.resizeHold().waiting, 2000);
        const step = red.poll().revision;

        // The other window draws, and the app reads its state and events,
        // for longer than AppKit's step interval.
        for (let turn = 0; turn < 8; turn++) {
          await Bun.sleep(25);
          const frame = blue.acquireFrame(blue.poll().geometry);
          frame.surface.getCanvas().clear(owner.kit.Color(0, 0, turn * 20));
          frame.present();
          frame.release();
          app.status();
          app.pending();
          app.events();
          expect(red.poll().revision).toBe(step);
          expect(hooks.resizeHold().waiting).toBe(true);
        }

        // Its frame presented, the animation goes on to its end.
        const deadline = performance.now() + 3000;
        while (!sameRect(red.screenRect(), target)) {
          if (performance.now() > deadline) throw new Error("the animation never ended");
          app.events();
          if (hooks.resizeHold().waiting) await presentColor(owner, red, [255, 0, 0]);
          await Bun.sleep(4);
        }
        red.dispose();
        blue.dispose();
      } finally {
        app.dispose();
      }
    } finally {
      owner.dispose();
    }
  },
);

/** Draws `window` whenever it owes a frame, until `done`, or fails after `ms`. */
async function drawUntil(
  owner: Owner,
  app: { events(): unknown },
  window: NativeSkiaWindow,
  done: () => boolean,
  ms: number,
) {
  const hooks = required(window.testHooks, "stage-5 app windows have test hooks");
  const deadline = performance.now() + ms;
  while (!done()) {
    if (performance.now() > deadline) throw new Error("timed out");
    app.events();
    if (hooks.resizeHold().waiting) await presentColor(owner, window, [255, 0, 0]);
    await Bun.sleep(4);
  }
}

gpuTest(
  "a rect asked for while AppKit animates the window's frame ends the animation there",
  async () => {
    const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
    try {
      const app = owner.createApp(5);
      try {
        for (const ask of ["rect", "size"] as const) {
          const red = app.createWindow({ width: 300, height: 200, borderless: true });
          const hooks = required(red.testHooks, "stage-5 app windows have test hooks");
          await presentColor(owner, red, [255, 0, 0]);
          const start = red.screenRect();
          red.animateRect({ ...start, width: start.width + 400, height: start.height + 300 });
          await pumpUntil(app, () => hooks.resizeHold().waiting, 2000);
          await presentColor(owner, red, [255, 0, 0]);
          // Part of the way, a rect of its own (a Tile, a frame drag) or a size
          // (an edge drag).
          const asked =
            ask === "rect"
              ? { x: start.x + 30, y: start.y + 20, width: 260, height: 180 }
              : { ...red.screenRect(), width: 260, height: 180 };
          if (ask === "rect") red.setRect(asked);
          else red.resize(asked.width, asked.height);
          expect(sameRect(red.screenRect(), asked)).toBe(true);
          // What was left of the animation does not pull it back.
          const until = performance.now() + 700;
          await drawUntil(owner, app, red, () => performance.now() > until, 2000);
          expect(red.screenRect()).toEqual(asked);
          red.dispose();
        }
      } finally {
        app.dispose();
      }
    } finally {
      owner.dispose();
    }
  },
);

gpuTest(
  "only a step of the window's own animated rect waits for its frame, not AppKit's zoom",
  async () => {
    const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
    try {
      const app = owner.createApp(5);
      try {
        const red = app.createWindow({ width: 300, height: 200, resizable: true });
        const hooks = required(red.testHooks, "stage-5 app windows have test hooks");
        await presentColor(owner, red, [255, 0, 0]);
        const start = red.screenRect();
        // The OS's own zoom (`osFrameGestures`): its steps hold nothing.
        red.maximize();
        let held = hooks.resizeHold().open;
        const until = performance.now() + 700;
        while (performance.now() < until) {
          app.events();
          held ||= hooks.resizeHold().open;
          await Bun.sleep(4);
        }
        expect(held).toBe(false);
        expect(red.screenRect().width).toBeGreaterThan(start.width);
        red.restore();
        await pumpUntil(app, () => red.screenRect().width === start.width, 2000);
        red.dispose();
      } finally {
        app.dispose();
      }
    } finally {
      owner.dispose();
    }
  },
);

gpuTest("a window minimized or hidden while its rect animates owes no frame", async () => {
  // A minimize's Dock animation lasts about 0.6 s before SDL calls the
  // window minimized, and the zoom's steps go on meanwhile.
  const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
  try {
    const app = owner.createApp(5);
    try {
      for (const leave of ["minimize", "hide"] as const) {
        const red = app.createWindow({ width: 300, height: 200, borderless: true });
        const hooks = required(red.testHooks, "stage-5 app windows have test hooks");
        await presentColor(owner, red, [255, 0, 0]);
        const start = red.screenRect();
        red.animateRect({ ...start, width: start.width + 400, height: start.height + 300 });
        await pumpUntil(app, () => hooks.resizeHold().waiting, 2000);
        if (leave === "minimize") red.minimize();
        else red.hide();
        expect(hooks.resizeHold()).toEqual({ waiting: false, open: false });
        let held = false;
        const until = performance.now() + 800;
        while (performance.now() < until) {
          app.events();
          held ||= hooks.resizeHold().open;
          await Bun.sleep(4);
        }
        expect(held).toBe(false);
        red.dispose();
      }
    } finally {
      app.dispose();
    }
  } finally {
    owner.dispose();
  }
});

gpuTest("a window brought back from the Dock some other way holds its frames again", async () => {
  // A window asked to minimize is taken to be leaving for the Dock's
  // animation only; then its own state says. The Dock gives a window back
  // without the app asking, and so does ordering it front (`raise`).
  const owner = createNativeSkia(required(library, "multi-window-gpu: library"));
  try {
    const app = owner.createApp(5);
    try {
      const red = app.createWindow({ width: 300, height: 200, borderless: true });
      const hooks = required(red.testHooks, "stage-5 app windows have test hooks");
      await presentColor(owner, red, [255, 0, 0]);
      const asked = performance.now();
      red.minimize();
      await pumpUntil(app, () => red.poll().hidden, 3000);
      red.raise();
      await pumpUntil(app, () => !red.poll().hidden, 3000);
      while (performance.now() - asked < 1200) {
        app.events();
        await Bun.sleep(4);
      }
      const start = red.screenRect();
      red.animateRect({ ...start, width: start.width + 400, height: start.height + 300 });
      await pumpUntil(app, () => hooks.resizeHold().waiting, 2000);
      red.dispose();
    } finally {
      app.dispose();
    }
  } finally {
    owner.dispose();
  }
});

function sameRect(a: NativeScreenRect, b: NativeScreenRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
