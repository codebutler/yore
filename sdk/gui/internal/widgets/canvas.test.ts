import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Canvas } from "./canvas.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { CanvasBackingCommittedError } from "../../../platform/renderer/canvas-surface-contract.ts";
import {
  canvasBlitTarget,
  canvasDrawing,
  claimCanvasDrawing,
  commitCanvasWorkerFrame,
  mirrorWindowOnCanvas,
  onCanvasWorkerFrameDue,
  setCanvasTextInputArea,
  stopCanvasMirror,
  transferCanvasToWorker,
} from "../../canvas-surface.ts";

test("Canvas routes semantic resize samples without exposing a rendering context", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  let size = { width: 0, height: 0 };
  canvas.onResize(({ width, height }) => {
    size = { width, height };
    canvas.backing(width, height);
  });
  widgetKernel(canvas).mount(renderer, "canvas-resize");

  renderer.emit({ type: "resize", id: canvas.id, width: 480, height: 270 });

  expect(size).toEqual({ width: 480, height: 270 });
  expect(widgetKernel(canvas).state.content.canvasSurface).toMatchObject({
    width: 480,
    height: 270,
    fixed: true,
  });
  canvas.dispose();
});

test("Canvas exposes committed text and composition as one semantic input stream", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  const received: unknown[] = [];
  canvas.onTextInput((input) => received.push(input));
  widgetKernel(canvas).mount(renderer, "canvas-text-input");

  renderer.emit({
    type: "text-input",
    id: canvas.id,
    input: { type: "preedit", text: "に", start: 1, length: 0 },
  });
  renderer.emit({ type: "text-input", id: canvas.id, input: { type: "cancel-composition" } });
  renderer.emit({ type: "text-input", id: canvas.id, input: { type: "text", text: "日" } });

  expect(received).toEqual([
    { type: "preedit", text: "に", start: 1, length: 0 },
    { type: "cancel-composition" },
    { type: "text", text: "日" },
  ]);
  expect(widgetKernel(canvas).state.interactions.textInput).toBe(true);
  renderer.commandResults.push({ type: "none" }, { type: "none" });
  setCanvasTextInputArea(canvas, {
    editable: true,
    composing: true,
    caret: { left: 48, top: 96, width: 12, height: 20 },
  });
  setCanvasTextInputArea(canvas, null);
  expect(renderer.commands).toEqual([
    {
      type: "canvas-surface",
      id: canvas.id,
      action: {
        type: "set-text-input-area",
        area: {
          editable: true,
          composing: true,
          caret: { left: 48, top: 96, width: 12, height: 20 },
        },
      },
    },
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "set-text-input-area", area: null },
    },
  ]);
  canvas.dispose();
  // Updates after disposal are dropped safely.
  expect(() => {
    setCanvasTextInputArea(canvas, null);
  }).not.toThrow();
});

test("Canvas claims narrow pixel blitting through renderer commands", () => {
  const renderer = new RecordingRenderer();
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as CanvasPixels;
  const canvas = new Canvas().backing(160, 90);
  renderer.commandResults.push({ type: "none" }, { type: "none" });
  widgetKernel(canvas).mount(renderer, "imperative-canvas");

  canvasBlitTarget(canvas).blitPixels(pixels, 0, 0);
  canvasBlitTarget(canvas).blitPixels(pixels, 0, 0, undefined, { width: 320, height: 180 });
  expect(renderer.commands).toEqual([
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "blit-pixels", data: pixels, x: 0, y: 0 },
    },
    {
      type: "canvas-surface",
      id: canvas.id,
      action: {
        type: "blit-pixels",
        data: pixels,
        x: 0,
        y: 0,
        destWidth: 320,
        destHeight: 180,
      },
    },
  ]);
  canvas.dispose();
});

test("late guest frames are dropped after their Canvas is disposed", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas().backing(1, 1);
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as CanvasPixels;
  widgetKernel(canvas).mount(renderer, "late-guest-frame");
  const blit = canvasBlitTarget(canvas);
  canvas.dispose();

  expect(() => {
    blit.blitPixels(pixels, 0, 0);
  }).not.toThrow();
  expect(renderer.commands).toHaveLength(0);
});

test("Canvas retains native-boundary metadata and dynamic cursors as typed state", () => {
  const canvas = new Canvas()
    .controlId("guest-screen")
    .capturesInput()
    .noDrag()
    .cursorImage("data:image/png;base64,AAAA", 3, 5);

  expect(widgetKernel(canvas).state.content.elementId).toBe("guest-screen");
  expect(widgetKernel(canvas).state.semantics.capturesInput).toBe(true);
  expect(widgetKernel(canvas).state.interactions.dragBlock).toBe(true);
  expect(widgetKernel(canvas).state.paint.cursor).toEqual({
    image: "data:image/png;base64,AAAA",
    hotspot: [3, 5],
    fallback: "default",
  });
});

test("Canvas retains engine focus policy without exposing its native element", () => {
  const canvas = new Canvas().keepFocused().capturesInput();

  expect(widgetKernel(canvas).snapshot()).toMatchObject({
    state: {
      content: { canvasSurface: { refocusWithinWindow: true } },
      semantics: { capturesInput: true },
    },
  });
});

test("Canvas reports a worker-drawn frame as a commit the renderer can resample", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  const transfer = {
    type: "canvas-worker-transfer" as const,
    width: 64,
    height: 48,
    displayPaced: true,
  };
  renderer.commandResults.push({ type: "canvas-transfer", transfer }, { type: "none" });
  widgetKernel(canvas).mount(renderer, "worker-canvas");

  // Only a worker surface has frames the main thread cannot see.
  expect(() => {
    commitCanvasWorkerFrame(canvas);
  }).toThrow();

  transferCanvasToWorker(canvas, 64, 48);
  commitCanvasWorkerFrame(canvas);
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "worker-frame-committed" },
  });
  canvas.dispose();
});

