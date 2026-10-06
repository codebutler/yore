import type {
  SkiaApi as CanvasKit,
  SkiaCanvas as Canvas,
  SkiaParagraph as Paragraph,
  InputColor,
  SkiaParagraphBuilder as ParagraphBuilder,
  SkiaTextStyle as TextStyle,
} from "./skia-api.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import type {
  StyledTextState,
  TextRangeState,
  TextRangeFormat,
  ThemeColor,
  TypographyState,
} from "./types.ts";

/** Host-resolved aliases, private to paragraph rendering (not toolkit styles). */
export type ParagraphTypography = TypographyState & {
  readonly fontFamilies?: readonly string[];
  /** Resolved base direction; auto-direction belongs to document style resolution. */
  readonly direction?: "ltr" | "rtl";
};
export type ParagraphRangeFormat = TextRangeFormat & {
  readonly fontFamilies?: readonly string[];
  readonly lineHeight?: TypographyState["lineHeight"];
};
export type ParagraphRangeState = Omit<TextRangeState, "format"> & {
  readonly format: ParagraphRangeFormat;
};
type ParagraphTextState = Omit<StyledTextState, "ranges"> & {
  readonly ranges: readonly ParagraphRangeState[];
};

/** Styled ranges over a paragraph's text (sdk/gui/styled-text.ts). */
export interface StyledParagraph {
  readonly state: ParagraphTextState;
  /** The link the pointer is over; its hover style applies. */
  readonly hoverLink?: number | null;
}

/** Paint-time services for a styled paragraph: range colours and icons. */
export interface StyledParagraphPaint {
  readonly color: (value: ThemeColor) => InputColor;
  readonly icon: (
    name: string,
    rect: { left: number; top: number; width: number; height: number },
    color: InputColor,
  ) => void;
}

/** One piece of a styled paragraph after whitespace collapsing: text, an
 *  icon, or a raised/lowered run (both inline boxes, i.e. placeholders). */
interface Piece {
  readonly text: string;
  readonly range: ParagraphRangeState | null;
  readonly format: ParagraphRangeFormat;
  readonly kind: "text" | "icon" | "shift";
}

/** CSS `vertical-align: super|sub` offsets, as a share of the parent size. */
const BASELINE_SHIFT = { super: 1 / 3, sub: -1 / 5 } as const;

function collapsePieces(state: ParagraphTextState, uppercase: boolean, preserve = false): Piece[] {
  const raw: { text: string; range: ParagraphRangeState | null }[] = [];
  let at = 0;
  for (const range of state.ranges) {
    if (range.start > at) raw.push({ text: state.text.slice(at, range.start), range: null });
    raw.push({ text: state.text.slice(range.start, range.end), range });
    at = range.end;
  }
  if (at < state.text.length) raw.push({ text: state.text.slice(at), range: null });
  if (preserve)
    return raw.map(({ text, range }) => ({
      text,
      range,
      format: range?.format ?? {},
      kind: "text",
    }));
  const out: Piece[] = [];
  let pendingSpace = false;
  let started = false;
  for (const { text, range } of raw) {
    const style = range?.format ?? {};
    if (range?.icon) {
      if (pendingSpace && started) out.push({ text: " ", range: null, format: {}, kind: "text" });
      pendingSpace = false;
      started = true;
      out.push({ text: "\uFFFC", range, format: style, kind: "icon" });
      continue;
    }
    let value = (uppercase ? text.toUpperCase() : text).replace(/[\t\n\f\r ]+/g, " ");
    if (value.startsWith(" ")) {
      pendingSpace = true;
      value = value.slice(1);
    }
    if (!value) continue;
    const trailing = value.endsWith(" ");
    if (trailing) value = value.slice(0, -1);
    if (pendingSpace && started) {
      // The space belongs to whichever side wrote it first; a styled space
      // (an underline) keeps its style only when it opened this piece.
      out.push({ text: " ", range: null, format: {}, kind: "text" });
    }
    started = true;
    pendingSpace = trailing;
    if (value)
      out.push({ text: value, range, format: style, kind: style.baseline ? "shift" : "text" });
  }
  return out;
}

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
// Plain paint reuses shaped paragraphs, not just their metrics. The native
// handles and retained text/key storage are both bounded; large documents stay
// transient. Styled paragraphs keep their live range-color/placeholder path.
const DRAW_CACHE_LIMIT = 256;
const DRAW_CACHE_CODE_UNITS = 65_536;
interface DrawEntry {
  readonly paragraph: Paragraph;
  readonly metrics: ParagraphMetrics;
  readonly cost: number;
}

