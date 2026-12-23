import type {
  SkiaCanvas as Canvas,
  SkiaApi as CanvasKit,
  SkiaColorFilter as ColorFilter,
  SkiaImage as Image,
  SkiaPaint as Paint,
  SkiaPath as Path,
  SkiaSvgDocument,
} from "./skia-api.ts";
import { iconAsset, lagoonTintMask, lagoonIconAsset, LUMINANCE_ICONS } from "./icon-assets.ts";
import { decodeIconCommands, paintIconCommands } from "./icon-commands.mjs";
import { SkiaMasks } from "./skia-masks.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { Rect, RgbColor } from "./types.ts";

type Artwork =
  | {
      readonly kind: "commands";
      readonly viewBox: string;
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
  readonly #unknown = new Set<string>();
  readonly #abort = new AbortController();
  readonly #masks: SkiaMasks<string>;
  #disposed = false;
  #isDisposed(): boolean {
    return this.#disposed;
  }
  constructor(
    private readonly kit: CanvasKit,
    private readonly read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
    private readonly invalidate: () => void = () => {},
    private readonly host: {
      rasterizeSvg?: (bytes: Uint8Array, signal: AbortSignal) => Promise<CanvasPixels>;
      makeSvg?: (bytes: Uint8Array) => SkiaSvgDocument;
    } = {},
    /** Device pixels per canvas unit. Packed artwork snaps its edges to this
     *  grid, as the DOM's icon canvases snap to `devicePixelRatio`; snapping
     *  to whole canvas units instead leaves uneven strokes at 2x. */
    private readonly rasterScale: () => number = () => 1,
    private readonly lagoon: () => boolean = () => false,
  ) {
    this.#masks = new SkiaMasks<string>(
      kit,
      read,
      host.makeSvg,
      host.rasterizeSvg,
      () => {
        this.invalidate();
      },
      rasterScale,
      () => {
        this.invalidate();
      },
    );
  }
  /** While collecting (`collectBlankDraws`), the icons drawn in view
   *  before their artwork loaded (with those its masks drew blank). */
  #blank: Set<string> | null = null;
  /** Starts collecting the icons drawn blank, until `takeBlankDraws`. */
  collectBlankDraws(): void {
    this.#blank = new Set();
    this.#masks.collectBlankDraws();
  }
  takeBlankDraws(): ReadonlySet<string> {
    const blank = this.#blank ?? new Set<string>();
    this.#blank = null;
    for (const asset of this.#masks.takeBlankDraws()) blank.add(asset);
    return blank;
  }
  /** Removes from `assets` the icons that draw now, or never will (their
   *  load failed). */
  settle(assets: Set<string>): void {
    const masks = new Set<string>();
    for (const asset of assets)
      if (this.#failed.has(asset) || this.#artwork.has(asset)) assets.delete(asset);
      else if (this.#masks.has(asset)) masks.add(asset);
    this.#masks.settle(masks);
    for (const asset of assets)
      if (this.#masks.has(asset) && !masks.has(asset)) assets.delete(asset);
  }
  #noteBlank(canvas: Canvas, asset: string, rect: Rect): void {
    if (
      this.#blank &&
      rect.width > 0 &&
      rect.height > 0 &&
      !canvas.quickReject(this.kit.LTRBRect(rect.left, rect.top, rect.right, rect.bottom))
    )
      this.#blank.add(asset);
  }
  get resourceCount(): number {
    return this.#paths.size + this.#artwork.size + this.#masks.size;
  }
  load(asset: string): Promise<void> {
    if (this.#disposed) return Promise.reject(new Error("Icon painter is disposed"));
    if (asset.startsWith("img/icons/pixelarticons/") && asset.endsWith(".svg")) {
      const pending = this.#loading.get(asset);
      if (pending) return pending;
      if (this.#masks.has(asset)) return Promise.resolve();
      const job = this.#masks.set(asset, asset);
      // Loaded for another window: it is drawn from now on.
      if (this.#masks.isReady(asset)) return Promise.resolve();
      const task = job
        .then((result) => {
          if (result.state === "error") {
            this.#masks.delete(asset);
            throw result.error;
          }
          if (result.state === "ready") this.invalidate();
        })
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
    if (this.#artwork.has(asset)) return Promise.resolve();
    const pending = this.#loading.get(asset);
    if (pending) return pending;
    const task = (async () => {
      const packed = asset.endsWith(".picon");
      const bytes = await this.read(asset, this.#abort.signal);
      if (this.#disposed) return;
      let artwork: Artwork;
      if (packed) {
        const commands = decodeIconCommands(new TextDecoder().decode(bytes));
        artwork = {
          kind: "commands",
          viewBox: commands.viewBox,
          paths: commands.paths,
        };
      } else if (this.host.makeSvg) {
        artwork = { kind: "svg", document: this.host.makeSvg(bytes) };
      } else if (this.host.rasterizeSvg) {
        const pixels = await this.host.rasterizeSvg(bytes, this.#abort.signal);
        if (this.#isDisposed()) return;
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
      if (this.#isDisposed()) {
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
    const sprite = this.lagoon() ? lagoonIconAsset(name) : undefined;
    if (sprite) {
      this.drawAsset(canvas, sprite, rect, color, false, true);
      const tint = lagoonTintMask(name);
      if (tint) this.drawAsset(canvas, tint, rect, color);
      return;
    }
    const asset = iconAsset(name);
    if (!asset) {
      if (!this.#unknown.has(name)) {
        this.#unknown.add(name);
        console.warn(`[skia-icons] Unknown icon: ${name}`);
      }
      return;
    }
    this.drawAsset(canvas, asset, rect, color, LUMINANCE_ICONS.has(name.replace(/^px-/, "")));
  }

  drawAsset(
    canvas: Canvas,
    asset: string,
    rect: Rect,
    color: RgbColor,
    luminance = false,
    fullColor = false,
  ): void {
    if (this.#disposed) throw new Error("Icon painter is disposed");
    if (!luminance && asset.startsWith("img/icons/pixelarticons/") && asset.endsWith(".svg")) {
      if (!this.#masks.has(asset) && !this.#failed.has(asset)) {
        void this.load(asset).catch(() => {});
        if (!this.#masks.isReady(asset)) {
          this.#noteBlank(canvas, asset, rect);
          return;
        }
      }
      this.#masks.draw(asset, canvas, rect, color);
      return;
    }
    const artwork = this.#artwork.get(asset);
    if (!artwork) {
      if (!this.#failed.has(asset)) {
        this.#noteBlank(canvas, asset, rect);
        void this.load(asset).catch(() => {});
      }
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
      layer = new kit.Paint();
      if (fullColor) layer.setAlphaf(color.opacity);
      else {
        tint = kit.ColorFilter.MakeBlend(
          kit.Color(...color.rgb, color.opacity),
          kit.BlendMode.SrcIn,
        );
        luma = luminance ? kit.ColorFilter.MakeLuma() : null;
        filter = luma ? kit.ColorFilter.MakeCompose(tint, luma) : tint;
        layer.setColorFilter(filter);
      }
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
            fullColor ? kit.FilterMode.Nearest : kit.FilterMode.Linear,
            kit.MipmapMode.None,
            paint,
          );
        } else {
          paint.setColor(kit.BLACK);
          paint.setStyle(kit.PaintStyle.Fill);
          paint.setAntiAlias(true);
          const pathPaint = paint;
          paintIconCommands(
            artwork,
            canvas,
            rect,
            (source) => {
              canvas.drawPath(this.#path(source), pathPaint);
            },
            this.rasterScale(),
          );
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
    this.#masks.dispose();
  }
}