test("Canvas forwards each renderer frame callback to onWorkerFrameDue", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  let due = 0;
  onCanvasWorkerFrameDue(canvas, () => due++);
  widgetKernel(canvas).mount(renderer, "worker-frame-callback");

  renderer.emit({ type: "canvas-worker-frame", id: canvas.id });
  renderer.emit({ type: "canvas-worker-frame", id: canvas.id });

  expect(due).toBe(2);
  canvas.dispose();
});

test("Canvas mirrors another window by frame identity and releases it", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  renderer.commandResults.push(
    { type: "canvas-mirror", width: 240, height: 120 },
    { type: "none" },
    { type: "canvas-mirror", width: 0, height: 0 },
  );
  widgetKernel(canvas).mount(renderer, "window-mirror");

  expect(mirrorWindowOnCanvas(canvas, 7 as never, 240, 160)).toEqual({ width: 240, height: 120 });
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "mirror-window", frameId: 7, maxWidth: 240, maxHeight: 160 },
  });
  stopCanvasMirror(canvas);
  expect(renderer.commands.at(-1)).toMatchObject({ action: { type: "stop-mirror" } });
  // A window the renderer cannot mirror (hosts off, gone) reports null.
  expect(mirrorWindowOnCanvas(canvas, 7 as never, 240, 160)).toBeNull();
  canvas.dispose();
});

test("Canvas declares itself opaque as retained surface state", () => {
  const canvas = new Canvas();
  expect(widgetKernel(canvas).state.content.canvasSurface?.opaque ?? false).toBe(false);
  canvas.opaque();
  expect(widgetKernel(canvas).state.content.canvasSurface).toMatchObject({ opaque: true });
  canvas.opaque(false);
  expect(widgetKernel(canvas).state.content.canvasSurface).toMatchObject({ opaque: false });
});

test("Canvas records Painter commands and expires the painter after the callback", () => {
  const renderer = new RecordingRenderer();
  const canvas = claimCanvasDrawing(new Canvas().backing(32, 24));
  widgetKernel(canvas).mount(renderer, "drawing");
  const drawing = canvasDrawing(canvas);
  let expired: (() => void) | undefined;
  drawing.paint((p) => {
    p.clear();
    expired = () => {
      p.clear();
    };
  });
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "draw", commands: [{ op: "clear", color: null }] },
  });
  expect(() => {
    requiredFixtureValue(
      expired,
      "Canvas records Painter commands and expires the painter after the callback requires expired",
    )();
  }).toThrow();
  canvas.dispose();
  expect(() => drawing.readPixels()).toThrow("not mounted");
});

test("Canvas retains dimensions when renderer cleanup fails after backing commit", () => {
  const renderer = new RecordingRenderer();
  const originalCommand = renderer.command.bind(renderer);
  renderer.command = (tree, command) => {
    if (command.type === "canvas-surface" && command.action.type === "set-backing") {
      throw new CanvasBackingCommittedError(
        command.action.width,
        command.action.height,
        new Error("old surface cleanup failed"),
      );
    }
    return originalCommand(tree, command);
  };
  const canvas = claimCanvasDrawing(new Canvas().backing(4, 3));
  widgetKernel(canvas).mount(renderer, "committed-backing-cleanup-failure");

  expect(() => canvas.backing(8, 6)).toThrow(CanvasBackingCommittedError);
  expect(widgetKernel(canvas).state.content.canvasSurface).toMatchObject({
    width: 8,
    height: 6,
    fixed: true,
  });
  canvas.dispose();
});

test("Canvas rolls its backing back when the renderer rejects an allocation", () => {
  const renderer = new RecordingRenderer();
  const originalCommand = renderer.command.bind(renderer);
  renderer.command = (tree, command) => {
    if (command.type === "canvas-surface" && command.action.type === "set-backing")
      throw new Error("allocation failed");
    return originalCommand(tree, command);
  };
  const canvas = new Canvas().backing(4, 3);
  canvasBlitTarget(canvas);
  widgetKernel(canvas).mount(renderer, "rejected-backing");

  expect(() => canvas.backing(8, 6)).toThrow("allocation failed");
  expect(widgetKernel(canvas).state.content.canvasSurface).toMatchObject({
    width: 4,
    height: 3,
    fixed: true,
  });
  canvas.dispose();
});

test("an unclaimed canvas takes one profile, lazily, and keeps it", () => {
  const canvas = new Canvas();
  expect(widgetKernel(canvas).state.content.canvasSurface?.profile).toBe("unclaimed");
  claimCanvasDrawing(canvas);
  expect(widgetKernel(canvas).state.content.canvasSurface?.profile).toBe("drawing");
  expect(() => canvasBlitTarget(canvas)).toThrow("already claimed");
  canvas.dispose();
});

test("Canvas fails an uncertain worker transfer closed", () => {
  const renderer = new RecordingRenderer();
  const worker = new Canvas();
  widgetKernel(worker).mount(renderer, "failed-worker-claim");
  expect(() => transferCanvasToWorker(worker, 4, 4)).toThrow("no canvas transfer");
  expect(widgetKernel(worker).state.content.canvasSurface).toMatchObject({
    profile: "worker",
    fixed: true,
    width: 4,
    height: 4,
  });
  expect(() => transferCanvasToWorker(worker, 4, 4)).toThrow("already claimed");
  expect(() => worker.backing(8, 8)).toThrow("owned by the worker");
  worker.dispose();
});
