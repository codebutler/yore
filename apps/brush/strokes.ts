// Stroke envelope shape + an `applyStroke()` that replays a stroke onto
// a canvas using the Brush primitives. Used by Brush's share mode: when
// a local stroke completes we record it via the same path peers will
// apply it on receive, so what the artist sees is exactly what arrives
// for everyone else.
//
// Replay uses the real CanvasKit Surface/Canvas/Paint/Image API loaned by the
// host. The only non-Skia drawing algorithm here is Brush's flood-fill tool.
//
// Wire format:
//   { strokeId, fromPubkey, fromName, ts, tool, color, size, ...op }
//
//   op shape depends on `tool`:
//     pencil/brush/eraser → { points: [{x,y}, ...] }
//     line/rect/ellipse   → { start: {x,y}, end: {x,y} }
//     fill                → { point: {x,y} }
//     clear               → no op fields
//     image               → { dataURL }  (full-canvas baseline blit — the
//                            host's pre-share artwork, seeded once at start)

import type { BrushDraft } from "./brush-window.ts";
import type { CanvasPixels } from "../../sdk/gui/toolkit.ts";
import type { CanvasKitSurfaceReceipt } from "../../sdk/gui/canvas-surface.ts";

type CanvasKit = CanvasKitSurfaceReceipt["kit"];
type Image = ReturnType<CanvasKitSurfaceReceipt["surface"]["makeImageSnapshot"]>;
type Paint = InstanceType<CanvasKit["Paint"]>;

const ERASER_COLOR = "#ffffff";

// The wire envelope is a `BrushDraft` (the local in-progress-stroke shape
// brush-window.ts already builds) plus the peer/replay-only fields
// broadcastStroke (share.js) stamps on before pushing to the Y.Array.
export interface StrokeEnvelope extends BrushDraft {
  fromPubkey?: string;
  fromName?: string;
  ts?: number;
}

function assertCurrent(target: CanvasKitSurfaceReceipt): void {
  if (!target.current()) throw new Error("Brush CanvasKit surface is stale");
}

function imageInfo(target: CanvasKitSurfaceReceipt, width: number, height: number) {
  return {
    width,
    height,
    colorType: target.kit.ColorType.RGBA_8888,
    alphaType: target.kit.AlphaType.Unpremul,
    colorSpace: target.kit.ColorSpace.SRGB,
  };
}

export function readBrushPixels(target: CanvasKitSurfaceReceipt): CanvasPixels {
  assertCurrent(target);
  const width = target.surface.width();
  const height = target.surface.height();
  const pixels = target.surface.getCanvas().readPixels(0, 0, imageInfo(target, width, height));
  if (!(pixels instanceof Uint8Array)) throw new Error("CanvasKit could not read Brush pixels");
  return { width, height, data: new Uint8ClampedArray(pixels) };
}

export function writeBrushPixels(target: CanvasKitSurfaceReceipt, pixels: CanvasPixels): void {
  assertCurrent(target);
  const written = target.surface
    .getCanvas()
    .writePixels(new Uint8Array(pixels.data), pixels.width, pixels.height, 0, 0);
  if (!written) throw new Error("CanvasKit could not write Brush pixels");
  target.present();
}

export function fillBrushSurface(target: CanvasKitSurfaceReceipt, color: string): void {
  assertCurrent(target);
  target.surface.getCanvas().clear(target.kit.parseColorString(color));
  target.present();
}

export function clearBrushSurface(target: CanvasKitSurfaceReceipt): void {
  assertCurrent(target);
  target.surface.getCanvas().clear(target.kit.Color(0, 0, 0, 0));
  target.present();
}

