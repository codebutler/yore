import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import type {
  DrawingAppearance,
  DrawingSurfaceEvents,
  DrawingSurfaceSize,
  DrawingThread,
} from "../../../platform/drawing/thread.ts";
import { Canvas, type CanvasPaintEvent, type CanvasUpdateEvent } from "./canvas.ts";

function fakeThread() {
  const log: string[] = [];
  let events: DrawingSurfaceEvents | null = null;
  const thread: DrawingThread = {
    attach(_transfer, size: DrawingSurfaceSize, appearance: DrawingAppearance, e) {
      events = e;
      log.push(`attach ${size.width}x${size.height}@${size.density} ${appearance.colorScheme}`);
      return 7;
    },
    resize: (surface, size) => log.push(`resize ${surface} ${size.width}x${size.height}`),
    picture: (surface, frame, picture) =>
      log.push(`picture ${surface} frame=${frame} steps=${picture.length}`),
    appearance: (surface, a) => log.push(`appearance ${surface} ${a.colorScheme}`),
    detach: (surface) => log.push(`detach ${surface}`),
  };
  return {
    thread,
    log,
    /** The thread finished a piece of work (an event handler ran). */
    idle: () => events!.idle(),
    committed: () => events!.committed(),
  };
}

function setup(displayPaced: boolean) {
  const host = recordingEnvironment();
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
  canvas.mount(host.renderer, "painting", host.environment);
  host.renderer.commandResults.push(
    { type: "canvas-client-box", box: { width: 200, height: 100, dpr: 2 } },
    {
      type: "canvas-transfer",
      transfer: { type: "canvas-worker-transfer", width: 400, height: 200, displayPaced },
    },
  );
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
  expect(s.paints[0]!.painter.width).toBe(200);
  expect(s.paints[0]!.painter.height).toBe(100);
  expect(s.paints[0]!.painter.density).toBe(2);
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

test("animating: Update runs first, Paint once the thread is done with it", () => {
  const s = setup(false);
  s.t.idle(); // the first Paint
  s.canvas.animate(true);
  expect(s.updates).toHaveLength(1);
  expect(s.updates[0]!.elapsed).toBe(0);
  expect(s.paints).toHaveLength(1);
  s.t.idle(); // Update done → Paint
  expect(s.paints).toHaveLength(2);
  s.t.idle(); // Paint done → the page's clock schedules the next frame
  s.scheduler.advance(16);
  expect(s.updates).toHaveLength(2);
  expect(s.updates[1]!.elapsed).toBeGreaterThan(0);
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

test("a picture (a PictureBox's pen drawing) is drawn whole in the thread, again on a theme change", async () => {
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
