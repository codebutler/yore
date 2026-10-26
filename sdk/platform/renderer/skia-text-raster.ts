import type { SkiaApi, InputColor } from "./skia-api.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import {
  SkiaParagraphText,
  type PreparedParagraphPaint,
  type ParagraphMetrics,
  type ParagraphSelection,
  type StyledParagraph,
} from "./skia-paragraph.ts";
import type { NativeFontAssets } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";
import type { WrapBand } from "./float-wrap.ts";

export interface RasterParagraphInput {
  readonly text: string;
  readonly style: TypographyState;
  readonly width: number;
  readonly color: readonly number[];
  readonly colors: Readonly<Record<string, readonly number[]>>;
  readonly styled: StyledParagraph | null;
  readonly wrap: readonly WrapBand[] | null;
}
export interface TextRasterTile {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}
export interface TextRasterIcon {
  readonly name: string;
  readonly rect: { left: number; top: number; width: number; height: number };
  readonly color: number[];
}
export interface TextRasterResult {
  readonly pixels: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly metrics: ParagraphMetrics;
  readonly icons: readonly TextRasterIcon[];
}
interface Entry {
  readonly text: string;
  readonly context: string;
  readonly cost: number;
  readonly paint: PreparedParagraphPaint;
}

/** Worker-side layouts live across tile requests. Only small clipped raster
 * buffers cross back to the page; no native paragraph ever leaves this owner. */
export class SkiaTextRaster {
  readonly #fonts: NativeFontCollection;
  readonly #paragraphs: SkiaParagraphText;
  readonly #texts = new Map<string, Map<string, Entry>>();
  readonly #lru = new Set<Entry>();
  #units = 0;
  #disposed = false;
  #icons: TextRasterIcon[] = [];
  #tile: TextRasterTile | null = null;
  constructor(
    readonly kit: SkiaApi,
    fonts: NativeFontAssets<NonNullable<TypographyState["family"]>>,
    readonly limits = { entries: 32, units: 8_388_608 },
  ) {
    this.#fonts = new NativeFontCollection(kit, fonts);
    this.#paragraphs = new SkiaParagraphText(kit, this.#fonts, { missingGlyphs: () => {} });
  }
  #layout(input: RasterParagraphInput): PreparedParagraphPaint {
    const text = input.styled?.state.text ?? input.text;
    const context = JSON.stringify([
      input.style,
      input.width,
      input.color,
      input.colors,
      input.styled?.state.ranges,
      input.styled?.state.links,
      input.styled?.hoverLink,
      input.wrap,
    ]);
    const hit = this.#texts.get(text)?.get(context);
    if (hit) {
      this.#lru.delete(hit);
      this.#lru.add(hit);
      return hit.paint;
    }
    const cost = text.length + context.length;
    if (cost > this.limits.units)
      throw new Error("Text raster input exceeds retained layout budget");
    while (
      this.#lru.size &&
      (this.#lru.size >= this.limits.entries || this.#units + cost > this.limits.units)
    )
      this.#evict(this.#lru.values().next().value!);
    const paint = this.#paragraphs.preparePaint(
      input.text,
      input.style,
      input.width,
      Float32Array.from(input.color),
      input.styled,
      {
        color: (value) => Float32Array.from(input.colors[JSON.stringify(value)] ?? input.color),
        icon: (name, rect, color) => {
          const tile = this.#tile;
          if (
            tile &&
            rect.left < tile.left + tile.width &&
            rect.left + rect.width > tile.left &&
            rect.top < tile.top + tile.height &&
            rect.top + rect.height > tile.top
          )
            this.#icons.push({ name, rect, color: Array.from(color) });
        },
      },
      input.wrap,
    );
    const entry = { text, context, cost, paint };
    let contexts = this.#texts.get(text);
    if (!contexts) this.#texts.set(text, (contexts = new Map()));
    contexts.set(context, entry);
    this.#lru.add(entry);
    this.#units += cost;
    return paint;
  }
  raster(
    input: RasterParagraphInput,
    tile: TextRasterTile,
    selection: ParagraphSelection | null = null,
  ): TextRasterResult {
    if (this.#disposed) throw new Error("Text raster is disposed");
    if (
      ![tile.left, tile.top, tile.width, tile.height, tile.scale].every(Number.isFinite) ||
      tile.width <= 0 ||
      tile.height <= 0 ||
      tile.scale <= 0
    )
      throw new Error("Invalid text raster tile");
    const width = Math.ceil(tile.width * tile.scale),
      height = Math.ceil(tile.height * tile.scale);
    if (width > 512 || height > 512) throw new Error("Text raster tile exceeds 512 pixels");
    const paint = this.#layout(input);
    const surface = this.kit.MakeSurface(width, height);
    if (!surface) throw new Error("Could not allocate text raster tile");
    this.#icons = [];
    this.#tile = tile;
    try {
      const canvas = surface.getCanvas();
      canvas.clear(this.kit.TRANSPARENT);
      canvas.scale(tile.scale, tile.scale);
      canvas.translate(-tile.left, -tile.top);
      paint.draw(
        canvas,
        0,
        0,
        selection && { ...selection, color: Float32Array.from(selection.color as InputColor) },
      );
      const pixels = canvas.readPixels(0, 0, {
        width,
        height,
        colorType: this.kit.ColorType.RGBA_8888,
        alphaType: this.kit.AlphaType.Unpremul,
        colorSpace: this.kit.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("Could not read text raster tile");
      return { pixels, width, height, metrics: paint.metrics, icons: this.#icons };
    } finally {
      this.#tile = null;
      surface.dispose();
    }
  }
  #evict(entry: Entry): void {
    this.#lru.delete(entry);
    const contexts = this.#texts.get(entry.text)!;
    contexts.delete(entry.context);
    if (!contexts.size) this.#texts.delete(entry.text);
    this.#units -= entry.cost;
    entry.paint.dispose();
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const errors: unknown[] = [];
    for (const entry of this.#lru) {
      try {
        this.#evict(entry);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      this.#paragraphs.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      this.#fonts.dispose();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Text raster disposal failed");
  }
}