export function pickBrushColor(target: CanvasKitSurfaceReceipt, x: number, y: number): string {
  assertCurrent(target);
  const pixels = target.surface.getCanvas().readPixels(x, y, imageInfo(target, 1, 1));
  if (!(pixels instanceof Uint8Array) || pixels.length < 4)
    throw new Error("CanvasKit could not read the Brush color");
  return `#${[pixels[0], pixels[1], pixels[2]]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

export function floodBrushSurface(
  target: CanvasKitSurfaceReceipt,
  x: number,
  y: number,
  color: string,
): void {
  const pixels = readBrushPixels(target);
  if (x < 0 || y < 0 || x >= pixels.width || y >= pixels.height) return;
  const data = pixels.data;
  const at = (px: number, py: number) => (py * pixels.width + px) * 4;
  const seedIndex = at(x, y);
  const seed = [data[seedIndex], data[seedIndex + 1], data[seedIndex + 2], data[seedIndex + 3]];
  const parsed = target.kit.parseColorString(color);
  const replacement = [
    Math.round(parsed[0] * 255),
    Math.round(parsed[1] * 255),
    Math.round(parsed[2] * 255),
    Math.round(parsed[3] * 255),
  ];
  if (seed.every((value, index) => value === replacement[index])) return;
  const matches = (index: number) =>
    seed.every((value, channel) => data[index + channel] === value);
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop()!;
    const px = stack.pop()!;
    let left = px;
    while (left >= 0 && matches(at(left, py))) left--;
    left++;
    let above = false;
    let below = false;
    for (let right = left; right < pixels.width && matches(at(right, py)); right++) {
      const offset = at(right, py);
      data[offset] = replacement[0];
      data[offset + 1] = replacement[1];
      data[offset + 2] = replacement[2];
      data[offset + 3] = replacement[3];
      if (py > 0) {
        const match = matches(at(right, py - 1));
        if (!above && match) stack.push(right, py - 1);
        above = match;
      }
      if (py < pixels.height - 1) {
        const match = matches(at(right, py + 1));
        if (!below && match) stack.push(right, py + 1);
        below = match;
      }
    }
  }
  writeBrushPixels(target, pixels);
}

function bytesFromImageSource(source: string): Uint8Array {
  const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(source);
  if (!match) throw new Error("Brush image must be an encoded image data URL");
  const binary = atob(match[1]);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function dataUrlFromPng(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  return `data:image/png;base64,${btoa(binary)}`;
}

export function decodeBrushImage(kit: CanvasKit, source: string): Image {
  const image = kit.MakeImageFromEncoded(bytesFromImageSource(source));
  if (!image) throw new Error("CanvasKit could not decode the Brush image");
  return image;
}

export function encodeBrushSurface(target: CanvasKitSurfaceReceipt): string {
  assertCurrent(target);
  const image = target.surface.makeImageSnapshot();
  try {
    const encoded = image.encodeToBytes(target.kit.ImageFormat.PNG);
    if (!encoded) throw new Error("CanvasKit could not encode the Brush image");
    return dataUrlFromPng(encoded);
  } finally {
    image.delete();
  }
}

function paintStroke(
  target: CanvasKitSurfaceReceipt,
  color: string,
  size: number,
  draw: (paint: Paint) => void,
): void {
  assertCurrent(target);
  const paint = new target.kit.Paint();
  try {
    paint.setAntiAlias(false);
    paint.setColor(target.kit.parseColorString(color));
    paint.setStyle(target.kit.PaintStyle.Stroke);
    paint.setStrokeWidth(Math.max(1, size));
    paint.setStrokeCap(target.kit.StrokeCap.Square);
    paint.setStrokeJoin(target.kit.StrokeJoin.Miter);
    draw(paint);
  } finally {
    paint.delete();
  }
  target.present();
}

function paintStamp(
  target: CanvasKitSurfaceReceipt,
  color: string,
  size: number,
  x: number,
  y: number,
): void {
  assertCurrent(target);
  const extent = Math.max(1, size);
  const half = Math.floor(extent / 2);
  const paint = new target.kit.Paint();
  try {
    paint.setAntiAlias(false);
    paint.setColor(target.kit.parseColorString(color));
    paint.setStyle(target.kit.PaintStyle.Fill);
    target.surface
      .getCanvas()
      .drawRect(target.kit.XYWHRect(x - half, y - half, extent, extent), paint);
  } finally {
    paint.delete();
  }
  target.present();
}

export function applyStroke(stroke: StrokeEnvelope, target: CanvasKitSurfaceReceipt): void {
  assertCurrent(target);
  const color = stroke.tool === "eraser" ? ERASER_COLOR : stroke.color;
  const size = stroke.tool === "pencil" ? 1 : stroke.size || 1;
  const canvas = target.surface.getCanvas();

  switch (stroke.tool) {
    case "pencil":
    case "brush":
    case "eraser": {
      const pts = stroke.points || [];
      if (pts.length === 0) return;
      if (pts.length === 1) {
        paintStamp(target, color, size, pts[0].x, pts[0].y);
        return;
      }
      paintStroke(target, color, size, (paint) => {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1],
            b = pts[i];
          canvas.drawLine(a.x, a.y, b.x, b.y, paint);
        }
      });
      return;
    }
    case "line":
      if (stroke.start!.x === stroke.end!.x && stroke.start!.y === stroke.end!.y) {
        paintStamp(target, color, size, stroke.start!.x, stroke.start!.y);
        return;
      }
      paintStroke(target, color, size, (paint) =>
        canvas.drawLine(stroke.start!.x, stroke.start!.y, stroke.end!.x, stroke.end!.y, paint),
      );
      return;
    case "rect":
      paintStroke(target, color, size, (paint) =>
        canvas.drawRect(
          target.kit.LTRBRect(
            Math.min(stroke.start!.x, stroke.end!.x),
            Math.min(stroke.start!.y, stroke.end!.y),
            Math.max(stroke.start!.x, stroke.end!.x),
            Math.max(stroke.start!.y, stroke.end!.y),
          ),
          paint,
        ),
      );
      return;
    case "ellipse":
      paintStroke(target, color, size, (paint) =>
        canvas.drawOval(
          target.kit.LTRBRect(
            Math.min(stroke.start!.x, stroke.end!.x),
            Math.min(stroke.start!.y, stroke.end!.y),
            Math.max(stroke.start!.x, stroke.end!.x),
            Math.max(stroke.start!.y, stroke.end!.y),
          ),
          paint,
        ),
      );
      return;
    case "fill":
      floodBrushSurface(target, stroke.point!.x, stroke.point!.y, color);
      return;
    case "clear":
      fillBrushSurface(target, "#ffffff");
      return;
    case "image": {
      if (!stroke.dataURL) return;
      const image = decodeBrushImage(target.kit, stroke.dataURL);
      try {
        target.surface.getCanvas().drawImage(image, 0, 0);
        target.present();
      } finally {
        image.delete();
      }
    }
  }
}

export function newStrokeId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let h = "";
  for (const x of b) h += x.toString(16).padStart(2, "0");
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}
