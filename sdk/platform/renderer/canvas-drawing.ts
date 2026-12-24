/** Persistent raster drawing realization shared by DOM and native Skia.
 * Commands and copied bytes cross the boundary; all vendor objects die here. */
import type { SkiaApi, SkiaSurface, SkiaPaint } from "./skia-api.ts";
import type { CanvasSurfaceAction, RenderResult } from "./types.ts";
import type { PainterCommand } from "../drawing/recording-surface.ts";
import { Color } from "../../std/color.ts";
import { colorThemeValue } from "./color-value.ts";
import type { ThemeColor, RgbColor } from "./types.ts";
import type { PaintSpec } from "../drawing/surfaces.ts";

const supported = new Set<PainterCommand["op"]>([
  "clear",
  "drawRect",
  "drawOval",
  "drawCircle",
  "drawLine",
  "drawImage",
  "save",
  "restore",
  "translate",
  "rotate",
  "scale",
  "skew",
  "concat",
  "clipRect",
]);

function validatePaint(paint: PaintSpec): void {
  if (
    paint.blend !== "sourceOver" ||
    paint.shader ||
    paint.pathEffect ||
    paint.maskFilter ||
    paint.imageFilter
  )
    throw new Error("Persistent Painter: unsupported paint effect");
}

type ResolveColor = (color: ThemeColor) => RgbColor;

function colorValue(kit: SkiaApi, text: string, resolve?: ResolveColor): Float32Array {
  const color = Color.parse(text);
  if (!color) throw new Error(`Painter: invalid color ${text}`);
  const value = colorThemeValue(color);
  const resolved = "rgb" in value ? value : resolve?.(value);
  if (!resolved) throw new Error("Painter theme colors need a mounted appearance");
  return kit.Color(...resolved.rgb, resolved.opacity);
}

function paintValue(kit: SkiaApi, spec: PaintSpec, resolve?: ResolveColor): SkiaPaint {
  const color = colorValue(kit, spec.color, resolve);
  const paint = new kit.Paint();
  paint.setColor(color);
  if (spec.alpha !== 1) {
    const alpha = paint.getColor()[3];
    if (alpha === undefined) throw new Error("Skia paint returned no alpha channel");
    paint.setAlphaf(alpha * spec.alpha);
  }
  paint.setAntiAlias(spec.antialias);
  paint.setStyle(spec.mode === "stroke" ? kit.PaintStyle.Stroke : kit.PaintStyle.Fill);
  paint.setStrokeWidth(spec.strokeWidth);
  paint.setStrokeMiter(spec.miter);
  paint.setStrokeCap(
    spec.cap === "square"
      ? kit.StrokeCap.Square
      : spec.cap === "round"
        ? kit.StrokeCap.Round
        : kit.StrokeCap.Butt,
  );
  paint.setStrokeJoin(
    spec.join === "miter"
      ? kit.StrokeJoin.Miter
      : spec.join === "round"
        ? kit.StrokeJoin.Round
        : kit.StrokeJoin.Bevel,
  );
  return paint;
}

