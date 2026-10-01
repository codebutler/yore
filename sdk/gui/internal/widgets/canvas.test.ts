import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Canvas } from "./canvas.ts";
import { accentColor, rgbColor } from "./widget.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { CanvasBackingCommittedError } from "../../../platform/renderer/canvas-surface-contract.ts";
import {
  canvasBlitTarget,
  canvasCameraSurface,
  canvasClientBox,
  canvasMeasureText,
  canvasPixelEditor,
  canvasSkiaSurface,
  claimCanvasSkia,
  canvasResolution,
  canvasScene,
  colorPaint,
  commitCanvasWorkerFrame,
  mirrorWindowOnCanvas,
  onCanvasWorkerFrameDue,
  stopCanvasMirror,
  transferCanvasToWorker,
} from "../../canvas-surface.ts";

test("Canvas retains sectors, ordered dither, and text as closed scene data", () => {
  const ink = accentColor(0.8);
  const paper = rgbColor(250, 250, 248);
  const canvas = canvasScene(canvasResolution(new Canvas().backing(320, 240), "device"), [
    {
      type: "sector",
      center: [160, 120],
      innerRadius: 32,
      outerRadius: 96,
      startAngle: 0,
      endAngle: Math.PI / 2,
      fill: colorPaint(ink),
      dither: { density: 0.625, surface: colorPaint(paper) },
      stroke: colorPaint(paper),
      strokeWidth: 1.5,
      fillOpacity: 0.45,
    },
    {
      type: "rectangle",
      origin: [20, 20],
      size: [240, 36],
      fill: colorPaint(paper),
      stroke: colorPaint(ink),
      strokeWidth: 1,
    },
    {
      type: "text",
      at: [160, 120],
      text: "Documents",
      color: colorPaint(ink),
      size: 14,
      family: "display",
      weight: "bold",
      align: "center",
    },
  ]);

  expect(canvas.snapshot()).toMatchObject({
    kind: "canvas",
    state: {
      content: {
        canvasScene: {
          width: 320,
          height: 240,
          resolution: "device",
          primitives: [
            {
              type: "sector",
              innerRadius: 32,
              outerRadius: 96,
              dither: { density: 0.625 },
              fill: { token: "accent", opacity: 0.8 },
              fillOpacity: 0.45,
            },
            { type: "rectangle", stroke: { token: "accent", opacity: 0.8 } },
            {
              type: "text",
              text: "Documents",
              family: "display",
              weight: "bold",
              align: "center",
            },
          ],
        },
      },
    },
  });
});

test("device-resolution scenes keep CSS backing and scene size in one content snapshot", () => {
  const canvas = canvasScene(canvasResolution(new Canvas(), "device").backing(320, 240), [
    { type: "circle", center: [160, 120], radius: 40, fill: colorPaint(rgbColor(0, 0, 0)) },
  ]);

  expect(canvas.snapshot().state.content).toMatchObject({
    canvasScene: { width: 320, height: 240, resolution: "device" },
    canvasSurface: { width: 320, height: 240, fixed: true },
  });
  canvas.dispose();
});

test("Canvas routes semantic resize samples without exposing a rendering context", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  let size = { width: 0, height: 0 };
  canvas.onResize(({ width, height }) => {
    size = { width, height };
    canvas.backing(width, height);
  });
  canvas.mount(renderer, "canvas-resize");

  renderer.emit({ type: "resize", id: canvas.id, width: 480, height: 270 });

  expect(size).toEqual({ width: 480, height: 270 });
  expect(canvas.state.content.canvasSurface).toMatchObject({
    width: 480,
    height: 270,
    fixed: true,
  });
  canvas.dispose();
});

