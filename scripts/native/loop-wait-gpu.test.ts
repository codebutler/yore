// The native idle wait (native_loop.rs `ys_loop_wait`, YORE_NATIVE_LOOP=appkit)
// returns for input JavaScript has not read, once per input: events already
// moved into the app's queue by a pump after JavaScript's read, and events a
// run-loop callback queues while it sleeps. Needs YORE_SKIA_FFI_LIBRARY and
// YORE_SKIA_GPU_TESTS=1.
import { expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import type {
  NativeAppMenuTestHooks,
  NativeMetalTestHooks,
  NativeSkiaApp,
  NativeSkiaWindow,
} from "../../sdk/platform/native/skia/objects.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { frameDue } from "../../sdk/system/windows/internal/frame-due.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

/** `ys_loop_wait(fd, timeout_ms)` on a descriptor that never becomes
 *  readable (a pipe's read end, as a runtime's idle kqueue would be): 1 for
 *  input, 0 at the timeout, and how long it took. */
function waiter(path: string) {
  const { symbols } = dlopen(path, {
    ys_loop_wait: { args: ["i32", "f64"], returns: "i32" },
  });
  const libc = dlopen("libc.dylib", { pipe: { args: ["ptr"], returns: "i32" } });
  const fds = new Int32Array(2);
  expect(libc.symbols.pipe(fds)).toBe(0);
  const fd = required(fds[0], "loop-wait-gpu: pipe");
  return (timeoutMs: number) => {
    const start = performance.now();
    const result = symbols.ys_loop_wait(fd, timeoutMs);
    return { result, ms: performance.now() - start };
  };
}

function withWindow(
  run: (
    wait: ReturnType<typeof waiter>,
    app: NativeSkiaApp,
    window: NativeSkiaWindow,
    hooks: NativeMetalTestHooks,
    menu: NativeAppMenuTestHooks,
  ) => void,
  { hidden = true }: { hidden?: boolean } = {},
) {
  return () => {
    const path = required(library, "loop-wait-gpu: library");
    const owner = createNativeSkia(path);
    try {
      const app = owner.createApp(5);
      try {
        const window = app.createWindow({ width: 120, height: 80, hidden });
        const wait = waiter(path);
        // Nothing unread to start with: pump and drain until AppKit has gone
        // quiet after the window's creation (activation events and the like).
        for (let tries = 0; tries < 40; tries++) {
          window.poll();
          app.events();
          if (wait(150).result === 0) break;
        }
        run(
          wait,
          app,
          window,
          required(window.testHooks, "loop-wait-gpu: window test hooks"),
          required(app.menuTestHooks, "loop-wait-gpu: menu test hooks"),
        );
      } finally {
        app.dispose();
      }
    } finally {
      owner.dispose();
    }
  };
}

gpuTest(
  "input a window poll moved into the app's queue after JavaScript read ends the wait at once",
  withWindow((wait, app, window, _hooks, menu) => {
    // SDL's key-down alone (SDL's queue), then a status poll: its pump moves
    // the key into the app's queue, where JavaScript has not read it.
    menu.press({ window, scancode: 4, keyCode: 0, characters: "a", modifiers: [], sdlOnly: true });
    window.poll();
    expect(app.pending()).toBeGreaterThan(0);
    const first = wait(300);
    expect(first.result).toBe(1);
    expect(first.ms).toBeLessThan(50);
    // Reported once: until JavaScript reads it or more input comes, the next
    // wait sleeps (a woken loop may wait for a paced turn before reading).
    const again = wait(120);
    expect(again.result).toBe(0);
    expect(again.ms).toBeGreaterThan(100);
    expect(app.events().some((event) => event.values[0] === 6)).toBe(true);
  }),
);

gpuTest(
  "an event queued natively before the wait ends it at once",
  withWindow((wait, app, _window, hooks) => {
    hooks.queueNativeEvent();
    const first = wait(300);
    expect(first.result).toBe(1);
    expect(first.ms).toBeLessThan(50);
    expect(app.events().some((event) => event.values[0] === 20)).toBe(true);
  }),
);

gpuTest(
  "an event a run-loop callback queues during the wait ends it then",
  withWindow((wait, app, _window, hooks) => {
    hooks.queueNativeEventAfter(60);
    const woke = wait(1000);
    expect(woke.result).toBe(1);
    expect(woke.ms).toBeGreaterThan(40);
    expect(woke.ms).toBeLessThan(400);
    expect(app.events().some((event) => event.values[0] === 20)).toBe(true);
  }),
);

gpuTest(
  "VoiceOver's frame query during the wait is answered from the published tree, without JavaScript",
  withWindow((wait, _app, window, hooks) => {
    let asked = 0;
    window.accessibilityTreeFrames(() => {
      asked++;
      return { left: 1, top: 1, width: 7, height: 9 };
    });
    window.accessibilityTree(
      JSON.stringify([
        {
          root: 1,
          nodes: [{ id: 5, role: "button", name: "OK", frame: [10, 10, 40, 20], children: [] }],
        },
      ]),
    );
    // Inside the wait JavaScript may not run: the published frame answers.
    hooks.queryAccessibilityFrameAfter(40);
    wait(300);
    const inWait = required(hooks.accessibilityFrameAnswer(), "an answer inside the wait");
    expect(inWait.slice(2)).toEqual([40, 20]);
    expect(asked).toBe(0);
    // Outside it (a pump runs the run loop) JavaScript answers, live.
    hooks.queryAccessibilityFrameAfter(0);
    const deadline = performance.now() + 1000;
    while (!hooks.accessibilityFrameAnswer() && performance.now() < deadline) window.poll();
    const live = required(hooks.accessibilityFrameAnswer(), "an answer outside the wait");
    expect(live.slice(2)).toEqual([7, 9]);
    expect(asked).toBe(1);
    window.accessibilityTreeFrames(null);
    window.accessibilityTree("");
  }),
);

gpuTest(
  "a held resize keeps the wait off the run loop until it expires",
  withWindow(
    (wait, app, window, hooks) => {
      // A size the window has not drawn yet holds it (metal.rs `hold_resize`,
      // 100 ms): turning the run loop now could apply AppKit's next
      // animation step under the frame still owed.
      window.resize(200, 140);
      app.events();
      hooks.queueNativeEventAfter(10);
      const held = wait(60);
      expect(held.result).toBe(0);
      expect(app.pending()).toBe(0);
      // Once the hold expires the run loop turns, and the timer's event ends
      // the wait.
      const after = wait(1000);
      expect(after.result).toBe(1);
      expect(app.events().some((event) => event.values[0] === 20)).toBe(true);
    },
    { hidden: false },
  ),
);

gpuTest(
  "a running display link's tick ends the wait, once a vsync; a paused link sleeps",
  withWindow(
    (wait, app, window) => {
      expect(window.frameRate("running")).toBe(true);
      const start = app.frame().generation;
      let previous = start;
      for (let index = 0; index < 10; index++) {
        const woke = wait(200);
        // Each wait ends for a tick, within a display interval or two.
        expect(woke.result).toBe(1);
        expect(woke.ms).toBeLessThan(40);
        const tick = app.frame();
        expect(tick.generation).toBeGreaterThan(previous);
        // The tick's target is the vsync its frame would be shown at.
        expect(tick.target).toBeGreaterThan(tick.vsync);
        expect(tick.target - tick.vsync).toBeLessThan(40);
        previous = tick.generation;
      }
      expect(previous - start).toBeGreaterThanOrEqual(10);
      expect(window.frameRate("paused")).toBe(true);
      // A tick that came as it paused may still end one wait.
      wait(50);
      const paused = app.frame().generation;
      const asleep = wait(150);
      expect(asleep.result).toBe(0);
      expect(app.frame().generation).toBe(paused);
    },
    { hidden: false },
  ),
);

gpuTest(
  "a minimized window's link does not tick",
  withWindow(
    (wait, app, window) => {
      window.minimize();
      const deadline = performance.now() + 2000;
      while (!window.poll().hidden && performance.now() < deadline) wait(20);
      expect(window.frameRate("running")).toBe(true);
      wait(50);
      const before = app.frame().generation;
      wait(150);
      wait(150);
      expect(app.frame().generation).toBe(before);
      window.frameRate("paused");
    },
    { hidden: false },
  ),
);

gpuTest(
  "a window its parent's close took has no link or frame, and asking says so without an error",
  () => {
    const path = required(library, "loop-wait-gpu: library");
    const { symbols } = dlopen(path, {
      ys_app_create: { args: ["i32", "i32"], returns: "u32" },
      ys_app_close: { args: ["u32"], returns: "i32" },
      ys_window_create: { args: ["u32", "i32", "i32", "i32", "u32", "i32", "i32"], returns: "u32" },
      ys_window_destroy: { args: ["u32"], returns: "i32" },
      ys_window_frame_rate: { args: ["u32", "i32"], returns: "i32" },
      ys_window_frame: { args: ["u32", "ptr", "usize"], returns: "i32" },
    });
    const app = symbols.ys_app_create(0, 0);
    expect(app).toBeGreaterThan(0);
    try {
      // Hidden (flag 32): a parent and a child of it.
      const parent = symbols.ys_window_create(app, 120, 80, 32, 0, 0, 0);
      const child = symbols.ys_window_create(app, 60, 40, 32, parent, 0, 0);
      expect(parent).toBeGreaterThan(0);
      expect(child).toBeGreaterThan(0);
      // The parent's close takes the child natively, before JavaScript
      // forgets it: a loop still asking its link gets "no link", not -1.
      symbols.ys_window_destroy(parent);
      expect(symbols.ys_window_frame_rate(child, 1)).toBe(0);
      expect(symbols.ys_window_frame_rate(child, 0)).toBe(0);
      // Its frame reads as no tick and no commit, not as an error.
      const frame = new Float64Array([7, 7, 7, 7]);
      expect(symbols.ys_window_frame(child, frame, frame.byteLength)).toBe(4);
      expect([...frame]).toEqual([0, 0, 0, 0]);
    } finally {
      symbols.ys_app_close(app);
    }
  },
);

gpuTest(
  "an animated zoom's step during the wait ends it, and the frame it owes is held",
  withWindow(
    (wait, app, window) => {
      const at = window.screenRect();
      window.animateRect({ ...at, width: at.width + 240, height: at.height + 160 });
      // Its steps come from AppKit's animation, inside the run loop the wait
      // turns. The first ends the wait as input, with its hold open: no tick
      // can come until its frame is drawn, so the loop must see `held`.
      let woke: { result: number; ms: number } | null = null;
      for (let tries = 0; tries < 20 && !woke; tries++) {
        const each = wait(200);
        if (app.frame().held) woke = each;
        else app.events();
      }
      // It ended for the step, not at its timeout (when AppKit delivers the
      // step is the animation's, and under load can be late in the wait).
      const step = required(woke, "a step's hold");
      expect(step.result).toBe(1);
    },
    { hidden: false },
  ),
);

gpuTest("two windows' links: each window is drawn once per vsync of its own screen", async () => {
  const path = required(library, "loop-wait-gpu: library");
  const owner = createNativeSkia(path);
  try {
    const app = owner.createApp(5);
    try {
      const windows = [
        app.createWindow({ width: 160, height: 120 }),
        app.createWindow({ width: 160, height: 120 }),
      ];
      const wait = waiter(path);
      const present = (window: NativeSkiaWindow) => {
        const frame = window.acquireFrame(window.poll().geometry);
        frame.surface.getCanvas().clear(owner.kit.Color(40, 80, 120));
        const shown = frame.present();
        frame.release();
        return shown;
      };
      // Each window's first frame shows it.
      for (const window of windows) present(window);
      for (let tries = 0; tries < 40; tries++) {
        for (const window of windows) window.poll();
        app.events();
        if (wait(100).result === 0) break;
      }
      for (const window of windows) expect(window.frameRate("running")).toBe(true);
      // The loop: every tick wakes it, and each window draws only when its
      // own screen has a vsync it has not committed for.
      const presents = windows.map(() => 0);
      const drawnFor: number[][] = windows.map(() => []);
      const first = app.frame().generation;
      let committedAt = 0;
      for (let turn = 0; turn < 120; turn++) {
        // Every other turn is a second one in the same vsync, as another
        // screen's tick or input would wake: it draws nothing new.
        if (turn % 2 === 0) wait(100);
        app.events();
        windows.forEach((window, index) => {
          const tick = window.frameTick();
          expect(tick.target).toBeGreaterThan(tick.vsync);
          if (!frameDue(tick, app.mediaNow())) return;
          const before = app.mediaNow();
          // The screen's newest vsync now: a window is drawn once for each.
          const period = tick.target - tick.vsync;
          const vsync = tick.vsync + Math.floor((before - tick.vsync) / period) * period;
          if (!present(window)) return;
          presents[index] = (presents[index] ?? 0) + 1;
          const seen = drawnFor[index] ?? [];
          expect(seen.some((each) => Math.abs(each - vsync) < period / 2)).toBe(false);
          seen.push(vsync);
          drawnFor[index] = seen;
          // The commit is stamped as it happens.
          committedAt = window.frameTick().committed;
          expect(committedAt).toBeGreaterThanOrEqual(before);
          expect(committedAt).toBeLessThanOrEqual(app.mediaNow());
        });
        while (windows.some((window) => window.poll().inFlight > 1)) await Bun.sleep(1);
      }
      const ticks = app.frame().generation - first;
      // One screen: one frame per vsync each, never two (and never every
      // other vsync for the window whose tick comes second).
      for (const count of presents) {
        expect(count).toBeLessThanOrEqual(ticks + 1);
        expect(count).toBeGreaterThanOrEqual(ticks * 0.8);
      }
      for (const window of windows) window.frameRate("paused");
    } finally {
      app.dispose();
    }
  } finally {
    owner.dispose();
  }
});

gpuTest(
  "a window's newest shown frame is reported with the vsync it was drawn for",
  withWindow(
    (wait, app, window) => {
      // On screen and in front: an occluded window's frames are never shown.
      window.raise();
      window.focus();
      expect(window.frameRate("running")).toBe(true);
      let presented = 0;
      for (let turn = 0; turn < 120 && presented < 40; turn++) {
        wait(100);
        app.events();
        const tick = window.frameTick();
        if (!frameDue(tick, app.mediaNow())) continue;
        const frame = window.acquireFrame(window.poll().geometry);
        frame.surface.getCanvas().clear(Float32Array.of(0.16, 0.31, 0.3 + (turn % 50) / 100, 1));
        if (frame.present()) presented++;
        frame.release();
      }
      expect(presented).toBeGreaterThanOrEqual(20);
      // Metal reports a frame shown a few refreshes after its commit.
      const deadline = performance.now() + 2000;
      let tick = window.frameTick();
      while (tick.shown.at === 0 && performance.now() < deadline) {
        wait(20);
        window.poll();
        tick = window.frameTick();
      }
      const { shown } = tick;
      expect(shown.at).toBeGreaterThan(0);
      expect(shown.vsync).toBeGreaterThan(0);
      expect(shown.committed).toBeGreaterThanOrEqual(shown.vsync);
      expect(shown.committed).toBeLessThanOrEqual(tick.committed);
      expect(shown.at).toBeGreaterThan(shown.committed);
      expect(shown.before).toBeGreaterThan(0);
      expect(shown.before).toBeLessThan(shown.at);
      // How many refreshes after its vsync it showed: the queue's depth.
      const depth = Math.round((shown.at - shown.vsync) / (tick.target - tick.vsync));
      expect(depth).toBeGreaterThanOrEqual(1);
      expect(depth).toBeLessThanOrEqual(12);
      window.frameRate("paused");
    },
    { hidden: false },
  ),
);

gpuTest(
  "a running link's rate range follows its window to a screen of another rate",
  withWindow(
    (_wait, _app, window, hooks) => {
      expect(window.frameRate("running")).toBe(true);
      const own = hooks.linkRate();
      expect(own).toBeGreaterThanOrEqual(30);
      // The window is now on a 30 Hz screen (or back on its own): the next
      // read of its frame sets the range again, mid-animation.
      hooks.screenRate(own === 30 ? 50 : 30);
      window.frameTick();
      expect(hooks.linkRate()).toBe(own === 30 ? 50 : 30);
      hooks.screenRate(0);
      window.frameTick();
      expect(hooks.linkRate()).toBe(own);
      window.frameRate("paused");
    },
    { hidden: false },
  ),
);