function draw(
  kit: SkiaApi,
  surface: SkiaSurface,
  commands: readonly PainterCommand[],
  resolve?: ResolveColor,
): void {
  // Reject unsupported vocabulary before changing the artwork.
  for (const c of commands) {
    if (!supported.has(c.op)) throw new Error(`Persistent Painter does not support ${c.op}`);
    if ("paint" in c && c.paint) validatePaint(c.paint);
    if (c.op === "drawImage" && !c.encoded) throw new Error("Painter image has no encoded bytes");
  }
  const canvas = surface.getCanvas();
  let depth = 0;
  canvas.save();
  try {
    for (const c of commands) {
      const paint = "paint" in c && c.paint ? paintValue(kit, c.paint, resolve) : null;
      try {
        const shapePaint = () => {
          if (!paint) throw new Error("Painter shape has no paint");
          return paint;
        };
        switch (c.op) {
          case "clear":
            canvas.clear(c.color === null ? kit.TRANSPARENT : colorValue(kit, c.color, resolve));
            break;
          case "drawRect":
            canvas.drawRect(kit.XYWHRect(c.x, c.y, c.width, c.height), shapePaint());
            break;
          case "drawOval":
            canvas.drawOval(kit.XYWHRect(c.x, c.y, c.width, c.height), shapePaint());
            break;
          case "drawCircle":
            canvas.drawCircle(c.x, c.y, c.radius, shapePaint());
            break;
          case "drawLine":
            canvas.drawLine(c.x0, c.y0, c.x1, c.y1, shapePaint());
            break;
          case "drawImage": {
            if (!c.encoded) throw new Error("Painter image has no encoded bytes");
            const image = kit.MakeImageFromEncoded(c.encoded);
            if (!image) throw new Error("Canvas could not decode image");
            try {
              if (c.width === null || c.height === null) canvas.drawImage(image, c.x, c.y, paint);
              else
                canvas.drawImageRectOptions(
                  image,
                  kit.XYWHRect(0, 0, image.width(), image.height()),
                  kit.XYWHRect(c.x, c.y, c.width, c.height),
                  c.paint?.antialias === false ? kit.FilterMode.Nearest : kit.FilterMode.Linear,
                  kit.MipmapMode.None,
                  paint,
                );
            } finally {
              image.delete();
            }
            break;
          }
          case "save":
            canvas.save();
            depth++;
            break;
          case "restore":
            if (depth > 0) {
              canvas.restore();
              depth--;
            }
            break;
          case "translate":
            canvas.translate(c.x, c.y);
            break;
          case "rotate":
            canvas.rotate(c.degrees, 0, 0);
            break;
          case "scale":
            canvas.scale(c.x, c.y);
            break;
          case "skew":
            canvas.concat([1, c.x, 0, c.y, 1, 0, 0, 0, 1]);
            break;
          case "concat": {
            const [a, b, cc, d, e, f] = c.matrix;
            canvas.concat([a, cc, e, b, d, f, 0, 0, 1]);
            break;
          }
          case "clipRect":
            canvas.clipRect(
              kit.XYWHRect(c.x, c.y, c.width, c.height),
              c.outside ? kit.ClipOp.Difference : kit.ClipOp.Intersect,
              true,
            );
            break;
        }
      } finally {
        paint?.delete();
      }
    }
  } finally {
    while (depth-- > 0) canvas.restore();
    canvas.restore();
  }
}

export function executeCanvasDrawing(
  kit: SkiaApi,
  surface: SkiaSurface,
  action: CanvasSurfaceAction,
  present: () => void,
  resolve?: ResolveColor,
): RenderResult {
  switch (action.type) {
    case "draw":
      draw(kit, surface, action.commands, resolve);
      present();
      return { type: "none" };
    case "read-pixels": {
      const { x, y, width, height } = action;
      if (
        ![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 ||
        y < 0 ||
        width < 1 ||
        height < 1 ||
        x + width > surface.width() ||
        y + height > surface.height()
      )
        throw new Error("Canvas pixel region is out of bounds");
      const pixels = surface.getCanvas().readPixels(x, y, {
        width,
        height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("Canvas could not read pixels");
      return {
        type: "canvas-pixels",
        pixels: { width, height, data: new Uint8ClampedArray(pixels) },
      };
    }
    case "write-pixels": {
      const { width, height, data } = action.pixels;
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        data.length !== width * height * 4
      )
        throw new Error("Canvas pixel dimensions do not match bytes");
      if (!surface.getCanvas().writePixels(new Uint8Array(data), width, height, 0, 0))
        throw new Error("Canvas could not write pixels");
      present();
      return { type: "none" };
    }
    case "encode-png": {
      const { width = surface.width(), height = surface.height() } = action;
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        width > surface.width() ||
        height > surface.height()
      )
        throw new Error("Canvas PNG region is out of bounds");
      const image =
        width === surface.width() && height === surface.height()
          ? surface.makeImageSnapshot()
          : surface.makeImageSnapshot([0, 0, width, height]);
      try {
        const bytes = image.encodeToBytes(kit.ImageFormat.PNG);
        if (!bytes) throw new Error("Canvas could not encode PNG");
        return { type: "canvas-bytes", bytes: new Uint8Array(bytes) };
      } finally {
        image.delete();
      }
    }
    case "decode-image": {
      const image = kit.MakeImageFromEncoded(action.bytes);
      if (!image) throw new Error("Canvas could not decode image");
      try {
        return { type: "canvas-size", width: image.width(), height: image.height() };
      } finally {
        image.delete();
      }
    }
    default:
      throw new Error(`Canvas drawing does not support ${action.type}`);
  }
}
