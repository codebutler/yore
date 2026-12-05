import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import type {
  DrawingAppearance,
  DrawingSurfaceEvents,
  DrawingSurfaceSize,
  DrawingThread,
} from "../../../platform/drawing/thread.ts";
import { canvasPicture, type PictureCommand } from "../../canvas-surface.ts";
import { setWindowDrawing } from "../window-drawing.ts";
import { providePictureThread } from "../picture-thread.ts";
import { pictureReplayThread } from "../../../platform/drawing/picture-replay.ts";
import { Canvas, type CanvasPaintEvent, type CanvasUpdateEvent } from "./canvas.ts";

function fakeThread() {
  const log: string[] = [];
  let events: DrawingSurfaceEvents | null = null;
  let currentAppearance: DrawingAppearance | null = null;
  const thread: DrawingThread = {
    attach(_transfer, size: DrawingSurfaceSize, appearance: DrawingAppearance, e) {
      events = e;
      currentAppearance = appearance;
      log.push(
        `attach ${String(size.width)}x${String(size.height)}@${String(size.density)} ${appearance.colorScheme}`,
      );
      return 7;
    },
    resize: (surface, size) =>
      log.push(`resize ${String(surface)} ${String(size.width)}x${String(size.height)}`),
    picture: (surface, frame, picture) =>
      log.push(`picture ${String(surface)} frame=${String(frame)} steps=${String(picture.length)}`),
    appearance: (surface, a) => {
      currentAppearance = a;
      log.push(`appearance ${String(surface)} ${a.colorScheme}`);
    },
    detach: (surface) => log.push(`detach ${String(surface)}`),
  };
  return {
    thread,
    log,
    get appearance() {
      return currentAppearance;
    },
    /** The thread finished a piece of work (an event handler ran). */
    idle: () => {
      requiredFixtureValue(
        events,
        "sdk/gui/internal/widgets/canvas-painting.test.ts requires events",
      ).idle();
    },
    committed: () => {
      requiredFixtureValue(
        events,
        "sdk/gui/internal/widgets/canvas-painting.test.ts requires events",
      ).committed();
    },
  };
}

/** A 2x display: the painter's density is the environment's scale. */
function hiDpi(host: ReturnType<typeof recordingEnvironment>) {
  const geometry = host.environment.services.geometry.read();
  host.environment.services.geometry.read = () => ({ ...geometry, scale: 2 });
  return host;
}

function setup(displayPaced: boolean, subtreeScheme?: "light" | "dark") {
  const host = hiDpi(recordingEnvironment());
  const listeners = new Set<() => void>();
  let scheme: "light" | "dark" = "light";
  const initial = host.environment.services.preferences.read();
  host.environment.services.preferences.read = () => ({ ...initial, colorScheme: scheme });
  host.environment.services.preferences.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const canvas = new Canvas();
  const t = fakeThread();
  const paints: CanvasPaintEvent[] = [];
  const updates: CanvasUpdateEvent[] = [];
  canvas.onUpdate((e) => updates.push(e));
  canvas.onPaint((e) => paints.push(e), t.thread);
  if (subtreeScheme) canvas.colorScheme(subtreeScheme);
  widgetKernel(canvas).mount(host.renderer, "painting", host.environment);
  host.renderer.commandResults.push({
    type: "canvas-drawing",
    target: { type: "canvas-worker-transfer", width: 400, height: 200, displayPaced },
  });
  host.renderer.emit({ type: "resize", id: canvas.id, width: 200, height: 100 });
  return {
    ...host,
    canvas,
    t,
    paints,
    updates,
    setScheme(next: "light" | "dark") {
      scheme = next;
      for (const fn of listeners) fn();
    },
  };
}

