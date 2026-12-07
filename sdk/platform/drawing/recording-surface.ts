// A drawing surface that records instead of drawing: each Painter call of a
// frame becomes one value, so a test can read back what a Paint handler drew
// (sdk/wren/runtime/test-run.ts's `paint` / `frame`). The values are the
// backend's own arguments — the PaintSpec, PathSpec, FontSpec and corner
// radii the program's Painter sent — named after the Painter methods.
//
// Text has no real metrics here: `measureText` is half the font's size per
// character and `textAscent` four fifths of its size, so a layout that
// measures is deterministic, not faithful.
//
// DOM-free and CanvasKit-free.

import type {
  CornerRadii,
  DrawingBackend,
  DrawingSurface,
  FontSpec,
  PaintSpec,
  PathSpec,
  PixelsSpec,
} from "./surfaces.ts";

/** The size text is measured at when a Painter gives no font. */
const DEFAULT_TEXT_SIZE = 16;

/** One Painter call, as a recording surface keeps it. */
export type PainterCommand =
  | { readonly op: "clear"; readonly color: string | null }
  | { readonly op: "drawPaint"; readonly paint: PaintSpec }
  | {
      readonly op: "drawRect" | "drawOval";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "drawRoundRect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radii: CornerRadii;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "drawArc";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly start: number;
      readonly sweep: number;
      readonly center: boolean;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "drawCircle";
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "drawLine";
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "drawPoints";
      readonly mode: "points" | "lines" | "polygon";
      readonly points: readonly number[];
      readonly paint: PaintSpec;
    }
  | { readonly op: "drawPath"; readonly path: PathSpec; readonly paint: PaintSpec }
  | {
      readonly op: "drawQuad";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radii: CornerRadii;
      readonly fill: PaintSpec | null;
      readonly border: { readonly width: number; readonly paint: PaintSpec } | null;
    }
  | {
      /** An image: its encoded size in bytes, not its bytes. */
      readonly op: "drawImage";
      readonly bytes: number;
      readonly encoded?: Uint8Array;
      readonly x: number;
      readonly y: number;
      readonly width: number | null;
      readonly height: number | null;
      readonly paint: PaintSpec | null;
    }
  | {
      /** Straight RGBA pixels, copied when drawn. */
      readonly op: "drawPixels";
      readonly pixels: PixelsSpec;
      readonly x: number;
      readonly y: number;
      readonly width: number | null;
      readonly height: number | null;
      readonly paint: PaintSpec | null;
    }
  | {
      /** Text with its baseline starting at x, y. */
      readonly op: "drawText";
      readonly text: string;
      readonly x: number;
      readonly y: number;
      readonly paint: PaintSpec;
      readonly font: FontSpec | null;
    }
  | { readonly op: "save" | "restore" }
  | { readonly op: "saveLayer"; readonly paint: PaintSpec | null }
  | { readonly op: "translate" | "skew"; readonly x: number; readonly y: number }
  | { readonly op: "scale"; readonly x: number; readonly y: number }
  | { readonly op: "rotate"; readonly degrees: number }
  | {
      readonly op: "concat";
      readonly matrix: readonly [number, number, number, number, number, number];
    }
  | {
      readonly op: "clipRect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly outside: boolean;
    }
  | {
      readonly op: "clipRoundRect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radii: CornerRadii;
    }
  | { readonly op: "clipPath"; readonly path: PathSpec; readonly outside: boolean }
  | {
      readonly op: "beginLayer";
      readonly name: string;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | { readonly op: "endLayer" }
  | { readonly op: "drawLayer"; readonly name: string; readonly dx: number; readonly dy: number }
  | {
      readonly op: "drawLayerScaled";
      readonly name: string;
      readonly dx: number;
      readonly dy: number;
    }
  | { readonly op: "dropLayer"; readonly name: string };

/** A surface whose frames are lists of PainterCommands. */
export class RecordingSurface implements DrawingSurface {
  #frame = 0;
  #ended = 0;
  #commands: PainterCommand[] = [];
  readonly #backend: DrawingBackend;
  /** Each layer begun and not dropped, by name: the rectangle it was begun with. */
  readonly #layers = new Map<string, string>();

  constructor(options: { images?: "bytes" | "length"; metrics?: "estimate" | "reject" } = {}) {
    const push = (c: PainterCommand) => {
      this.#commands.push(c);
    };
    this.#backend = {
      clear: (color) => {
        push({ op: "clear", color });
      },
      drawPaint: (paint) => {
        push({ op: "drawPaint", paint });
      },
      drawRect: (x, y, width, height, paint) => {
        push({ op: "drawRect", x, y, width, height, paint });
      },
      drawRRect: (x, y, width, height, radii, paint) => {
        push({ op: "drawRoundRect", x, y, width, height, radii, paint });
      },
      drawOval: (x, y, width, height, paint) => {
        push({ op: "drawOval", x, y, width, height, paint });
      },
      drawArc: (x, y, width, height, start, sweep, center, paint) => {
        push({ op: "drawArc", x, y, width, height, start, sweep, center, paint });
      },
      drawCircle: (x, y, radius, paint) => {
        push({ op: "drawCircle", x, y, radius, paint });
      },
      drawLine: (x0, y0, x1, y1, paint) => {
        push({ op: "drawLine", x0, y0, x1, y1, paint });
      },
      drawPoints: (mode, points, paint) => {
        push({ op: "drawPoints", mode, points: [...points], paint });
      },
      drawPath: (path, paint) => {
        push({ op: "drawPath", path, paint });
      },
      drawQuad: (x, y, width, height, radii, fill, border) => {
        push({ op: "drawQuad", x, y, width, height, radii, fill, border });
      },
      drawImage: (image, x, y, width, height, paint) => {
        push({
          op: "drawImage",
          bytes: image.byteLength,
          ...(options.images === "bytes" ? { encoded: new Uint8Array(image) } : {}),
          x,
          y,
          width,
          height,
          paint,
        });
      },
      drawPixels: (pixels, x, y, width, height, paint) => {
        push({
          op: "drawPixels",
          pixels: { width: pixels.width, height: pixels.height, data: pixels.data.slice() },
          x,
          y,
          width,
          height,
          paint,
        });
      },
      drawText: (text, x, y, paint, font) => {
        push({ op: "drawText", text, x, y, paint, font });
      },
      measureText: (text, font) => {
        if (options.metrics === "reject")
          throw new Error("Persistent Painter does not support text measurement");
        return text.length * (font?.size ?? DEFAULT_TEXT_SIZE) * 0.5;
      },
      textAscent: (font) => {
        if (options.metrics === "reject")
          throw new Error("Persistent Painter does not support text measurement");
        return (font?.size ?? DEFAULT_TEXT_SIZE) * 0.8;
      },
      save: () => {
        push({ op: "save" });
      },
      saveLayer: (paint) => {
        push({ op: "saveLayer", paint });
      },
      restore: () => {
        push({ op: "restore" });
      },
      translate: (x, y) => {
        push({ op: "translate", x, y });
      },
      rotate: (degrees) => {
        push({ op: "rotate", degrees });
      },
      scale: (x, y) => {
        push({ op: "scale", x, y });
      },
      skew: (x, y) => {
        push({ op: "skew", x, y });
      },
      concat: (a, b, c, d, e, f) => {
        push({ op: "concat", matrix: [a, b, c, d, e, f] });
      },
      clipRect: (x, y, width, height, outside) => {
        push({ op: "clipRect", x, y, width, height, outside });
      },
      clipRRect: (x, y, width, height, radii) => {
        push({ op: "clipRoundRect", x, y, width, height, radii });
      },
      clipPath: (path, outside) => {
        push({ op: "clipPath", path, outside });
      },
      beginLayer: (name, x, y, width, height) => {
        push({ op: "beginLayer", name, x, y, width, height });
        const rect = JSON.stringify([x, y, width, height]);
        const continued = this.#layers.get(name) === rect;
        this.#layers.set(name, rect);
        return continued;
      },
      endLayer: () => {
        push({ op: "endLayer" });
      },
      drawLayer: (name, dx, dy) => {
        push({ op: "drawLayer", name, dx, dy });
        return this.#layers.has(name);
      },
      drawLayerScaled: (name, dx, dy) => {
        push({ op: "drawLayerScaled", name, dx, dy });
        return this.#layers.has(name);
      },
      dropLayer: (name) => {
        push({ op: "dropLayer", name });
        this.#layers.delete(name);
      },
    };
  }

  begin(frame: number): DrawingBackend {
    if (frame <= this.#ended)
      throw new Error(
        "Painter: this painter's frame has ended; draw in the Paint event it came with.",
      );
    if (frame !== this.#frame) {
      this.#frame = frame;
      this.#commands = [];
    }
    return this.#backend;
  }

  /** End `frame`: its painter draws no more. Returns what it drew (nothing
   *  when its Paint drew nothing). */
  end(frame: number): readonly PainterCommand[] {
    this.#ended = Math.max(this.#ended, frame);
    return frame === this.#frame ? this.#commands : [];
  }
}

/** Play a recorded frame back onto `backend`: one backend call per command,
 *  in order — the inverse of what a RecordingSurface records (`replayPicture`
 *  is the PictureCommand twin). An image replays only when the frame was
 *  recorded with `images: "bytes"` (its command carries `encoded`); one
 *  recorded as a byte count alone is skipped. */
export function replayCommands(backend: DrawingBackend, commands: readonly PainterCommand[]): void {
  for (const c of commands) {
    switch (c.op) {
      case "clear":
        backend.clear(c.color);
        break;
      case "drawPaint":
        backend.drawPaint(c.paint);
        break;
      case "drawRect":
        backend.drawRect(c.x, c.y, c.width, c.height, c.paint);
        break;
      case "drawOval":
        backend.drawOval(c.x, c.y, c.width, c.height, c.paint);
        break;
      case "drawRoundRect":
        backend.drawRRect(c.x, c.y, c.width, c.height, c.radii, c.paint);
        break;
      case "drawArc":
        backend.drawArc(c.x, c.y, c.width, c.height, c.start, c.sweep, c.center, c.paint);
        break;
      case "drawCircle":
        backend.drawCircle(c.x, c.y, c.radius, c.paint);
        break;
      case "drawLine":
        backend.drawLine(c.x0, c.y0, c.x1, c.y1, c.paint);
        break;
      case "drawPoints":
        backend.drawPoints(c.mode, c.points, c.paint);
        break;
      case "drawPath":
        backend.drawPath(c.path, c.paint);
        break;
      case "drawQuad":
        backend.drawQuad(c.x, c.y, c.width, c.height, c.radii, c.fill, c.border);
        break;
      case "drawImage":
        if (c.encoded) backend.drawImage(c.encoded, c.x, c.y, c.width, c.height, c.paint);
        break;
      case "drawPixels":
        backend.drawPixels(c.pixels, c.x, c.y, c.width, c.height, c.paint);
        break;
      case "drawText":
        backend.drawText(c.text, c.x, c.y, c.paint, c.font);
        break;
      case "save":
        backend.save();
        break;
      case "restore":
        backend.restore();
        break;
      case "saveLayer":
        backend.saveLayer(c.paint);
        break;
      case "translate":
        backend.translate(c.x, c.y);
        break;
      case "skew":
        backend.skew(c.x, c.y);
        break;
      case "scale":
        backend.scale(c.x, c.y);
        break;
      case "rotate":
        backend.rotate(c.degrees);
        break;
      case "concat":
        backend.concat(...c.matrix);
        break;
      case "clipRect":
        backend.clipRect(c.x, c.y, c.width, c.height, c.outside);
        break;
      case "clipRoundRect":
        backend.clipRRect(c.x, c.y, c.width, c.height, c.radii);
        break;
      case "clipPath":
        backend.clipPath(c.path, c.outside);
        break;
      case "beginLayer":
        backend.beginLayer(c.name, c.x, c.y, c.width, c.height);
        break;
      case "endLayer":
        backend.endLayer();
        break;
      case "drawLayer":
        backend.drawLayer(c.name, c.dx, c.dy);
        break;
      case "drawLayerScaled":
        backend.drawLayerScaled(c.name, c.dx, c.dy);
        break;
      case "dropLayer":
        backend.dropLayer(c.name);
        break;
      default: {
        const unreachable: never = c;
        throw new Error(`replayCommands: unknown command ${JSON.stringify(unreachable)}`);
      }
    }
  }
}
