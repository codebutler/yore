// Stroke envelope shape + an `applyStroke()` that replays a stroke onto
// a canvas using the Brush primitives. Used by Brush's share mode: when
// a local stroke completes we record it via the same path peers will
// apply it on receive, so what the artist sees is exactly what arrives
// for everyone else.
//
// Replay uses Painter values and copied straight RGBA pixels.
// The renderer retains all drawing resources.
//
// Wire format:
//   { strokeId, fromPubkey, fromName, writer, ts, tool, color, size, ...op }
//
//   `color` is what was drawn: for the eraser and clear, the background color
//   of whoever used them.
//
//   op shape depends on `tool`:
//     pencil/brush/eraser → { points: [{x,y}, ...] }
//     line/rect/ellipse   → { start: {x,y}, end: {x,y} }
//     fill                → { point: {x,y}, points?: [{x,y}, ...] }
//                           (`points`: where the same fill goes on, in parts
//                            of the board that only meet outside it)
//     clear               → { seen: [writer, count][] }
//                           (what others drew meanwhile stays on the board:
//                            shared-board.ts)
//     image               → { dataURL, end: {x: width, y: height} }
//                           (full-board baseline blit — the shared part of
//                            the host's pre-share artwork, seeded once at
//                            start; `end` is that part's size, and the board's)

import type { BrushDraft } from "./brush-window.ts";
import type { CanvasPixels } from "../../sdk/gui/toolkit.ts";
import type { CanvasDrawing } from "../../sdk/gui/canvas-surface.ts";
import { Paint, type Painter, type Bitmap } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { floodFill, pickColorAt, stampBounds } from "../../sdk/std/pixel.ts";

// The wire envelope is a `BrushDraft` (the local in-progress-stroke shape
// brush-window.ts already builds) plus the peer/replay-only fields
// broadcastStroke (share.js) stamps on before pushing to the Y.Array.
export interface StrokeEnvelope extends BrushDraft {
  fromPubkey?: string;
  fromName?: string;
  ts?: number;
  /** The window that drew it, in this session. */
  writer?: string;
  /** With `clear`: how many strokes of each writer its maker had seen. */
  seen?: [writer: string, count: number][];
}

/** What a stroke is drawn on: a picture, or the part of one that is shared. */
export interface StrokeTarget extends Pick<
  CanvasDrawing,
  "width" | "height" | "paint" | "writePixels" | "decodeImage"
> {
  /** Its pixels, all of them unless a part is named. */
  readPixels(x?: number, y?: number, width?: number, height?: number): CanvasPixels;
}

export interface BoardSize {
  readonly width: number;
  readonly height: number;
}

/** The upper-left part of `target` that others see and draw on: a stroke, a
 *  fill or a clear on it leaves the rest of the picture as it is. */
export function sharedPart(target: CanvasDrawing, board: BoardSize): StrokeTarget {
  const width = Math.min(board.width, target.width);
  const height = Math.min(board.height, target.height);
  if (width === target.width && height === target.height) return target;
  return {
    width,
    height,
    paint: (draw) => {
      target.paint((painter) => {
        painter.save();
        painter.clipRect(0, 0, width, height);
        draw(painter);
        painter.restore();
      });
    },
    readPixels: (x = 0, y = 0, w = width, h = height) => target.readPixels(x, y, w, h),
    writePixels: (pixels) => {
      target.writePixels(pixels);
    },
    decodeImage: (bytes) => target.decodeImage(bytes),
  };
}

export function readBrushPixels(target: StrokeTarget): CanvasPixels {
  return target.readPixels();
}

export function writeBrushPixels(target: StrokeTarget, pixels: CanvasPixels): void {
  target.writePixels(pixels);
}

export function fillBrushSurface(target: StrokeTarget, color: string): void {
  target.paint((p) => {
    p.clear(Color.hex(color));
  });
}

export function clearBrushSurface(target: StrokeTarget): void {
  target.paint((p) => {
    p.clear();
  });
}

export function pickBrushColor(target: CanvasDrawing, x: number, y: number): string {
  return pickColorAt(target.readPixels(x, y, 1, 1), 0, 0);
}

function floodBrushSurface(
  target: StrokeTarget,
  points: readonly { x: number; y: number }[],
  color: string,
): void {
  const pixels = readBrushPixels(target);
  const filled = points.filter(({ x, y }) => floodFill(pixels, x, y, color));
  if (filled.length) writeBrushPixels(target, pixels);
}

/** Fills across the whole picture. Gives the points from which the same is
 *  filled on the shared part alone: a fill can leave that, and come into it from
 *  outside. There are few, since each such part reaches the board's edge. */
