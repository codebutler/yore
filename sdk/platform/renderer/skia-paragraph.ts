import { requiredValue as checkedInvariant } from "../required-value.ts";
import { itemAt } from "../../std/array.ts";
import { beginTextMeasureFrame, textMeasureLayout } from "./skia-text-measure-debug.ts";
import { SkiaMeasureCache } from "./skia-measure-cache.ts";
import { wordAround } from "./word-boundary.ts";
import type {
  SkiaApi as CanvasKit,
  SkiaCanvas as Canvas,
  SkiaPaint as Paint,
  SkiaParagraph as Paragraph,
  InputColor,
  SkiaParagraphBuilder as ParagraphBuilder,
  SkiaTextStyle as TextStyle,
} from "./skia-api.ts";
import { NativeFontCollection } from "./native-font-collection.ts";
import { skiaColor, skiaRect } from "./skia-values.ts";
import { CORE_FONT_FACES, fauxBold, isBoldWeight } from "../font-assets.ts";
import { storageHost } from "../storage-host.ts";
import { wrapSegments, type WrapBand, type WrapLine, type WrapSegment } from "./float-wrap.ts";
import { badgeBox, badgeInner, badgeLabelPx } from "./badge-layout.ts";
import type {
  StyledTextState,
  TextRangeState,
  TextRangeFormat,
  ThemeColor,
  TypographyState,
} from "./types.ts";

const emojiClusters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Host-resolved aliases, private to paragraph rendering (not toolkit styles). */
export type ParagraphTypography = TypographyState & {
  readonly fontFamilies?: readonly string[];
  /** Resolved base direction; auto-direction belongs to document style resolution. */
  readonly direction?: "ltr" | "rtl";
  /** Theme-resolved text shadow supplied by the painting host. */
  readonly resolvedTextShadow?: InputColor;
};

/** A text-shadow paint failure that a widget painter can report and contain. */
export class SkiaTextShadowError extends Error {
  constructor(reason: string) {
    super(`Skia textShadow ${reason}`);
    this.name = "SkiaTextShadowError";
  }
}

/** Check at the paint handoff, including before work moves to a raster worker. */
export function assertSkiaTextShadow(style: ParagraphTypography): void {
  const shadow = style.textShadow;
  if (!shadow) return;
  if (!style.resolvedTextShadow) throw new SkiaTextShadowError("color was not resolved at paint");
  if (
    !Number.isFinite(shadow.offsetX) ||
    !Number.isFinite(shadow.offsetY) ||
    !Number.isFinite(shadow.blur) ||
    shadow.blur < 0
  )
    throw new SkiaTextShadowError("requires finite offsets and a non-negative blur");
}
export type ParagraphRangeFormat = TextRangeFormat & {
  readonly fontFamilies?: readonly string[];
  readonly lineHeight?: TypographyState["lineHeight"];
  readonly letterSpacing?: number;
  /** A document run's resolved baseline offset in pixels (positive lowers it):
   *  real text that stays editable, unlike `baseline`'s inline placeholder. */
  readonly baselineShift?: number;
  /** The colour of the box that drew the underline or line-through, when it
   *  is not the run's own text colour (CSS propagates decorations). */
  readonly decorationColor?: ThemeColor;
  /** An atomic object the host draws (a document's embedded art): the range
   *  covers one U+FFFC laid out as a box of this size, `baseline` pixels from
   *  its top to the line's baseline. */
  readonly box?: { readonly width: number; readonly height: number; readonly baseline: number };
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

/** A paint a paragraph's glyphs are drawn with (`drawPainted`). */
interface PaintedForeground {
  readonly paint: Paint;
  readonly background: Paint;
  readonly everyRun: boolean;
}

/** Paint-time services for a styled paragraph: range colours and icons. */
export interface StyledParagraphPaint {
  readonly color: (value: ThemeColor) => InputColor;
  readonly icon: (
    name: string,
    rect: { left: number; top: number; width: number; height: number },
    color: InputColor,
    /** A badge's glyph: its label is drawn over it, so a host that draws
     *  icons after the text (the tiles) draws this one before. */
    badge?: boolean,
  ) => void;
}

/** One piece of a styled paragraph after whitespace collapsing: text, an
 *  icon, a raised/lowered run, an object box, or a preserved tab (all but
 *  text are inline boxes, i.e. placeholders, one index each). */
interface Piece {
  readonly text: string;
  readonly range: ParagraphRangeState | null;
  readonly format: ParagraphRangeFormat;
  readonly kind: "text" | "icon" | "shift" | "box" | "tab";
}

/** CSS `vertical-align: super|sub` offsets, as a share of the parent size. */
const BASELINE_SHIFT = { super: 1 / 3, sub: -1 / 5 } as const;

/** CSS `tab-size` when nothing sets it: eight spaces. The DOM renderer sets
 *  no tab-size on text, so the UA default applies there too. */
const TAB_SIZE = 8;

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const EMPTY_BREAKS: readonly number[] = Object.freeze([]);

/** Width to the next multiple of `stop` (`TAB_SIZE` spaces) from `position`,
 *  or the stop after when under half a space remains (matching Chromium). */
function tabStopWidth(position: number, space: number, stop: number): number {
  if (stop <= 0) return 0;
  let width = stop - (((position % stop) + stop) % stop);
  if (width < space / 2) width += stop;
  return width;
}

function tabsEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 0.01) return false;
  }
  return true;
}

/** Map an index from a paragraph with synthetic `break-all` line breaks back
 *  to the original collapsed index space. */
function fromBreakIndex(index: number, breaks: readonly number[]): number {
  let inserted = 0;
  for (let i = 0; i < breaks.length; i++) {
    if ((breaks[i] as number) + i < index) inserted++;
    else break;
  }
  return index - inserted;
}

/** Map a selection boundary from the original index space to a paragraph with
 *  synthetic `break-all` line breaks. */
function toBreakIndex(index: number, breaks: readonly number[], inclusive: boolean): number {
  let inserted = 0;
  for (let i = 0; i < breaks.length; i++) {
    const pos = breaks[i] as number;
    if (inclusive ? pos <= index : pos < index) inserted++;
    else break;
  }
  return index + inserted;
}

function insertTextBreaks(text: string, breaks: readonly number[]): string {
  if (!breaks.length) return text;
  let out = "";
  let at = 0;
  for (const pos of breaks) {
    out += text.slice(at, pos) + "\n";
    at = pos;
  }
  return out + text.slice(at);
}

function insertPieceBreaks(pieces: readonly Piece[], breaks: readonly number[]): Piece[] {
  if (!breaks.length) return [...pieces];
  const out: Piece[] = [];
  let at = 0;
  let bi = 0;
  for (const piece of pieces) {
    const len = pieceLength(piece);
    const end = at + len;
    if (piece.kind !== "text") {
      while (bi < breaks.length && (breaks[bi] as number) <= at) {
        out.push({ text: "\n", range: null, format: {}, kind: "text" });
        bi++;
      }
      out.push(piece);
    } else {
      let cursor = 0;
      while (bi < breaks.length && (breaks[bi] as number) < end) {
        const local = Math.max(cursor, (breaks[bi] as number) - at);
        if (local > cursor) out.push({ ...piece, text: piece.text.slice(cursor, local) });
        out.push({ text: "\n", range: null, format: {}, kind: "text" });
        cursor = local;
        bi++;
      }
      if (cursor < piece.text.length)
        out.push(cursor === 0 ? piece : { ...piece, text: piece.text.slice(cursor) });
    }
    at = end;
  }
  return out;
}

/**
 * How a paragraph's white space is treated (CSS `white-space`):
 * - `normal` collapses runs of spaces, tabs and line breaks to one space;
 * - `pre` (both `pre` and `pre-wrap`) keeps every space and line break, and
 *   each tab advances to the next tab stop;
 * - `pre-line` keeps line breaks, collapses the other runs to one space and
 *   drops the spaces next to a line break.
 * Whether the text also wraps at the box edge is separate (`pre` does not).
 */
type Whitespace = "normal" | "pre" | "pre-line";

/** The DOM renderer's precedence: pre, then pre-line, then pre-wrap. */
function whitespaceOf(style: TypographyState): Whitespace {
  return style.pre ? "pre" : style.preLine ? "pre-line" : style.preWrap ? "pre" : "normal";
}

/** A paragraph's text as pieces after white-space processing. `preserve`
 *  (an editor's text) keeps the characters exactly as they are. */
