import type {
  SkiaCanvas as Canvas,
  SkiaApi as CanvasKit,
  SkiaColorFilter as ColorFilter,
  SkiaPaint as Paint,
  SkiaPath as Path,
} from "./skia-api.ts";
import { iconAsset, LUMINANCE_ICONS } from "./icon-assets.ts";
import { ICON_VECTORS } from "./icon-vectors.ts";
import type { Rect, RgbColor } from "./types.ts";

/** Owns native paths for the finite, compiled icon vocabulary. */
export class SkiaIcons {
  readonly #paths = new Map<string, Path>();
  #disposed = false;
  constructor(private readonly kit: CanvasKit) {}
  get resourceCount(): number {
    return this.#paths.size;
  }
  #path(source: string, evenodd = false): Path {
    const key = `${evenodd}:${source}`;
    let path = this.#paths.get(key);
    if (!path) {
      let candidate = this.kit.Path.MakeFromSVGString(source);
      if (!candidate) throw new Error("Invalid compiled icon path");
      try {
        candidate.setFillType(evenodd ? this.kit.FillType.EvenOdd : this.kit.FillType.Winding);
        this.#paths.set(key, candidate);
        path = candidate;
        candidate = null;
      } finally {
        candidate?.delete();
      }
    }
    return path;
  }
  draw(canvas: Canvas, name: string, rect: Rect, color: RgbColor): void {
    if (this.#disposed) throw new Error("Icon painter is disposed");
    const asset = iconAsset(name);
    if (!asset) throw new Error(`Unknown icon: ${name}`);
    this.drawAsset(canvas, asset, rect, color, LUMINANCE_ICONS.has(name.replace(/^px-/, "")));
  }

  drawAsset(canvas: Canvas, asset: string, rect: Rect, color: RgbColor, luminance = false): void {
    if (this.#disposed) throw new Error("Icon painter is disposed");
    const vector = ICON_VECTORS[asset];
    if (!vector) throw new Error(`Unknown compiled icon asset: ${asset}`);
    if (rect.width <= 0 || rect.height <= 0) return;
    const kit = this.kit;
    let tint: ColorFilter | null = null;
    let luma: ColorFilter | null = null;
    let filter: ColorFilter | null = null;
    let layer: Paint | null = null;
    let paint: Paint | null = null;
    let saved = false;
    try {
      tint = kit.ColorFilter.MakeBlend(kit.Color(...color.rgb, color.opacity), kit.BlendMode.SrcIn);
      luma = luminance ? kit.ColorFilter.MakeLuma() : null;
      filter = luma ? kit.ColorFilter.MakeCompose(tint, luma) : tint;
      layer = new kit.Paint();
      layer.setColorFilter(filter);
      paint = new kit.Paint();
      canvas.save();
      saved = true;
      canvas.clipRect(
        kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom),
        kit.ClipOp.Intersect,
        false,
      );
      canvas.saveLayer(layer);
      try {
        const [x, y, width, height] = vector.viewBox;
        const scale = Math.min(rect.width / width, rect.height / height);
        canvas.translate(
          rect.left + (rect.width - width * scale) / 2,
          rect.top + (rect.height - height * scale) / 2,
        );
        canvas.scale(scale, scale);
        canvas.translate(-x, -y);
        for (const shape of vector.shapes) {
          canvas.save();
          try {
            for (const clip of shape.clips)
              canvas.clipPath(this.#path(clip), kit.ClipOp.Intersect, true);
            paint.setAntiAlias(shape.antialias);
            const path = this.#path(shape.path, shape.fillRule === "evenodd");
            for (const mode of ["fill", "stroke"] as const) {
              const value = shape[mode];
              if (value === "none") continue;
              const rgba =
                value === "currentColor" || value === "white"
                  ? kit.WHITE
                  : value === "black"
                    ? kit.BLACK
                    : kit.parseColorString(value);
              paint.setColor(kit.Color4f(rgba[0], rgba[1], rgba[2], rgba[3] * shape.opacity));
              paint.setStyle(mode === "fill" ? kit.PaintStyle.Fill : kit.PaintStyle.Stroke);
              paint.setStrokeWidth(shape.strokeWidth);
              paint.setStrokeCap(
                shape.lineCap === "round"
                  ? kit.StrokeCap.Round
                  : shape.lineCap === "square"
                    ? kit.StrokeCap.Square
                    : kit.StrokeCap.Butt,
              );
              paint.setStrokeJoin(
                shape.lineJoin === "round"
                  ? kit.StrokeJoin.Round
                  : shape.lineJoin === "bevel"
                    ? kit.StrokeJoin.Bevel
                    : kit.StrokeJoin.Miter,
              );
              canvas.drawPath(path, paint);
            }
          } finally {
            canvas.restore();
          }
        }
      } finally {
        canvas.restore();
      }
    } finally {
      if (saved) canvas.restore();
      paint?.delete();
      layer?.delete();
      if (filter !== tint && filter !== luma) filter?.delete();
      luma?.delete();
      tint?.delete();
    }
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const path of this.#paths.values()) path.delete();
    this.#paths.clear();
  }
}