export function fillPicture(
  target: CanvasDrawing,
  x: number,
  y: number,
  color: string,
  board: BoardSize,
): { x: number; y: number }[] {
  const pixels = readBrushPixels(target);
  const width = Math.min(board.width, target.width);
  const height = Math.min(board.height, target.height);
  const part = target.readPixels(0, 0, width, height);
  if (!floodFill(pixels, x, y, color)) return [];
  writeBrushPixels(target, pixels);
  const isSame = (px: number, py: number) => {
    const at = (py * pixels.width + px) * 4;
    const inPart = (py * width + px) * 4;
    return [0, 1, 2, 3].every((each) => pixels.data[at + each] === part.data[inPart + each]);
  };
  const points: { x: number; y: number }[] = [];
  const fill = (px: number, py: number) => {
    if (!isSame(px, py) && floodFill(part, px, py, color)) points.push({ x: px, y: py });
  };
  if (x < width && y < height) fill(x, y);
  // What came in did so over the right or the lower edge.
  if (width < target.width) for (let py = 0; py < height; py++) fill(width - 1, py);
  if (height < target.height) for (let px = 0; px < width; px++) fill(px, height - 1);
  return points;
}

export function bytesFromImageSource(source: string): Uint8Array {
  const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(source);
  if (!match) throw new Error("Brush image must be an encoded image data URL");
  const payload = match[1];
  if (payload === undefined) throw new Error("Brush image data URL has no payload");
  const binary = atob(payload);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function dataUrlFromPng(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  return `data:image/png;base64,${btoa(binary)}`;
}

export function decodeBrushImage(target: StrokeTarget, source: string): Bitmap {
  return target.decodeImage(bytesFromImageSource(source));
}

export function encodeBrushSurface(target: CanvasDrawing, part?: BoardSize): string {
  return dataUrlFromPng(target.encodePng(part));
}

function paintStroke(
  target: StrokeTarget,
  color: string,
  size: number,
  draw: (painter: Painter, paint: Paint) => void,
): void {
  const paint = new Paint()
    .antialias(false)
    .color(Color.hex(color))
    .stroke(Math.max(1, size))
    .cap("square")
    .join("miter");
  target.paint((painter) => {
    draw(painter, paint);
  });
}

function paintStamp(target: StrokeTarget, color: string, size: number, x: number, y: number): void {
  const rect = stampBounds(x, y, size);
  target.paint((painter) => {
    painter.drawRect(
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      new Paint().antialias(false).color(Color.hex(color)),
    );
  });
}

export function applyStroke(stroke: StrokeEnvelope, target: StrokeTarget): void {
  const { color } = stroke;
  const size = stroke.tool === "pencil" ? 1 : stroke.size || 1;

  switch (stroke.tool) {
    case "pencil":
    case "brush":
    case "eraser": {
      const pts = stroke.points || [];
      if (pts.length === 0) return;
      if (pts.length === 1) {
        const point = pts[0];
        if (!point) throw new Error("Brush stroke point is missing");
        paintStamp(target, color, size, point.x, point.y);
        return;
      }
      paintStroke(target, color, size, (canvas, paint) => {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1],
            b = pts[i];
          if (!a || !b) throw new RangeError("Brush stroke segment is incomplete");
          canvas.drawLine(a.x, a.y, b.x, b.y, paint);
        }
      });
      return;
    }
    case "line": {
      const { start, end } = stroke;
      if (!start || !end) throw new TypeError("Line strokes require start and end points");
      if (start.x === end.x && start.y === end.y) {
        paintStamp(target, color, size, start.x, start.y);
        return;
      }
      paintStroke(target, color, size, (canvas, paint) => {
        canvas.drawLine(start.x, start.y, end.x, end.y, paint);
      });
      return;
    }
    case "rect":
    case "ellipse": {
      const { start, end } = stroke;
      if (!start || !end) throw new TypeError("Shape strokes require start and end points");
      paintStroke(target, color, size, (canvas, paint) => {
        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const width = Math.abs(end.x - start.x);
        const height = Math.abs(end.y - start.y);
        if (stroke.tool === "rect") canvas.drawRect(x, y, width, height, paint);
        else canvas.drawOval(x, y, width, height, paint);
      });
      return;
    }
    case "fill": {
      if (!stroke.point) throw new TypeError("Fill strokes require a point");
      floodBrushSurface(target, [stroke.point, ...(stroke.points ?? [])], color);
      return;
    }
    case "clear":
      fillBrushSurface(target, color);
      return;
    case "image": {
      if (!stroke.dataURL) return;
      const image = decodeBrushImage(target, stroke.dataURL);
      target.paint((painter) => {
        painter.drawImage(image, 0, 0);
      });
    }
  }
}

export function newStrokeId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const version = b[6];
  const variant = b[8];
  if (version === undefined || variant === undefined) throw new Error("UUID buffer is incomplete");
  b[6] = (version & 0x0f) | 0x40;
  b[8] = (variant & 0x3f) | 0x80;
  let h = "";
  for (const x of b) h += x.toString(16).padStart(2, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