function collapsePieces(
  state: ParagraphTextState,
  uppercase: boolean,
  whitespace: Whitespace | "preserve" = "normal",
): Piece[] {
  const raw: { text: string; range: ParagraphRangeState | null }[] = [];
  let at = 0;
  for (const range of state.ranges) {
    if (range.start > at) raw.push({ text: state.text.slice(at, range.start), range: null });
    raw.push({ text: state.text.slice(range.start, range.end), range });
    at = range.end;
  }
  if (at < state.text.length) raw.push({ text: state.text.slice(at), range: null });
  if (whitespace === "preserve")
    return raw.map(({ text, range }) => ({
      text,
      range,
      format: range?.format ?? {},
      kind: range?.format.box ? "box" : "text",
    }));
  const out: Piece[] = [];
  let pendingSpace = false;
  let started = false;
  const space = () => {
    if (pendingSpace && started) out.push({ text: " ", range: null, format: {}, kind: "text" });
    pendingSpace = false;
  };
  for (const { text, range } of raw) {
    const style = range?.format ?? {};
    if (range?.format.box || range?.icon) {
      space();
      started = true;
      out.push({ text: "\uFFFC", range, format: style, kind: range.format.box ? "box" : "icon" });
      continue;
    }
    const cased = uppercase ? text.toUpperCase() : text;
    const kind = style.baseline ? "shift" : "text";
    if (whitespace === "pre") {
      // Spaces and line breaks stay; a form feed is a space, as in the DOM.
      const value = cased.replace(/\r\n?/g, "\n").replace(/\f/g, " ");
      // A raised run is its own paragraph (with this white space), so its
      // tabs are laid out there.
      const parts = kind === "shift" ? [value] : value.split("\t");
      parts.forEach((part, index) => {
        if (index > 0) out.push({ text: "\t", range, format: style, kind: "tab" });
        if (part) out.push({ text: part, range, format: style, kind });
      });
      continue;
    }
    const lines = whitespace === "pre-line" ? cased.replace(/\r\n?/g, "\n").split("\n") : [cased];
    lines.forEach((line, index) => {
      if (index > 0) {
        // A kept line break: the spaces either side of it go, so the next
        // line starts with its first word.
        pendingSpace = false;
        started = false;
        out.push({ text: "\n", range, format: style, kind: "text" });
      }
      let value = line.replace(/[\t\n\f\r ]+/g, " ");
      if (value.startsWith(" ")) {
        pendingSpace = true;
        value = value.slice(1);
      }
      if (!value) return;
      const trailing = value.endsWith(" ");
      if (trailing) value = value.slice(0, -1);
      // The space belongs to whichever side wrote it first; a styled space
      // (an underline) keeps its style only when it opened this piece.
      space();
      started = true;
      pendingSpace = trailing;
      if (value) out.push({ text: value, range, format: style, kind });
    });
  }
  return out;
}

/** A piece's length in the paragraph's index space: a placeholder (icon,
 *  raised run) is one character. */
function pieceLength(piece: Piece): number {
  return piece.kind === "text" ? piece.text.length : 1;
}

/** The pieces covering [from, to) of the paragraph's index space. */
function slicePieces(pieces: readonly Piece[], from: number, to: number): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const piece of pieces) {
    const length = pieceLength(piece);
    const start = Math.max(from - at, 0),
      end = Math.min(to - at, length);
    if (end > start) {
      if (piece.kind === "text") out.push({ ...piece, text: piece.text.slice(start, end) });
      else out.push(piece);
    }
    at += length;
  }
  return out;
}

/** A slice of a paragraph's index space: the lines of one wrap segment. */
interface IndexRange {
  readonly from: number;
  readonly to: number;
}

/** What an inline box reads as in `ParagraphSelectionText.words`. */
const OBJECT = "\uFFFC";

/** A paragraph's text in its index space (`SkiaParagraphText.selectionText`). */
export interface ParagraphSelectionText {
  /** How many indexes the paragraph has. */
  readonly length: number;
  /** One character per index (an inline box is U+FFFC), for word lookup. */
  readonly words: string;
  /** The text of [from, to), as it copies. */
  slice(from: number, to: number): string;
}

/** A selected range a paragraph draw fills behind its glyphs. */
export interface ParagraphSelection {
  readonly from: number;
  readonly to: number;
  readonly color: InputColor;
}

/** A worker-owned native layout. Draw repeatedly at different clips without
 * reshaping; disposal and font invalidation release the retained handles. */
export interface PreparedParagraphPaint {
  readonly metrics: ParagraphMetrics;
  draw(canvas: Canvas, x: number, y: number, selection?: ParagraphSelection | null): void;
  glyphs(clip: {
    left: number;
    top: number;
    width: number;
    height: number;
  }): readonly ParagraphPaintGlyph[];
  dispose(): void;
}

/** Worker-produced, paragraph-local interaction geometry for visible clusters. */
export interface ParagraphPaintGlyph {
  readonly from: number;
  readonly to: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly leftOffset: number;
  readonly rightOffset: number;
  readonly link: number | null;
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
export const DRAW_CACHE_CODE_UNITS = 65_536;
// Once frames are counted (`beginFrame`), what the current and the previous
// frame drew is the working set: it is kept past the soft bounds above, so a
// window that shows more distinct texts than they allow (a spreadsheet's
// visible cells) does not reshape every one of them on every frame. LRU
// eviction at the soft bounds made a 377-cell grid cost ~300 ms a frame
// instead of ~10. The hard bounds still hold whatever a frame draws.
const DRAW_CACHE_HARD_LIMIT = 8192;
const DRAW_CACHE_HARD_CODE_UNITS = 1_048_576;
interface DrawEntry {
  readonly paragraph: Paragraph;
  readonly metrics: ParagraphMetrics;
  readonly breaks: readonly number[];
  readonly cost: number;
  /** The frame that last drew it (`beginFrame`). */
  frame: number;
}

function throwFailures(errors: readonly unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, message);
}

function numericWeight(weight: "normal" | "medium" | "bold" | number | undefined): number {
  if (typeof weight === "number") return weight;
  return weight === "bold" ? 700 : weight === "medium" ? 500 : 400;
}

/** A character no face in a paragraph's stack draws. */
export interface MissingGlyph {
  readonly codePoint: number;
  /** The paragraph's font role (or "document" for a document stack). */
  readonly family: string;
}

export type MissingGlyphSink = (missing: MissingGlyph) => void;

export function formatMissingGlyph({ codePoint, family }: MissingGlyph): string {
  const hex = codePoint.toString(16).toUpperCase().padStart(4, "0");
  return (
    `[skia-text] U+${hex} (${String.fromCodePoint(codePoint)}) has no glyph in font ${family}: ` +
    `drawn as a missing-glyph box. Reported once per character.`
  );
}

export const consoleMissingGlyphSink: MissingGlyphSink = (missing) => {
  console.warn(formatMissingGlyph(missing));
};

/** One shaping request; cancellation belongs to the caller, not the worker build. */
export interface EditingLayoutRequest {
  readonly value: string;
  readonly style: ParagraphTypography;
  readonly width: number;
  readonly color?: InputColor;
  readonly styled?: StyledParagraph | null;
  readonly paint?: StyledParagraphPaint | null;
  readonly signal?: AbortSignal;
}

/** Native shaping and line breaking; no browser font discovery or fallback. */
export class SkiaParagraphText {
  readonly kit: CanvasKit;
  readonly fonts: NativeFontCollection;
  #disposed = false;
  #paragraphs = 0;
  readonly #measured = new SkiaMeasureCache<ParagraphMetrics>(MEASURE_CACHE_LIMIT);
  readonly #preparedPaint = new Set<PreparedParagraphPaint>();
  readonly #drawn = new Map<string, DrawEntry>();
  #drawnCodeUnits = 0;
  readonly #missingGlyphs: MissingGlyphSink;
  readonly #reportedMissing = new Set<number>();
  #frame = 0;

  constructor(
    kit: CanvasKit,
    fonts: NativeFontCollection,
    options: { readonly missingGlyphs?: MissingGlyphSink } = {},
  ) {
    this.kit = kit;
    this.fonts = fonts;
    this.#missingGlyphs = options.missingGlyphs ?? consoleMissingGlyphSink;
  }

  /** Code points no face in the stack drew, reported once each. A missing
   * glyph never fails layout: text the bundled fonts cannot draw (an emoji
   * in a file name, CJK in a document) shows as a box. Returns the code
   * points to restyle with the missing-glyph face, or null when there are
   * none or the collection lacks that face. */
  #unresolved(paragraph: Paragraph, family: string): ReadonlySet<number> | null {
    // Skia lists them in no particular order; report in code point order.
    // Only default-ignorables have no ink to replace. Soft hyphen can
    // draw at a line break; C0/C1 controls and visible Cf signs retain tofu.
    const points = [...new Set(paragraph.unresolvedCodepoints())]
      .filter(
        (point) =>
          point === 0xad ||
          !/^\p{Default_Ignorable_Code_Point}$/u.test(String.fromCodePoint(point)),
      )
      .sort((a, b) => a - b);
    if (!points.length) return null;
    for (const codePoint of points) {
      if (this.#reportedMissing.has(codePoint)) continue;
      this.#reportedMissing.add(codePoint);
      try {
        this.#missingGlyphs({ codePoint, family });
      } catch {
        // A diagnostic sink never takes a frame down.
      }
    }
    return this.fonts.missingGlyphFamilies() ? new Set(points) : null;
  }