test("Canvas claims narrow pixel blitting through renderer commands", () => {
  const renderer = new RecordingRenderer();
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as CanvasPixels;
  const canvas = new Canvas().backing(160, 90);
  renderer.commandResults.push(
    { type: "none" },
    { type: "none" },
    { type: "canvas-client-box", box: { width: 320, height: 180, dpr: 2 } },
  );
  canvas.mount(renderer, "imperative-canvas");

  canvasBlitTarget(canvas).blitPixels(pixels, 0, 0);
  canvasBlitTarget(canvas).blitPixels(pixels, 0, 0, undefined, { width: 320, height: 180 });
  expect(canvasClientBox(canvas)).toEqual({ width: 320, height: 180, dpr: 2 });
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
    { type: "canvas-surface", id: canvas.id, action: { type: "client-box" } },
  ]);
  canvas.dispose();
});

test("Canvas exposes Paint operations as a closed pixel-editor capability", () => {
  const renderer = new RecordingRenderer();
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) } satisfies CanvasPixels;
  const canvas = new Canvas().backing(32, 24);
  renderer.commandResults.push(
    { type: "none" },
    { type: "none" },
    { type: "none" },
    { type: "canvas-color", color: "#112233" },
    { type: "canvas-pixels", pixels },
    { type: "none" },
    { type: "none" },
    {
      type: "canvas-image",
      image: { type: "image", src: "data:image/png;base64,AA==", width: 32, height: 24 },
    },
  );
  canvas.mount(renderer, "pixel-editor");
  const editor = canvasPixelEditor(canvas);
  editor.fill("#ffffff");
  editor.stampLine(1, 2, 3, 4, "#000000", 1);
  editor.strokeRect(1, 2, 3, 4, "#000000", 1);
  expect(editor.pickColor(0, 0)).toBe("#112233");
  expect(editor.readPixels()).toBe(pixels);
  editor.clear();
  editor.overlayPixels(pixels);
  expect(editor.snapshot().width).toBe(32);
  expect(renderer.commands.map((command) => command.action.type)).toEqual([
    "pixel-fill",
    "pixel-stamp-line",
    "pixel-stroke-rect",
    "pixel-pick-color",
    "pixel-read",
    "pixel-clear",
    "pixel-overlay",
    "pixel-snapshot",
  ]);
  canvas.dispose();
});

test("Canvas routes text metrics and camera overlays through closed commands", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  renderer.commandResults.push({ type: "canvas-text-width", width: 137.25 }, { type: "none" });
  canvas.mount(renderer, "semantic-canvas");

  expect(canvasMeasureText(canvas, "MINES", 20, "display", "bold")).toBe(137.25);
  canvasCameraSurface(canvas).overlay(colorPaint(accentColor(0.35)), "screen", {
    step: 2,
    height: 1,
  });
  expect(renderer.commands.map((command) => command.action)).toEqual([
    {
      type: "measure-text",
      text: "MINES",
      size: 20,
      family: "display",
      weight: "bold",
    },
    {
      type: "camera-overlay",
      color: { token: "accent", opacity: 0.35 },
      composite: "screen",
      scanlines: { step: 2, height: 1 },
    },
  ]);
  canvas.dispose();
});

test("a camera surface's text grid is one closed command", () => {
  const renderer = new RecordingRenderer();
  const canvas = new Canvas();
  renderer.commandResults.push({ type: "none" });
  canvas.mount(renderer, "semantic-canvas");
  const grid = {
    lines: ["@@..", ".@@."],
    cellWidth: 8.4,
    cellHeight: 11.9,
    size: 14,
    color: colorPaint(accentColor()),
    background: colorPaint(accentColor(0)),
  };
  canvasCameraSurface(canvas).textGrid(grid);
  expect(renderer.commands.map((command) => command.action)).toEqual([
    { type: "camera-text", grid },
  ]);
  canvas.dispose();
});

