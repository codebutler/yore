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
  let terminated = 0;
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
      terminate() {
        terminated++;
      },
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
  const [first, last] = canvases;
  first?.dispose();
  // The worker outlives a canvas while another still uses it, but not past
  // the desktop: taking the spawner out ends it at once (a native session
  // exits on it), and a canvas that lets go afterwards arms no linger.
  expect(terminated).toBe(0);
  providePainterWorkers(null);
  expect(terminated).toBe(1);
  const delays: (number | undefined)[] = [];
  const realSet = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms);
    return realSet(fn, ms);
  }) as typeof setTimeout;
  try {
    last?.dispose();
  } finally {
    globalThis.setTimeout = realSet;
  }
  expect(delays).not.toContain(30_000);
  expect(terminated).toBe(1);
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

test("a picture on a window with no drawing thread is drawn by the host's picture thread", () => {
  const host = recordingEnvironment();
  const release = providePictureThread(pictureReplayThread());
  try {
    const canvas = new Canvas();
    const picture: readonly PictureCommand[] = [{ op: "clear", args: ["#123456"] }];
    canvasPicture(canvas, picture);
    widgetKernel(canvas).mount(host.renderer, "shape", host.environment);
    host.renderer.commandResults.push({
      type: "canvas-drawing",
      target: { type: "drawing-command-stream", displayPaced: true },
    });
    host.renderer.emit({ type: "resize", id: canvas.id, width: 40, height: 30 });
    // The renderer gets the whole picture and its commit.
    const actions = host.renderer.commands.flatMap((command) =>
      "action" in command ? [command.action] : [],
    );
    const drawn = actions.find((action) => action.type === "drawing-picture");
    expect(drawn).toMatchObject({ type: "drawing-picture", value: { frame: 1, picture } });
    expect(actions.at(-1)).toMatchObject({ type: "worker-frame-committed" });
    canvas.dispose();
  } finally {
    release();
  }
});

/** A canvas in a box, on a renderer that keeps surfaces as the real ones do:
 *  a canvas has one, taken once, until a batch goes by without the canvas. */
async function holding(type: "canvas-worker-transfer" | "drawing-command-stream") {
  const { Box } = await import("./box.ts");
  const host = recordingEnvironment();
  const canvas = new Canvas();
  const parent = new Box().child(canvas);
  const other = new Box();
  const root = new Box().child(parent).child(other);
  const actions: string[] = [];
  let held = false;
  const { renderer } = host;
  const apply = renderer.apply.bind(renderer);
  renderer.apply = (tree, patches) => {
    apply(tree, patches);
    if (canvas.lifecycle !== "mounted") held = false;
  };
  const command = renderer.command.bind(renderer);
  renderer.command = (tree, c) => {
    if (c.type !== "canvas-surface") return command(tree, c);
    const action = c.action;
    actions.push(action.type);
    if (action.type === "begin-drawing") {
      if (held) throw new Error("Canvas: rendering control was already claimed");
      held = true;
      return {
        type: "canvas-drawing",
        target:
          type === "drawing-command-stream"
            ? { type, displayPaced: true }
            : { type, width: action.width, height: action.height, displayPaced: true },
      };
    }
    if (action.type === "drawing-picture" && !held) throw new Error("Canvas: no drawing stream");
    return { type: "none" };
  };
  /** Threads whose surfaces are told apart, with what each was sent. */
  const log: string[] = [];
  const events: DrawingSurfaceEvents[] = [];
  const thread: DrawingThread = {
    attach(_target, size, appearance, e) {
      events.push(e);
      log.push(`attach ${String(events.length)} ${String(size.width)}x${String(size.height)}`);
      frames.set(events.length, { size, appearance });
      return events.length;
    },
    resize: (surface, size) => log.push(`resize ${String(surface)} ${String(size.width)}`),
    picture: (surface, frame, picture) => {
      log.push(`picture ${String(surface)} steps=${String(picture.length)}`);
      const at = requiredFixtureValue(frames.get(surface), "an attached surface");
      const e = requiredFixtureValue(events[surface - 1], "its events");
      if (type === "drawing-command-stream") e.picture({ frame, ...at, picture });
      e.committed();
    },
    appearance: (surface) => log.push(`appearance ${String(surface)}`),
    detach: (surface) => log.push(`detach ${String(surface)}`),
    frame: (surface, frame) => log.push(`${frame.kind} ${String(surface)}`),
  };
  const frames = new Map<number, { size: DrawingSurfaceSize; appearance: DrawingAppearance }>();
  return {
    ...host,
    canvas,
    parent,
    other,
    root,
    actions,
    log,
    events,
    thread,
    mount() {
      const mounted = widgetKernel(root).mount(renderer, "holding", host.environment);
      renderer.emit({ type: "resize", id: canvas.id, width: 20, height: 20 });
      return () => {
        mounted.unmount();
        held = false;
      };
    },
    /** The microtasks after a change: the batch, then what waits on it. */
    async settle() {
      await Promise.resolve();
      host.scheduler.advance(0);
      await Promise.resolve();
    },
  };
}

