import type { SkiaApi as CanvasKit, SkiaImage as Image, SkiaSvgDocument } from "./skia-api.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { WidgetId } from "./types.ts";

/** A URL the host reads and decodes, or pixels (straight RGBA) used as they are. */
export type SkiaImageSource = string | CanvasPixels | { readonly encoded: Uint8Array };

export type SkiaImageResult =
  | { readonly state: "ready"; readonly width: number; readonly height: number }
  | { readonly state: "error"; readonly error: unknown }
  | { readonly state: "cancelled" };

interface ImageEntry {
  readonly source: SkiaImageSource;
  readonly abort: AbortController;
  readonly done: Promise<SkiaImageResult>;
  readonly finish: (result: SkiaImageResult) => void;
  image: Image | null;
  pending: boolean;
}

/** Image widgets drawn since the last `takeImageFrameMisses`: with their
 *  image, and still waiting for it (drawn blank). Counted by the painter for
 *  `yore.skia.maskMissDebug`. */
const imageFrameMisses = { drawn: 0, pending: 0 };

export function countImageDraw(drawn: boolean): void {
  if (drawn) imageFrameMisses.drawn++;
  else imageFrameMisses.pending++;
}

export function takeImageFrameMisses(): { drawn: number; pending: number } {
  const misses = { ...imageFrameMisses };
  imageFrameMisses.drawn = imageFrameMisses.pending = 0;
  return misses;
}

/** Renderer-private native image ownership. Sources are read by the selected host. */
export class SkiaImages<TKey = WidgetId> {
  readonly #entries = new Map<TKey, ImageEntry>();
  #disposed = false;
  #revision = 0;

  constructor(
    private readonly kit: CanvasKit,
    private readonly read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
    /** SVG documents, where the host draws them: an SVG file is an image a
     *  browser shows too (Clipart's picker), which no codec decodes. */
    private readonly svg?: (bytes: Uint8Array) => SkiaSvgDocument,
    private readonly rasterizeSvg?: (
      bytes: Uint8Array,
      signal: AbortSignal,
      size: "intrinsic",
    ) => Promise<CanvasPixels>,
  ) {}

  /** Decode an image, or draw an SVG document into one at its own size
   * (Chromium's 300×150 default object for one with no size). */
  async #decode(bytes: Uint8Array, signal: AbortSignal): Promise<Image | null> {
    const image = this.kit.MakeImageFromEncoded(bytes);
    if (image || (!this.svg && !this.rasterizeSvg)) return image;
    const head = new TextDecoder().decode(bytes.subarray(0, 1024));
    if (!/<svg[\s>]/.test(head)) return null;
    if (!this.svg && this.rasterizeSvg) {
      const pixels = await this.rasterizeSvg(bytes, signal, "intrinsic");
      signal.throwIfAborted();
      return this.kit.MakeImage(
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
    }
    if (!this.svg) return null;
    const document = this.svg(bytes);
    try {
      const source = new TextDecoder().decode(bytes);
      const box = /\bviewBox\s*=\s*["'][^"']*?([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(
        /<svg\b[^>]*>/.exec(source)?.[0] ?? "",
      );
      const ratio =
        box && Number(box[1]) > 0 && Number(box[2]) > 0 ? Number(box[1]) / Number(box[2]) : 2;
      const width = Math.max(
        1,
        Math.round(document.width ?? (document.height ? document.height * ratio : 300)),
      );
      const height = Math.max(1, Math.round(document.height ?? width / ratio));
      // An image's own size is untrusted: refuse one too large to draw.
      if (width > 4096 || height > 4096)
        throw new Error(`SVG image is too large to draw: ${String(width)}x${String(height)}`);
      const surface = this.kit.MakeSurface(width, height);
      if (!surface) return null;
      try {
        const canvas = surface.getCanvas();
        canvas.clear(this.kit.TRANSPARENT);
        document.render(canvas, 0, 0, width, height);
        return surface.makeImageSnapshot();
      } finally {
        surface.dispose();
      }
    } finally {
      document.delete();
    }
  }

  get pending(): number {
    return [...this.#entries.values()].filter((entry) => entry.pending).length;
  }
  get nativeImages(): number {
    return [...this.#entries.values()].filter((entry) => entry.image !== null).length;
  }
  /** Advances whenever an entry's image appears or goes: layout reads image
   *  sizes, so a cached layout is stale once this moves. */
  get revision(): number {
    return this.#revision;
  }
  /** Every key with an image or one on its way. */
  keys(): IterableIterator<TKey> {
    return this.#entries.keys();
  }

  get(id: TKey): Image | null {
    return this.#entries.get(id)?.image ?? null;
  }

  set(id: TKey, source: SkiaImageSource): Promise<SkiaImageResult> {
    if (this.#disposed) throw new Error("Skia images are disposed");
    const current = this.#entries.get(id);
    if (current?.source === source) return current.done;
    this.delete(id);
    let finish!: ImageEntry["finish"];
    const done = new Promise<SkiaImageResult>((resolve) => {
      finish = resolve;
    });
    const entry: ImageEntry = {
      source,
      abort: new AbortController(),
      done,
      finish,
      image: null,
      pending: true,
    };
    this.#entries.set(id, entry);
    void this.#load(id, entry);
    return done;
  }

  async #load(id: TKey, entry: ImageEntry): Promise<void> {
    try {
      const source = entry.source;
      let image: Image | null;
      if (typeof source === "string") {
        const bytes = await this.read(source, entry.abort.signal);
        // A provider may ignore abort; stale completions must never decode or publish.
        if (this.#entries.get(id) !== entry) return;
        image = await this.#decode(bytes, entry.abort.signal);
        if (this.#entries.get(id) !== entry) {
          image?.delete();
          return;
        }
        if (!image) throw new Error(`Could not decode image: ${source}`);
      } else if ("encoded" in source) {
        image = await this.#decode(source.encoded, entry.abort.signal);
        if (this.#entries.get(id) !== entry) {
          image?.delete();
          return;
        }
        if (!image) throw new Error("Could not decode encoded scene image");
      } else {
        const kit = this.kit;
        image = kit.MakeImage(
          {
            width: source.width,
            height: source.height,
            alphaType: kit.AlphaType.Unpremul,
            colorType: kit.ColorType.RGBA_8888,
            colorSpace: kit.ColorSpace.SRGB,
          },
          source.data,
          source.width * 4,
        );
        if (!image)
          throw new Error(
            `Could not make a ${String(source.width)}x${String(source.height)} image`,
          );
      }
      entry.image = image;
      entry.pending = false;
      this.#revision++;
      entry.finish({ state: "ready", width: image.width(), height: image.height() });
    } catch (error) {
      if (this.#entries.get(id) !== entry) return;
      entry.pending = false;
      entry.finish({ state: "error", error });
    }
  }

  delete(id: TKey): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    entry.abort.abort();
    if (entry.image) this.#revision++;
    entry.image?.delete();
    entry.image = null;
    entry.pending = false;
    entry.finish({ state: "cancelled" });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const id of this.#entries.keys()) this.delete(id);
  }
}
