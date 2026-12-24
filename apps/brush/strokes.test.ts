import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import {
  canvasDrawing,
  claimCanvasDrawing,
  type CanvasDrawing,
} from "../../sdk/gui/canvas-surface.ts";
import { executeCanvasDrawing } from "../../sdk/platform/renderer/canvas-drawing.ts";
import type { BrushDraft } from "./brush-window.ts";
import {
  applyStroke,
  decodeBrushImage,
  encodeBrushSurface,
  fillPicture,
  pickBrushColor,
  readBrushPixels,
  sharedPart,
} from "./strokes.ts";

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});

function surface(width = 16, height = 12) {
  const value = requiredFixtureValue(
    kit.MakeSurface(width, height),
    "apps/brush/strokes.test.ts requires kit.MakeSurface(width, height)",
  );
  let presentations = 0;
  const canvas = claimCanvasDrawing(new Canvas().backing(width, height));
  const renderer = new RecordingRenderer();
  renderer.command = (_tree, command) => {
    if (command.type !== "canvas-surface") throw new Error("Unexpected command");
    return executeCanvasDrawing(kit, value, command.action, () => {
      presentations++;
    });
  };
  canvas.mount(renderer, "brush");
  return {
    receipt: canvasDrawing(canvas),
    value,
    presentations: () => presentations,
    dispose() {
      canvas.dispose();
      value.dispose();
    },
  };
}

function draft(tool: string): BrushDraft {
  return {
    tool,
    color: "#123456",
    size: 3,
    points: [
      { x: 1, y: 2 },
      { x: 4, y: 5 },
    ],
    start: { x: 2, y: 3 },
    end: { x: 8, y: 9 },
    point: { x: 6, y: 7 },
  };
}

function coloredPixels(target: CanvasDrawing): readonly string[] {
  const pixels = readBrushPixels(target);
  const result: string[] = [];
  for (let y = 0; y < pixels.height; y++) {
    for (let x = 0; x < pixels.width; x++) {
      const offset = (y * pixels.width + x) * 4;
      if (pixels.data[offset + 3] !== 0) result.push(`${String(x)},${String(y)}`);
    }
  }
  return result;
}

test("Brush point stamps retain the exact filled-square pixel footprint", () => {
  const threeByThree = ["3,3", "4,3", "5,3", "3,4", "4,4", "5,4", "3,5", "4,5", "5,5"];
  const pencil = surface(9, 9);
  applyStroke({ ...draft("pencil"), points: [{ x: 4, y: 4 }], size: 7 }, pencil.receipt);
  expect(coloredPixels(pencil.receipt)).toEqual(["4,4"]);
  pencil.dispose();

  const brush = surface(9, 9);
  applyStroke({ ...draft("brush"), points: [{ x: 4, y: 4 }], size: 3 }, brush.receipt);
  expect(coloredPixels(brush.receipt)).toEqual(threeByThree);
  brush.dispose();

  const line = surface(9, 9);
  applyStroke(
    {
      ...draft("line"),
      start: { x: 4, y: 4 },
      end: { x: 4, y: 4 },
      size: 3,
    },
    line.receipt,
  );
  expect(coloredPixels(line.receipt)).toEqual(threeByThree);
  line.dispose();
});

test("Brush replays every drawing tool through real CanvasKit primitives", () => {
  const target = surface();
  target.value.getCanvas().clear(kit.WHITE);
  for (const tool of ["pencil", "brush", "eraser", "line", "rect", "ellipse", "fill"])
    applyStroke(
      tool === "fill" ? { ...draft(tool), point: { x: 15, y: 11 }, points: [] } : draft(tool),
      target.receipt,
    );
  expect(target.presentations()).toBe(7);
  expect(pickBrushColor(target.receipt, 6, 7)).toBe("#123456");
  applyStroke({ ...draft("clear"), color: "#abcdef" }, target.receipt);
  expect(pickBrushColor(target.receipt, 6, 7)).toBe("#abcdef");
  target.dispose();
});

test("Brush's legacy PNG data URL codec round-trips through CanvasKit", async () => {
  const source = surface(3, 2);
  source.value.getCanvas().clear(kit.parseColorString("#336699"));
  const dataURL = encodeBrushSurface(source.receipt);
  expect(dataURL.startsWith("data:image/png;base64,")).toBe(true);
  const image = decodeBrushImage(source.receipt, dataURL);
  expect([image.width, image.height]).toEqual([3, 2]);

  const destination = surface(3, 2);
  applyStroke({ ...draft("image"), dataURL }, destination.receipt);
  await Promise.resolve();
  expect(Array.from(readBrushPixels(destination.receipt).data.slice(0, 4))).toEqual([
    51, 102, 153, 255,
  ]);
  source.dispose();
  destination.dispose();
});