const steps = (count: number): PictureCommand[] =>
  Array.from({ length: count }, () => ({ op: "clear", args: ["#123456"] }));

for (const type of ["canvas-worker-transfer", "drawing-command-stream"] as const) {
  test(`a picture taken off a window and put back shows again (${type})`, async () => {
    const s = await holding(type);
    const release = providePictureThread(s.thread);
    try {
      canvasPicture(s.canvas, steps(1));
      s.mount();
      expect(s.log).toEqual(["attach 1 20x20", "picture 1 steps=1"]);

      s.parent.remove(s.canvas);
      await s.settle();
      expect(s.log.splice(0)).toEqual(["attach 1 20x20", "picture 1 steps=1", "detach 1"]);
      canvasPicture(s.canvas, steps(2)); // Nowhere to show it yet.
      expect(s.log).toEqual([]);

      // It has the size it had, so a renderer may report none.
      s.parent.child(s.canvas);
      await s.settle();
      expect(s.log).toEqual(["attach 2 20x20", "picture 2 steps=2"]);
      s.renderer.emit({ type: "resize", id: s.canvas.id, width: 20, height: 20 });
      expect(s.log).toHaveLength(2);
      canvasPicture(s.canvas, steps(3));
      expect(s.log.at(-1)).toBe("picture 2 steps=3");

      s.root.dispose();
      expect(s.log.at(-1)).toBe("detach 2");
    } finally {
      release();
    }
  });

  test(`a picture shown the moment its canvas is back is drawn once (${type})`, async () => {
    const s = await holding(type);
    const release = providePictureThread(s.thread);
    try {
      canvasPicture(s.canvas, steps(1));
      s.mount();
      s.parent.remove(s.canvas);
      s.root.flush(); // The renderer drops it, all in one turn.
      s.parent.child(s.canvas);
      s.log.length = 0;
      canvasPicture(s.canvas, steps(2));
      await s.settle();
      expect(s.log).toEqual(["attach 2 20x20", "picture 2 steps=2"]);
      s.root.dispose();
    } finally {
      release();
    }
  });

  test(`a picture shows again when its whole window is mounted anew in one turn (${type})`, async () => {
    const s = await holding(type);
    const release = providePictureThread(s.thread);
    try {
      canvasPicture(s.canvas, steps(1));
      const unmount = s.mount();
      unmount();
      s.mount();
      await s.settle();
      expect(s.log.filter((line) => !line.startsWith("resize"))).toEqual([
        "attach 1 20x20",
        "picture 1 steps=1",
        "detach 1",
        "attach 2 20x20",
        "picture 2 steps=1",
      ]);
      s.root.dispose();
    } finally {
      release();
    }
  });

  test(`a canvas that only moves keeps its surface and is not drawn again (${type})`, async () => {
    const s = await holding(type);
    const release = providePictureThread(s.thread);
    try {
      canvasPicture(s.canvas, steps(1));
      s.mount();
      s.log.length = 0;
      s.other.child(s.canvas);
      await s.settle();
      s.other.remove(s.canvas);
      s.parent.child(s.canvas);
      await s.settle();
      expect(s.log).toEqual([]);
      // A picture given between the two parents is drawn once it is back.
      s.parent.remove(s.canvas);
      canvasPicture(s.canvas, steps(2));
      s.other.child(s.canvas);
      await s.settle();
      expect(s.log).toEqual(["picture 1 steps=2"]);
      expect(s.actions.filter((action) => action === "begin-drawing")).toHaveLength(1);
      s.root.dispose();
    } finally {
      release();
    }
  });

  test(`a program's Paint handler paints a canvas put back, from its own thread (${type})`, async () => {
    const s = await holding(type);
    const paints: CanvasPaintEvent[] = [];
    const updates: CanvasUpdateEvent[] = [];
    s.canvas.onUpdate((e) => updates.push(e));
    s.canvas.onPaint((e) => paints.push(e), s.thread);
    s.mount();
    s.events[0]?.idle();
    s.canvas.animate(true);
    s.events[0]?.idle(); // Update ran: its Paint is under way when the canvas goes.
    expect([updates.length, paints.length]).toEqual([1, 2]);

    s.parent.remove(s.canvas);
    await s.settle();
    s.scheduler.advance(1000);
    // Late answers about the surface it had, and nothing asked of a canvas away.
    s.events[0]?.committed();
    s.events[0]?.idle();
    expect([updates.length, paints.length]).toEqual([1, 2]);

    s.parent.child(s.canvas);
    await s.settle();
    expect(s.log).toEqual(["attach 1 20x20", "detach 1", "attach 2 20x20"]);
    // The animation goes on, with no jump over the time away.
    expect(updates.map((e) => e.elapsed)).toEqual([0, 0]);
    s.events[1]?.idle();
    expect(paints).toHaveLength(3);
    s.root.dispose();
  });

  test(`a painter worker outlives its canvas's time off a window (${type})`, async () => {
    const { canvasPainting } = await import("./canvas.ts");
    const s = await holding(type);
    let ended = 0;
    canvasPainting(s.canvas).remote(s.thread, () => ended++);
    s.mount();
    s.parent.remove(s.canvas);
    await s.settle();
    s.parent.child(s.canvas);
    await s.settle();
    expect(s.log).toEqual(["attach 1 20x20", "paint 1", "detach 1", "attach 2 20x20", "paint 2"]);
    expect(ended).toBe(0);
    s.root.dispose();
    expect(ended).toBe(1);
  });
}

