import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Canvas } from "./canvas.ts";
import { rgbColor } from "./widget.ts";

test("Canvas retains sectors, ordered dither, and text as closed scene data", () => {
  const ink = rgbColor(24, 72, 144);
  const paper = rgbColor(250, 250, 248);
  const canvas = new Canvas()
    .backing(320, 240)
    .resolution("device")
    .scene([
      {
        type: "sector",
        center: [160, 120],
        innerRadius: 32,
        outerRadius: 96,
        startAngle: 0,
        endAngle: Math.PI / 2,
        fill: ink,
        dither: { density: 0.625, surface: paper },
        stroke: paper,
        strokeWidth: 1.5,
        fillOpacity: 0.45,
      },
      {
        type: "text",
        at: [160, 120],
        text: "Documents",
        color: ink,
        size: 14,
        family: "display",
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
              fillOpacity: 0.45,
            },
            { type: "text", text: "Documents", family: "display", align: "center" },
          ],
        },
      },
    },
  });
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

test("Canvas claims imperative drawing through renderer commands", () => {
  const renderer = new RecordingRenderer();
  const context = {} as OffscreenCanvasRenderingContext2D;
  const canvas = new Canvas({ willReadFrequently: true }).backing(160, 90);
  renderer.commandResults.push(
    { type: "canvas-context", context },
    { type: "none" },
    { type: "canvas-client-box", box: { width: 320, height: 180, dpr: 2 } },
    { type: "canvas-style", value: "10 20 30" },
  );
  canvas.mount(renderer, "imperative-canvas");

  expect(canvas.ctx()).toBe(context);
  expect(canvas.clientBox()).toEqual({ width: 320, height: 180, dpr: 2 });
  expect(canvas.computedStyle("--c-accent")).toBe("10 20 30");
  expect(renderer.commands).toEqual([
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "context", willReadFrequently: true },
    },
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "set-backing", width: 160, height: 90 },
    },
    { type: "canvas-surface", id: canvas.id, action: { type: "client-box" } },
    {
      type: "canvas-surface",
      id: canvas.id,
      action: { type: "computed-style", property: "--c-accent" },
    },
  ]);
  canvas.dispose();
});

test("Canvas retains native-boundary metadata and dynamic cursors as typed state", () => {
  const canvas = new Canvas()
    .controlId("guest-screen")
    .capturesInput()
    .noDrag()
    .cursorImage("data:image/png;base64,AAAA", [3, 5]);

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
