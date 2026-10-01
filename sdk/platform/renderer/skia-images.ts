import type { SkiaApi as CanvasKit, SkiaImage as Image } from "./skia-api.ts";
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

/** Renderer-private native image ownership. Sources are read by the selected host. */
export class SkiaImages<TKey = WidgetId> {
  readonly #entries = new Map<TKey, ImageEntry>();
  #disposed = false;

  constructor(
    private readonly kit: CanvasKit,
    private readonly read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
  ) {}

  get pending(): number {
    return [...this.#entries.values()].filter((entry) => entry.pending).length;
  }
  get nativeImages(): number {
    return [...this.#entries.values()].filter((entry) => entry.image !== null).length;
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
        image = this.kit.MakeImageFromEncoded(bytes);
        if (!image) throw new Error(`Could not decode image: ${source}`);
      } else if ("encoded" in source) {
        image = this.kit.MakeImageFromEncoded(source.encoded);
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
        if (!image) throw new Error(`Could not make a ${source.width}x${source.height} image`);
      }
      entry.image = image;
      entry.pending = false;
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
