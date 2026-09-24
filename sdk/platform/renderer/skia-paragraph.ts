import type {
  CanvasKit,
  Canvas,
  Paragraph,
  InputColor,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import { NativeFontCollection } from "./native-font-collection.ts";
import type { TypographyState } from "./types.ts";

export interface ParagraphMetrics {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
  readonly minContentWidth: number;
  readonly maxContentWidth: number;
  readonly lines: number;
}

/**
 * Measurements retained per text service. Layout re-measures every text node
 * on every flush (a hover is a flush), and each miss builds, shapes and lays
 * out a native paragraph — ~1ms apiece. Metrics are a pure function of
 * (text, typography, width) for this service's fixed font collection, so the
 * repeats are free. Bounded so an app that shows ever-changing text (a clock,
 * a log) can't grow it without limit.
 */
const MEASURE_CACHE_LIMIT = 4096;

function numericWeight(weight: "normal" | "medium" | "bold" | number | undefined): number {
  if (typeof weight === "number") return weight;
  return weight === "bold" ? 700 : weight === "medium" ? 500 : 400;
}

/** Native shaping and line breaking; no browser font discovery or fallback. */
export class SkiaParagraphText {
  readonly kit: CanvasKit;
  readonly fonts: NativeFontCollection;
  #disposed = false;
  #paragraphs = 0;
  readonly #measured = new Map<string, ParagraphMetrics>();

  constructor(kit: CanvasKit, fonts: NativeFontCollection) {
    this.kit = kit;
    this.fonts = fonts;
  }

  /** Explicit native handles owned by this service, including transient layouts. */
  get resourceCount(): number {
    return this.#disposed ? 0 : this.#paragraphs;
  }

  #layout(
    value: string,
    style: TypographyState,
    width: number | undefined,
    color: InputColor,
    use: (paragraph: Paragraph, metrics: ParagraphMetrics) => void,
    paintEllipsis = false,
  ): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    const family = style.family ?? "ui",
      size = style.size;
    const fontFamilies = this.fonts.familiesFor(family);
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0)
      throw new Error("Paragraph size must be resolved to positive pixels");
    if (width !== undefined && (!Number.isFinite(width) || width < 0))
      throw new Error("Paragraph width must be finite and non-negative");
    // writing-mode: vertical-rl. The caller's width is the horizontal block
    // budget, not the inline wrap width, so the line is measured naturally
    // and the box is swapped (a sideways strip label).
    const vertical = style.vertical === true;
    const inlineWidth = vertical ? undefined : width;
    if (style.wrapAnywhere || (style.wordBreak && style.wordBreak !== "normal"))
      throw new Error("Paragraph emergency word breaking is not implemented yet");
    if (style.pre || style.preWrap || style.preLine)
      throw new Error("Paragraph preformatted whitespace is not implemented yet");
    const content = (style.uppercase ? value.toUpperCase() : value)
      .replace(/[\t\n\f\r ]+/g, " ")
      .replace(/^ +| +$/g, "");
    // DOM lowers ellipsis to white-space: nowrap; intrinsic and measure keep
    // that natural single-line contribution even though draw may truncate it.
    const singleLine = style.nowrap || style.ellipsis;
    const cssLineHeight =
      typeof style.lineHeight === "number"
        ? style.lineHeight * size
        : typeof style.lineHeight === "object"
          ? style.lineHeight.unit === "px"
            ? style.lineHeight.value
            : NaN
          : undefined;
    if (cssLineHeight !== undefined && (!Number.isFinite(cssLineHeight) || cssLineHeight < 0))
      throw new Error("Paragraph line height must be resolved to non-negative pixels");
    const lineHeight = cssLineHeight === undefined ? undefined : cssLineHeight / size;
    const fontStyle = {
      slant: style.italic ? this.kit.FontSlant.Italic : this.kit.FontSlant.Upright,
      weight:
        style.weight === "bold" || (typeof style.weight === "number" && style.weight >= 600)
          ? this.kit.FontWeight.Bold
          : this.kit.FontWeight.Normal,
    };
    // A variable face (Monaspace Krypton) otherwise draws its DEFAULT
    // instance — Krypton's is wght 200 ExtraLight. Skia does not also
    // embolden a face varied to the requested weight; static faces ignore
    // axes. Italic stays `fontStyle`'s synthetic oblique: CanvasKit adds that
    // oblique on top of a `slnt` variation too (measured: double slant).
    const fontVariations = [{ axis: "wght", value: numericWeight(style.weight) }];
    const strutStyle =
      cssLineHeight === undefined
        ? undefined
        : {
            strutEnabled: true,
            forceStrutHeight: true,
            fontFamilies: [...fontFamilies],
            fontSize: size,
            fontStyle,
            heightMultiplier: lineHeight,
            cssLineHeight,
          };
    const builder = this.kit.ParagraphBuilder.MakeFromFontProvider(
      new this.kit.ParagraphStyle({
        disableHinting: true,
        applyRoundingHack: false,
        maxLines: paintEllipsis ? 1 : undefined,
        ellipsis: paintEllipsis ? "…" : undefined,
        textAlign:
          style.align === "right"
            ? this.kit.TextAlign.Right
            : style.align === "center"
              ? this.kit.TextAlign.Center
              : style.align === "justify"
                ? this.kit.TextAlign.Justify
                : this.kit.TextAlign.Left,
        textStyle: {
          fontFamilies: [...fontFamilies],
          fontSize: size,
          color,
          fontStyle,
          fontVariations,
          heightMultiplier: lineHeight,
          halfLeading: true,
          letterSpacing: (typeof style.letterSpacing === "number" ? style.letterSpacing : 0) * size,
        },
        strutStyle,
      }),
      this.fonts.provider,
    );
    let paragraph: Paragraph | undefined;
    try {
      builder.addText(content);
      paragraph = builder.build();
      this.#paragraphs++;
      // This discovery width does not cap intrinsic metrics: CanvasKit reports
      // max-content beyond it (covered by the 1,040,000px regression probe).
      paragraph.layout(1e6);
      if (paragraph.unresolvedCodepoints().length)
        throw new Error(`Missing glyph in paragraph font ${family}`);
      const maxContentWidth = paragraph.getMaxIntrinsicWidth();
      const minContentWidth = singleLine ? maxContentWidth : paragraph.getMinIntrinsicWidth();
      const unbreakable = Math.abs(minContentWidth - maxContentWidth) < 0.001;
      // SkParagraph emergency-breaks long words. CSS normal wrapping must
      // overflow them instead; reject this case until its line-break lowering
      // is implemented rather than silently changing authored word boundaries.
      if (
        !singleLine &&
        !unbreakable &&
        inlineWidth !== undefined &&
        inlineWidth + 0.001 < minContentWidth
      )
        throw new Error(
          "Paragraph overflow below min-content requires explicit line-break lowering",
        );
      paragraph.layout(
        paintEllipsis
          ? (inlineWidth ?? maxContentWidth)
          : singleLine ||
              inlineWidth === undefined ||
              (unbreakable && inlineWidth < minContentWidth)
            ? maxContentWidth
            : inlineWidth,
      );
      const longestLine = content.length === 0 ? 0 : paragraph.getLongestLine();
      if (!Number.isFinite(longestLine) || longestLine < 0)
        throw new Error("Paragraph returned an invalid line width");
      const lineWidth = paintEllipsis ? maxContentWidth : longestLine;
      const lineHeight = paragraph.getHeight();
      const baseline = paragraph.getAlphabeticBaseline();
      // One clockwise quarter-turn: advance runs downward, the line box
      // becomes the horizontal size. Matches DOM `writing-mode: vertical-rl`.
      const metrics: ParagraphMetrics = vertical
        ? {
            width: lineHeight,
            height: lineWidth,
            baseline: lineHeight - baseline,
            minContentWidth: lineHeight,
            maxContentWidth: lineHeight,
            lines: paragraph.getNumberOfLines(),
          }
        : {
            width: lineWidth,
            height: lineHeight,
            baseline,
            minContentWidth,
            maxContentWidth,
            lines: paragraph.getNumberOfLines(),
          };
      use(paragraph, metrics);
      return metrics;
    } finally {
      if (paragraph) {
        paragraph.delete();
        this.#paragraphs--;
      }
      builder.delete();
    }
  }

  measure(value: string, style: TypographyState, width?: number): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    // Every TypographyState field is a primitive or a plain value, so JSON is a
    // faithful key; differing key order only costs a miss, never a wrong hit.
    const key = `${width ?? ""}\u0000${value}\u0000${JSON.stringify(style)}`;
    const hit = this.#measured.get(key);
    if (hit) {
      // Refresh recency: Map iteration order is the eviction order.
      this.#measured.delete(key);
      this.#measured.set(key, hit);
      return hit;
    }
    // Failures throw out of #layout and are never cached, so a style that is
    // rejected stays rejected on every call.
    const metrics = this.#layout(value, style, width, this.kit.BLACK, () => {});
    if (this.#measured.size >= MEASURE_CACHE_LIMIT)
      this.#measured.delete(this.#measured.keys().next().value as string);
    // Frozen: every caller that asks for this key shares the one object.
    this.#measured.set(key, Object.freeze(metrics));
    return metrics;
  }

  draw(
    canvas: Canvas,
    value: string,
    style: TypographyState,
    x: number,
    y: number,
    width: number,
    color: InputColor,
  ): ParagraphMetrics {
    return this.#layout(
      value,
      style,
      width,
      color,
      (paragraph, metrics) => {
        if (style.vertical) {
          canvas.save();
          // Local +x (the line) becomes device +y. The line box sits just
          // left of the translated origin, so the label starts at `x`.
          canvas.translate(x + metrics.width, y);
          canvas.rotate(90, 0, 0);
          canvas.drawParagraph(paragraph, 0, 0);
          canvas.restore();
          return;
        }
        const offset =
          !style.ellipsis &&
          (style.nowrap || (metrics.lines === 1 && width < metrics.minContentWidth))
            ? style.align === "right"
              ? width - metrics.width
              : style.align === "center"
                ? (width - metrics.width) / 2
                : 0
            : 0;
        canvas.drawParagraph(paragraph, x + offset, y);
      },
      style.ellipsis,
    );
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#measured.clear();
  }
}