test("a painting Canvas hands its surface over once sized, then asks for a Paint", () => {
  const s = setup(false);
  expect(s.t.log).toEqual(["attach 200x100@2 light"]);
  expect(s.paints).toHaveLength(1);
  expect(s.paints[0].painter.width).toBe(200);
  expect(s.paints[0].painter.height).toBe(100);
  expect(s.paints[0].painter.density).toBe(2);
  expect(s.updates).toHaveLength(0);
  s.canvas.dispose();
  expect(s.t.log.at(-1)).toBe("detach 7");
});

test("a frame asked for while one runs is remembered once, not queued", () => {
  const s = setup(false);
  s.canvas.refresh();
  s.canvas.refresh();
  s.canvas.refresh();
  expect(s.paints).toHaveLength(1);
  s.t.idle();
  expect(s.paints).toHaveLength(2);
  s.t.idle();
  expect(s.paints).toHaveLength(2);
  s.canvas.dispose();
});

test("with frame stats off, asking for and painting frames reads no clock", () => {
  const s = setup(false);
  const real = performance.now.bind(performance);
  let reads = 0;
  performance.now = () => {
    reads++;
    return real();
  };
  try {
    s.canvas.refresh();
    s.canvas.refresh();
    s.t.idle();
    s.t.idle();
  } finally {
    performance.now = real;
  }
  expect(s.paints).toHaveLength(2);
  expect(reads).toBe(0);
  s.canvas.dispose();
});

test("animating: Update runs first, Paint once the thread is done with it", () => {
  const s = setup(false);
  s.t.idle(); // the first Paint
  s.canvas.animate(true);
  expect(s.updates).toHaveLength(1);
  expect(s.updates[0].elapsed).toBe(0);
  expect(s.paints).toHaveLength(1);
  s.t.idle(); // Update done → Paint
  expect(s.paints).toHaveLength(2);
  s.t.idle(); // Paint done → the page's clock schedules the next frame
  s.scheduler.advance(16);
  expect(s.updates).toHaveLength(2);
  expect(s.updates[1].elapsed).toBeGreaterThan(0);
  s.canvas.dispose();
});

test("a display-paced frame commits and waits for the frame callback", () => {
  const s = setup(true);
  s.t.idle();
  s.canvas.animate(true);
  s.t.idle(); // Update done → Paint
  s.t.committed();
  expect(s.renderer.commands.at(-1)).toMatchObject({
    action: { type: "worker-frame-committed" },
  });
  s.t.idle(); // Paint done: no clock tick — the frame callback paces it
  s.scheduler.advance(50);
  expect(s.updates).toHaveLength(1);
  s.renderer.emit({ type: "canvas-worker-frame", id: s.canvas.id });
  expect(s.updates).toHaveLength(2);
  s.canvas.dispose();
});

test("a theme change repaints without an Update", () => {
  const s = setup(false);
  s.t.idle();
  s.canvas.animate(false);
  const updates = s.updates.length;
  s.setScheme("dark");
  expect(s.t.log).toContain("appearance 7 dark");
  expect(s.paints).toHaveLength(2);
  expect(s.updates).toHaveLength(updates);
  s.canvas.dispose();
});

test("a designer canvas uses its preview scheme and the matching theme palette", async () => {
  const { canvasPainting } = await import("./canvas.ts");
  const s = setup(false);
  const painting = canvasPainting(s.canvas);
  s.t.idle();
  painting.previewColorScheme("dark");
  expect(s.t.appearance?.colorScheme).toBe("dark");
  expect(s.t.appearance?.palette.foreground.rgb).not.toEqual([40, 60, 120]);
  expect(s.paints).toHaveLength(2);
  s.t.idle();
  s.setScheme("dark");
  expect(s.t.appearance?.colorScheme).toBe("dark");
  painting.previewColorScheme("light");
  expect(s.t.appearance?.palette.foreground.rgb).toEqual([40, 60, 120]);
  painting.previewColorScheme(null);
  expect(s.t.appearance?.colorScheme).toBe("dark");
  s.canvas.dispose();
});

