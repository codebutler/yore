import { EditingCapacity, EditingSelectionOverflow } from "./skia-editing-proxy.ts";
import type {
  EditingShape,
  EditingQuery,
  EditingQueryCall,
  EditingQueryResult,
  EditingQueryResponse,
} from "./skia-editing-proxy.ts";
import type { SkiaApi } from "./skia-api.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import {
  SkiaParagraphText,
  type PreparedParagraphPaint,
  type ParagraphPaintGlyph,
  type ParagraphMetrics,
  type ParagraphSelection,
  type StyledParagraph,
  type StyledParagraphPaint,
  type ParagraphTypography,
} from "./skia-paragraph.ts";
import type { NativeFontAssets } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";
import type { MeasureRequest } from "./skia-measure-thread.ts";
import type { WrapBand } from "./float-wrap.ts";

/** Conservative native paragraph allocation budget (128 bytes per input unit). */
export const TEXT_RASTER_NATIVE_UNIT_LIMIT = 2_097_152;

export interface RasterParagraphInput {
  readonly text: string;
  readonly editing?: boolean | "rich";
  readonly style: ParagraphTypography;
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
  /** A badge's glyph, drawn under the text image (its label is in it). */
  readonly badge?: boolean;
}
export interface TextRasterResult {
  readonly pixels: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly metrics: ParagraphMetrics;
  readonly icons: readonly TextRasterIcon[];
  readonly glyphs: readonly ParagraphPaintGlyph[];
}
interface Entry {
  readonly text: string;
  readonly context: string;
  readonly layoutContext: string;
  readonly cost: number;
  readonly paint: PreparedParagraphPaint;
  readonly editing?: EditingShape;
}

/** Stable layout identity; transient selection and resolved theme colors are
 * paint state. A worker may retain a replacement color variant behind it. */