function throwFailures(errors: readonly unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, message);
}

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
  readonly #drawn = new Map<string, DrawEntry>();
  #drawnCodeUnits = 0;

  constructor(kit: CanvasKit, fonts: NativeFontCollection) {
    this.kit = kit;
    this.fonts = fonts;
  }

  /** Explicit native handles owned by this service, including transient layouts. */
  get resourceCount(): number {
    return this.#disposed ? 0 : this.#paragraphs;
  }

  #prepare(
    value: string,
    style: ParagraphTypography,
    width: number | undefined,
    color: InputColor,
    paintEllipsis: boolean,
    styled: StyledParagraph | null,
    canvasText: boolean,
    editing: boolean,
  ) {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    if (style.direction !== undefined && style.direction !== "ltr" && style.direction !== "rtl")
      throw new Error("Paragraph base direction must be resolved to ltr or rtl");
    const family = style.family ?? "ui",
      size = style.size;
    const fontFamilies = style.fontFamilies
      ? this.fonts.captureFamilies(style.fontFamilies)
      : this.fonts.familiesFor(family);
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0)
      throw new Error("Paragraph size must be resolved to positive pixels");
    if (width !== undefined && (!Number.isFinite(width) || width < 0))
      throw new Error("Paragraph width must be finite and non-negative");
    // writing-mode: vertical-rl. The caller's width is the horizontal block
    // budget, not the inline wrap width, so the line is measured naturally
    // and the box is swapped (a sideways strip label).
    const vertical = style.vertical === true;
    const inlineWidth = vertical ? undefined : width;
    const emergencyWrap = style.wordBreak === "break-word";
    if (style.wrapAnywhere || style.wordBreak === "break-all")
      throw new Error("Paragraph emergency word breaking is not implemented yet");
    if (style.pre || style.preLine || (style.preWrap && styled))
      throw new Error("Paragraph preformatted whitespace is not implemented yet");
    if (style.preWrap && value.includes("\t"))
      throw new Error("Paragraph tab-stop layout is not implemented yet");
    const pieces = styled ? collapsePieces(styled.state, style.uppercase === true, editing) : null;
    const content = editing
      ? value
      : pieces
        ? pieces.map((piece) => piece.text).join("")
        : style.preWrap
          ? (style.uppercase ? value.toUpperCase() : value)
              .replace(/\r\n?/g, "\n")
              .replace(/\f/g, " ")
          : canvasText
            ? value.replace(/[\t\n\f\r]/g, " ")
            : (style.uppercase ? value.toUpperCase() : value)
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
      slant:
        style.fontStyle === "oblique"
          ? this.kit.FontSlant.Oblique
          : (style.fontStyle ? style.fontStyle === "italic" : style.italic)
            ? this.kit.FontSlant.Italic
            : this.kit.FontSlant.Upright,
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
    // Uniform explicit-height text keeps fixed rows even when individual glyphs
    // use system fallback. Rich inline boxes with their own metrics can grow
    // the parent strut; natural parents also retain the CSS metric policy.
    const mixedMetrics = pieces?.some(
      ({ format }) =>
        (format.scale ?? 1) > 1 ||
        format.lineHeight !== undefined ||
        format.fontFamilies !== undefined ||
        (format.family !== undefined && format.family !== style.family),
    );
    const strutStyle = {
      strutEnabled: true,
      forceStrutHeight: cssLineHeight !== undefined && !mixedMetrics,
      fontFamilies: [...fontFamilies],
      fontSize: size,
      fontStyle,
      heightMultiplier: lineHeight,
      cssLineHeight,
      cssMetrics: true,
    };
    const decoration =
      (style.underline ? this.kit.UnderlineDecoration : 0) |
      (style.strike ? this.kit.LineThroughDecoration : 0);
    const baseTextStyle: TextStyle = {
      fontFamilies: [...fontFamilies],
      fontSize: size,
      color,
      fontStyle,
      fontVariations,
      heightMultiplier: lineHeight,
      halfLeading: true,
      letterSpacing: (typeof style.letterSpacing === "number" ? style.letterSpacing : 0) * size,
      ...(decoration ? { decoration, decorationColor: color, decorationThickness: 1 } : {}),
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
        textDirection:
          style.direction === "rtl" ? this.kit.TextDirection.RTL : this.kit.TextDirection.LTR,
        textStyle: baseTextStyle,
        strutStyle,
      }),
      this.fonts.provider,
    );
    return {
      builder,
      family,
      content,
      pieces,
      baseTextStyle,
      vertical,
      inlineWidth,
      emergencyWrap,
      singleLine,
    };
  }

  #layout(
    value: string,
    style: ParagraphTypography,
    width: number | undefined,
    color: InputColor,
    use: (
      paragraph: Paragraph,
      metrics: ParagraphMetrics,
      boxes: readonly Piece[],
      content: string,
    ) => void,
    paintEllipsis = false,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
    canvasText = false,
    retain?: (paragraph: Paragraph, metrics: ParagraphMetrics) => boolean,
    editing = false,
  ): ParagraphMetrics {
    const {
      builder,
      family,
      content,
      pieces,
      baseTextStyle,
      vertical,
      inlineWidth,
      emergencyWrap,
      singleLine,
    } = this.#prepare(value, style, width, color, paintEllipsis, styled, canvasText, editing);
    let paragraph: Paragraph | undefined;
    let retained = false;
    const errors: unknown[] = [];
    try {
      if (pieces) this.#addPieces(builder, pieces, baseTextStyle, style, styled, paint);
      else builder.addText(content);
      paragraph = builder.build();
      this.#paragraphs++;
      // This discovery width does not cap intrinsic metrics: CanvasKit reports
      // max-content beyond it (covered by the 1,040,000px regression probe).
      paragraph.layout(1e6);
      if (paragraph.unresolvedCodepoints().length)
        throw new Error(`Missing glyph in paragraph font ${family}`);
      const maxContentWidth = paragraph.getMaxIntrinsicWidth();
      // break-word permits emergency breaks and includes them in min-content.
      // A zero-width layout asks the shaper for its smallest indivisible runs,
      // preserving clusters and styled placeholders without inserting characters.
      if (emergencyWrap && !singleLine) paragraph.layout(0);
      const minContentWidth = singleLine
        ? maxContentWidth
        : emergencyWrap
          ? paragraph.getLongestLine()
          : paragraph.getMinIntrinsicWidth();
      const unbreakable = Math.abs(minContentWidth - maxContentWidth) < 0.001;
      // SkParagraph emergency-breaks long words. CSS normal wrapping must
      // overflow them instead; reject this case until its line-break lowering
      // is implemented rather than silently changing authored word boundaries.
      if (
        !editing &&
        !emergencyWrap &&
        !singleLine &&
        !unbreakable &&
        inlineWidth !== undefined &&
        inlineWidth + 0.001 < minContentWidth
      ) {
        const diagnostic = {
          text: value,
          content,
          style,
          width,
          inlineWidth,
          minContentWidth,
          maxContentWidth,
          styled: styled?.state ?? null,
          canvasText,
        };
        // Native error printers may omit an object's cause. Keep the exact
        // rejected layout inputs in the message as well as structured data.
        throw new Error(
          `Paragraph overflow below min-content requires explicit line-break lowering: ${JSON.stringify(diagnostic)}`,
          { cause: diagnostic },
        );
      }
      paragraph.layout(
        paintEllipsis
          ? (inlineWidth ?? maxContentWidth)
          : editing && singleLine && style.align && style.align !== "left"
            ? Math.max(inlineWidth ?? 0, maxContentWidth)
            : singleLine ||
                inlineWidth === undefined ||
                (!editing && !emergencyWrap && unbreakable && inlineWidth < minContentWidth)
              ? maxContentWidth
              : inlineWidth,
      );
      const longestLine = content.length === 0 ? 0 : paragraph.getLongestLine();
      if (!Number.isFinite(longestLine) || longestLine < 0)
        throw new Error("Paragraph returned an invalid line width");
      const lineWidth = paintEllipsis || canvasText ? maxContentWidth : longestLine;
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
      use(
        paragraph,
        metrics,
        pieces ? pieces.filter((piece) => piece.kind !== "text") : [],
        content,
      );
      retained = retain?.(paragraph, metrics) ?? false;
      return metrics;
    } catch (error) {
      errors.push(error);
      throw error;
    } finally {
      try {
        if (paragraph && !retained) this.#deleteParagraph(paragraph);
      } catch (error) {
        errors.push(error);
      }
      try {
        builder.delete();
      } catch (error) {
        errors.push(error);
      }
      throwFailures(errors, "Paragraph layout and cleanup failed");
    }
  }

  #deleteParagraph(paragraph: Paragraph): void {
    try {
      paragraph.delete();
    } finally {
      this.#paragraphs--;
    }
  }

  #retainDraw(key: string, entry: DrawEntry): boolean {
    if (this.#disposed || entry.cost > DRAW_CACHE_CODE_UNITS) return false;
    // A recursive draw may have populated the same key while this paragraph
    // was borrowed. Only entries in the map may be deleted or evicted.
    const replaced = this.#drawn.get(key);
    if (replaced) this.#evictDraw(key, replaced);
    while (
      this.#drawn.size >= DRAW_CACHE_LIMIT ||
      this.#drawnCodeUnits + entry.cost > DRAW_CACHE_CODE_UNITS
    ) {
      const [oldKey, oldEntry] = this.#drawn.entries().next().value!;
      this.#evictDraw(oldKey, oldEntry);
    }
    this.#drawn.set(key, entry);
    this.#drawnCodeUnits += entry.cost;
    return true;
  }

  #evictDraw(key: string, entry: DrawEntry): void {
    this.#drawn.delete(key);
    this.#drawnCodeUnits -= entry.cost;
    this.#deleteParagraph(entry.paragraph);
  }

  measure(
    value: string,
    style: ParagraphTypography,
    width?: number,
    styled: StyledParagraph | null = null,
    canvasText = false,
  ): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    // Every ParagraphTypography field is a primitive or a plain value, so JSON is a
    // faithful key; differing key order only costs a miss, never a wrong hit.
    const key = `${canvasText ? "canvas" : "css"}\u0000${width ?? ""}\u0000${value}\u0000${JSON.stringify(style)}${
      styled ? `\u0000${JSON.stringify(styled.state.ranges)}` : ""
    }`;
    const hit = this.#measured.get(key);
    if (hit) {
      // Refresh recency: Map iteration order is the eviction order.
      this.#measured.delete(key);
      this.#measured.set(key, hit);
      return hit;
    }
    // Failures throw out of #layout and are never cached, so a style that is
    // rejected stays rejected on every call.
    const metrics = this.#layout(
      value,
      style,
      width,
      this.kit.BLACK,
      () => {},
      false,
      styled,
      null,
      canvasText,
    );
    if (this.#measured.size >= MEASURE_CACHE_LIMIT)
      this.#measured.delete(this.#measured.keys().next().value as string);
    // Frozen: every caller that asks for this key shares the one object.
    this.#measured.set(key, Object.freeze(metrics));
    return metrics;
  }

  draw(
    canvas: Canvas,
    value: string,
    style: ParagraphTypography,
    x: number,
    y: number,
    width: number,
    color: InputColor,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
    canvasText = false,
  ): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    const render = (paragraph: Paragraph, metrics: ParagraphMetrics, boxes: readonly Piece[]) => {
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
      if (boxes.length && paint)
        this.#drawBoxes(canvas, paragraph, boxes, style, color, styled, paint, x + offset, y);
    };
    // Paint color is baked into a paragraph; location and the current canvas
    // transform/clip are not. Keep all authored typography in the key.
    let cacheable = !styled && Number.isFinite(width) && value.length <= DRAW_CACHE_CODE_UNITS;
    const key = cacheable
      ? JSON.stringify([canvasText, value, style, width, Array.from(color)], (_key, part) => {
          // JSON maps non-finite numbers to null. Never let an invalid input
          // hit a valid entry and bypass the existing layout validation.
          if (typeof part === "number" && !Number.isFinite(part)) cacheable = false;
          return part;
        })
      : null;
    const cost = key === null ? 0 : key.length + value.length;
    const cacheKey = cacheable && cost <= DRAW_CACHE_CODE_UNITS ? key : null;
    const hit = cacheKey === null ? undefined : this.#drawn.get(cacheKey);
    if (hit && cacheKey !== null) {
      if (style.fontFamilies) this.fonts.captureFamilies(style.fontFamilies);
      else this.fonts.familiesFor(style.family ?? "ui");
      // Borrow exclusively: recursive paint, eviction, or disposal cannot
      // delete a paragraph while the current canvas is using it.
      this.#drawn.delete(cacheKey);
      this.#drawnCodeUnits -= hit.cost;
      const errors: unknown[] = [];
      try {
        render(hit.paragraph, hit.metrics, []);
        return hit.metrics;
      } catch (error) {
        errors.push(error);
        throw error;
      } finally {
        let retained = false;
        try {
          retained = this.#retainDraw(cacheKey, hit);
        } catch (error) {
          errors.push(error);
        }
        try {
          if (!retained) this.#deleteParagraph(hit.paragraph);
        } catch (error) {
          errors.push(error);
        }
        throwFailures(errors, "Paragraph paint and cleanup failed");
      }
    }
    return this.#layout(
      value,
      style,
      width,
      color,
      render,
      style.ellipsis,
      styled,
      paint,
      canvasText,
      cacheKey === null
        ? undefined
        : (paragraph, metrics) =>
            this.#retainDraw(cacheKey, {
              paragraph,
              metrics: Object.freeze(metrics),
              cost,
            }),
    );
  }

  /** A surface-owned shaped paragraph. Caret moves and hit tests reuse it;
   * the owner must dispose it before replacing the text or unmounting. */
  editingLayout(
    value: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor = this.kit.BLACK,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
  ) {
    let retained: Paragraph | null = null;
    const metrics = this.#layout(
      value + "\u200b",
      style,
      width,
      color,
      () => {},
      false,
      styled,
      paint,
      false,
      (paragraph) => {
        retained = paragraph;
        return true;
      },
      true,
    );
    return this.#editingResult(value, style, retained!, metrics);
  }

  /** Native background shaping; callers must await before retiring their fonts. */
  async editingLayoutAsync(
    value: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor = this.kit.BLACK,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
    signal?: AbortSignal,
  ) {
    const factory = this.kit.ParagraphBuilder;
    if (!factory.runAsync) throw new Error("Asynchronous paragraph layout is unavailable");
    style = {
      ...style,
      fontFamilies: style.fontFamilies && this.fonts.captureFamilies(style.fontFamilies),
    };
    if (styled)
      styled = {
        ...styled,
        state: {
          ...styled.state,
          ranges: styled.state.ranges.map((range) => ({
            ...range,
            format: {
              ...range.format,
              lineHeight:
                typeof range.format.lineHeight === "object"
                  ? { ...range.format.lineHeight }
                  : range.format.lineHeight,
              fontFamilies:
                range.format.fontFamilies && this.fonts.captureFamilies(range.format.fontFamilies),
            },
          })),
        },
      };
    return factory.runAsync(async () => {
      const prepared = this.#prepare(
        value + "\u200b",
        style,
        width,
        color,
        false,
        styled,
        false,
        true,
      );
      const { builder, pieces, baseTextStyle, content, family, singleLine, inlineWidth, vertical } =
        prepared;
      let paragraph: Paragraph | undefined;
      const errors: unknown[] = [];
      let lineWidth = 0;
      let lineHeight = 0;
      try {
        if (!builder.prepareAsync || !builder.buildAsync)
          throw new Error("Asynchronous paragraph builder is unavailable");
        builder.prepareAsync();
        if (pieces) this.#addPieces(builder, pieces, baseTextStyle, style, styled, paint);
        else builder.addText(content);
        paragraph = await builder.buildAsync({
          width: inlineWidth ?? 1,
          mode:
            inlineWidth !== undefined && singleLine && style.align && style.align !== "left"
              ? "at-least"
              : singleLine || inlineWidth === undefined
                ? "intrinsic"
                : "fixed",
        });
        this.#paragraphs++;
        if (signal?.aborted) throw signal.reason;
        if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
        if (paragraph.unresolvedCodepoints().length)
          throw new Error(`Missing glyph in paragraph font ${family}`);
        lineWidth = content.length === 0 ? 0 : paragraph.getLongestLine();
        lineHeight = paragraph.getHeight();
        if (!Number.isFinite(lineWidth) || lineWidth < 0)
          throw new Error("Paragraph returned an invalid line width");
      } catch (error) {
        errors.push(error);
      }
      try {
        builder.delete();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) {
        try {
          if (paragraph) this.#deleteParagraph(paragraph);
        } catch (error) {
          errors.push(error);
        }
        throwFailures(errors, "Asynchronous paragraph layout and cleanup failed");
      }
      return this.#editingResult(value, style, paragraph!, {
        width: vertical ? lineHeight : lineWidth,
        height: vertical ? lineWidth : lineHeight,
      });
    }, signal);
  }

  #editingResult(
    value: string,
    style: ParagraphTypography,
    paragraph: Paragraph,
    metrics: Pick<ParagraphMetrics, "width" | "height">,
  ) {
    let retained: Paragraph | null = paragraph;
    const current = () => {
      if (!retained) throw new Error("Editing layout is disposed");
      return retained;
    };
    const ranges = (start: number, end: number) =>
      current()
        .getRectsForRange(start, end, this.kit.RectHeightStyle.Max, this.kit.RectWidthStyle.Tight)
        .map(({ rect, dir }) => ({
          left: rect[0],
          top: rect[1],
          width: rect[2] - rect[0],
          height: rect[3] - rect[1],
          dir,
        }));
    return {
      width: metrics.width,
      height: metrics.height,
      getLineMetrics: () =>
        current()
          .getLineMetrics()
          .map((line) => ({
            ...line,
            startIndex: Math.min(value.length, line.startIndex),
            endIndex: Math.min(value.length, line.endIndex),
            endExcludingWhitespaces: Math.min(value.length, line.endExcludingWhitespaces),
            endIncludingNewline: Math.min(value.length, line.endIncludingNewline),
          })),
      ranges,
      caret: (offset: number, association: -1 | 0 | 1 = 0) => {
        const next = ranges(offset, Math.min(value.length + 1, offset + 1))[0];
        const previous = offset > 0 ? ranges(offset - 1, offset)[0] : undefined;
        // Explicit upstream affinity selects the trailing edge of the prior
        // run. Hard newlines still place the caret on the following line.
        const trailing = !!previous && (!next || (association < 0 && value[offset - 1] !== "\n"));
        const box = trailing ? previous : next;
        if (!box) return { left: 0, top: 0, width: 1, height: Number(style.size) * 1.4 };
        // SkParagraph's TextDirection enum is kRtl=0, kLtr=1 in both hosts.
        const rtl = box.dir.value === 0;
        return {
          left: box.left + ((trailing ? !rtl : rtl) ? box.width : 0),
          top: box.top,
          width: 1,
          height: box.height,
        };
      },
      hit: (x: number, y: number) =>
        Math.min(value.length, current().getGlyphPositionAtCoordinate(x, y).pos),
      hitRange: (x: number, y: number) => {
        const paragraph = current();
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        const info = paragraph.getClosestGlyphInfoAtCoordinate(x, y);
        if (!info) return null;
        const { start, end } = info.graphemeClusterTextRange;
        const bounds = info.graphemeLayoutBounds;
        if (
          start >= value.length ||
          end <= start ||
          x < bounds[0] ||
          x >= bounds[2] ||
          y < bounds[1] ||
          y >= bounds[3]
        )
          return null;
        return { start, end: Math.min(value.length, end) };
      },
      draw: (canvas: Canvas, x: number, y: number) => canvas.drawParagraph(current(), x, y),
      dispose: () => {
        const paragraph = retained;
        retained = null;
        if (paragraph) this.#deleteParagraph(paragraph);
      },
    };
  }

  /** The link under a point, relative to the paragraph's top-left, laid out
   *  at width exactly as draw lays it out; null off every link. */
  linkAt(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph,
    x: number,
    y: number,
  ): number | null {
    let found: number | null = null;
    this.#layout(
      value,
      style,
      width,
      this.kit.BLACK,
      (paragraph, metrics) => {
        const offset =
          !style.ellipsis &&
          (style.nowrap || (metrics.lines === 1 && width < metrics.minContentWidth))
            ? style.align === "right"
              ? width - metrics.width
              : style.align === "center"
                ? (width - metrics.width) / 2
                : 0
            : 0;
        const px = x - offset;
        const { pos } = paragraph.getGlyphPositionAtCoordinate(px, y);
        const pieces = collapsePieces(styled.state, style.uppercase === true);
        for (const index of [pos, pos - 1]) {
          if (index < 0) continue;
          const [rect] = paragraph.getRectsForRange(
            index,
            index + 1,
            this.kit.RectHeightStyle.Max,
            this.kit.RectWidthStyle.Tight,
          );
          if (!rect) continue;
          const [l, t, r, b] = rect.rect;
          if (px < l || px > r || y < t || y > b) continue;
          let at = 0;
          for (const piece of pieces) {
            // A placeholder (icon, raised run) is one character.
            const length = piece.kind === "text" ? piece.text.length : 1;
            if (index < at + length) {
              found = piece.range?.link ?? null;
              break;
            }
            at += length;
          }
          break;
        }
      },
      style.ellipsis,
      styled,
    );
    return found;
  }

  /** The word under (x, y), relative to the paragraph's top-left, laid out
   *  at width as draw lays it out; "" off every glyph. Letters, apostrophes
   *  and hyphens, like the DOM's word lookup. */
  wordAt(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
  ): string {
    let word = "";
    this.#layout(
      value,
      style,
      width,
      this.kit.BLACK,
      (paragraph, metrics, _boxes, content) => {
        const offset =
          !style.ellipsis &&
          (style.nowrap || (metrics.lines === 1 && width < metrics.minContentWidth))
            ? style.align === "right"
              ? width - metrics.width
              : style.align === "center"
                ? (width - metrics.width) / 2
                : 0
            : 0;
        const px = x - offset;
        const { pos } = paragraph.getGlyphPositionAtCoordinate(px, y);
        for (const index of [pos, pos - 1]) {
          if (index < 0 || index >= content.length) continue;
          const [rect] = paragraph.getRectsForRange(
            index,
            index + 1,
            this.kit.RectHeightStyle.Max,
            this.kit.RectWidthStyle.Tight,
          );
          if (!rect) continue;
          const [l, t, r, b] = rect.rect;
          if (px < l || px > r || y < t || y > b) continue;
          const isWordChar = (c: string | undefined) => !!c && /[A-Za-z'-]/.test(c);
          let start = index,
            end = index;
          while (start > 0 && isWordChar(content[start - 1])) start--;
          while (end < content.length && isWordChar(content[end])) end++;
          word = content.slice(start, end).replace(/^['-]+|['-]+$/g, "");
          break;
        }
      },
      style.ellipsis,
      styled,
    );
    return word;
  }

  #rangeTextStyle(
    base: TextStyle,
    style: ParagraphTypography,
    range: ParagraphRangeFormat,
    paint: StyledParagraphPaint | null,
  ): TextStyle {
    const size = (base.fontSize ?? 16) * (range.scale ?? 1);
    const lineHeight = range.lineHeight;
    const runHeight =
      typeof lineHeight === "number"
        ? lineHeight * size
        : typeof lineHeight === "object"
          ? lineHeight.unit === "px"
            ? lineHeight.value
            : NaN
          : undefined;
    if (runHeight !== undefined && (!Number.isFinite(runHeight) || runHeight < 0))
      throw new Error("Paragraph run line height must be resolved to non-negative pixels");
    const weight = range.weight ?? style.weight;
    const bold = weight === "bold" || (typeof weight === "number" && weight >= 600);
    const fontStyle =
      range.fontStyle ??
      (range.italic !== undefined
        ? range.italic
          ? "italic"
          : "normal"
        : (style.fontStyle ?? (style.italic ? "italic" : "normal")));
    const baseColor = base.color as InputColor;
    let color: InputColor = range.foreground && paint ? paint.color(range.foreground) : baseColor;
    if (range.opacity !== undefined) {
      const [r, g, b, a] = color as Float32Array;
      color = this.kit.Color4f(r, g, b, a * range.opacity);
    }
    const underline = range.underline ?? style.underline;
    const strike = range.strike ?? style.strike;
    const decoration =
      (underline ? this.kit.UnderlineDecoration : 0) |
      (strike ? this.kit.LineThroughDecoration : 0);
    const mono = range.family === "mono" || range.family === "code";
    return {
      ...base,
      fontFamilies: range.fontFamilies
        ? [...this.fonts.captureFamilies(range.fontFamilies)]
        : range.family
          ? [...this.fonts.familiesFor(this.#family(range.family))]
          : base.fontFamilies,
      fontSize: size,
      ...(lineHeight === undefined
        ? {}
        : { heightMultiplier: runHeight === undefined ? undefined : runHeight / size }),
      color,
      fontStyle: {
        slant:
          fontStyle === "oblique"
            ? this.kit.FontSlant.Oblique
            : fontStyle === "italic"
              ? this.kit.FontSlant.Italic
              : this.kit.FontSlant.Upright,
        weight: bold ? this.kit.FontWeight.Bold : this.kit.FontWeight.Normal,
      },
      fontVariations: [{ axis: "wght", value: numericWeight(weight) }],
      letterSpacing: mono ? 0 : base.letterSpacing,
      decoration,
      decorationColor: color,
      decorationThickness: 1,
      ...(range.underlineStyle === "dotted"
        ? { decorationStyle: this.kit.DecorationStyle.Dotted }
        : {}),
      ...(range.background && paint ? { backgroundColor: paint.color(range.background) } : {}),
    };
  }

  /** "code" is the program-text spelling of the one monospace face
   *  (dom-fonts.ts); a host that registers no separate code stack draws it
   *  in mono. */
  #family(
    family: NonNullable<ParagraphTypography["family"]>,
  ): NonNullable<ParagraphTypography["family"]> {
    return family === "code" && !this.fonts.has("code") ? "mono" : family;
  }

  #effective(piece: Piece, styled: StyledParagraph | null): ParagraphRangeFormat {
    const link = piece.range?.link;
    const hover =
      link !== undefined && styled?.hoverLink === link
        ? styled.state.links[link]?.hover
        : undefined;
    return hover ? { ...piece.format, ...hover } : piece.format;
  }

  #addPieces(
    builder: ParagraphBuilder,
    pieces: readonly Piece[],
    base: TextStyle,
    style: ParagraphTypography,
    styled: StyledParagraph | null,
    paint: StyledParagraphPaint | null,
  ): void {
    for (const piece of pieces) {
      const effective = this.#effective(piece, styled);
      const text = this.#rangeTextStyle(base, style, effective, paint);
      const size = text.fontSize ?? 16;
      if (piece.kind === "icon") {
        // Like `.px-icon`: a 1em square sitting 0.125em below the baseline.
        builder.addPlaceholder(
          size,
          size,
          this.kit.PlaceholderAlignment.Baseline,
          this.kit.TextBaseline.Alphabetic,
          size * 0.875,
        );
        continue;
      }
      if (piece.kind === "shift") {
        const metrics = this.measure(piece.text, this.#shiftTypography(style, effective, size));
        const shift = (base.fontSize ?? 16) * BASELINE_SHIFT[effective.baseline ?? "super"];
        builder.addPlaceholder(
          metrics.width,
          metrics.height,
          this.kit.PlaceholderAlignment.Baseline,
          this.kit.TextBaseline.Alphabetic,
          metrics.baseline + shift,
        );
        continue;
      }
      builder.pushStyle(new this.kit.TextStyle(text));
      builder.addText(piece.text);
      builder.pop();
    }
  }

  /** Typography for a raised/lowered run drawn as its own paragraph. */
  #shiftTypography(
    style: ParagraphTypography,
    range: ParagraphRangeFormat,
    size: number,
  ): ParagraphTypography {
    return {
      ...style,
      size,
      nowrap: true,
      ellipsis: false,
      lineHeight: undefined,
      align: "left",
      family: range.family ? this.#family(range.family) : style.family,
      fontFamilies: range.fontFamilies ?? (range.family ? undefined : style.fontFamilies),
      weight: range.weight ?? style.weight,
      italic: range.italic ?? style.italic,
      fontStyle:
        range.fontStyle ??
        (range.italic !== undefined ? (range.italic ? "italic" : "normal") : style.fontStyle),
      underline: range.underline ?? style.underline,
      strike: range.strike ?? style.strike,
      ...(range.family === "mono" || range.family === "code" ? { letterSpacing: 0 } : {}),
    };
  }

  #drawBoxes(
    canvas: Canvas,
    paragraph: Paragraph,
    boxes: readonly Piece[],
    style: ParagraphTypography,
    color: InputColor,
    styled: StyledParagraph | null,
    paint: StyledParagraphPaint,
    x: number,
    y: number,
  ): void {
    const rects = paragraph.getRectsForPlaceholders();
    boxes.forEach((piece, index) => {
      const placed = rects[index];
      if (!placed) return;
      const [l, t, r, b] = placed.rect;
      const effective = this.#effective(piece, styled);
      let tint: InputColor = effective.foreground ? paint.color(effective.foreground) : color;
      if (effective.opacity !== undefined) {
        const [cr, cg, cb, ca] = tint as Float32Array;
        tint = this.kit.Color4f(cr, cg, cb, ca * effective.opacity);
      }
      if (piece.kind === "icon" && piece.range?.icon) {
        paint.icon(
          piece.range.icon,
          { left: x + l, top: y + t, width: r - l, height: b - t },
          tint,
        );
        return;
      }
      const size = (typeof style.size === "number" ? style.size : 16) * (effective.scale ?? 1);
      this.draw(
        canvas,
        piece.text,
        this.#shiftTypography(style, effective, size),
        x + l,
        y + t,
        r - l,
        tint,
      );
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#measured.clear();
    const errors: unknown[] = [];
    for (const [key, entry] of this.#drawn) {
      try {
        this.#evictDraw(key, entry);
      } catch (error) {
        errors.push(error);
      }
    }
    throwFailures(errors, "Paragraph cache disposal failed");
  }
}
