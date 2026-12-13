import type { SkiaApi as CanvasKit, SkiaImage as Image, SkiaSvgDocument } from "./skia-api.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { WidgetId } from "./types.ts";
import { noteTurn } from "../turn-watch.ts";

/** A URL the host reads and decodes, or pixels (straight RGBA) used as they are. */
export type SkiaImageSource = string | CanvasPixels | { readonly encoded: Uint8Array };

export type SkiaImageResult =
  | { readonly state: "ready"; readonly width: number; readonly height: number }
  | { readonly state: "error"; readonly error: unknown }
  | { readonly state: "cancelled" };

interface ImageEntry {
  readonly source: SkiaImageSource;
  /** Whether `image` is the shared cache's (released, never deleted, here). */
  shared: boolean;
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
let countingImageDraws = false;

/** Whether the painter counts image draws (set each frame by the debug flag). */
export function imageDrawsCounted(): boolean {
  return countingImageDraws;
}

export function countImageDraws(on: boolean): void {
  countingImageDraws = on;
}

export function countImageDraw(drawn: boolean): void {
  if (drawn) imageFrameMisses.drawn++;
  else imageFrameMisses.pending++;
}

export function takeImageFrameMisses(): { drawn: number; pending: number } {
  const misses = { ...imageFrameMisses };
  imageFrameMisses.drawn = imageFrameMisses.pending = 0;
  return misses;
}

/** Decoded images that no widget shows any more are kept up to this many
 *  bytes (4 a pixel), most recently released last, so scrolling back to them
 *  draws without reading and decoding them again. */
export const IDLE_IMAGE_BYTES = 24 * 1024 * 1024;

/** Whether `source` names the same bytes for as long as this session lasts,
 *  so its decoded image may be shared and kept by the string alone:
 *  - a `data:` URL carries its bytes;
 *  - a `blob:` URL names one immutable Blob, and a URL is never minted
 *    twice (the VFS mints a new one when a file is overwritten:
 *    `notifyChange` in vfs-instance.ts, `dropUrl` in real-file-system.ts);
 *  - a path with no scheme is a host asset (the site, the checkout, the
 *    app bundle's resources), which does not change while the app runs.
 *  Anything else (`http:`, `https:`, `file:`, …) may change under the same
 *  string, so each widget reads and decodes it for itself, as before images
 *  were shared, and a new widget sees the bytes as they are now. */
export function immutableImageSource(source: string): boolean {
  if (source.startsWith("data:") || source.startsWith("blob:")) return true;
  return !/^[a-z][a-z\d+.-]*:/i.test(source);
}

/** Images decoded from an immutable source (`immutableImageSource`), shared
 *  by every widget (and window) on one CanvasKit that shows that source. */
class SharedImages {
  readonly #live = new Map<string, { image: Image; refs: number }>();
  readonly #idle = new Map<string, Image>();
  #idleBytes = 0;
  /** The image for `source`, now held by one more widget, or null. */
  take(source: string): Image | null {
    const live = this.#live.get(source);
    if (live) {
      live.refs++;
      return live.image;
    }
    const idle = this.#idle.get(source);
    if (!idle) return null;
    this.#idle.delete(source);
    this.#idleBytes -= bytesOf(idle);
    this.#live.set(source, { image: idle, refs: 1 });
    return idle;
  }
  /** Shares a newly decoded image, held by its first widget. A source decoded
   *  twice at once keeps the first image and deletes the second. */
  add(source: string, image: Image): Image {
    const shared = this.take(source);
    if (shared) {
      image.delete();
      return shared;
    }
    this.#live.set(source, { image, refs: 1 });
    return image;
  }
  release(source: string): void {
    const live = this.#live.get(source);
    if (!live) return;
    if (--live.refs > 0) return;
    this.#live.delete(source);
    this.#idle.set(source, live.image);
    this.#idleBytes += bytesOf(live.image);
    for (const [oldest, image] of this.#idle) {
      if (this.#idleBytes <= IDLE_IMAGE_BYTES) break;
      this.#idle.delete(oldest);
      this.#idleBytes -= bytesOf(image);
      image.delete();
    }
  }
  get idleBytes(): number {
    return this.#idleBytes;
  }
}

function bytesOf(image: Image): number {
  return image.width() * image.height() * 4;
}

const sharedImages = new WeakMap<CanvasKit, SharedImages>();

/** Renderer-private native image ownership. Sources are read by the selected host. */
export class SkiaImages<TKey = WidgetId> {
  readonly #entries = new Map<TKey, ImageEntry>();
  #disposed = false;
  #revision = 0;
  readonly #shared: SharedImages;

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
  ) {
    let shared = sharedImages.get(kit);
    if (!shared) {
      shared = new SharedImages();
      sharedImages.set(kit, shared);
    }
    this.#shared = shared;
  }

