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
  readonly ImageData: new (
    data: Uint8ClampedArray | number,
    width: number,
    height?: number,
  ) => KitImageDataShape;
  /** Decodes pixels (an ImageData, a canvas, a bitmap) or an encoded image
   *  Blob (PNG, BMP, …) into a bitmap whose RGBA `data` is readable. */
  readonly createImageBitmap: (
    source: unknown,
    sx?: number,
    sy?: number,
    sw?: number,
    sh?: number,
  ) => Promise<{
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
  }>;
}

interface KitImageDataShape {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** The `sw × sh` rectangle at (sx, sy) of RGBA pixels, transparent outside. */
function cropPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): Uint8ClampedArray {
  if (sx === 0 && sy === 0 && sw === width && sh === height) return new Uint8ClampedArray(data);
  const out = new Uint8ClampedArray(sw * sh * 4);
  for (let row = 0; row < sh; row++) {
    const y = sy + row;
    if (y < 0 || y >= height) continue;
    const from = Math.max(0, sx);
    const to = Math.min(width, sx + sw);
    if (to <= from) continue;
    out.set(
      data.subarray((y * width + from) * 4, (y * width + to) * 4),
      (row * sw + from - sx) * 4,
    );
  }
  return out;
}

/** The minified names of an emulated gradient's shader protocol: the method
 *  that makes its shader (it calls a `Shader.Make…`), the one that frees it
 *  (it deletes without making) and the one that copies it (it constructs). */
export function gradientProtocol(gradient: object): {
  readonly shader: string;
  readonly free: string;
  readonly copy: string;
} {
  const methods = Object.entries(gradient).filter(
    ([name, value]) => typeof value === "function" && name !== "addColorStop",
  ) as [string, (...args: never[]) => unknown][];
  const named = (test: (source: string) => boolean, role: string) => {
    const found = methods.filter(([, value]) => test(String(value)));
    if (found.length !== 1)
      throw new Error(`CanvasKit's gradient protocol has no single ${role} method`);
    return found[0]![0];
  };
  return {
    shader: named((source) => /Shader\.Make/.test(source), "shader"),
    free: named(
      (source) =>
        !/Shader\.Make/.test(source) && /\.delete\(\)/.test(source) && !/\bnew\b/.test(source),
      "free",
    ),
    copy: named((source) => /\bnew\b/.test(source) && !/Shader\.Make/.test(source), "copy"),
  };
}