test("a fill is the same on the shared part, wherever it begins and leaves it", () => {
  const board = { width: 8, height: 6 };
  const box = (
    target: ReturnType<typeof surface>,
    color: Float32Array,
    [left, top, right, bottom]: readonly [number, number, number, number],
  ) => {
    const paint = new kit.Paint();
    paint.setAntiAlias(false);
    paint.setColor(color);
    target.value.getCanvas().drawRect(kit.LTRBRect(left, top, right, bottom), paint);
    paint.delete();
  };
  // A wall from the top to the board's lower edge: its two sides meet below.
  const picture = () => {
    const target = surface();
    target.value.getCanvas().clear(kit.WHITE);
    box(target, kit.BLACK, [4, 0, 5, 6]);
    return target;
  };
  for (const [x, y, count] of [
    [12, 9, 2],
    [1, 1, 2],
    [6, 1, 2],
    [4, 2, 1],
  ] as const) {
    const host = picture();
    const guest = picture();
    const [point, ...points] = fillPicture(host.receipt, x, y, "#cc0000", board);
    expect([x, y, points.length + 1]).toEqual([x, y, count]);
    applyStroke(
      { ...draft("fill"), color: "#cc0000", point, points },
      sharedPart(guest.receipt, board),
    );
    const part = (target: CanvasDrawing) => Array.from(target.readPixels(0, 0, 8, 6).data);
    expect(part(guest.receipt)).toEqual(part(host.receipt));
    // The host's went over all of its picture.
    expect(pickBrushColor(host.receipt, 15, 11)).toBe(x === 4 ? "#ffffff" : "#cc0000");
    host.dispose();
    guest.dispose();
  }
  const host = picture();
  box(host, kit.BLACK, [9, 7, 15, 12]);
  box(host, kit.WHITE, [10, 8, 14, 11]);
  // One that never comes to the shared part, and one that changes nothing.
  expect(fillPicture(host.receipt, 12, 9, "#cc0000", board)).toEqual([]);
  expect(fillPicture(host.receipt, 1, 1, "#ffffff", board)).toEqual([]);
  host.dispose();
});

test("a PNG of the upper-left part holds that part alone", () => {
  const source = surface(8, 6);
  source.value.getCanvas().clear(kit.parseColorString("#336699"));
  applyStroke({ ...draft("brush"), points: [{ x: 6, y: 5 }], size: 1 }, source.receipt);
  const part = decodeBrushImage(
    source.receipt,
    encodeBrushSurface(source.receipt, { width: 5, height: 4 }),
  );
  expect([part.width, part.height]).toEqual([5, 4]);
  expect(() => encodeBrushSurface(source.receipt, { width: 9, height: 4 })).toThrow(
    "out of bounds",
  );
  source.dispose();
});

test("Brush refuses malformed image bytes and stale presentation receipts", () => {
  return fixturePromise(() => {
    const target = surface();
    expect(() => decodeBrushImage(target.receipt, "data:image/png;base64,AA==")).toThrow(
      "could not decode",
    );
    target.dispose();
    expect(() => {
      applyStroke(draft("line"), target.receipt);
    }).toThrow("not mounted");
  });
});

test("Painter stroke rasterization and PNG bytes match the former direct drawing path", () => {
  const target = surface(32, 24);
  const reference = requiredFixtureValue(
    kit.MakeSurface(32, 24),
    "Painter stroke rasterization and PNG bytes match the former direct drawing path requires kit.MakeSurface(32, 24)",
  );
  try {
    const pen = new kit.Paint();
    pen.setAntiAlias(false);
    pen.setColor(kit.parseColorString("#123456"));
    pen.setStyle(kit.PaintStyle.Stroke);
    pen.setStrokeWidth(3);
    pen.setStrokeCap(kit.StrokeCap.Square);
    pen.setStrokeJoin(kit.StrokeJoin.Miter);
    try {
      for (const tool of ["brush", "line", "rect", "ellipse"]) {
        const stroke = draft(tool);
        applyStroke(stroke, target.receipt);
        const c = reference.getCanvas();
        if (tool === "brush") c.drawLine(1, 2, 4, 5, pen);
        if (tool === "line") c.drawLine(2, 3, 8, 9, pen);
        if (tool === "rect") c.drawRect(kit.LTRBRect(2, 3, 8, 9), pen);
        if (tool === "ellipse") c.drawOval(kit.LTRBRect(2, 3, 8, 9), pen);
        const image = reference.makeImageSnapshot();
        try {
          expect(target.receipt.encodePng()).toEqual(
            requiredFixtureValue(
              image.encodeToBytes(kit.ImageFormat.PNG),
              "Painter stroke rasterization and PNG bytes match the former direct drawing path requires image.encodeToBytes(kit.ImageFormat.PNG)",
            ),
          );
        } finally {
          image.delete();
        }
      }
    } finally {
      pen.delete();
    }
  } finally {
    target.dispose();
    reference.dispose();
  }
});
