import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { CanvasKitSurfaceReceipt } from "../../../sdk/platform/renderer/canvas-values-contract.ts";
import type { BrushDraft } from "./brush-window.ts";
import {
  applyStroke,
  decodeBrushImage,
  encodeBrushSurface,
  pickBrushColor,
  readBrushPixels,
} from "./strokes.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function surface(width = 16, height = 12) {
  const value = kit.MakeSurface(width, height)!;
  let current = true;
  let presentations = 0;
  const receipt: CanvasKitSurfaceReceipt = Object.freeze({
    type: "canvaskit-surface",
    kit,
    surface: value,
    current: () => current,
    present: () => {
      if (!current) throw new Error("stale");
      presentations++;
    },
  });
  return {
    receipt,
    presentations: () => presentations,
    dispose() {
      current = false;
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

function coloredPixels(target: CanvasKitSurfaceReceipt): readonly string[] {
  const pixels = readBrushPixels(target);
  const result: string[] = [];
  for (let y = 0; y < pixels.height; y++) {
    for (let x = 0; x < pixels.width; x++) {
      const offset = (y * pixels.width + x) * 4;
      if (pixels.data[offset + 3] !== 0) result.push(`${x},${y}`);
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
  target.receipt.surface.getCanvas().clear(kit.WHITE);
  for (const tool of ["pencil", "brush", "eraser", "line", "rect", "ellipse", "fill"])
    applyStroke(
      tool === "fill" ? { ...draft(tool), point: { x: 15, y: 11 } } : draft(tool),
      target.receipt,
    );
  expect(target.presentations()).toBe(7);
  expect(pickBrushColor(target.receipt, 6, 7)).toBe("#123456");
  applyStroke(draft("clear"), target.receipt);
  expect(pickBrushColor(target.receipt, 6, 7)).toBe("#ffffff");
  target.dispose();
});

test("Brush PNG storage stays a data URL encoded and decoded by CanvasKit", async () => {
  const source = surface(3, 2);
  source.receipt.surface.getCanvas().clear(kit.parseColorString("#336699"));
  const dataURL = encodeBrushSurface(source.receipt);
  expect(dataURL.startsWith("data:image/png;base64,")).toBe(true);
  const image = decodeBrushImage(kit, dataURL);
  try {
    expect([image.width(), image.height()]).toEqual([3, 2]);
  } finally {
    image.delete();
  }

  const destination = surface(3, 2);
  await applyStroke({ ...draft("image"), dataURL }, destination.receipt);
  expect(Array.from(readBrushPixels(destination.receipt).data.slice(0, 4))).toEqual([
    51, 102, 153, 255,
  ]);
  source.dispose();
  destination.dispose();
});

test("Brush refuses malformed image bytes and stale presentation receipts", async () => {
  expect(() => decodeBrushImage(kit, "data:image/png;base64,AA==")).toThrow("could not decode");
  const target = surface();
  target.dispose();
  expect(() => applyStroke(draft("line"), target.receipt)).toThrow("stale");
});