test("a picture (a Shape's figure) is drawn whole in the thread, again on a theme change", async () => {
  const { canvasPainting } = await import("./canvas.ts");
  const s = setup(false);
  s.t.idle();
  const painting = canvasPainting(s.canvas);
  painting.picture([
    { op: "circle", x: 5, y: 5, radius: 3, paint: {} as never },
    { op: "line", x0: 0, y0: 0, x1: 9, y1: 9, paint: {} as never },
  ]);
  expect(s.t.log.at(-1)).toBe("picture 7 frame=2 steps=2");
  s.setScheme("dark");
  expect(s.t.log.slice(-2)).toEqual(["appearance 7 dark", "picture 7 frame=3 steps=2"]);
  s.canvas.dispose();
});

test("a painter worker runs Update and Paint itself: the canvas asks it for each frame", async () => {
  const { canvasPainting } = await import("./canvas.ts");
  const host = hiDpi(recordingEnvironment());
  const canvas = new Canvas();
  const t = fakeThread();
  const frames: string[] = [];
  const thread: DrawingThread = {
    ...t.thread,
    frame: (surface, f) =>
      frames.push(
        f.kind === "update"
          ? `update ${String(surface)} elapsed=${String(f.elapsed)}`
          : `paint ${String(surface)} frame=${String(f.frame)} ${String(f.size.width)}x${String(f.size.height)}@${String(f.size.density)}`,
      ),
  };
  let released = 0;
  canvasPainting(canvas).remote(thread, () => released++);
  widgetKernel(canvas).mount(host.renderer, "painting", host.environment);
  host.renderer.commandResults.push({
    type: "canvas-drawing",
    target: { type: "canvas-worker-transfer", width: 400, height: 200, displayPaced: false },
  });
  host.renderer.emit({ type: "resize", id: canvas.id, width: 200, height: 100 });
  expect(t.log).toEqual(["attach 200x100@2 light"]);
  expect(frames).toEqual(["paint 7 frame=1 200x100@2"]);
  t.idle();
  canvas.animate(true);
  expect(frames.at(-1)).toBe("update 7 elapsed=0");
  t.idle(); // the worker ran Update → Paint
  expect(frames.at(-1)).toBe("paint 7 frame=2 200x100@2");
  canvas.dispose();
  expect(t.log.at(-1)).toBe("detach 7");
  expect(released).toBe(1);
});

test("a fixed backing keeps its pixels: the painter draws in them at density 1", () => {
  const host = recordingEnvironment();
  const canvas = new Canvas().backing(140, 140);
  const t = fakeThread();
  const paints: CanvasPaintEvent[] = [];
  canvas.onPaint((e) => paints.push(e), t.thread);
  widgetKernel(canvas).mount(host.renderer, "painting", host.environment);
  host.renderer.commandResults.push({
    type: "canvas-drawing",
    target: { type: "canvas-worker-transfer", width: 140, height: 140, displayPaced: false },
  });
  host.renderer.emit({ type: "resize", id: canvas.id, width: 180, height: 180 });
  expect(t.log).toEqual(["attach 140x140@1 light"]);
  expect(paints[0].painter.width).toBe(140);
  host.renderer.emit({ type: "resize", id: canvas.id, width: 240, height: 240 });
  expect(t.log).toEqual(["attach 140x140@1 light"]);
  canvas.dispose();
});

