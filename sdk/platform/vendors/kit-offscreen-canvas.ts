// OffscreenCanvas, ImageBitmap and Image for engines that run in a native
// worker, where Bun has none of them. Drawing is CanvasKit's own Canvas2D
// emulation (paths, arcs, gradients, text, images), so a vendored 2D drawing
// path runs unchanged; decoded images also expose RGBA `data` so the native
// WebGL bridge can upload them as textures.
import type {
  CanvasKit,
  EmulatedCanvas2D,
  Image as KitImage,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";

const RGBA = (kit: CanvasKit, width: number, height: number) => ({
  width,
  height,
  colorType: kit.ColorType.RGBA_8888,
  alphaType: kit.AlphaType.Unpremul,
  colorSpace: kit.ColorSpace.SRGB,
});

/** What drawImage and texImage2D accept from this runtime. */
interface KitSource {
  kitImage(): KitImage;
}

export interface KitCanvasRuntime {
  readonly OffscreenCanvas: new (width: number, height: number) => object;
  readonly Image: new () => object;
}

export async function loadKitCanvasRuntime(root: string): Promise<KitCanvasRuntime> {
  const kit = await loadDrawingKit({ root, software: true });
  const fontBytes = await (
    await fetch(new URL("fonts/LiberationSans-Regular.ttf", root))
  ).arrayBuffer();
  const boldBytes = await (
    await fetch(new URL("fonts/LiberationSans-Bold.ttf", root))
  ).arrayBuffer();

  const imageOf = (source: unknown): unknown =>
    source && typeof (source as KitSource).kitImage === "function"
      ? (source as KitSource).kitImage()
      : source;

  class KitImageBitmap implements KitSource {
    constructor(
      readonly width: number,
      readonly height: number,
      readonly data: Uint8ClampedArray,
    ) {}
    #image: KitImage | null = null;
    kitImage(): KitImage {
      this.#image ??= kit.MakeImage(RGBA(kit, this.width, this.height), this.data, this.width * 4)!;
      return this.#image;
    }
    close(): void {
      this.#image?.delete();
      this.#image = null;
    }
  }

  class KitOffscreenCanvas implements KitSource {
    #width: number;
    #height: number;
    #canvas!: EmulatedCanvas2D;
    #context!: CanvasRenderingContext2D;
    readonly #facade: CanvasRenderingContext2D;

    constructor(width: number, height: number) {
      this.#width = Math.max(1, width | 0);
      this.#height = Math.max(1, height | 0);
      this.#make();
      // One context object for the canvas's life, as a browser gives; it
      // forwards to the current backing, which a size change replaces.
      this.#facade = new Proxy({} as CanvasRenderingContext2D, {
        get: (_target, name) => {
          if (name === "canvas") return this;
          if (name === "drawImage")
            return (source: unknown, ...rest: number[]) =>
              (this.#context.drawImage as (...args: unknown[]) => void)(imageOf(source), ...rest);
          const value = (this.#context as unknown as Record<PropertyKey, unknown>)[name];
          return typeof value === "function" ? value.bind(this.#context) : value;
        },
        set: (_target, name, value) => {
          (this.#context as unknown as Record<PropertyKey, unknown>)[name] = value;
          return true;
        },
      });
    }

    #make(): void {
      this.#canvas?.dispose();
      this.#canvas = kit.MakeCanvas(this.#width, this.#height);
      this.#canvas.loadFont(fontBytes, { family: "sans-serif", style: "normal", weight: "400" });
      this.#canvas.loadFont(boldBytes, { family: "sans-serif", style: "normal", weight: "700" });
      this.#context = this.#canvas.getContext("2d")!;
    }

    get width(): number {
      return this.#width;
    }
    set width(value: number) {
      this.#width = Math.max(1, value | 0);
      this.#make();
    }
    get height(): number {
      return this.#height;
    }
    set height(value: number) {
      this.#height = Math.max(1, value | 0);
      this.#make();
    }

    getContext(kind: string): CanvasRenderingContext2D | null {
      return kind === "2d" ? this.#facade : null;
    }

    /** The current pixels, RGBA, unpremultiplied. */
    pixels(): Uint8ClampedArray {
      return this.#context.getImageData(0, 0, this.#width, this.#height).data;
    }

    kitImage(): KitImage {
      return kit.MakeImage(RGBA(kit, this.#width, this.#height), this.pixels(), this.#width * 4)!;
    }

    transferToImageBitmap(): KitImageBitmap {
      const bitmap = new KitImageBitmap(this.#width, this.#height, this.pixels());
      this.#make();
      return bitmap;
    }
  }

  class KitHtmlImage extends EventTarget implements KitSource {
    width = 0;
    height = 0;
    complete = false;
    crossOrigin: string | null = null;
    #src = "";
    #image: KitImage | null = null;
    #data: Uint8ClampedArray | null = null;
    onload: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;

    get naturalWidth(): number {
      return this.width;
    }
    get naturalHeight(): number {
      return this.height;
    }
    get src(): string {
      return this.#src;
    }
    set src(url: string) {
      this.#src = url;
      void (async () => {
        try {
          const response = await fetch(new URL(url, root));
          if (!response.ok) throw new Error(`${url}: ${response.status}`);
          const image = kit.MakeImageFromEncoded(new Uint8Array(await response.arrayBuffer()));
          if (!image) throw new Error(`${url}: not an image`);
          this.#image = image;
          this.width = image.width();
          this.height = image.height();
          this.complete = true;
          const event = new Event("load");
          this.dispatchEvent(event);
          this.onload?.(event);
        } catch {
          const event = new Event("error");
          this.dispatchEvent(event);
          this.onerror?.(event);
        }
      })();
    }
    /** RGBA pixels: what the native WebGL bridge uploads. */
    get data(): Uint8ClampedArray {
      if (!this.#data) {
        const pixels = this.#image?.readPixels(0, 0, RGBA(kit, this.width, this.height));
        this.#data = new Uint8ClampedArray(pixels ?? new Uint8Array(this.width * this.height * 4));
      }
      return this.#data;
    }
    kitImage(): KitImage {
      if (!this.#image) throw new Error("image is not loaded");
      return this.#image;
    }
    decode(): Promise<void> {
      return this.complete
        ? Promise.resolve()
        : new Promise((resolve) => {
            this.addEventListener("load", () => resolve(), { once: true });
          });
    }
  }

  return { OffscreenCanvas: KitOffscreenCanvas, Image: KitHtmlImage };
}
