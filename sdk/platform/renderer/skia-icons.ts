import type {
  SkiaCanvas as Canvas,
  SkiaApi as CanvasKit,
  SkiaColorFilter as ColorFilter,
  SkiaImage as Image,
  SkiaPaint as Paint,
  SkiaPath as Path,
  SkiaSvgDocument,
} from "./skia-api.ts";
import { iconAsset, LUMINANCE_ICONS } from "./icon-assets.ts";
import { decodeIconCommands } from "./icon-commands.mjs";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { Rect, RgbColor } from "./types.ts";

type Artwork =
  | {
      readonly kind: "commands";
      readonly viewBox: readonly number[];
      readonly paths: readonly string[];
    }
  | { readonly kind: "svg"; readonly document: SkiaSvgDocument }
  | { readonly kind: "raster"; readonly image: Image };

/** Owns decoded icon artwork and its native drawing resources. */
export class SkiaIcons {
  readonly #paths = new Map<string, Path>();
  readonly #artwork = new Map<string, Artwork>();
  readonly #loading = new Map<string, Promise<void>>();
  readonly #failed = new Set<string>();
  readonly #abort = new AbortController();
  #disposed = false;
  constructor(
    private readonly kit: CanvasKit,
    private readonly read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
    private readonly invalidate: () => void = () => {},
    private readonly host: {
      readRawIcon?: (source: string, signal: AbortSignal) => Promise<Uint8Array>;
      rasterizeSvg?: (bytes: Uint8Array, signal: AbortSignal) => Promise<CanvasPixels>;
      makeSvg?: (bytes: Uint8Array) => SkiaSvgDocument;
    } = {},
  ) {}
  get resourceCount(): number {
    return this.#paths.size + this.#artwork.size;
  }
  load(asset: string): Promise<void> {
    if (this.#disposed) return Promise.reject(new Error("Icon painter is disposed"));
    if (this.#artwork.has(asset)) return Promise.resolve();
    const pending = this.#loading.get(asset);
    if (pending) return pending;
    const task = (async () => {
      const packed = asset.endsWith(".picon");
      const bytes = await (packed ? (this.host.readRawIcon ?? this.read) : this.read)(
        asset,
        this.#abort.signal,
      );
      if (this.#disposed) return;
      let artwork: Artwork;
      if (packed) {
        const commands = decodeIconCommands(new TextDecoder().decode(bytes));
        artwork = {
          kind: "commands",
          viewBox: commands.viewBox.split(" ").map(Number),
          paths: commands.paths,
        };
      } else if (this.host.makeSvg) {
        artwork = { kind: "svg", document: this.host.makeSvg(bytes) };
      } else if (this.host.rasterizeSvg) {
        const pixels = await this.host.rasterizeSvg(bytes, this.#abort.signal);
        if (this.#disposed) return;
        const image = this.kit.MakeImage(
          {
            width: pixels.width,
            height: pixels.height,
            alphaType: this.kit.AlphaType.Unpremul,
            colorType: this.kit.ColorType.RGBA_8888,
            colorSpace: this.kit.ColorSpace.SRGB,
          },
          pixels.data,
          pixels.width * 4,
        );
        if (!image) throw new Error(`Could not rasterize icon: ${asset}`);
        artwork = { kind: "raster", image };
      } else {
        throw new Error("Skia host has no SVG renderer");
      }
      if (this.#disposed) {
        if (artwork.kind === "svg") artwork.document.delete();
        if (artwork.kind === "raster") artwork.image.delete();
        return;
      }
      this.#artwork.set(asset, artwork);
      this.invalidate();
    })()
      .catch((error: unknown) => {
        if (!this.#disposed) {
          this.#failed.add(asset);
          console.error(`[skia-icons] Unable to load ${asset}`, error);
        }
        throw error;
      })
      .finally(() => this.#loading.delete(asset));
    this.#loading.set(asset, task);
    return task;
  }
  #path(source: string): Path {
    let path = this.#paths.get(source);
    if (!path) {
      let candidate = this.kit.Path.MakeFromSVGString(source);
      if (!candidate) throw new Error("Invalid icon draw command");
      try {
        candidate.setFillType(this.kit.FillType.Winding);
        this.#paths.set(source, candidate);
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
    const artwork = this.#artwork.get(asset);
    if (!artwork) {
      if (!this.#failed.has(asset)) void this.load(asset).catch(() => {});
      return;
    }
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
        if (artwork.kind === "svg") {
          artwork.document.render(canvas, rect.left, rect.top, rect.width, rect.height);
        } else if (artwork.kind === "raster") {
          canvas.drawImageRectOptions(
            artwork.image,
            kit.LTRBRect(0, 0, artwork.image.width(), artwork.image.height()),
            kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom),
            kit.FilterMode.Linear,
            kit.MipmapMode.None,
            paint,
          );
        } else {
          const [x, y, width, height] = artwork.viewBox;
          const scale = Math.min(rect.width / width, rect.height / height);
          canvas.translate(
            rect.left + (rect.width - width * scale) / 2,
            rect.top + (rect.height - height * scale) / 2,
          );
          canvas.scale(scale, scale);
          canvas.translate(-x, -y);
          paint.setColor(kit.BLACK);
          paint.setStyle(kit.PaintStyle.Fill);
          paint.setAntiAlias(true);
          for (const source of artwork.paths) canvas.drawPath(this.#path(source), paint);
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
    this.#abort.abort();
    for (const path of this.#paths.values()) path.delete();
    this.#paths.clear();
    for (const artwork of this.#artwork.values()) {
      if (artwork.kind === "svg") artwork.document.delete();
      if (artwork.kind === "raster") artwork.image.delete();
    }
    this.#artwork.clear();
  }
}