test("a picture with no program thread goes to the desktop's one picture worker, in software", async () => {
  const { providePainterWorkers } = await import("../painter-workers.ts");
  const spawned: string[] = [];
  const t = fakeThread();
  const options: unknown[] = [];
  providePainterWorkers((url) => {
    spawned.push(String(url));
    return {
      thread: {
        ...t.thread,
        attach(transfer, size, appearance, events, opts) {
          options.push(opts);
          return t.thread.attach(transfer, size, appearance, events, opts);
        },
      },
      post() {},
      onMessage: () => () => {},
      onError: () => () => {},
      terminate() {},
    };
  });
  const host = recordingEnvironment();
  const canvases = [new Canvas(), new Canvas()];
  for (const canvas of canvases) {
    canvasPicture(canvas, [{ op: "circle", x: 5, y: 5, radius: 3, paint: {} as never }]);
    widgetKernel(canvas).mount(host.renderer, "painting", host.environment);
    host.renderer.commandResults.push({
      type: "canvas-drawing",
      target: { type: "canvas-worker-transfer", width: 20, height: 20, displayPaced: false },
    });
    host.renderer.emit({ type: "resize", id: canvas.id, width: 20, height: 20 });
  }
  expect(spawned).toHaveLength(1);
  expect(spawned[0]).toContain("picture-worker.ts");
  expect(options).toEqual([{ software: true }, { software: true }]);
  expect(t.log.filter((line) => line.startsWith("picture"))).toEqual([
    "picture 7 frame=1 steps=1",
    "picture 7 frame=1 steps=1",
  ]);
  for (const canvas of canvases) canvas.dispose();
  providePainterWorkers(null);
});

for (const target of ["canvas-worker-transfer", "drawing-command-stream"] as const) {
  test(`retained pictures preserve fixed coordinates and replace the whole frame through ${target}`, () => {
    const host = hiDpi(recordingEnvironment());
    const canvas = new Canvas().backing(72, 96);
    const t = fakeThread();
    const pictures: (readonly PictureCommand[])[] = [];
    setWindowDrawing(canvas, {
      ...t.thread,
      picture: (_surface, _frame, picture) => pictures.push(picture),
    });
    const picture: readonly PictureCommand[] = [{ op: "clear", args: ["#123456"] }];
    canvasPicture(canvas, picture);
    expect(pictures).toHaveLength(0);
    widgetKernel(canvas).mount(host.renderer, "retained-picture", host.environment);
    host.renderer.commandResults.push({
      type: "canvas-drawing",
      target:
        target === "drawing-command-stream"
          ? { type: target, displayPaced: true }
          : { type: target, width: 72, height: 96, displayPaced: true },
    });
    host.renderer.emit({ type: "resize", id: canvas.id, width: 144, height: 192 });
    expect(t.log).toEqual(["attach 72x96@1 light"]);
    expect(pictures).toEqual([picture]);
    t.committed();
    expect(host.renderer.commands.at(-1)).toMatchObject({
      action: { type: "worker-frame-committed" },
    });
    canvasPicture(canvas, []);
    expect(pictures).toEqual([picture, []]);
    host.renderer.emit({ type: "resize", id: canvas.id, width: 288, height: 384 });
    expect(t.log).toEqual(["attach 72x96@1 light"]);
    canvas.dispose();
    expect(t.log.at(-1)).toBe("detach 7");
  });
}

test("whenPainted waits for every ask to be painted, then for the frame to be shown", async () => {
  const s = setup(false);
  let done = false;
  void s.canvas.whenPainted().then(() => (done = true));
  // The first Paint is running; a refresh while it runs is asked for too.
  s.canvas.refresh();
  s.t.idle();
  await Promise.resolve();
  expect(done).toBe(false);
  s.t.idle();
  await Promise.resolve();
  // Painted, but not yet on screen: two display frames later.
  expect(done).toBe(false);
  s.scheduler.advance(16);
  s.scheduler.advance(16);
  await Promise.resolve();
  expect(done).toBe(true);
  // Caught up and idle: at once.
  let again = false;
  await s.canvas.whenPainted().then(() => (again = true));
  expect(again).toBe(true);
  s.canvas.dispose();
});

test("whenPainted resolves for a canvas that never paints, and on dispose", async () => {
  await new Canvas().whenPainted();
  const s = setup(false);
  s.canvas.refresh();
  const pending = s.canvas.whenPainted();
  s.canvas.dispose();
  await pending;
});

test("a canvas in a subtree painted in a fixed scheme draws in that scheme", () => {
  const s = setup(false, "dark");
  expect(s.t.log[0]).toBe("attach 200x100@2 dark");
  s.canvas.dispose();
});