test("whenPainted settles when the canvas is taken out before its Paint is done", async () => {
  const s = await holding("canvas-worker-transfer");
  s.canvas.onPaint(() => {}, s.thread);
  s.mount(); // Its first Paint is under way.
  let settled = 0;
  void s.canvas.whenPainted().then(() => settled++);
  await s.settle();
  expect(settled).toBe(0);
  s.parent.remove(s.canvas);
  await s.settle();
  expect(settled).toBe(1);

  // Asked while it is out: it waits for the Paint it gets once it is back.
  void s.canvas.whenPainted().then(() => settled++);
  await s.settle();
  expect(settled).toBe(1);
  s.parent.child(s.canvas);
  await s.settle();
  s.events[1]?.committed();
  s.events[1]?.idle();
  s.scheduler.advance(100);
  await s.settle();
  expect(settled).toBe(2);
  s.root.dispose();
});

test("a canvas's surface is let go even when the batch without it fails", async () => {
  const s = await holding("canvas-worker-transfer");
  s.canvas.onPaint(() => {}, s.thread);
  s.mount();
  const { renderer } = s;
  const apply = renderer.apply.bind(renderer);
  renderer.apply = () => {
    throw new Error("the renderer refused it");
  };
  const microtask = globalThis.queueMicrotask;
  const queued: (() => void)[] = [];
  globalThis.queueMicrotask = (run) => void queued.push(run);
  try {
    s.parent.remove(s.canvas);
    expect(queued).toHaveLength(1);
    expect(() => {
      queued[0]?.();
    }).toThrow("the renderer refused it");
  } finally {
    globalThis.queueMicrotask = microtask;
    renderer.apply = apply;
  }
  expect(s.log).toEqual(["attach 1 20x20", "detach 1"]);
  s.root.dispose();
});
