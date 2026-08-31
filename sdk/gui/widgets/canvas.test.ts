import { expect, test } from "bun:test";
import { RecordingRenderer } from "../retained.ts";
import { RCanvas } from "./canvas.ts";
import { rRgb } from "./widget.ts";

test("Canvas retains sectors, ordered dither, and text as closed scene data", () => {
  const ink = rRgb(24, 72, 144);
  const paper = rRgb(250, 250, 248);
  const canvas = new RCanvas()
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
  const canvas = new RCanvas();
  let size = { width: 0, height: 0 };
  canvas.onResize(({ width, height }) => {
    size = { width, height };
    canvas.backing(width, height);
  });
  canvas.mount(renderer, "canvas-resize");

  renderer.emit({ type: "resize", id: canvas.id, width: 480, height: 270 });

  expect(size).toEqual({ width: 480, height: 270 });
  expect(canvas.state.content.canvasScene).toMatchObject({ width: 480, height: 270 });
  canvas.dispose();
});