export function textRasterContext(
  input: Pick<RasterParagraphInput, "style" | "width" | "styled" | "wrap" | "editing">,
): string {
  return JSON.stringify([
    input.editing,
    input.style,
    input.width,
    input.styled?.state.ranges,
    input.styled?.state.links,
    input.wrap,
  ]);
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
    this.#paragraphs = new SkiaParagraphText(kit, this.#fonts, {
      missingGlyphs: () => {},
    });
  }
  #layout(input: RasterParagraphInput): Entry {
    const text = input.styled?.state.text ?? input.text;
    const context = JSON.stringify([
      input.editing,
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
      return hit;
    }
    // Conservative native-layout estimate: glyph IDs/positions, clusters,
    // line records, runs and paragraph copies. Separate from input retention.
    const cost = text.length + context.length;
    if (cost > this.limits.units || cost > TEXT_RASTER_NATIVE_UNIT_LIMIT)
      throw new EditingCapacity("Text raster input exceeds retained layout budget");
    while (
      this.#lru.size &&
      (this.#lru.size >= this.limits.entries ||
        this.#units + cost > this.limits.units ||
        this.#units + cost > TEXT_RASTER_NATIVE_UNIT_LIMIT)
    ) {
      const oldest = this.#lru.values().next().value;
      if (!oldest) throw new Error("Text raster cache has no eviction candidate");
      this.#evict(oldest);
    }
    const styledPaint: StyledParagraphPaint = {
      color: (value) => Float32Array.from(input.colors[JSON.stringify(value)] ?? input.color),
      icon: () => {},
    };
    const editing = input.editing
      ? this.#paragraphs.editingLayout(
          input.text,
          input.style,
          input.width,
          Float32Array.from(input.color),
          input.styled,
          styledPaint,
        )
      : undefined;
    const lines = editing?.getLineMetrics();
    const intrinsic = editing?.intrinsic();
    if (editing && (!lines || !intrinsic))
      throw new Error("Editing layout has no line or intrinsic metrics");
    const paint: PreparedParagraphPaint =
      editing && lines && intrinsic
        ? {
            metrics: {
              width: editing.width,
              height: editing.height,
              baseline: lines[0]?.baseline ?? 0,
              minContentWidth: intrinsic.min,
              maxContentWidth: intrinsic.max,
              lines: lines.length,
            },
            draw: editing.draw.bind(editing),
            glyphs: () => [],
            dispose: editing.dispose.bind(editing),
          }
        : this.#paragraphs.preparePaint(
            input.text,
            input.style,
            input.width,
            Float32Array.from(input.color),
            input.styled,
            {
              color: (value) =>
                Float32Array.from(input.colors[JSON.stringify(value)] ?? input.color),
              icon: (name, rect, color, badge) => {
                const tile = this.#tile;
                if (
                  tile &&
                  rect.left < tile.left + tile.width &&
                  rect.left + rect.width > tile.left &&
                  rect.top < tile.top + tile.height &&
                  rect.top + rect.height > tile.top
                )
                  this.#icons.push({
                    name,
                    rect,
                    color: Array.from(color),
                    ...(badge ? { badge: true } : {}),
                  });
              },
            },
            input.wrap,
          );
    const entry = {
      text,
      context,
      layoutContext: textRasterContext(input),
      cost,
      paint,
      editing,
    };
    let contexts = this.#texts.get(text);
    if (!contexts) {
      contexts = new Map();
      this.#texts.set(text, contexts);
    }
    contexts.set(context, entry);
    this.#lru.add(entry);
    this.#units += cost;
    return entry;
  }
  measure(
    request: Omit<MeasureRequest, "type" | "id">,
    input?: RasterParagraphInput,
  ): ParagraphMetrics {
    // Paint admission happens before the deferred measure queue's microtask.
    // If that frame supplied paint inputs, retain the exact same native layout.
    return input
      ? this.#layout(input).paint.metrics
      : this.#paragraphs.measure(
          request.text,
          request.style,
          request.width,
          request.styled,
          request.wrap,
        );
  }
  query(
    input: RasterParagraphInput,
    method: EditingQuery,
    args: readonly number[],
  ): EditingQueryResult {
    const shape = this.#layout(input).editing;
    if (!shape) throw new Error("Geometry requires an editing paragraph");
    return this.#query(shape, input, method, args).value;
  }
  /** Resolve the styled layout once, not once per highlight in the batch. */
  queryBatch(
    input: RasterParagraphInput,
    calls: readonly EditingQueryCall[],
  ): EditingQueryResponse[] {
    const shape = this.#layout(input).editing;
    if (!shape) throw new Error("Geometry requires an editing paragraph");
    return calls.map(({ method, args }) => this.#query(shape, input, method, args));
  }
  #query(
    shape: EditingShape,
    input: RasterParagraphInput,
    method: EditingQuery,
    args: readonly number[],
  ): EditingQueryResponse {
    const bounded = <T>(items: T[], selection = false): T[] => {
      if (input.editing === "rich" && items.length > 8192)
        throw selection
          ? new EditingSelectionOverflow("Selection exceeds the 8192-rectangle response budget")
          : new EditingCapacity("Rich paragraph geometry exceeds the 8192-item response budget");
      return items;
    };
    const argument = (index: number): number => {
      const value = args[index];
      if (value === undefined)
        throw new RangeError(`Editing query argument ${String(index)} is missing`);
      return value;
    };
    switch (method) {
      case "caret": {
        const offset = argument(0);
        const direction = argument(1);
        if (direction !== -1 && direction !== 0 && direction !== 1)
          throw new RangeError("Caret direction must be -1, 0, or 1");
        return { method, value: shape.caret(offset, direction, !!argument(2)) };
      }
      case "ranges":
        return {
          method,
          value: bounded(shape.ranges(argument(0), argument(1), !!argument(2)), true),
        };
      case "hit":
        return { method, value: shape.hit(argument(0), argument(1)) };
      case "hitRange":
        return { method, value: shape.hitRange(argument(0), argument(1)) };
      case "getLineMetrics":
        return { method, value: bounded(shape.getLineMetrics()) };
      case "intrinsic":
        return { method, value: shape.intrinsic() };
      case "placeholders":
        return { method, value: bounded(shape.placeholders()) };
    }
  }
  drop(input: RasterParagraphInput): void {
    const context = textRasterContext(input);
    for (const entry of this.#lru)
      if (
        entry.text === (input.styled?.state.text ?? input.text) &&
        entry.layoutContext === context
      )
        this.#evict(entry);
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
    const paint = this.#layout(input).paint;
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
        selection && {
          ...selection,
          color: Float32Array.from(selection.color),
        },
      );
      const pixels = canvas.readPixels(0, 0, {
        width,
        height,
        colorType: this.kit.ColorType.RGBA_8888,
        alphaType: this.kit.AlphaType.Unpremul,
        colorSpace: this.kit.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("Could not read text raster tile");
      return {
        pixels,
        width,
        height,
        metrics: paint.metrics,
        icons: this.#icons,
        glyphs: paint.glyphs(tile),
      };
    } finally {
      this.#tile = null;
      surface.dispose();
    }
  }
  #evict(entry: Entry): void {
    this.#lru.delete(entry);
    const contexts = this.#texts.get(entry.text);
    if (!contexts) throw new Error("Text raster cache lost its context index");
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
