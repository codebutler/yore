import { expect, test } from "bun:test";
import type {
  CanvasImage,
  CanvasPixelEditor,
  CanvasPixels,
} from "../../../sdk/platform/renderer/canvas-values-contract.ts";
import type { BrushDraft } from "./brush-window.ts";
import { applyStroke } from "./strokes.ts";

function editorFor(calls: string[]): CanvasPixelEditor {
  const pixels: CanvasPixels = {
    width: 16,
    height: 12,
    data: new Uint8ClampedArray(16 * 12 * 4),
  };
  const image: CanvasImage = {
    type: "image",
    src: "data:image/png;base64,AA==",
    width: 16,
    height: 12,
  };
  return {
    width: 16,
    height: 12,
    resize: () => calls.push("resize"),
    clear: () => calls.push("clear"),
    fill: (color) => calls.push(`fill:${color}`),
    stampLine: (...args) => calls.push(`line:${args.join(",")}`),
    strokeRect: (...args) => calls.push(`rect:${args.join(",")}`),
    strokeEllipse: (...args) => calls.push(`ellipse:${args.join(",")}`),
    floodFill: (...args) => calls.push(`flood:${args.join(",")}`),
    pickColor: () => "#000000",
    readPixels: () => pixels,
    writePixels: () => calls.push("write"),
    overlayPixels: () => calls.push("overlay"),
    blitImage: () => calls.push(`image:${image.width}x${image.height}`),
    snapshot: () => image,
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

test("Brush stroke replay stays on closed editor-domain operations", () => {
  const calls: string[] = [];
  const editor = editorFor(calls);

  applyStroke(draft("pencil"), editor);
  applyStroke(draft("brush"), editor);
  applyStroke(draft("eraser"), editor);
  applyStroke(draft("line"), editor);
  applyStroke(draft("rect"), editor);
  applyStroke(draft("ellipse"), editor);
  applyStroke(draft("fill"), editor);
  applyStroke(draft("clear"), editor);

  expect(calls).toEqual([
    "line:1,2,4,5,#123456,1",
    "line:1,2,4,5,#123456,3",
    "line:1,2,4,5,#ffffff,3",
    "line:2,3,8,9,#123456,3",
    "rect:2,3,8,9,#123456,3",
    "ellipse:2,3,8,9,#123456,3",
    "flood:6,7,#123456",
    "fill:#ffffff",
  ]);
});