export async function loadKitCanvasRuntime(root: string): Promise<KitCanvasRuntime> {
  const kit = await loadDrawingKit({ root, software: true });
  const fontBytes = await (
    await fetch(new URL("fonts/LiberationSans-Regular.ttf", root))
  ).arrayBuffer();
  const boldBytes = await (
    await fetch(new URL("fonts/LiberationSans-Bold.ttf", root))
  ).arrayBuffer();

  // The emulation keeps fonts in one table for every canvas, but a canvas
  // frees the faces it loaded when it is disposed. So the faces are loaded
  // once, on a canvas that lives as long as the runtime.
  const fonts = kit.MakeCanvas(1, 1);
  fonts.loadFont(fontBytes, { family: "sans-serif", style: "normal", weight: "400" });
  fonts.loadFont(boldBytes, { family: "sans-serif", style: "normal", weight: "700" });

  // CSS colours (names included) parsed the way the emulation parses a style.
  const scratch = fonts.getContext("2d")!;
  const parseColor = (color: string): Float32Array => {
    scratch.fillStyle = "#000000";
    scratch.fillStyle = color;
    return kit.parseColorString(String(scratch.fillStyle));
  };

  const imageOf = (source: unknown): unknown =>
    source && typeof (source as KitSource).kitImage === "function"
      ? (source as KitSource).kitImage()
      : source;

  // CanvasKit's Canvas2D emulation has no conic gradient. Its styles take any
  // gradient that answers its (vendor-internal) shader protocol: one method
  // makes the shader under the current transform, one frees it and one
  // copies the gradient for save(). Their names are Closure's minified ones
  // and change with every CanvasKit build, so they are read off one of the
  // emulation's own gradients by what each does.
  const protocol = gradientProtocol(scratch.createLinearGradient(0, 0, 1, 1));
  class KitConicGradient {
    #stops: { offset: number; color: Float32Array }[] = [];
    #shader: { delete(): void } | null = null;
    constructor(
      readonly start: number,
      readonly x: number,
      readonly y: number,
    ) {}
    addColorStop(offset: number, color: string): void {
      if (!(offset >= 0 && offset <= 1)) throw new RangeError("offset must be between 0 and 1");
      this.#stops = [
        ...this.#stops.filter((stop) => stop.offset !== offset),
        {
          offset,
          color: parseColor(color),
        },
      ].sort((a, b) => a.offset - b.offset);
    }
    shader(matrix: number[]) {
      this.free();
      const local = kit.Matrix.multiply(matrix, kit.Matrix.rotated(this.start, this.x, this.y));
      const stops = this.#stops.length ? this.#stops : [{ offset: 0, color: kit.TRANSPARENT }];
      this.#shader = kit.Shader.MakeSweepGradient(
        this.x,
        this.y,
        stops.map((stop) => stop.color),
        stops.map((stop) => stop.offset),
        kit.TileMode.Clamp,
        local,
      );
      return this.#shader;
    }
    free(): void {
      this.#shader?.delete();
      this.#shader = null;
    }
    copy(): KitConicGradient {
      const copy = new KitConicGradient(this.start, this.x, this.y);
      copy.#stops = [...this.#stops];
      return copy;
    }
  }

  const methods = KitConicGradient.prototype as unknown as Record<string, unknown>;
  methods[protocol.shader] = KitConicGradient.prototype.shader;
  methods[protocol.free] = KitConicGradient.prototype.free;
  methods[protocol.copy] = KitConicGradient.prototype.copy;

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
      // The emulation draws text left-aligned on the alphabetic baseline
      // whatever textAlign and textBaseline say; the facade keeps both (with
      // save/restore) and moves the text itself.
      let align = "start";
      let baseline = "alphabetic";
      const saved: [string, string][] = [];
      const placed =
        (draw: "fillText" | "strokeText") =>
        (text: string, x: number, y: number, ...rest: number[]) => {
          const context = this.#context;
          const width = context.measureText(String(text)).width;
          const size = Number(/([\d.]+)px/.exec(context.font)?.[1] ?? 10);
          const dx =
            align === "center" ? -width / 2 : align === "right" || align === "end" ? -width : 0;
          const dy =
            baseline === "middle"
              ? size * 0.35
              : baseline === "top" || baseline === "hanging"
                ? size * 0.8
                : baseline === "bottom" || baseline === "ideographic"
                  ? -size * 0.2
                  : 0;
          context[draw](String(text), x + dx, y + dy, ...rest);
        };
      this.#facade = new Proxy({} as CanvasRenderingContext2D, {
        get: (_target, name) => {
          if (name === "canvas") return this;
          if (name === "textAlign") return align;
          if (name === "textBaseline") return baseline;
          if (name === "fillText" || name === "strokeText") return placed(name);
          if (name === "save")
            return () => {
              saved.push([align, baseline]);
              this.#context.save();
            };
          if (name === "restore")
            return () => {
              [align, baseline] = saved.pop() ?? [align, baseline];
              this.#context.restore();
            };
          if (name === "createConicGradient")
            return (start: number, x: number, y: number) => new KitConicGradient(start, x, y);
          if (name === "drawImage")
            return (source: unknown, ...rest: number[]) =>
              (this.#context.drawImage as (...args: unknown[]) => void)(imageOf(source), ...rest);
          const value = (this.#context as unknown as Record<PropertyKey, unknown>)[name];
          return typeof value === "function" ? value.bind(this.#context) : value;
        },
        set: (_target, name, value) => {
          if (name === "textAlign") {
            align = String(value);
            return true;
          }
          if (name === "textBaseline") {
            baseline = String(value);
            return true;
          }
          (this.#context as unknown as Record<PropertyKey, unknown>)[name] = value;
          return true;
        },
      });
    }

    #make(): void {
      this.#canvas?.dispose();
      this.#canvas = kit.MakeCanvas(this.#width, this.#height);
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

  class KitImageData implements KitImageDataShape {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
    constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
      if (typeof data === "number") {
        this.width = data;
        this.height = width;
        this.data = new Uint8ClampedArray(data * width * 4);
      } else {
        this.width = width;
        this.height = height ?? data.length / 4 / width;
        this.data = data;
      }
    }
  }

  const pixelsOf = async (
    source: unknown,
  ): Promise<{ width: number; height: number; data: Uint8ClampedArray }> => {
    if (source instanceof Blob) {
      const image = kit.MakeImageFromEncoded(new Uint8Array(await source.arrayBuffer()));
      if (!image)
        throw new DOMException("The source image could not be decoded.", "InvalidStateError");
      try {
        const width = image.width();
        const height = image.height();
        const pixels = image.readPixels(0, 0, RGBA(kit, width, height));
        if (!pixels)
          throw new DOMException("The source image could not be read.", "InvalidStateError");
        return { width, height, data: new Uint8ClampedArray(pixels) };
      } finally {
        image.delete();
      }
    }
    if (source instanceof KitOffscreenCanvas)
      return { width: source.width, height: source.height, data: source.pixels() };
    const shape = source as Partial<KitImageDataShape>;
    if (shape && shape.data instanceof Uint8ClampedArray && shape.width && shape.height)
      return { width: shape.width, height: shape.height, data: shape.data };
    throw new TypeError("createImageBitmap: unsupported source");
  };

  const createImageBitmap = async (
    source: unknown,
    sx?: number,
    sy?: number,
    sw?: number,
    sh?: number,
  ): Promise<KitImageBitmap> => {
    const { width, height, data } = await pixelsOf(source);
    const cropped = sw !== undefined && sh !== undefined;
    const w = cropped ? sw : width;
    const h = cropped ? sh : height;
    return new KitImageBitmap(w, h, cropPixels(data, width, height, sx ?? 0, sy ?? 0, w, h));
  };

  return {
    OffscreenCanvas: KitOffscreenCanvas,
    Image: KitHtmlImage,
    ImageData: KitImageData,
    createImageBitmap,
  };
}