  /** Adds `text` in the builder's current style, each missing code point in
   * the missing-glyph face so its `.notdef` box shows. Offsets are unchanged. */
  #addText(
    builder: ParagraphBuilder,
    text: string,
    style: TextStyle,
    missing: ReadonlySet<number> | null,
  ): void {
    // A text face can claim the base of an explicit emoji (©️, ®️, ™️)
    // and ignore VS16. Prefer the colour face for the entire cluster.
    // Keep the paragraph strut and surrounding text on the original stack.
    const families = style.fontFamilies;
    const emoji = CORE_FONT_FACES.emoji.id;
    if (text.includes("\ufe0f") && families && families.indexOf(emoji) > 0) {
      let start = 0;
      const preferred = {
        ...style,
        fontFamilies: [emoji, ...families.filter((id) => id !== emoji)],
      };
      for (const { segment, index } of emojiClusters.segment(text)) {
        if (!segment.includes("\ufe0f")) continue;
        if (index > start) this.#addRun(builder, text.slice(start, index), style, missing);
        builder.pushStyle(new this.kit.TextStyle(preferred));
        this.#addRun(builder, segment, preferred, missing);
        builder.pop();
        start = index + segment.length;
      }
      if (start < text.length) this.#addRun(builder, text.slice(start), style, missing);
      return;
    }
    this.#addRun(builder, text, style, missing);
  }

  #addRun(
    builder: ParagraphBuilder,
    text: string,
    style: TextStyle,
    missing: ReadonlySet<number> | null,
  ): void {
    const tofu = missing && this.fonts.missingGlyphFamilies();
    if (!missing || !tofu) {
      builder.addText(text);
      return;
    }
    let run = "";
    for (const character of text) {
      const point = character.codePointAt(0);
      if (point === undefined || !missing.has(point)) {
        run += character;
        continue;
      }
      if (run) builder.addText(run);
      run = "";
      builder.pushStyle(new this.kit.TextStyle({ ...style, fontFamilies: [...tofu] }));
      builder.addText(character);
      builder.pop();
    }
    if (run) builder.addText(run);
  }

  /** A frame starts: what this frame and the previous one draw stays cached. */
  beginFrame(): void {
    this.#frame++;
    beginTextMeasureFrame();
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
    range: IndexRange | null = null,
  ) {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    const direction: unknown = style.direction;
    if (direction !== undefined && direction !== "ltr" && direction !== "rtl")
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
    // Emergency breaks: a word wider than the line breaks at the box edge,
    // and min-content counts those breaks. That is `overflow-wrap: anywhere`
    // (`wrapAnywhere`) and `word-break: break-word` (defined as normal +
    // anywhere) exactly.
    //
    // `word-break: break-all` also permits breaking any word that would fit on
    // the next line so the current line fills to the box edge. SkParagraph
    // only breaks at white space (or emergency overflow), so `#breakAllLayout`
    // computes exact grapheme-cluster wrap points from the shaped line metrics
    // and maps paragraph indices back to the original index space.
    const emergencyWrap =
      style.wordBreak === "break-word" ||
      style.wordBreak === "break-all" ||
      style.wrapAnywhere === true;
    const collapsed = editing
      ? {
          pieces: styled
            ? collapsePieces(styled.state, style.uppercase === true, "preserve")
            : null,
          content: value,
        }
      : this.#collapse(value, style, styled);
    const pieces =
      collapsed.pieces && range
        ? slicePieces(collapsed.pieces, range.from, range.to)
        : collapsed.pieces;
    const content = editing
      ? value
      : pieces
        ? pieces.map((piece) => piece.text).join("")
        : canvasText && !style.preWrap && !style.pre
          ? value.replace(/[\t\n\f\r]/g, " ")
          : range
            ? collapsed.content.slice(range.from, range.to)
            : collapsed.content;
    // DOM lowers ellipsis to white-space: nowrap; intrinsic and measure keep
    // that natural single-line contribution even though draw may truncate it.
    // `pre` preserves hard line breaks but never wraps at the available width.
    const singleLine = style.nowrap || style.ellipsis || style.pre;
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
      // Faux bold draws its own stroke; like the DOM's
      // `font-synthesis-weight: none`, Skia must not also embolden the face.
      weight:
        isBoldWeight(style.weight) &&
        !this.#isFauxBold(style.fontFamilies ? null : family, style.weight)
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
      ...this.#textShadows(style, style.fontFamilies ? null : family, style.weight, color),
      heightMultiplier: lineHeight,
      halfLeading: true,
      letterSpacing: (typeof style.letterSpacing === "number" ? style.letterSpacing : 0) * size,
      ...(decoration ? { decoration, decorationColor: color, decorationThickness: 1 } : {}),
    };
    const builder = this.kit.ParagraphBuilder.MakeFromFontCollection(
      new this.kit.ParagraphStyle({
        disableHinting: true,
        applyRoundingHack: false,
        // CSS normal wrapping keeps a word wider than the line whole (it
        // overflows). Editors default to breaking it; rich documents and
        // ordinary text ask for normal, break-word text for emergency breaks.
        // An ellipsis truncates inside a word, which needs the emergency cut.
        allowEmergencyWrap:
          paintEllipsis ||
          (editing ? style.wordBreak !== "normal" || style.wrapAnywhere === true : emergencyWrap),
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
      this.fonts.collection,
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
      breaks: readonly number[],
    ) => void,
    paintEllipsis = false,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
    canvasText = false,
    retain?: (
      paragraph: Paragraph,
      metrics: ParagraphMetrics,
      breaks: readonly number[],
    ) => boolean,
    editing = false,
    range: IndexRange | null = null,
    foreground: PaintedForeground | null = null,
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
    } = this.#prepare(
      value,
      style,
      width,
      color,
      paintEllipsis,
      styled,
      canvasText,
      editing,
      range,
    );
    let paragraph: Paragraph | undefined;
    let retained = false;
    const activeBuilder: { current: ParagraphBuilder | null } = { current: builder };
    const errors: unknown[] = [];
    try {
      const fill = (
        into: ParagraphBuilder,
        missing: ReadonlySet<number> | null,
        tabs: readonly number[] | null,
        breaks: readonly number[],
      ) => {
        if (foreground)
          into.pushPaintStyle(
            new this.kit.TextStyle({ ...baseTextStyle, shadows: [] }),
            foreground.paint,
            foreground.background,
          );
        if (pieces)
          this.#addPieces(
            into,
            breaks.length ? insertPieceBreaks(pieces, breaks) : pieces,
            baseTextStyle,
            style,
            styled,
            paint,
            missing,
            foreground,
            tabs,
          );
        else
          this.#addText(
            into,
            breaks.length ? insertTextBreaks(content, breaks) : content,
            baseTextStyle,
            missing,
          );
      };
      const layoutAt = (target: Paragraph, targetWidth: number) => {
        textMeasureLayout(
          () => {
            target.layout(targetWidth);
          },
          content.length,
          targetWidth,
        );
      };
      const rebuild = (
        missing: ReadonlySet<number> | null,
        tabs: readonly number[] | null,
        breaks: readonly number[],
      ): Paragraph => {
        if (paragraph) {
          const replaced = paragraph;
          paragraph = undefined;
          this.#deleteParagraph(replaced);
        }
        if (activeBuilder.current) {
          const replacedBuilder = activeBuilder.current;
          activeBuilder.current = null;
          replacedBuilder.delete();
        }
        const again = this.#prepare(
          value,
          style,
          width,
          color,
          paintEllipsis,
          styled,
          canvasText,
          editing,
          range,
        ).builder;
        activeBuilder.current = again;
        fill(again, missing, tabs, breaks);
        paragraph = again.build();
        this.#paragraphs++;
        return paragraph;
      };
      fill(builder, null, null, EMPTY_BREAKS);
      paragraph = builder.build();
      this.#paragraphs++;
      // This discovery width does not cap intrinsic metrics: CanvasKit reports
      // max-content beyond it (covered by the 1,040,000px regression probe).
      layoutAt(paragraph, 1e6);
      const missing = this.#unresolved(paragraph, family);
      const hasTabs = pieces?.some((piece) => piece.kind === "tab") ?? false;
      // Tabs were laid out zero-wide; where each one starts on its unwrapped
      // line says how far it reaches for intrinsic sizing.
      let tabs: readonly number[] | null =
        hasTabs && pieces ? this.#tabWidths(paragraph, pieces, style) : null;
      if (missing || tabs) {
        // Rare: lay the paragraph out again with its missing characters in
        // the face that draws them as boxes, and its tabs at their stops.
        paragraph = rebuild(missing, tabs, EMPTY_BREAKS);
        layoutAt(paragraph, 1e6);
      }
      const maxContentWidth = paragraph.getMaxIntrinsicWidth();
      // break-word permits emergency breaks and includes them in min-content.
      // A zero-width layout asks the shaper for its smallest indivisible runs,
      // preserving clusters and styled placeholders without inserting characters.
      if (emergencyWrap && !singleLine) layoutAt(paragraph, 0);
      const minContentWidth = singleLine
        ? maxContentWidth
        : emergencyWrap
          ? paragraph.getLongestLine()
          : paragraph.getMinIntrinsicWidth();
      const unbreakable = Math.abs(minContentWidth - maxContentWidth) < 0.001;
      const layoutWidth = paintEllipsis
        ? (inlineWidth ?? maxContentWidth)
        : editing && singleLine && style.align && style.align !== "left"
          ? Math.max(inlineWidth ?? 0, maxContentWidth)
          : singleLine ||
              inlineWidth === undefined ||
              (!editing && !emergencyWrap && unbreakable && inlineWidth < minContentWidth)
            ? maxContentWidth
            : inlineWidth;
      let breaks: readonly number[] = EMPTY_BREAKS;
      const breakAll =
        style.wordBreak === "break-all" &&
        !singleLine &&
        !paintEllipsis &&
        !editing &&
        inlineWidth !== undefined &&
        inlineWidth < maxContentWidth;
      if (breakAll) {
        // Restore unwrapped line geometry before computing break-all wrap points.
        layoutAt(paragraph, 1e6);
        const broken = this.#breakAllLayout(paragraph, pieces, content, style, layoutWidth);
        breaks = broken.breaks;
        const tabsChanged = broken.tabs !== null && (!tabs || !tabsEqual(tabs, broken.tabs));
        if (breaks.length || tabsChanged) {
          tabs = broken.tabs ?? tabs;
          paragraph = rebuild(missing, tabs, breaks);
        }
        layoutAt(paragraph, layoutWidth);
      } else if (
        hasTabs &&
        pieces &&
        !singleLine &&
        inlineWidth !== undefined &&
        inlineWidth < maxContentWidth
      ) {
        // A pre-wrap line that wraps before a tab measures that tab from the
        // wrapped line's start edge, not the hard line's start. Iterate until
        // wrapped tab widths reach a fixed point.
        layoutAt(paragraph, layoutWidth);
        const maxPasses = Math.min((tabs?.length ?? 0) + 2, 16);
        const seen = new Set<string>();
        for (let pass = 0; pass < maxPasses; pass++) {
          const nextTabs = this.#tabWidths(paragraph, pieces, style);
          if (tabs && tabsEqual(tabs, nextTabs)) break;
          const signature = nextTabs.map((w) => Math.round(w * 100)).join(",");
          if (seen.has(signature)) break;
          seen.add(signature);
          tabs = nextTabs;
          paragraph = rebuild(missing, tabs, EMPTY_BREAKS);
          layoutAt(paragraph, layoutWidth);
        }
      } else {
        layoutAt(paragraph, layoutWidth);
      }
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
        breaks,
      );
      retained = retain?.(paragraph, metrics, breaks) ?? false;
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
        activeBuilder.current?.delete();
      } catch (error) {
        errors.push(error);
      }
      throwFailures(errors, "Paragraph layout and cleanup failed");
    }
  }

  /** The paragraph's text after whitespace collapsing: styled pieces, or
   *  the plain content. */
  #collapse(
    value: string,
    style: TypographyState,
    styled: StyledParagraph | null,
  ): { pieces: Piece[] | null; content: string } {
    const whitespace = whitespaceOf(style);
    const uppercase = style.uppercase === true;
    if (styled) {
      const pieces = collapsePieces(styled.state, uppercase, whitespace);
      return { pieces, content: pieces.map((piece) => piece.text).join("") };
    }
    if (whitespace === "normal")
      return {
        pieces: null,
        content: (uppercase ? value.toUpperCase() : value)
          .replace(/[\t\n\f\r ]+/g, " ")
          .replace(/^ +| +$/g, ""),
      };
    // The same processing as styled text; plain text stays plain unless it
    // has a tab, which is laid out as a box reaching to its tab stop.
    const pieces = collapsePieces({ text: value, ranges: [], links: [] }, uppercase, whitespace);
    const content = pieces.map((piece) => piece.text).join("");
    return { pieces: pieces.some((piece) => piece.kind === "tab") ? pieces : null, content };
  }

  /** A space's advance in this style, letter spacing included. */
  #spaceWidth(style: ParagraphTypography): number {
    return this.measure(" ", {
      ...style,
      pre: true,
      preWrap: false,
      preLine: false,
      nowrap: true,
      ellipsis: false,
      vertical: false,
      align: "left",
      wordBreak: "normal",
      wrapAnywhere: false,
    }).maxContentWidth;
  }

  /** Each tab's width from its line's start edge (in both LTR and RTL):
   *  to the next multiple of `TAB_SIZE` spaces, or the stop after when under
   *  half a space remains (as Chromium does). Measures each non-tab run on the
   *  tab's actual line (unwrapped or wrapped `pre-wrap`) via `getRectsForRange`,
   *  so visual BiDi reordering of placeholders never scrambles tab order. */
  #tabWidths(paragraph: Paragraph, pieces: readonly Piece[], style: ParagraphTypography): number[] {
    const space = this.#spaceWidth(style);
    const stop = TAB_SIZE * space;
    const lines = paragraph.getLineMetrics();
    const sumRange = (from: number, to: number): number => {
      if (to <= from) return 0;
      let total = 0;
      for (const item of paragraph.getRectsForRange(
        from,
        to,
        this.kit.RectHeightStyle.Max,
        this.kit.RectWidthStyle.Tight,
      )) {
        const box = skiaRect(item.rect);
        total += Math.max(0, box[2] - box[0]);
      }
      return total;
    };
    const widths: number[] = [];
    let at = 0,
      line = -1,
      cursor = 0,
      position = 0;
    for (const piece of pieces) {
      if (piece.kind === "tab") {
        let index = 0;
        for (let i = 0; i < lines.length; i++) {
          const metric = lines[i];
          if (metric && metric.startIndex <= at) index = i;
        }
        if (index !== line) {
          line = index;
          cursor = lines[index]?.startIndex ?? at;
          position = 0;
        }
        position += sumRange(cursor, at);
        const width = tabStopWidth(position, space, stop);
        widths.push(width);
        position += width;
        cursor = at + 1;
      }
      at += pieceLength(piece);
    }
    return widths;
  }

  /** Computes synthetic `\n` break positions (and wrapped tab widths when tabs
   *  are present) for CSS `word-break: break-all` from an unwrapped paragraph. */
  #breakAllLayout(
    paragraph: Paragraph,
    pieces: readonly Piece[] | null,
    content: string,
    style: ParagraphTypography,
    layoutWidth: number,
  ): { readonly breaks: readonly number[]; readonly tabs: readonly number[] | null } {
    const hasTabs = pieces?.some((piece) => piece.kind === "tab") ?? false;
    const space = hasTabs ? this.#spaceWidth(style) : 0;
    const stop = TAB_SIZE * space;
    const whitespace = whitespaceOf(style);
    const lines = paragraph.getLineMetrics();
    const placeholderRects = pieces ? paragraph.getRectsForPlaceholders() : [];

    interface SpanEntry {
      readonly kind: Piece["kind"];
      readonly start: number;
      readonly end: number;
      readonly text: string;
      readonly placeholderIndex: number;
      readonly tabIndex: number;
    }
    const entries: SpanEntry[] = [];
    let tabCount = 0;
    if (pieces) {
      let at = 0;
      let placeholderIndex = 0;
      for (const piece of pieces) {
        const len = pieceLength(piece);
        entries.push({
          kind: piece.kind,
          start: at,
          end: at + len,
          text: piece.text,
          placeholderIndex: piece.kind === "text" ? -1 : placeholderIndex++,
          tabIndex: piece.kind === "tab" ? tabCount++ : -1,
        });
        at += len;
      }
    } else {
      entries.push({
        kind: "text",
        start: 0,
        end: content.length,
        text: content,
        placeholderIndex: -1,
        tabIndex: -1,
      });
    }

    const tabs = hasTabs ? Array.from({ length: tabCount }, () => 0) : null;
    const breaks: number[] = [];

    for (const metric of lines) {
      if (!hasTabs && metric.width <= layoutWidth + 0.001) continue;
      interface Cluster {
        readonly kind: "tab" | "space" | "other";
        readonly start: number;
        readonly end: number;
        readonly width: number;
        readonly tabIndex: number;
      }
      const clusters: Cluster[] = [];
      for (const entry of entries) {
        if (entry.end <= metric.startIndex) continue;
        if (entry.start >= metric.endIndex) break;
        if (entry.kind !== "text") {
          const rect = itemAt(placeholderRects, entry.placeholderIndex);
          const box = rect ? skiaRect(rect.rect) : null;
          clusters.push({
            kind: entry.kind === "tab" ? "tab" : "other",
            start: entry.start,
            end: entry.end,
            width: box ? Math.max(0, box[2] - box[0]) : 0,
            tabIndex: entry.tabIndex,
          });
          continue;
        }
        const from = Math.max(entry.start, metric.startIndex);
        const to = Math.min(entry.end, metric.endIndex);
        if (to <= from) continue;
        const slice = entry.text.slice(from - entry.start, to - entry.start);
        for (const { segment, index } of GRAPHEME_SEGMENTER.segment(slice)) {
          const start = from + index;
          const end = start + segment.length;
          const rects = paragraph.getRectsForRange(
            start,
            end,
            this.kit.RectHeightStyle.Max,
            this.kit.RectWidthStyle.Tight,
          );
          let w = 0;
          for (const item of rects) {
            const box = skiaRect(item.rect);
            w += Math.max(0, box[2] - box[0]);
          }
          clusters.push({
            kind: segment === " " ? "space" : "other",
            start,
            end,
            width: w,
            tabIndex: -1,
          });
        }
      }

      let lineWidth = 0;
      let hasContent = false;
      let hangingSpace = false;
      for (const cluster of clusters) {
        if (cluster.kind === "tab") {
          let w = tabStopWidth(lineWidth, space, stop);
          if (hasContent && (hangingSpace || lineWidth + w > layoutWidth + 0.001)) {
            breaks.push(cluster.start);
            lineWidth = 0;
            hasContent = false;
            hangingSpace = false;
            w = tabStopWidth(0, space, stop);
          }
          if (tabs) tabs[cluster.tabIndex] = w;
          lineWidth += w;
          hasContent = true;
          hangingSpace = false;
        } else if (cluster.kind === "space") {
          if (whitespace === "pre") {
            if (lineWidth + cluster.width > layoutWidth + 0.001) hangingSpace = true;
            lineWidth += cluster.width;
            hasContent = true;
          } else if (hasContent) {
            if (lineWidth + cluster.width > layoutWidth + 0.001) {
              if (cluster.end < metric.endIndex) breaks.push(cluster.end);
              lineWidth = 0;
              hasContent = false;
              hangingSpace = false;
            } else {
              lineWidth += cluster.width;
            }
          }
        } else {
          if (hasContent && (hangingSpace || lineWidth + cluster.width > layoutWidth + 0.001)) {
            breaks.push(cluster.start);
            lineWidth = cluster.width;
            hasContent = true;
            hangingSpace = false;
          } else {
            lineWidth += cluster.width;
            hasContent = true;
            hangingSpace = false;
          }
        }
      }
    }

    return { breaks, tabs };
  }

  /** Whether wrap bands apply: a wrapping, horizontal paragraph with a
   *  width, beside at least one float. */
  #assertActive(): void {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
  }

  #wraps(
    style: TypographyState,
    width: number | undefined,
    wrap: readonly WrapBand[] | null,
  ): wrap is readonly WrapBand[] {
    return (
      !!wrap?.length &&
      width !== undefined &&
      !style.vertical &&
      !style.nowrap &&
      !style.ellipsis &&
      !style.pre
    );
  }

  /** The paragraph cut into segments around the wrap bands (float-wrap.ts):
   *  each run of lines laid out at the width its band leaves. */
  #segments(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    wrap: readonly WrapBand[],
  ): WrapSegment[] {
    const { pieces, content } = this.#collapse(value, style, styled);
    const length = pieces
      ? pieces.reduce((sum, piece) => sum + pieceLength(piece), 0)
      : content.length;
    // A band narrower than the longest word would need emergency breaking,
    // which the paragraph refuses; the word overflows into the float instead.
    const floor = this.measure(value, style, undefined, styled).minContentWidth;
    const segments = wrapSegments(wrap, width, length, (lineWidth, from) => {
      let lines: WrapLine[] = [];
      this.#layout(
        value,
        style,
        Math.max(lineWidth, floor),
        this.kit.BLACK,
        (paragraph, _metrics, _boxes, _content, breaks) => {
          // Older host paragraphs can omit line metrics; retain the height-only fallback.
          const compatible: { getLineMetrics?: () => ReturnType<Paragraph["getLineMetrics"]> } =
            paragraph;
          const metrics = compatible.getLineMetrics?.();
          lines = metrics
            ? metrics.map((line) => ({
                start: fromBreakIndex(line.startIndex, breaks) + from,
                end: fromBreakIndex(line.endIndex, breaks) + from,
                height: line.height,
              }))
            : [{ start: from, end: length, height: paragraph.getHeight() }];
        },
        false,
        styled,
        null,
        false,
        undefined,
        false,
        { from, to: length },
      );
      return lines;
    });
    // Draw and hit tests lay each segment out at the width its lines were
    // broken at: the floor too, or a long word measures and then throws.
    return segments.map((segment) =>
      segment.width < floor ? { ...segment, width: floor } : segment,
    );
  }

  /** The segment a point relative to the paragraph's top-left falls in. */
  #segmentAt(segments: readonly WrapSegment[], y: number): WrapSegment {
    const segment =
      segments.find((candidate) => y < candidate.top + candidate.height) ?? segments.at(-1);
    if (!segment) throw new Error("Paragraph has no wrap segments");
    return segment;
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
    entry.frame = this.#frame;
    while (
      this.#drawn.size >= DRAW_CACHE_LIMIT ||
      this.#drawnCodeUnits + entry.cost > DRAW_CACHE_CODE_UNITS
    ) {
      const oldest = this.#drawn.entries().next();
      if (oldest.done) throw new Error("Paragraph draw cache accounting has no entry to evict");
      const [oldKey, oldEntry] = oldest.value;
      // The least recently drawn entry is in the working set, so all are.
      const working = this.#frame > 0 && oldEntry.frame >= this.#frame - 1;
      if (
        working &&
        this.#drawn.size < DRAW_CACHE_HARD_LIMIT &&
        this.#drawnCodeUnits + entry.cost <= DRAW_CACHE_HARD_CODE_UNITS
      )
        break;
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

  /** Paragraphs built before a newly registered face keep their old tofu
   * runs. Retire them so the next measure and frame shape with the new stack. */
  invalidateFontCaches(): void {
    if (this.#disposed) throw new Error("Text renderer is disposed");
    this.#measured.clear();
    const errors: unknown[] = [];
    for (const prepared of this.#preparedPaint) {
      try {
        prepared.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    for (const [key, entry] of this.#drawn)
      try {
        this.#evictDraw(key, entry);
      } catch (error) {
        errors.push(error);
      }
    throwFailures(errors, "Paragraph cache invalidation failed");
  }

  measure(
    value: string,
    style: ParagraphTypography,
    width?: number,
    styled: StyledParagraph | null = null,
    wrap: readonly WrapBand[] | null = null,
    canvasText = false,
  ): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    if (width !== undefined && this.#wraps(style, width, wrap))
      return this.#measureWrapped(value, style, width, styled, wrap);
    // Every ParagraphTypography field is a primitive or a plain value, so JSON is a
    // faithful key; differing key order only costs a miss, never a wrong hit.
    const key = JSON.stringify([canvasText, style, styled?.state.ranges]);
    const identity = styled?.state.text ?? value;
    const widthKey = String(width);
    const hit = this.#measured.get(identity, key, widthKey);
    if (hit) return hit;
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
    this.#measured.set(identity, key, widthKey, Object.freeze(metrics));
    return metrics;
  }

  /** Metrics of a paragraph wrapped around floats: its height is its
   *  segments' (float-wrap.ts). Cached like any measure. */
  #measureWrapped(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    wrap: readonly WrapBand[],
  ): ParagraphMetrics {
    const key = JSON.stringify([wrap, style, styled?.state.ranges]);
    const identity = styled?.state.text ?? value;
    const widthKey = String(width);
    const hit = this.#measured.get(identity, key, widthKey);
    if (hit) return hit;
    const natural = this.measure(value, style, undefined, styled);
    const segments = this.#segments(value, style, width, styled, wrap);
    const first = this.measure(value, style, segments[0]?.width ?? width, styled);
    let lines = 0;
    for (const segment of segments)
      this.#layout(
        value,
        style,
        segment.width,
        this.kit.BLACK,
        (paragraph) => (lines += paragraph.getNumberOfLines()),
        false,
        styled,
        null,
        false,
        undefined,
        false,
        { from: segment.start, to: segment.end },
      );
    const metrics: ParagraphMetrics = Object.freeze({
      width: Math.min(width, natural.maxContentWidth),
      height: segments.reduce((sum, segment) => sum + segment.height, 0),
      baseline: first.baseline,
      minContentWidth: natural.minContentWidth,
      maxContentWidth: natural.maxContentWidth,
      lines,
    });
    this.#measured.set(identity, key, widthKey, Object.freeze(metrics));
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
    wrap: readonly WrapBand[] | null = null,
    canvasText = false,
    selection: ParagraphSelection | null = null,
  ): ParagraphMetrics {
    assertSkiaTextShadow(style);
    if (this.#wraps(style, width, wrap)) {
      // Each run of lines at the width its band leaves, where its band says.
      for (const segment of this.#segments(value, style, width, styled, wrap))
        this.#draw(
          canvas,
          value,
          style,
          x + segment.left,
          y + segment.top,
          segment.width,
          color,
          styled,
          paint,
          { from: segment.start, to: segment.end },
          canvasText,
          selection,
        );
      return this.measure(value, style, width, styled, wrap);
    }
    return this.#draw(
      canvas,
      value,
      style,
      x,
      y,
      width,
      color,
      styled,
      paint,
      null,
      canvasText,
      selection,
    );
  }

  #paintParagraph(
    canvas: Canvas,
    paragraph: Paragraph,
    metrics: ParagraphMetrics,
    boxes: readonly Piece[],
    style: ParagraphTypography,
    width: number,
    color: InputColor,
    styled: StyledParagraph | null,
    paint: StyledParagraphPaint | null,
    range: IndexRange | null,
    selection: ParagraphSelection | null,
    breaks: readonly number[],
    x: number,
    y: number,
  ): void {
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
    const offset = this.#alignOffset(style, width, metrics);
    if (selection) this.#fillSelection(canvas, paragraph, selection, range, breaks, x + offset, y);
    canvas.drawParagraph(paragraph, x + offset, y);
    if (boxes.length && paint)
      this.#drawBoxes(canvas, paragraph, boxes, style, color, styled, paint, x + offset, y);
  }

  preparePaint(
    value: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor,
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
    wrap: readonly WrapBand[] | null = null,
  ): PreparedParagraphPaint {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    assertSkiaTextShadow(style);
    const parts: {
      paragraph: Paragraph;
      metrics: ParagraphMetrics;
      boxes: readonly Piece[];
      breaks: readonly number[];
      left: number;
      top: number;
      width: number;
      range: IndexRange | null;
    }[] = [];
    const add = (left: number, top: number, partWidth: number, range: IndexRange | null) => {
      let boxes: readonly Piece[] = [];
      return this.#layout(
        value,
        style,
        partWidth,
        color,
        (_paragraph, _metrics, pieces) => {
          boxes = pieces;
        },
        style.ellipsis,
        styled,
        paint,
        false,
        (paragraph, metrics, breaks) => {
          parts.push({ paragraph, metrics, boxes, breaks, left, top, width: partWidth, range });
          return true;
        },
        false,
        range,
      );
    };
    let metrics: ParagraphMetrics;
    try {
      if (this.#wraps(style, width, wrap)) {
        metrics = this.measure(value, style, width, styled, wrap);
        for (const segment of this.#segments(value, style, width, styled, wrap))
          add(segment.left, segment.top, segment.width, { from: segment.start, to: segment.end });
      } else metrics = add(0, 0, width, null);
    } catch (error) {
      const errors: unknown[] = [error];
      for (const part of parts) {
        try {
          this.#deleteParagraph(part.paragraph);
        } catch (failure) {
          errors.push(failure);
        }
      }
      throwFailures(errors, "Prepared paragraph construction failed");
      throw error;
    }
    let disposed = false;
    const collapsed = this.#collapse(value, style, styled);
    const links: { from: number; to: number; link: number | null }[] = [];
    let position = 0;
    for (const piece of collapsed.pieces ?? []) {
      const end = position + pieceLength(piece);
      links.push({ from: position, to: end, link: piece.range?.link ?? null });
      position = end;
    }
    const prepared: PreparedParagraphPaint = {
      metrics: Object.freeze(metrics),
      glyphs: (clip) => {
        if (disposed) throw new Error("Prepared paragraph paint is disposed");
        const glyphs: ParagraphPaintGlyph[] = [];
        for (const part of parts) {
          const ox = part.left + this.#alignOffset(style, part.width, part.metrics);
          const oy = part.top;
          const from = part.range?.from ?? 0;
          for (const line of part.paragraph.getLineMetrics()) {
            if (
              oy + line.baseline + line.descent < clip.top ||
              oy + line.baseline - line.ascent > clip.top + clip.height
            )
              continue;
            for (let index = line.startIndex; index < line.endIndex; index++) {
              const boxes = part.paragraph.getRectsForRange(
                index,
                index + 1,
                this.kit.RectHeightStyle.Max,
                this.kit.RectWidthStyle.Tight,
              );
              for (const { rect } of boxes) {
                const [l, t, r, b] = skiaRect(rect);
                if (ox + r < clip.left || ox + l > clip.left + clip.width || r <= l) continue;
                const py = (t + b) / 2;
                const info = part.paragraph.getClosestGlyphInfoAtCoordinate((l + r) / 2, py);
                const start = info?.graphemeClusterTextRange.start ?? index;
                const end = info?.graphemeClusterTextRange.end ?? index + 1;
                if (start < index) continue;
                const absolute = from + fromBreakIndex(start, part.breaks);
                glyphs.push({
                  from: absolute,
                  to: from + fromBreakIndex(end, part.breaks),
                  left: ox + l,
                  top: oy + t,
                  right: ox + r,
                  bottom: oy + b,
                  leftOffset:
                    from +
                    fromBreakIndex(
                      part.paragraph.getGlyphPositionAtCoordinate(l + 0.01, py).pos,
                      part.breaks,
                    ),
                  rightOffset:
                    from +
                    fromBreakIndex(
                      part.paragraph.getGlyphPositionAtCoordinate(r - 0.01, py).pos,
                      part.breaks,
                    ),
                  link:
                    links.find((link) => absolute >= link.from && absolute < link.to)?.link ?? null,
                });
                index = Math.max(index, end - 1);
              }
            }
          }
        }
        return glyphs;
      },
      draw: (canvas, x, y, selection = null) => {
        if (disposed) throw new Error("Prepared paragraph paint is disposed");
        for (const part of parts)
          this.#paintParagraph(
            canvas,
            part.paragraph,
            part.metrics,
            part.boxes,
            style,
            part.width,
            color,
            styled,
            paint,
            part.range,
            selection,
            part.breaks,
            x + part.left,
            y + part.top,
          );
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.#preparedPaint.delete(prepared);
        const errors: unknown[] = [];
        for (const part of parts) {
          try {
            this.#deleteParagraph(part.paragraph);
          } catch (error) {
            errors.push(error);
          }
        }
        parts.length = 0;
        throwFailures(errors, "Prepared paragraph disposal failed");
      },
    };
    this.#preparedPaint.add(prepared);
    return prepared;
  }

  #draw(
    canvas: Canvas,
    value: string,
    style: ParagraphTypography,
    x: number,
    y: number,
    width: number,
    color: InputColor,
    styled: StyledParagraph | null,
    paint: StyledParagraphPaint | null,
    range: IndexRange | null,
    canvasText: boolean,
    selection: ParagraphSelection | null,
  ): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    const render = (
      paragraph: Paragraph,
      metrics: ParagraphMetrics,
      boxes: readonly Piece[],
      _content: string,
      breaks: readonly number[],
    ) => {
      this.#paintParagraph(
        canvas,
        paragraph,
        metrics,
        boxes,
        style,
        width,
        color,
        styled,
        paint,
        range,
        selection,
        breaks,
        x,
        y,
      );
    };
    // Paint color is baked into a paragraph; location and the current canvas
    // transform/clip are not. Keep all authored typography in the key.
    // A wrap segment (range) is laid out once per draw of its paragraph and
    // never cached: only whole paragraphs are worth retaining.
    const cacheable =
      !styled &&
      range === null &&
      Number.isFinite(width) &&
      color.every(Number.isFinite) &&
      value.length <= DRAW_CACHE_CODE_UNITS;
    // Keep JSON's fast path and avoid escaping the text on every cached draw.
    // JSON escapes NUL, so the raw NUL unambiguously separates style from text.
    // Range is always null here. Non-finite style numbers serialize as null;
    // conservatively decline caching even for a legitimate "null" string.
    const styleKey = cacheable ? JSON.stringify(style) : null;
    const key =
      styleKey === null || styleKey.includes("null")
        ? null
        : `${String(canvasText ? 1 : 0)}|${String(width)}|${color.join(",")}|${styleKey}\0${value}`;
    const cost = key === null ? 0 : key.length + value.length;
    const cacheKey = cacheable && cost <= DRAW_CACHE_CODE_UNITS ? key : null;
    const hit = cacheKey === null ? undefined : this.#drawn.get(cacheKey);
    if (hit && cacheKey !== null) {
      this.fonts.familiesFor(style.family ?? "ui");
      // Borrow exclusively: recursive paint, eviction, or disposal cannot
      // delete a paragraph while the current canvas is using it.
      this.#drawn.delete(cacheKey);
      this.#drawnCodeUnits -= hit.cost;
      const errors: unknown[] = [];
      try {
        render(hit.paragraph, hit.metrics, [], "", hit.breaks);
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
        : (paragraph, metrics, breaks) =>
            this.#retainDraw(cacheKey, {
              paragraph,
              metrics: Object.freeze(metrics),
              breaks,
              cost,
              frame: this.#frame,
            }),
      false,
      range,
    );
  }

  /**
   * Draw a paragraph's glyphs with a paint rather than a colour — a
   * gradient's shader, an outline's stroke, a blur — for a drawing's text.
   * `everyRun`: a run with its own colour takes the paint too (an outline);
   * otherwise it keeps its colour, as an SVG tspan's fill does. Never cached:
   * the paint is the caller's. Faux bold is drawn as a second pass a pixel
   * to the right, since a shadow cannot carry a shader.
   */
  drawPainted(
    canvas: Canvas,
    value: string,
    style: ParagraphTypography,
    x: number,
    y: number,
    width: number,
    foreground: { readonly paint: Paint; readonly everyRun: boolean },
    styled: StyledParagraph | null = null,
    paint: StyledParagraphPaint | null = null,
  ): ParagraphMetrics {
    if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
    if (style.textShadow)
      throw new SkiaTextShadowError("cannot draw with a shader or stroke paint");
    const background = new this.kit.Paint();
    try {
      background.setColor(this.kit.TRANSPARENT);
      const faux = this.#isFauxBold(
        style.fontFamilies ? null : (style.family ?? "ui"),
        style.weight,
      );
      return this.#layout(
        value,
        style,
        width,
        this.kit.BLACK,
        (paragraph) => {
          canvas.drawParagraph(paragraph, x, y);
          if (faux) canvas.drawParagraph(paragraph, x + 1, y);
        },
        false,
        styled,
        paint,
        false,
        undefined,
        false,
        null,
        { ...foreground, background },
      );
    } finally {
      background.delete();
    }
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
    const held: { paragraph: Paragraph | null } = { paragraph: null };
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
        held.paragraph = paragraph;
        return true;
      },
      true,
    );
    if (!held.paragraph) throw new Error("Editing layout did not retain its paragraph");
    return this.#editingResult(value, style, held.paragraph, metrics);
  }

  /** Shape in the background where supported; callers await before retiring fonts. */
  async editingLayoutAsync({
    value,
    style,
    width,
    color = this.kit.BLACK,
    styled = null,
    paint = null,
    signal,
  }: EditingLayoutRequest) {
    const factory = this.kit.ParagraphBuilder;
    // CanvasKit has no background paragraph worker. Rich documents still need
    // the same geometry, so shape them on this host's thread; native Skia
    // continues to use its cancellable background builder below.
    if (!factory.runAsync) {
      if (signal?.aborted) throw signal.reason;
      const shaped = this.editingLayout(value, style, width, color, styled, paint);
      if (signal?.aborted) {
        shaped.dispose();
        throw signal.reason;
      }
      return shaped;
    }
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
      let current: ParagraphBuilder | null = builder;
      const errors: unknown[] = [];
      let lineWidth = 0;
      let lineHeight = 0;
      const build = async (into: ParagraphBuilder, missing: ReadonlySet<number> | null) => {
        if (!into.prepareAsync || !into.buildAsync)
          throw new Error("Asynchronous paragraph builder is unavailable");
        into.prepareAsync();
        if (pieces) this.#addPieces(into, pieces, baseTextStyle, style, styled, paint, missing);
        else this.#addText(into, content, baseTextStyle, missing);
        const built = await into.buildAsync({
          width: inlineWidth ?? 1,
          mode:
            inlineWidth !== undefined && singleLine && style.align && style.align !== "left"
              ? "at-least"
              : singleLine || inlineWidth === undefined
                ? "intrinsic"
                : "fixed",
        });
        this.#paragraphs++;
        return built;
      };
      try {
        paragraph = await build(builder, null);
        if (signal?.aborted) throw signal.reason;
        if (this.#disposed) throw new Error("Paragraph text renderer is disposed");
        const missing = this.#unresolved(paragraph, family);
        if (missing) {
          const replaced = paragraph;
          paragraph = undefined;
          this.#deleteParagraph(replaced);
          current = null;
          builder.delete();
          const again = this.#prepare(
            value + "\u200b",
            style,
            width,
            color,
            false,
            styled,
            false,
            true,
          ).builder;
          current = again;
          paragraph = await build(again, missing);
          if (signal?.aborted) throw signal.reason;
          this.#assertActive();
        }
        lineWidth = content.length === 0 ? 0 : paragraph.getLongestLine();
        lineHeight = paragraph.getHeight();
        if (!Number.isFinite(lineWidth) || lineWidth < 0)
          throw new Error("Paragraph returned an invalid line width");
      } catch (error) {
        errors.push(error);
      }
      try {
        current?.delete();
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
      if (!paragraph) throw new Error("Asynchronous editing layout did not create its paragraph");
      return this.#editingResult(value, style, paragraph, {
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
    const ranges = (start: number, end: number, tight = false) =>
      current()
        .getRectsForRange(
          start,
          end,
          tight ? this.kit.RectHeightStyle.Tight : this.kit.RectHeightStyle.Max,
          this.kit.RectWidthStyle.Tight,
        )
        .map(({ rect, dir }) => {
          const [left, top, right, bottom] = skiaRect(rect);
          return { left, top, width: right - left, height: bottom - top, dir };
        });
    /** The text's own box beside a caret on `line`: the character the caret
     * belongs to, else its other neighbour when that one is text on the same
     * line. An object (a placeholder) beside no text gives its own box. */
    const textBox = (offset: number, trailing: boolean, line: { top: number; height: number }) => {
      const sides = trailing ? [offset - 1, offset] : [offset, offset - 1];
      let object: { top: number; height: number } | null = null;
      for (const at of sides) {
        if (at < 0 || at >= value.length || value[at] === "\n") continue;
        const own = itemAt(ranges(at, at + 1, true), 0);
        if (!own || own.height <= 0) continue;
        if (own.top < line.top - 0.5 || own.top + own.height > line.top + line.height + 0.5)
          continue;
        if (value[at] !== "\uFFFC") return own;
        object ??= own;
      }
      return object;
    };
    return {
      width: metrics.width,
      height: metrics.height,
      /** CSS min-content and max-content widths (a table sizes its columns
       * from them). */
      /** The object boxes' rectangles, in text order. */
      placeholders: () =>
        current()
          .getRectsForPlaceholders()
          .map(({ rect }) => {
            const [left, top, right, bottom] = skiaRect(rect);
            return { left, top, width: right - left, height: bottom - top };
          }),
      intrinsic: () => ({
        min: current().getMinIntrinsicWidth(),
        max: current().getMaxIntrinsicWidth(),
      }),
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
      /** The caret at an offset, as tall as its line. `text` narrows it to
       * the text's own box, as a browser draws its caret: a line holding a
       * taller object keeps the caret at the text's size. */
      caret: (offset: number, association: -1 | 0 | 1 = 0, text = false) => {
        const next = itemAt(ranges(offset, Math.min(value.length + 1, offset + 1)), 0);
        const previous = offset > 0 ? ranges(offset - 1, offset)[0] : undefined;
        // Explicit upstream affinity selects the trailing edge of the prior
        // run. Hard newlines still place the caret on the following line.
        const trailing = !!previous && (!next || (association < 0 && value[offset - 1] !== "\n"));
        const box = trailing ? previous : next;
        if (!box) return { left: 0, top: 0, width: 1, height: Number(style.size) * 1.4 };
        // SkParagraph's TextDirection enum is kRtl=0, kLtr=1 in both hosts.
        const rtl = box.dir.value === 0;
        const left = box.left + ((trailing ? !rtl : rtl) ? box.width : 0);
        const own = text ? textBox(offset, trailing, box) : null;
        return own
          ? { left, top: own.top, width: 1, height: own.height }
          : { left, top: box.top, width: 1, height: box.height };
      },
      hit: (x: number, y: number) =>
        Math.min(value.length, current().getGlyphPositionAtCoordinate(x, y).pos),
      hitRange: (x: number, y: number) => {
        const paragraph = current();
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        const info = paragraph.getClosestGlyphInfoAtCoordinate(x, y);
        if (!info) return null;
        const { start, end } = info.graphemeClusterTextRange;
        const bounds = skiaRect(info.graphemeLayoutBounds);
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
      draw: (canvas: Canvas, x: number, y: number) => {
        canvas.drawParagraph(current(), x, y);
      },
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
    wrap: readonly WrapBand[] | null = null,
  ): number | null {
    return this.#at(
      value,
      style,
      width,
      styled,
      x,
      y,
      wrap,
      null,
      (paragraph, px, py, from, _content, breaks) => {
        const index = this.#glyphUnder(paragraph, px, py, Infinity);
        if (index === null) return null;
        // A wrap segment's paragraph starts partway into the pieces.
        const target = fromBreakIndex(index, breaks) + from;
        let at = 0;
        for (const piece of this.#collapse(value, style, styled).pieces ?? []) {
          const length = pieceLength(piece);
          if (target < at + length) return piece.range?.link ?? null;
          at += length;
        }
        return null;
      },
    );
  }

  /** The word under (x, y), relative to the paragraph's top-left, laid out
   *  at width as draw lays it out; "" off every glyph. The word itself is
   *  the shared `wordAround`, as in the DOM's word lookup. */
  wordAt(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): string {
    return this.#at(
      value,
      style,
      width,
      styled,
      x,
      y,
      wrap,
      "",
      (paragraph, px, py, _from, content, breaks) => {
        const raw = this.#glyphUnder(paragraph, px, py, content.length + breaks.length);
        if (raw === null) return "";
        const index = fromBreakIndex(raw, breaks);
        return index < content.length ? wordAround(content, index) : "";
      },
    );
  }

  /** The caret offset nearest (x, y), relative to the paragraph's top-left,
   *  laid out at width as draw lays it out: an index into the paragraph's
   *  index space (`selectionText`). A point past a line's end is that end;
   *  above the first line or below the last, the line's nearest place. */
  offsetAt(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null = null,
  ): number {
    if (style.vertical) return 0;
    return this.#at(
      value,
      style,
      width,
      styled,
      x,
      y,
      wrap,
      0,
      (paragraph, px, py, from, content, breaks) =>
        from +
        Math.max(
          0,
          Math.min(
            content.length,
            fromBreakIndex(paragraph.getGlyphPositionAtCoordinate(px, py).pos, breaks),
          ),
        ),
    );
  }

  /** The paragraph's text in its index space — what `offsetAt` and a
   *  selection range count: one index per character, and one per inline box
   *  (an icon or object box copies as nothing, a raised run as its text). */
  selectionText(
    value: string,
    style: TypographyState,
    styled: StyledParagraph | null,
  ): ParagraphSelectionText {
    const { pieces, content } = this.#collapse(value, style, styled);
    if (!pieces)
      return {
        length: content.length,
        words: content,
        slice: (from, to) => content.slice(from, to),
      };
    const starts: number[] = [];
    let length = 0;
    let words = "";
    for (const piece of pieces) {
      starts.push(length);
      length += pieceLength(piece);
      words += piece.kind === "text" ? piece.text : piece.kind === "tab" ? "\t" : OBJECT;
    }
    return {
      length,
      words,
      slice(from, to) {
        let out = "";
        pieces.forEach((piece, i) => {
          const start = checkedInvariant(starts[i], "required starts[i]");
          const end = start + pieceLength(piece);
          if (end <= from || start >= to) return;
          if (piece.kind === "text") out += piece.text.slice(Math.max(0, from - start), to - start);
          else if (piece.kind === "icon" && piece.range?.badge) out += piece.range.badge.label;
          else if (piece.kind !== "icon" && piece.kind !== "box") out += piece.text;
        });
        return out;
      },
    };
  }

  /** Lays the paragraph out at width as draw does — the wrap segment holding
   *  y, when it sits beside floats — and asks `use` with the point in that
   *  paragraph's frame (the alignment offset of an overflowing single line
   *  removed), the segment's first index, and its content. */
  #at<T>(
    value: string,
    style: ParagraphTypography,
    width: number,
    styled: StyledParagraph | null,
    x: number,
    y: number,
    wrap: readonly WrapBand[] | null,
    fallback: T,
    use: (
      paragraph: Paragraph,
      x: number,
      y: number,
      from: number,
      content: string,
      breaks: readonly number[],
    ) => T,
  ): T {
    let range: IndexRange | null = null;
    let lineWidth = width;
    let px = x;
    let py = y;
    if (this.#wraps(style, width, wrap)) {
      const segment = this.#segmentAt(this.#segments(value, style, width, styled, wrap), y);
      range = { from: segment.start, to: segment.end };
      lineWidth = segment.width;
      px -= segment.left;
      py -= segment.top;
    }
    let result = fallback;
    this.#layout(
      value,
      style,
      lineWidth,
      this.kit.BLACK,
      (paragraph, metrics, _boxes, content, breaks) => {
        result = use(
          paragraph,
          px - this.#alignOffset(style, lineWidth, metrics),
          py,
          range?.from ?? 0,
          content,
          breaks,
        );
      },
      style.ellipsis,
      styled,
      null,
      false,
      undefined,
      false,
      range,
    );
    return result;
  }

  /** Fills the part of `selection` this paragraph (or wrap segment `range`)
   *  holds, behind where its glyphs will be drawn at (x, y). */
  #fillSelection(
    canvas: Canvas,
    paragraph: Paragraph,
    selection: ParagraphSelection,
    range: IndexRange | null,
    breaks: readonly number[],
    x: number,
    y: number,
  ): void {
    const from = range?.from ?? 0;
    const rawStart = Math.max(selection.from, from) - from;
    const rawEnd = Math.min(selection.to, range?.to ?? Infinity) - from;
    if (rawEnd <= rawStart) return;
    const start = breaks.length ? toBreakIndex(rawStart, breaks, true) : rawStart;
    const end = breaks.length ? toBreakIndex(rawEnd, breaks, false) : rawEnd;
    if (end <= start) return;
    const rects = paragraph.getRectsForRange(
      start,
      end,
      this.kit.RectHeightStyle.Max,
      this.kit.RectWidthStyle.Tight,
    );
    if (!rects.length) return;
    const fill = new this.kit.Paint();
    try {
      fill.setColor(selection.color);
      for (const { rect } of rects) {
        const [left, top, right, bottom] = skiaRect(rect);
        canvas.drawRect(this.kit.LTRBRect(x + left, y + top, x + right, y + bottom), fill);
      }
    } finally {
      fill.delete();
    }
  }

  /** How far draw moves an overflowing single line (or a `nowrap` one) for
   *  its alignment. */
  #alignOffset(style: TypographyState, width: number, metrics: ParagraphMetrics): number {
    if (
      style.ellipsis ||
      !(style.nowrap || (metrics.lines === 1 && width < metrics.minContentWidth))
    )
      return 0;
    return style.align === "right"
      ? width - metrics.width
      : style.align === "center"
        ? (width - metrics.width) / 2
        : 0;
  }

  /** The index of the glyph whose box holds (x, y), below `limit`; null off
   *  every glyph. */
  #glyphUnder(paragraph: Paragraph, x: number, y: number, limit: number): number | null {
    const { pos } = paragraph.getGlyphPositionAtCoordinate(x, y);
    for (const index of [pos, pos - 1]) {
      if (index < 0 || index >= limit) continue;
      const rect = itemAt(
        paragraph.getRectsForRange(
          index,
          index + 1,
          this.kit.RectHeightStyle.Max,
          this.kit.RectWidthStyle.Tight,
        ),
        0,
      );
      if (!rect) continue;
      const [l, t, r, b] = skiaRect(rect.rect);
      if (x < l || x > r || y < t || y > b) continue;
      return index;
    }
    return null;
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
    // The role decides faux bold unless authored families replace its face.
    const role =
      (range.fontFamilies ?? (range.family ? undefined : style.fontFamilies))
        ? null
        : (range.family ?? style.family);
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
      const [r, g, b, a] = skiaColor(color);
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
        weight:
          bold && !this.#isFauxBold(role, weight)
            ? this.kit.FontWeight.Bold
            : this.kit.FontWeight.Normal,
      },
      fontVariations: [{ axis: "wght", value: numericWeight(weight) }],
      shadows: this.#textShadows(style, role, weight, color).shadows ?? [],
      letterSpacing:
        mono && range.letterSpacing === undefined
          ? 0
          : range.letterSpacing !== undefined
            ? range.letterSpacing * size
            : base.letterSpacing,
      decoration,
      decorationColor: range.decorationColor && paint ? paint.color(range.decorationColor) : color,
      decorationThickness: 1,
      ...(range.underlineStyle === "dotted"
        ? { decorationStyle: this.kit.DecorationStyle.Dotted }
        : {}),
      ...(range.background && paint ? { backgroundColor: paint.color(range.background) } : {}),
      ...(range.baselineShift ? { baselineShift: this.#baselineShift(range.baselineShift) } : {}),
    };
  }

  #baselineShift(value: number): number {
    if (!this.kit.textBaselineShift)
      throw new Error("This Skia host does not draw shifted baselines (sub/superscript)");
    if (!Number.isFinite(value)) throw new Error("Invalid paragraph baseline shift");
    return value;
  }

  /** Compose the requested shadow with the face's synthetic weight stroke. */
  #textShadows(
    style: ParagraphTypography,
    family: TypographyState["family"] | null,
    weight: TypographyState["weight"],
    color: InputColor,
  ): Pick<TextStyle, "shadows"> {
    const weightShadows = this.#weightShadows(family, weight, color).shadows ?? [];
    const shadow = style.textShadow;
    if (!shadow) return weightShadows.length ? { shadows: weightShadows } : {};
    // Measurement has no theme color and does not need the shadow geometry.
    if (!style.resolvedTextShadow) return weightShadows.length ? { shadows: weightShadows } : {};
    if (
      !Number.isFinite(shadow.offsetX) ||
      !Number.isFinite(shadow.offsetY) ||
      !Number.isFinite(shadow.blur) ||
      shadow.blur < 0
    )
      throw new SkiaTextShadowError("requires finite offsets and a non-negative blur");
    // localStorage["yore.skia.textShadowDebug"]="1" traces each authored shadow.
    try {
      if (storageHost().local.get("yore.skia.textShadowDebug") === "1")
        console.info("[skia-text-shadow]", {
          offsetX: shadow.offsetX,
          offsetY: shadow.offsetY,
          blur: shadow.blur,
          color: Array.from(style.resolvedTextShadow),
          fauxBold: weightShadows.length > 0,
        });
    } catch {
      // The native host may have no local storage binding during early paint.
    }
    return {
      shadows: [
        ...weightShadows,
        {
          color: style.resolvedTextShadow,
          offset: [shadow.offsetX, shadow.offsetY],
          blurRadius: shadow.blur,
        },
      ],
    };
  }

  /** Comic Neue's regular cut paints visibly thinner in Skia than in the DOM.
   *  A 0.2px same-colour repeat matches the DOM's stroke coverage without
   *  changing glyph advances. It applies to editable runs as well as plain
   *  paragraphs. A document's explicitly authored font families opt out.
   *
   *  Faux bold (font-assets.ts FAUX_BOLD_ROLES): bold in a face with no
   *  bold cut is the glyph drawn again one pixel to the right, in its own
   *  colour — what the DOM renderer's `[data-yore-bold]` rule draws. A run
   *  whose authored families replace its role (`null`: a document's Times New
   *  Roman) draws the face's own bold instead. */
  #weightShadows(
    family: TypographyState["family"] | null,
    weight: TypographyState["weight"],
    color: InputColor,
  ): Pick<TextStyle, "shadows"> {
    if (family === "handwriting" && !isBoldWeight(weight))
      return { shadows: [{ color, offset: [0.2, 0], blurRadius: 0 }] };
    if (!this.#isFauxBold(family, weight)) return {};
    return { shadows: [{ color, offset: [1, 0], blurRadius: 0 }] };
  }

  #isFauxBold(
    family: TypographyState["family"] | null,
    weight: TypographyState["weight"],
  ): boolean {
    return family !== null && isBoldWeight(weight) && fauxBold(family);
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
    missing: ReadonlySet<number> | null = null,
    foreground: PaintedForeground | null = null,
    tabs: readonly number[] | null = null,
  ): void {
    let tab = 0;
    for (const piece of pieces) {
      if (piece.kind === "tab") {
        // White space reaching to the next tab stop: an empty box on the
        // baseline, so it never grows its line.
        builder.addPlaceholder(
          tabs?.[tab++] ?? 0,
          0,
          this.kit.PlaceholderAlignment.Baseline,
          this.kit.TextBaseline.Alphabetic,
          0,
        );
        continue;
      }
      const effective = this.#effective(piece, styled);
      const text = this.#rangeTextStyle(base, style, effective, paint);
      const size = text.fontSize ?? 16;
      if (piece.kind === "box") {
        const box = piece.format.box;
        if (!box) throw new Error("A paragraph box must carry its box geometry");
        if (
          piece.text !== "\uFFFC" ||
          ![box.width, box.height, box.baseline].every(Number.isFinite)
        )
          throw new Error("A paragraph box covers exactly one object character");
        builder.addPlaceholder(
          box.width,
          box.height,
          this.kit.PlaceholderAlignment.Baseline,
          this.kit.TextBaseline.Alphabetic,
          box.baseline,
        );
        continue;
      }
      if (piece.kind === "icon" && piece.range?.badge) {
        // A badge: the shared badge square (badge-layout.ts), as the DOM's.
        const box = badgeBox(size);
        builder.addPlaceholder(
          box.size,
          box.size,
          this.kit.PlaceholderAlignment.Baseline,
          this.kit.TextBaseline.Alphabetic,
          box.baseline,
        );
        continue;
      }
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
      if (foreground && (foreground.everyRun || !effective.foreground))
        builder.pushPaintStyle(
          new this.kit.TextStyle({ ...text, shadows: [] }),
          foreground.paint,
          foreground.background,
        );
      else builder.pushStyle(new this.kit.TextStyle(text));
      this.#addText(builder, piece.text, text, missing);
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
      const placed = itemAt(rects, index);
      // An object box is the host's to draw; a tab draws nothing.
      if (!placed || piece.kind === "box" || piece.kind === "tab") return;
      const [l, t, r, b] = skiaRect(placed.rect);
      const effective = this.#effective(piece, styled);
      let tint: InputColor = effective.foreground ? paint.color(effective.foreground) : color;
      if (effective.opacity !== undefined) {
        const [cr, cg, cb, ca] = skiaColor(tint);
        tint = this.kit.Color4f(cr, cg, cb, ca * effective.opacity);
      }
      if (piece.kind === "icon" && piece.range?.icon) {
        paint.icon(
          piece.range.icon,
          { left: x + l, top: y + t, width: r - l, height: b - t },
          tint,
          !!piece.range.badge,
        );
        const badge = piece.range.badge;
        if (badge)
          this.#drawBadgeLabel(canvas, badge, style, effective, paint, tint, x + l, y + t, r - l);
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

  /** A badge's label, set inside its glyph by the shared rule
   *  (badge-layout.ts): as tall as the inner box, shrunk to its width. Drawn
   *  after the glyph, so a filled glyph never covers it. */
  #drawBadgeLabel(
    canvas: Canvas,
    badge: NonNullable<ParagraphRangeState["badge"]>,
    style: ParagraphTypography,
    range: ParagraphRangeFormat,
    paint: StyledParagraphPaint,
    tint: InputColor,
    left: number,
    top: number,
    size: number,
  ): void {
    let color = tint;
    if (badge.labelColor) {
      const [r, g, b, a] = skiaColor(paint.color(badge.labelColor));
      const opacity = range.opacity ?? 1;
      color = this.kit.Color4f(r, g, b, a * opacity);
    }
    const label = (px: number): ParagraphTypography => ({
      ...this.#shiftTypography(style, range, px),
      lineHeight: 1,
      letterSpacing: 0,
      underline: false,
      strike: false,
    });
    const widthPerPx = this.measure(badge.label, label(100)).width / 100;
    const px = badgeLabelPx(size, widthPerPx);
    const metrics = this.measure(badge.label, label(px));
    const inner = badgeInner(size);
    canvas.save();
    try {
      // A label too long even at the minimum size is clipped to the glyph.
      canvas.clipRect(this.kit.XYWHRect(left, top, size, size), this.kit.ClipOp.Intersect, true);
      this.draw(
        canvas,
        badge.label,
        label(px),
        left + (size - metrics.width) / 2,
        top + inner.top + (inner.height - metrics.height) / 2,
        metrics.width + 1,
        color,
      );
    } finally {
      canvas.restore();
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#measured.clear();
    const errors: unknown[] = [];
    for (const prepared of this.#preparedPaint) {
      try {
        prepared.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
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