test("whenPainted after a Paint finished still waits for it to be on screen", async () => {
  const s = setup(false);
  s.t.idle();
  let done = false;
  void s.canvas.whenPainted().then(() => (done = true));
  await Promise.resolve();
  expect(done).toBe(false);
  s.scheduler.advance(16);
  s.scheduler.advance(16);
  await Promise.resolve();
  expect(done).toBe(true);
  s.canvas.dispose();
});

test("a canvas printed as paper draws in software; one on screen keeps WebGL", async () => {
  const { PrintHost } = await import("./print-host.ts");
  const { Box } = await import("./box.ts");
  const host = recordingEnvironment();
  const options: unknown[] = [];
  const recorded = (): DrawingThread => {
    const t = fakeThread();
    return {
      ...t.thread,
      attach(transfer, size, appearance, events, opts) {
        options.push(opts);
        return t.thread.attach(transfer, size, appearance, events, opts);
      },
    };
  };
  const attach = (canvas: Canvas) => {
    host.renderer.commandResults.push({
      type: "canvas-drawing",
      target: { type: "canvas-worker-transfer", width: 20, height: 20, displayPaced: false },
    });
    host.renderer.emit({ type: "resize", id: canvas.id, width: 20, height: 20 });
  };
  const screen = new Canvas();
  screen.onPaint(() => {}, recorded());
  screen.mount(host.renderer, "painting", host.environment);
  attach(screen);

  const printHost = new PrintHost();
  host.environment.mount(printHost);
  const paper = new Canvas();
  paper.onPaint(() => {}, recorded());
  printHost.printContent(new Box().child(paper));
  attach(paper);
  expect(options).toEqual([{ software: false }, { software: true }]);
  printHost.dispose();
  screen.dispose();
});

test("a thread that draws nothing refuses a Paint handler and never takes the surface", () => {
  const host = recordingEnvironment();
  const t = fakeThread();
  const thread: DrawingThread = { ...t.thread, unavailable: "No drawing here" };
  const canvas = new Canvas();
  expect(() => canvas.onPaint(() => {}, thread)).toThrow("No drawing here");
  // The window's thread says the same for a handler given none.
  const windowed = new Canvas();
  setWindowDrawing(windowed, thread);
  expect(() => windowed.onPaint(() => {})).toThrow("No drawing here");
  widgetKernel(canvas).mount(host.renderer, "refused", host.environment);
  for (const width of [200, 240])
    expect(() => {
      host.renderer.emit({ type: "resize", id: canvas.id, width, height: 100 });
    }).not.toThrow();
  expect(t.log).toEqual([]);
});

test("a picture on a window whose thread draws nothing is drawn by the host's picture thread", () => {
  const host = recordingEnvironment();
  const release = providePictureThread(pictureReplayThread());
  try {
    const t = fakeThread();
    const canvas = new Canvas();
    setWindowDrawing(canvas, { ...t.thread, unavailable: "No drawing here" });
    const picture: readonly PictureCommand[] = [{ op: "clear", args: ["#123456"] }];
    canvasPicture(canvas, picture);
    widgetKernel(canvas).mount(host.renderer, "shape", host.environment);
    host.renderer.commandResults.push({
      type: "canvas-drawing",
      target: { type: "drawing-command-stream", displayPaced: true },
    });
    host.renderer.emit({ type: "resize", id: canvas.id, width: 40, height: 30 });
    // The window's thread is never asked; the renderer gets the whole
    // picture and its commit.
    expect(t.log).toEqual([]);
    const actions = host.renderer.commands.flatMap((command) =>
      "action" in command ? [command.action] : [],
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: "drawing-picture",
        value: expect.objectContaining({ frame: 1, picture }),
      }),
    );
    expect(actions.at(-1)).toMatchObject({ type: "worker-frame-committed" });
    canvas.dispose();
  } finally {
    release();
  }
});