  /** Bytes of decoded images no widget shows, kept for reuse. */
  get idleBytes(): number {
    return this.#shared.idleBytes;
  }

  /** Decode an image, or draw an SVG document into one at its own size
   * (Chromium's 300×150 default object for one with no size). */
  async #decode(bytes: Uint8Array, signal: AbortSignal): Promise<Image | null> {
    const started = performance.now();
    try {
      return await this.#decodeNow(bytes, signal);
    } finally {
      // Its synchronous part and anything awaited inside (a worker raster).
      noteTurn("image.decode");
      noteTurn("image.decode.ms", performance.now() - started);
    }
  }
  async #decodeNow(bytes: Uint8Array, signal: AbortSignal): Promise<Image | null> {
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

  /** While collecting (`collectBlankDraws`), the images drawn blank: their
   *  widget was in view while its image was still on its way. */
  #blank: Set<TKey> | null = null;
  /** Starts collecting the images painted blank, until `takeBlankDraws`. */
  collectBlankDraws(): void {
    this.#blank = new Set();
  }
  get collectingBlankDraws(): boolean {
    return this.#blank !== null;
  }
  /** A widget showing `id` was painted in view with no image (the painter
   *  says so while collecting): kept when that image is still loading (one
   *  that failed is not coming). */
  noteBlankDraw(id: TKey): void {
    if (this.loading(id)) this.#blank?.add(id);
  }
  takeBlankDraws(): ReadonlySet<TKey> {
    const blank = this.#blank ?? new Set<TKey>();
    this.#blank = null;
    return blank;
  }
  /** Whether `id`'s image is still on its way. */
  loading(id: TKey): boolean {
    return this.#entries.get(id)?.pending === true;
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
      shared: false,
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
        const shareable = immutableImageSource(source);
        const cached = shareable ? this.#shared.take(source) : null;
        if (cached) {
          this.#publish(entry, cached, true);
          return;
        }
        const bytes = await this.read(source, entry.abort.signal);
        // A provider may ignore abort; stale completions must never decode or publish.
        if (this.#entries.get(id) !== entry) return;
        image = await this.#decode(bytes, entry.abort.signal);
        if (this.#entries.get(id) !== entry) {
          image?.delete();
          return;
        }
        if (!image) throw new Error(`Could not decode image: ${source}`);
        if (shareable) {
          this.#publish(entry, this.#shared.add(source, image), true);
          return;
        }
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
      this.#publish(entry, image, false);
    } catch (error) {
      if (this.#entries.get(id) !== entry) return;
      entry.pending = false;
      entry.finish({ state: "error", error });
    }
  }

  #publish(entry: ImageEntry, image: Image, shared: boolean): void {
    entry.image = image;
    entry.shared = shared;
    entry.pending = false;
    this.#revision++;
    entry.finish({ state: "ready", width: image.width(), height: image.height() });
  }

  delete(id: TKey): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    entry.abort.abort();
    if (entry.image) this.#revision++;
    if (entry.shared && typeof entry.source === "string") {
      if (entry.image) this.#shared.release(entry.source);
    } else entry.image?.delete();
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