test("Canvas retains native-boundary metadata and dynamic cursors as typed state", () => {
  const canvas = new Canvas()
    .controlId("guest-screen")
    .capturesInput()
    .noDrag()
    .cursorImage("data:image/png;base64,AAAA", 3, 5);

  expect(canvas.state.content.elementId).toBe("guest-screen");
  expect(canvas.state.semantics.capturesInput).toBe(true);
  expect(canvas.state.interactions.dragBlock).toBe(true);
  expect(canvas.state.paint.cursor).toEqual({
    image: "data:image/png;base64,AAAA",
    hotspot: [3, 5],
    fallback: "default",
  });
});

test("Canvas retains engine focus policy without exposing its native element", () => {
  const canvas = new Canvas().keepFocused().capturesInput();

  expect(canvas.snapshot()).toMatchObject({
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
  canvas.mount(renderer, "worker-canvas");

  // Only a worker surface has frames the main thread cannot see.
  expect(() => commitCanvasWorkerFrame(canvas)).toThrow();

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
  canvas.mount(renderer, "worker-frame-callback");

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
  canvas.mount(renderer, "window-mirror");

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
  expect(canvas.state.content.canvasSurface?.opaque ?? false).toBe(false);
  canvas.opaque();
  expect(canvas.state.content.canvasSurface).toMatchObject({ opaque: true });
  canvas.opaque(false);
  expect(canvas.state.content.canvasSurface).toMatchObject({ opaque: false });
});

test("Canvas borrows an exact host-owned CanvasKit surface receipt", () => {
  const renderer = new RecordingRenderer();
  const receipt = Object.freeze({
    type: "canvaskit-surface" as const,
    kit: {} as never,
    surface: {} as never,
    current: () => true,
    present: () => {},
  });
  const canvas = claimCanvasSkia(new Canvas().backing(32, 24));
  renderer.commandResults.push({ type: "canvas-skia-surface", receipt });
  canvas.mount(renderer, "skia-surface");
  expect(canvas.state.content.canvasSurface?.profile).toBe("skia");
  expect(canvasSkiaSurface(canvas)).toBe(receipt);
  expect(renderer.commands.at(-1)).toEqual({
    type: "canvas-surface",
    id: canvas.id,
    action: { type: "borrow-skia-surface" },
  });
  canvas.dispose();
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
  const canvas = claimCanvasSkia(new Canvas().backing(4, 3));
  canvas.mount(renderer, "committed-backing-cleanup-failure");

  expect(() => canvas.backing(8, 6)).toThrow(CanvasBackingCommittedError);
  expect(canvas.state.content.canvasSurface).toMatchObject({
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
  canvas.mount(renderer, "rejected-backing");

  expect(() => canvas.backing(8, 6)).toThrow("allocation failed");
  expect(canvas.state.content.canvasSurface).toMatchObject({ width: 4, height: 3, fixed: true });
  canvas.dispose();
});

test("an unclaimed canvas takes one profile, lazily, and keeps it", () => {
  const canvas = new Canvas();
  expect(canvas.state.content.canvasSurface?.profile).toBe("unclaimed");
  canvasPixelEditor(canvas);
  expect(canvas.state.content.canvasSurface?.profile).toBe("pixel");
  expect(() => canvasBlitTarget(canvas)).toThrow("already claimed");
  expect(() => claimCanvasSkia(canvas)).toThrow("already claimed");
  canvas.dispose();
});

test("Canvas fails an uncertain worker transfer closed", () => {
  const renderer = new RecordingRenderer();
  const worker = new Canvas();
  worker.mount(renderer, "failed-worker-claim");
  expect(() => transferCanvasToWorker(worker, 4, 4)).toThrow("no canvas transfer");
  expect(worker.state.content.canvasSurface).toMatchObject({
    profile: "worker",
    fixed: true,
    width: 4,
    height: 4,
  });
  expect(() => transferCanvasToWorker(worker, 4, 4)).toThrow("already claimed");
  expect(() => worker.backing(8, 8)).toThrow("owned by the worker");
  worker.dispose();
});
