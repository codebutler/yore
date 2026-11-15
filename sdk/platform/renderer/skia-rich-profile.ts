import { propertyAt } from "../../std/record.ts";
import { itemAt } from "../../std/array.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import {
  RICH_TEXT_PAGE_BLOCKS as B,
  RICH_TEXT_PROFILE_LOOKS,
  type RichTextProfileLook,
} from "./rich-text-profiles.ts";
import { RichDocumentSource, compareRichTreePoints } from "./rich-document-source.ts";
import { floatInsets, wrapBands, type PlacedFloat, type WrapBand } from "./float-wrap.ts";
import { richStyleFlow, type RichComputedStyle, type RichStyleFlow } from "./rich-style-flow.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";
import { richCssColor } from "./rich-css-color.ts";
import { richBlockBackground } from "./rich-text-paint.ts";
import { richListOrdinals } from "./rich-list-numbering.ts";
import {
  SkiaRichDocument,
  type RichArrangement,
  type RichBoxPaint,
  type RichObjectBox,
  type RichParagraphPlan,
  type RichShapedParagraph,
} from "./skia-rich-document.ts";
import { SkiaRichParagraph, type SkiaRichParagraphCache } from "./skia-rich-paragraph.ts";
import { skiaRichParagraphPlan, skiaRichTypography } from "./skia-rich-plan.ts";
import type { SkiaText } from "./skia-text.ts";
import type { StyledParagraphPaint } from "./skia-paragraph.ts";
import type { InputColor, SkiaSvgDocument } from "./skia-api.ts";
import { isRichEmbed, richEmbedKind } from "./rich-text-embeds.ts";
import { INERT_ATTRIBUTES, PAGE_VOCABULARY } from "./rich-page-vocabulary.ts";
import { richTableGrid } from "./rich-table-grid.ts";
import { resolveRichFontStack } from "./rich-text-families.ts";
import {
  richClipartBox,
  richClipartSource,
  richPictureBox,
  richPictureBytes,
  richEmbedPlacement,
  richFancyTextSvg,
  richSvgRatio,
  type RichEmbedPlacement,
} from "./rich-embed-art.ts";
import type { ThemeColor } from "./types.ts";
import { WINDOW_TYPOGRAPHY } from "../font-assets.ts";

function requireIndexed<T>(values: readonly (T | undefined)[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of bounds`);
  return value;
}

// The window body's letter spacing is a length once computed (0.42px), and
// every block of the document inherits that length, whatever its font size.
const inheritedLetterSpacing = WINDOW_TYPOGRAPHY.letterSpacing * WINDOW_TYPOGRAPHY.size;

const html = "http://www.w3.org/1999/xhtml";
/** This compiler is deliberately not capability admission for the complete
 * word-processor profile. It realizes Page's paragraph, list, quote, code,
 * rule and inline-formatting vocabulary while the table and object
 * realizations are being added. Validate the entire tree before allocating
 * shapes: unsupported formatting must never be silently flattened into
 * plain text. */
function admit(root: RichTextTreeNode): void {
  const visit = (node: RichTextTreeNode): void => {
    if (node.nodeType === 3 || node.nodeType === 8) return;
    // Embedded art is atomic: its own vocabulary is checked as it is drawn.
    if (isRichEmbed(node)) return;
    if (node.nodeType !== 11) {
      if (node.namespace !== html || !PAGE_VOCABULARY.tags.has(node.tagName ?? ""))
        throw new Error(
          `Native rich document layout is not implemented for ${String(node.tagName ?? node.nodeType)}`,
        );
      for (const name of Object.keys(node.attributes))
        if (!PAGE_VOCABULARY.attributes.has(name) && !INERT_ATTRIBUTES.has(name))
          throw new Error(`Native rich document attribute is not implemented: ${name}`);
      for (const declaration of parseRichStyle(propertyAt(node.attributes, "style") ?? ""))
        if (
          declaration.validity !== "invalid" &&
          !PAGE_VOCABULARY.properties.has(declaration.property)
        )
          throw new Error(`Native rich document style is not implemented: ${declaration.property}`);
    }
    node.childNodes.forEach(visit);
  };
  if (root.nodeType !== 11) throw new Error("Native rich profile requires an admitted fragment");
  visit(root);
}

interface Edges {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}
const none: Edges = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/** A list marker: Chromium paints disc, circle and square as shapes and
 * every other style as text ("1. "). */
type Marker =
  | { readonly kind: "symbol"; readonly shape: "disc" | "circle" | "square" }
  | { readonly kind: "text"; readonly text: string };

interface Box {
  readonly kind: "box";
  readonly computed: RichComputedStyle;
  readonly margin: Edges;
  readonly padding: Edges;
  readonly border: Edges;
  /** Border-box edges: distance from the document's left and right. */
  readonly left: number;
  readonly right: number;
  readonly background: InputColor | null;
  readonly borderPaint: (box: Rect) => RichBoxPaint[];
  readonly marker: Marker | null;
  readonly children: readonly (Box | Para | Table)[];
}
/** A table in Chromium's automatic layout: `border-spacing: 2px`, cells
 * with no padding or border (the base sheet's reset), columns sized from
 * their cells' min- and max-content widths. */
interface Table {
  readonly kind: "table";
  readonly left: number;
  readonly width: number;
  readonly rows: readonly {
    readonly cells: readonly {
      readonly box: Box;
      readonly left: number;
      readonly width: number;
      /** Rows it spans, this one included (`rowspan`). */
      readonly rowSpan: number;
    }[];
  }[];
  /** White space between the table's parts: a paragraph with no line box. */
  readonly strays: readonly Para[];
}
const spacing = 2;
interface Para {
  readonly kind: "para";
  readonly index: number;
  /** An empty block with no line box: its margins collapse through it. */
  readonly collapsible: boolean;
}
interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The word-processor recipe's and the user agent's box for each block, in
 * pixels, from Chromium's computed values for Page (docs/repros/page-blocks.mjs).
 * The base sheet resets margins and padding to 0 on p, headings, lists, pre
 * and blockquote; the recipe puts back what is listed here. */
function recipe(
  tag: string,
  size: number,
  paint: StyledParagraphPaint,
): {
  margin: Edges;
  padding: Edges;
  border: Edges;
  background: ThemeColor | null;
  borderPaint: (box: Rect) => RichBoxPaint[];
} {
  const em = (top: number, bottom: number): Edges => ({
    top: top * size,
    right: 0,
    bottom: bottom * size,
    left: 0,
  });
  const nothing = () => [];
  switch (tag) {
    case "H1":
    case "H2":
    case "H3":
      return {
        margin: em(B.heading.margin.top, B.heading.margin.bottom),
        padding: none,
        border: none,
        background: null,
        borderPaint: nothing,
      };
    case "BLOCKQUOTE": {
      const quote = B.quote;
      const color = paint.color(quote.ruleColor);
      return {
        margin: em(quote.margin.top, quote.margin.bottom),
        padding: quote.padding,
        border: { top: 0, right: 0, bottom: 0, left: quote.rule },
        background: null,
        borderPaint: (box) => [
          { kind: "rect", layer: "background", ...box, width: quote.rule, color },
        ],
      };
    }
    case "PRE": {
      const code = B.code;
      const color = paint.color(code.borderColor);
      return {
        margin: em(code.margin.top, code.margin.bottom),
        padding: code.padding,
        border: { top: code.border, right: code.border, bottom: code.border, left: code.border },
        background: code.background,
        borderPaint: (box) => sides(box, code.border, color, color),
      };
    }
    case "HR":
      // `border: 1px inset gray`: Chromium paints the top and left #9a9a9a
      // and the bottom and right #eeeeee in either colour scheme (measured).
      return {
        margin: em(0.5, 0.5),
        padding: none,
        border: { top: 1, right: 1, bottom: 1, left: 1 },
        background: null,
        borderPaint: (box) =>
          sides(
            box,
            1,
            new Float32Array([154 / 255, 154 / 255, 154 / 255, 1]),
            new Float32Array([238 / 255, 238 / 255, 238 / 255, 1]),
          ),
      };
    default:
      return { margin: none, padding: none, border: none, background: null, borderPaint: nothing };
  }
}

/** A one-colour-per-pair border: top and left in `start`, bottom and right in
 * `end`, the bottom-left and top-right corners shared as Chromium's mitred
 * joins do at one pixel. */
function sides(box: Rect, width: number, start: InputColor, end: InputColor): RichBoxPaint[] {
  const right = box.left + box.width,
    bottom = box.top + box.height;
  const rect = (
    left: number,
    top: number,
    w: number,
    h: number,
    color: InputColor,
  ): RichBoxPaint => ({
    kind: "rect",
    layer: "background",
    left,
    top,
    width: Math.max(0, w),
    height: Math.max(0, h),
    color,
  });
  return [
    rect(box.left, box.top, box.width - width, width, start),
    rect(box.left, box.top + width, width, box.height - 2 * width, start),
    rect(right - width, box.top, width, box.height - width, end),
    rect(box.left + width, bottom - width, box.width - width, width, end),
  ];
}

/** The root element's font size `rem` margins resolve against: CSS's
 *  initial 16px, which the DOM editor's document root keeps. */
const ROOT_FONT_PX = 16;

/** An authored margin side: pixels, or `auto` (what is left over). */
type MarginSide = number | "auto";

/** Authored margins: px, pt, em of the box's own size, rem, a percentage of
 *  the containing block's width (CSS's rule for every side), 0 or `auto` —
 *  everything a paste keeps (`rich-paste-normalize.ts`). */
function authoredMargins(
  attributes: Readonly<Record<string, string>>,
  size: number,
  containing: number,
  base: Edges,
): { readonly [K in keyof Edges]: MarginSide } {
  const declarations = parseRichStyle(propertyAt(attributes, "style") ?? "");
  const length = (value: string): MarginSide => {
    if (value.trim().toLowerCase() === "auto") return "auto";
    const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|pt|em|rem|%)?$/i.exec(value.trim());
    if (!match || (!match[2] && Number(match[1]) !== 0))
      throw new Error(`Native rich margin is not implemented: ${value}`);
    const n = Number(match[1]);
    const unit = match[2]?.toLowerCase();
    const px =
      unit === "pt"
        ? (n * 4) / 3
        : unit === "em"
          ? n * size
          : unit === "rem"
            ? n * ROOT_FONT_PX
            : unit === "%"
              ? (n / 100) * Math.max(0, containing)
              : n;
    if (px < 0) throw new Error(`Native rich negative margin is not implemented: ${value}`);
    return px;
  };
  const result: { -readonly [K in keyof Edges]: MarginSide } = { ...base };
  const shorthand = richSpecifiedValue(declarations, "margin");
  const sidesOrder = ["top", "right", "bottom", "left"] as const;
  for (const side of sidesOrder) {
    const specified = richSpecifiedValue(declarations, `margin-${side}`, ["margin"]);
    if (specified.kind === "absent") continue;
    if (specified.kind === "unresolved" && specified.reason === "context")
      throw new Error(`Native rich margin is not resolved: ${specified.declaration.value}`);
    if (specified.kind === "value") result[side] = length(specified.declaration.value);
    else if (shorthand.kind === "value") {
      const values = shorthand.declaration.value.trim().split(/\s+/);
      if (values.length > 4) throw new Error("Invalid rich margin");
      const pick = [
        values[0],
        values[1] ?? values[0],
        values[2] ?? values[0],
        itemAt(values, 3) ?? itemAt(values, 1) ?? values[0],
      ];
      result[side] = length(requireIndexed(pick, sidesOrder.indexOf(side), "Rich margin"));
    } else throw new Error("Native rich margin is not resolved");
  }
  return result;
}

/** Margins with every `auto` as 0: a block box fills its container, so CSS
 *  gives its auto margins nothing; vertical auto margins are 0 too. */
function fixedMargins(margins: { readonly [K in keyof Edges]: MarginSide }): Edges {
  const px = (side: MarginSide) => (side === "auto" ? 0 : side);
  return {
    top: px(margins.top),
    right: px(margins.right),
    bottom: px(margins.bottom),
    left: px(margins.left),
  };
}

/** Compile native paragraph typography and the measured Page content padding.
 * The shared worker's tree is the only source; no HTML re-import or alternate
 * editing buffer is involved. Unsupported profile content rejects explicitly. */
export async function prepareSkiaRichProfile(
  text: Pick<SkiaText, "editingLayoutAsync" | "resolveFontFamily" | "fontFamilies" | "fontMetrics">,
  root: RichTextTreeNode,
  width: number,
  paint: StyledParagraphPaint,
  signal: AbortSignal,
  /** Embedded art: an SVG document for a source (the editor caches and owns
   * them) and the text of a file Clipart names. Without it, art is refused. */
  objects?: {
    svg(source: string): SkiaSvgDocument;
    /** A raster image (a picture's bytes), drawn the way SVG art is. */
    image(bytes: Uint8Array): SkiaSvgDocument;
    read(path: string, signal: AbortSignal): Promise<string>;
  },
  look: RichTextProfileLook = RICH_TEXT_PROFILE_LOOKS["word-processor"],
  cache?: SkiaRichParagraphCache,
): Promise<SkiaRichDocument> {
  if (signal.aborted) throw signal.reason;
  if (!Number.isFinite(width) || width < 0)
    throw new RangeError("Invalid native rich profile width");
  admit(root);
  const padding = look.padding;
  const native = look.nativeFamily;
  const named = (name: string): readonly string[] | null =>
    native.role && name === native.name
      ? text.fontFamilies(native.role)
      : text.resolveFontFamily(name);
  const primary = named(native.name);
  if (!primary) throw new Error(`Native rich profile requires its ${native.name} font`);
  const fonts = {
    named,
    generic: (name: string): readonly string[] => {
      if (name === "serif") {
        const family = text.resolveFontFamily("Times New Roman");
        if (family) return family;
      }
      if (name === "monospace" || name === "ui-monospace") return text.fontFamilies("mono");
      if (name === "sans-serif") {
        const family = text.resolveFontFamily("Arial");
        if (family) return family;
      }
      throw new Error(`Native rich generic font is not resolved: ${name}`);
    },
    fallback: primary,
  };
  const css = (value: string) => richCssColor(value);
  const families = parseRichFontFamilies(look.fontFamily);
  const flow = richStyleFlow(
    root,
    {
      families,
      size: look.size,
      lineHeight: look.lineHeight,
      weight: 400,
      style: "normal",
      foreground: { token: "foreground", opacity: 1 },
      paragraph: { alignment: "start", direction: "ltr" },
    },
    {
      initialFamilies: parseRichFontFamilies(look.initialFamily),
      monoFamilies: parseRichFontFamilies("monospace"),
      metrics: () => ({
        rootSize: 16,
        absoluteSizes: {
          "xx-small": 9,
          "x-small": 10,
          small: 13,
          medium: 16,
          large: 18,
          "x-large": 24,
          "xx-large": 32,
          "xxx-large": 48,
        },
      }),
      foreground: () => ({
        initial: { token: "foreground", opacity: 1 },
        link: { token: "accent", opacity: 1 },
        mark: { token: "foreground", opacity: 1 },
        css,
      }),
    },
    isRichEmbed,
  );
  const source = new RichDocumentSource(flow, isRichEmbed);

  // ── embedded art, resolved before anything is shaped ──
  interface Art {
    readonly kind: "fancytext" | "clipart" | "picture";
    readonly document: SkiaSvgDocument;
    readonly width: number;
    readonly height: number;
    readonly placement: RichEmbedPlacement;
  }
  const arts = new Map<RichTextTreeNode, Art>();
  const firstFamily = (families: string): string => {
    for (const family of parseRichFontFamilies(families)) {
      const stack =
        family.kind === "generic" ? fonts.generic(family.name) : fonts.named(family.name);
      if (stack?.length) return requireIndexed(stack, 0, "Font family stack");
    }
    return requireIndexed(fonts.fallback, 0, "Fallback font stack");
  };
  const collect = async (node: RichTextTreeNode): Promise<void> => {
    if (isRichEmbed(node)) {
      if (!objects) throw new Error("Native rich document objects need an art host");
      const placement = richEmbedPlacement(node);
      if (node.tagName === "svg") {
        const document = objects.svg(richFancyTextSvg(node, firstFamily, inheritedLetterSpacing));
        if (document.width === null || document.height === null)
          throw new Error("Native FancyText art requires its width and height");
        arts.set(node, {
          kind: "fancytext",
          document,
          width: document.width,
          height: document.height,
          placement,
        });
      } else if (richEmbedKind(node) === "picture") {
        const document = objects.image(richPictureBytes(node));
        // `max-width: 100%` of the page's text column.
        const room = width - padding.left - padding.right - 4;
        const size = richPictureBox(
          node,
          { width: document.width ?? 0, height: document.height ?? 0 },
          room,
        );
        arts.set(node, { kind: "picture", document, ...size, placement });
      } else {
        const clip = richClipartSource(node);
        const svg = clip.kind === "svg" ? clip.source : await objects.read(clip.path, signal);
        if (signal.aborted) throw signal.reason;
        const document = objects.svg(svg);
        const size = richClipartBox(node, {
          width: document.width,
          height: document.height,
          ratio: richSvgRatio(svg),
        });
        arts.set(node, { kind: "clipart", document, ...size, placement });
      }
      return;
    }
    for (const child of node.childNodes) await collect(child);
  };
  await collect(root);
  /** Each paragraph's objects, in order, by plan index. */
  let objectsByPlan = new Map<number, { path: readonly number[]; art: Art; offset: number }[]>();
  let plans: RichParagraphPlan[] = [];
  const missing = new Set<string>();
  /** Each table's column widths, once measured. */
  let columns: Map<RichTextTreeNode, readonly number[]> | null = null;
  /** The width each table may take (its container's, less its margins). */
  const tableAvailable = new Map<RichTextTreeNode, number>();
  /** In the measuring pass: each table's cells, with the paragraphs each holds
   * and how far inside the cell's content box each sits. */
  const measured = new Map<
    RichTextTreeNode,
    {
      readonly count: number;
      readonly rows: readonly (readonly {
        readonly plans: readonly { index: number; inset: number }[];
        /** Its first column and how many it spans (`colspan`). */
        readonly column: number;
        readonly span: number;
        /** Tables inside it, and the width between the cell's and theirs. */
        readonly nested: readonly { node: RichTextTreeNode; inset: number }[];
      }[])[];
    }
  >();
  /** In the measuring pass: the cell a nested table sits in, so its width
   * follows the column the outer table gives that cell. */
  const nestedIn = new Map<
    RichTextTreeNode,
    { readonly table: RichTextTreeNode; column: number; span: number; inset: number }
  >();
  /** While a cell is being built in the measuring pass: where its nested
   * tables are recorded, and the cell's own width. */
  let cellScope: {
    readonly table: RichTextTreeNode;
    readonly column: number;
    readonly span: number;
    readonly width: number;
    readonly nested: { node: RichTextTreeNode; inset: number; from: number; to: number }[];
  } | null = null;

  /** A table's rows, each a list of its cells and the white space between
   * them, in document order (the plans must follow it). */
  type TableItem =
    | { readonly kind: "cell"; readonly cell: Extract<RichStyleFlow, { kind: "block" }> }
    | { readonly kind: "stray"; readonly paragraph: Extract<RichStyleFlow, { kind: "paragraph" }> };
  const tableRows = (item: Extract<RichStyleFlow, { kind: "block" }>) => {
    const rows: TableItem[][] = [];
    // Strays before the first row, or between rows, ride with the next row
    // (or the last one): only their order matters, they take no space.
    let pending: TableItem[] = [];
    const stray = (child: RichStyleFlow, what: string): TableItem => {
      if (child.kind === "block")
        throw new Error(
          `Native rich table layout is not implemented for ${String(child.node.tagName)}`,
        );
      // The parser keeps white space between a table's parts and cells;
      // anything else there is fostered out of the table by the browser.
      if (!/^[ \t\n\r\f]*$/.test(child.source.text))
        throw new Error(`Native rich table content outside a ${what} is not implemented`);
      return { kind: "stray", paragraph: child };
    };
    const row = (tr: Extract<RichStyleFlow, { kind: "block" }>) => {
      const items = [...pending];
      pending = [];
      for (const child of tr.children)
        items.push(
          child.kind === "block" && ["TD", "TH"].includes(child.node.tagName ?? "")
            ? { kind: "cell", cell: child }
            : stray(child, "cell"),
        );
      rows.push(items);
    };
    for (const child of item.children) {
      if (child.kind === "block" && child.node.tagName === "TR") row(child);
      else if (
        child.kind === "block" &&
        ["TBODY", "THEAD", "TFOOT"].includes(child.node.tagName ?? "")
      )
        for (const part of child.children)
          if (part.kind === "block" && part.node.tagName === "TR") row(part);
          else pending.push(stray(part, "row"));
      else pending.push(stray(child, "row"));
    }
    if (pending.length) {
      if (!rows.length) rows.push([]);
      requireIndexed(rows, rows.length - 1, "Rich table row").push(...pending);
    }
    return rows;
  };

  // ── boxes (horizontal geometry and paint; vertical waits for shaping) ──
  const build = (
    item: Extract<RichStyleFlow, { kind: "block" }>,
    parent: { readonly left: number; readonly right: number } | null,
    lists: readonly RichTextTreeNode[],
    marker: Marker | null,
  ): Box => {
    const node = item.node;
    const tag = node.nodeType === 1 ? (node.tagName ?? "") : "";
    const size = item.computed.size;
    const own = parent ? recipe(tag, size, paint) : null;
    if (parent && !own) throw new Error("Rich block has no box recipe");
    const margin =
      parent && own
        ? fixedMargins(
            authoredMargins(node.attributes, size, width - parent.left - parent.right, own.margin),
          )
        : none;
    const boxPadding = parent && own ? own.padding : padding;
    const border = own?.border ?? none;
    const left = (parent?.left ?? 0) + margin.left;
    const right = (parent?.right ?? 0) + margin.right;
    const contentLeft = left + border.left + boxPadding.left;
    const contentRight = right + border.right + boxPadding.right;
    const background =
      own?.background ??
      (parent && node.nodeType === 1 ? richBlockBackground(node.attributes, css) : null);
    const list = tag === "UL" || tag === "OL";
    const ordinals = tag === "OL" ? richListOrdinals(node) : null;
    // Chromium's user-agent list styles: an unordered list nested in one list
    // draws circles, in two or more squares; ordered lists stay decimal.
    const symbol = requireIndexed(
      ["disc", "circle", "square"] as const,
      Math.min(2, lists.length),
      "List marker",
    );
    let firstLine = !!marker;
    const children = item.children.map((child, index): Box | Para | Table => {
      if (child.kind === "block" && child.node.tagName === "TABLE") {
        firstLine = false;
        return buildTable(child, { left: contentLeft, right: contentRight });
      }
      if (child.kind === "block") {
        const childNode = child.node;
        if (childNode.tagName === "LI" && tag === "OL" && !ordinals)
          throw new Error("Ordered list has no marker ordinals");
        const childMarker: Marker | null =
          childNode.tagName === "LI"
            ? tag === "OL"
              ? {
                  kind: "text",
                  text: `${String(ordinals?.get(requireIndexed(child.path, child.path.length - 1, "List item path")) ?? index + 1)}. `,
                }
              : { kind: "symbol", shape: list ? symbol : "disc" }
            : null;
        const box = build(
          child,
          { left: contentLeft, right: contentRight },
          list ? [...lists, node] : lists,
          childMarker,
        );
        firstLine = false;
        return box;
      }
      const placed: { path: readonly number[]; art: Art; offset: number }[] = [];
      const result = skiaRichParagraphPlan(
        child,
        {
          gapBefore: 0,
          insetLeft: contentLeft,
          insetRight: contentRight,
          whitespace: child.computed.text.whitespace,
        },
        fonts,
        paint,
        (run) => {
          const art = arts.get(run.node);
          if (!art) throw new Error("Native rich object has no art");
          // A floated object leaves an empty anchor in the line; the layout
          // places it beside the text, which wraps around it.
          if (art.placement.float !== "none") {
            placed.push({ path: run.path, art, offset: run.start });
            return { width: 0, height: 0, baseline: 0 };
          }
          placed.push({ path: run.path, art, offset: run.start });
          // `vertical-align: middle`: the box's middle on the parent's
          // baseline raised by half its x-height.
          const computed = run.computed;
          const { aliases } = resolveRichFontStack(computed.families, fonts);
          const { xHeight } = text.fontMetrics(
            requireIndexed(aliases, 0, "Resolved font aliases"),
            computed.size,
            computed.weight ?? 400,
            computed.style !== "normal",
          );
          const { margin } = art.placement;
          // A wider-than-the-line object is narrowed (`max-width: 100%`).
          const room = Math.max(0, width - contentLeft - contentRight - margin.left - margin.right);
          return {
            width: margin.left + Math.min(art.width, room) + margin.right,
            height: margin.top + art.height + margin.bottom,
            baseline: margin.top + art.height / 2 + xHeight / 2,
          };
        },
      );
      result.missingFamilies.forEach((name) => missing.add(name));
      if (placed.length) objectsByPlan.set(plans.length, placed);
      const size = child.computed.size;
      plans.push({
        ...result.plan,
        outOfFlow: placed
          .filter(({ art }) => art.placement.float !== "none")
          .map(({ offset }) => offset),
        style: {
          ...result.plan.style,
          wordBreak: "normal",
          letterSpacing: (child.computed.text.letterSpacing ?? inheritedLetterSpacing) / size,
        },
      });
      // A list item's first line keeps its line box even when empty: the
      // marker makes one.
      const collapsible =
        child.path.length > 0 && child.source.hardBreaks.length === 0 && !firstLine;
      firstLine = false;
      return { kind: "para", index: plans.length - 1, collapsible };
    });
    return {
      kind: "box",
      computed: item.computed,
      margin,
      padding: boxPadding,
      border,
      left,
      right,
      background: background ? paint.color(background) : null,
      borderPaint: own?.borderPaint ?? (() => []),
      marker,
      children,
    };
  };
  const buildTable = (
    item: Extract<RichStyleFlow, { kind: "block" }>,
    parent: { readonly left: number; readonly right: number },
  ): Table => {
    const containing = width - parent.left - parent.right;
    const authored = authoredMargins(item.node.attributes, item.computed.size, containing, none);
    const margin = fixedMargins(authored);
    const right = parent.right + margin.right;
    const rows = tableRows(item);
    const grid = richTableGrid(
      rows.map((row) =>
        row.flatMap((entry) => (entry.kind === "cell" ? [entry.cell.node.attributes] : [])),
      ),
    );
    const count = grid.columns;
    const widths = columns?.get(item.node);
    // A table is as wide as its columns (shrink-to-fit), so its auto
    // horizontal margins share what is left: both centre it (`margin: 0
    // auto`), one alone pushes it to the other side.
    let left = parent.left + margin.left;
    if (widths) {
      const free = Math.max(
        0,
        containing -
          margin.left -
          margin.right -
          (widths.reduce((a, b) => a + b, 0) + spacing * (count + 1)),
      );
      if (authored.left === "auto") left += authored.right === "auto" ? free / 2 : free;
    }
    // Measuring, every cell is as wide as the table could be.
    const available = Math.max(0, width - left - right - spacing * (count + 1));
    // Column edges, so placing a cell is constant time whatever it spans.
    const edges = [0];
    let edge = 0;
    for (const value of widths ?? []) {
      edge = edge + value + spacing;
      edges.push(edge);
    }
    const place = (column: number, span: number) =>
      widths
        ? {
            left: left + spacing + requireIndexed(edges, column, "Table column edge"),
            width:
              requireIndexed(edges, column + span, "Table span edge") -
              requireIndexed(edges, column, "Table column edge") -
              spacing,
          }
        : { left: left + spacing, width: available };
    // A table inside a cell: the measuring pass records it with that cell.
    const scope = cellScope;
    const firstPlan = plans.length;
    const record: {
      plans: { index: number; inset: number }[];
      column: number;
      span: number;
      nested: { node: RichTextTreeNode; inset: number }[];
    }[][] = [];
    let cellIndex = 0;
    const strayParas: Para[] = [];
    const built = rows.map((row) => {
      const cells: { box: Box; left: number; width: number; rowSpan: number }[] = [];
      const measures: {
        plans: { index: number; inset: number }[];
        column: number;
        span: number;
        nested: { node: RichTextTreeNode; inset: number }[];
      }[] = [];
      for (const entry of row) {
        if (entry.kind === "stray") {
          const result = skiaRichParagraphPlan(
            entry.paragraph,
            { gapBefore: 0, insetLeft: left, insetRight: Math.max(0, right), whitespace: "normal" },
            fonts,
            paint,
          );
          plans.push(result.plan);
          strayParas.push({ kind: "para", index: plans.length - 1, collapsible: true });
          continue;
        }
        const cell = entry.cell;
        const slot = requireIndexed(grid.cells, cellIndex++, "Table grid cell");
        const at = place(slot.column, slot.colSpan);
        const first = plans.length;
        const outerScope = cellScope;
        const nested: { node: RichTextTreeNode; inset: number; from: number; to: number }[] = [];
        cellScope = widths
          ? null
          : {
              table: item.node,
              column: slot.column,
              span: slot.colSpan,
              width: at.width,
              nested,
            };
        let box: Box;
        try {
          box = build(cell, { left: at.left, right: width - at.left - at.width }, [], null);
        } finally {
          cellScope = outerScope;
        }
        cells.push({ box, ...at, rowSpan: slot.rowSpan });
        // A nested table's paragraphs size that table, which then sizes this
        // cell as a whole (its columns side by side).
        const inner = (index: number) => nested.some(({ from, to }) => index >= from && index < to);
        measures.push({
          plans: plans
            .slice(first)
            .map((plan, offset) => ({
              index: first + offset,
              inset: plan.insetLeft - at.left + plan.insetRight - (width - at.left - at.width),
            }))
            .filter(({ index }) => !inner(index)),
          column: slot.column,
          span: slot.colSpan,
          nested: nested.map(({ node, inset }) => ({ node, inset })),
        });
      }
      record.push(measures);
      return { cells };
    });
    if (!widths) {
      measured.set(item.node, { count, rows: record });
      tableAvailable.set(item.node, Math.max(0, width - left - right));
      if (scope) {
        const inset = scope.width - Math.max(0, width - left - right);
        scope.nested.push({ node: item.node, inset, from: firstPlan, to: plans.length });
        nestedIn.set(item.node, {
          table: scope.table,
          column: scope.column,
          span: scope.span,
          inset,
        });
      }
    }
    const total = widths
      ? widths.reduce((a, b) => a + b, 0) + spacing * (count + 1)
      : width - left - right;
    return { kind: "table", left, width: total, rows: built, strays: strayParas };
  };
  if (flow.kind !== "block") throw new Error("Native rich profile requires a block flow");
  let tree = build(flow, null, [], null);
  if (measured.size) {
    // Chromium's automatic table layout: each column's min- and max-content
    // width is its widest cell's; a table whose columns fit at their widest
    // gets those, one that cannot fit even at their narrowest gets those, and
    // otherwise every column grows from its narrowest towards its widest in
    // proportion to the room it could use.
    const intrinsic = new Map<number, { min: number; max: number }>();
    for (const table of measured.values())
      for (const row of table.rows)
        for (const cell of row)
          for (const { index } of cell.plans) {
            const plan = requireIndexed(plans, index, "Rich paragraph plan");
            intrinsic.set(
              index,
              await SkiaRichParagraph.intrinsic(
                text,
                plan.source,
                plan.style,
                plan.color,
                plan.ranges,
                paint,
                signal,
                plan.whitespace,
                plan.hardBreaks,
                cache,
              ),
            );
          }
    // Intrinsic column widths, innermost tables first (the measuring pass
    // records a nested table before the table it sits in), so a cell holding
    // a table is as wide as that table's columns side by side.
    const ranges = new Map<RichTextTreeNode, { min: number[]; max: number[] }>();
    const tableSize = new Map<RichTextTreeNode, { min: number; max: number }>();
    for (const [node, table] of measured) {
      const min = Array.from({ length: table.count }, () => 0);
      const max = Array.from({ length: table.count }, () => 0);
      const cellSize = (cell: (typeof table.rows)[number][number]) => {
        let low = 0,
          high = 0;
        for (const { index, inset } of cell.plans) {
          const size = intrinsic.get(index);
          if (!size) throw new Error(`Missing intrinsic metrics for paragraph ${String(index)}`);
          // A floated object is no part of its line: the cell is at least as
          // wide as the widest, and fits them all beside its longest line.
          const floated = (objectsByPlan.get(index) ?? [])
            .filter(({ art }) => art.placement.float !== "none")
            .map(({ art }) => art.width + art.placement.margin.left + art.placement.margin.right);
          low = Math.max(low, size.min + inset, Math.max(0, ...floated) + inset);
          high = Math.max(high, size.max + floated.reduce((a, b) => a + b, 0) + inset);
        }
        for (const { node: inner, inset } of cell.nested) {
          const size = tableSize.get(inner);
          if (!size) throw new Error("A nested table is measured before its cell");
          low = Math.max(low, size.min + inset);
          high = Math.max(high, size.max + inset);
        }
        return { low, high };
      };
      const cells = table.rows.flat();
      for (const cell of cells)
        if (cell.span === 1) {
          const { low, high } = cellSize(cell);
          min[cell.column] = Math.max(requireIndexed(min, cell.column, "Minimum table width"), low);
          max[cell.column] = Math.max(
            requireIndexed(max, cell.column, "Maximum table width"),
            high,
          );
        }
      // A cell that spans columns widens them by what it needs beyond their
      // own widths and the spacing between them, in proportion to their
      // widest content (evenly when they have none), narrowest spans first.
      for (const cell of cells.filter((cell) => cell.span > 1).sort((a, b) => a.span - b.span)) {
        const { low, high } = cellSize(cell);
        const spanned = Array.from({ length: cell.span }, (_, offset) => cell.column + offset);
        const gaps = spacing * (cell.span - 1);
        const grow = (sizes: number[], need: number) => {
          const have =
            spanned.reduce(
              (sum, column) => sum + requireIndexed(sizes, column, "Spanned column width"),
              0,
            ) + gaps;
          if (need <= have) return;
          const weight = spanned.reduce(
            (sum, column) => sum + requireIndexed(max, column, "Maximum column width"),
            0,
          );
          for (const column of spanned) {
            const current = requireIndexed(sizes, column, "Column width");
            const maximum = requireIndexed(max, column, "Maximum column width");
            sizes[column] =
              current +
              ((need - have) * (weight ? maximum / weight : 1)) / (weight ? 1 : cell.span);
          }
        };
        grow(min, low);
        grow(max, high);
        for (const column of spanned)
          max[column] = Math.max(
            requireIndexed(max, column, "Maximum column width"),
            requireIndexed(min, column, "Minimum column width"),
          );
      }
      ranges.set(node, { min, max });
      const gaps = spacing * (table.count + 1);
      tableSize.set(node, {
        min: min.reduce((a, b) => a + b, 0) + gaps,
        max: max.reduce((a, b) => a + b, 0) + gaps,
      });
    }
    // Column widths, outermost first: a nested table may take the width its
    // cell was given, less what lies between the cell's edges and its own.
    columns = new Map();
    for (const [node, table] of [...measured].reverse()) {
      const range = ranges.get(node);
      if (!range) throw new Error("Rich table has no column ranges");
      const { min, max } = range;
      const parent = nestedIn.get(node);
      let room = tableAvailable.get(node);
      if (room === undefined) throw new Error("Rich table has no available width");
      if (parent) {
        const outer = columns.get(parent.table);
        if (!outer) throw new Error("A nested table is sized before the table around it");
        let cell = spacing * (parent.span - 1);
        for (let column = parent.column; column < parent.column + parent.span; column++)
          cell += requireIndexed(outer, column, "Outer column width");
        room = Math.max(0, cell - parent.inset);
      }
      const available = Math.max(0, room - spacing * (table.count + 1));
      const sumMin = min.reduce((a, b) => a + b, 0);
      const sumMax = max.reduce((a, b) => a + b, 0);
      const share =
        sumMax <= available
          ? 1
          : sumMin >= available
            ? 0
            : (available - sumMin) / (sumMax - sumMin);
      columns.set(
        node,
        min.map(
          (value, index) =>
            value + (requireIndexed(max, index, "Maximum column width") - value) * share,
        ),
      );
    }
    plans = [];
    objectsByPlan = new Map();
    measured.clear();
    nestedIn.clear();
    tree = build(flow, null, [], null);
  }
  if (!plans.length) throw new Error("Rich document layout requires an empty paragraph");

  // ── vertical layout, once every paragraph's height is known ──
  const arrange = async (
    shaped: readonly RichShapedParagraph[],
    signal: AbortSignal,
    reshape: (index: number, bands: readonly WrapBand[]) => Promise<SkiaRichParagraph>,
  ): Promise<RichArrangement> => {
    // Floats, in the document's coordinates: each reaches in from its side of
    // the page, and the lines beside it are shortened (float-wrap.ts).
    // A table cell is a block formatting context of its own: while one is
    // laid out this holds its floats alone (placeTable).
    let floats: PlacedFloat[] = [];
    const floatBoxes: { path: readonly number[]; art: Art; rect: Rect }[] = [];
    const tops: number[] = Array.from({ length: shaped.length }, () => 0);
    const lineBoxes: boolean[] = Array.from({ length: shaped.length }, () => true);
    const areas: ({ left: number; top: number; width: number; height: number } | null)[] =
      Array.from({ length: shaped.length }, () => null);
    const background: RichBoxPaint[] = [];
    const markers: { box: Box; para: number }[] = [];
    // CSS margin collapsing: adjoining margins (siblings, a block and its
    // first or last child when no border or padding separates them, and both
    // margins of an empty block) collapse to the largest. Boxes still waiting
    // for their top edge get it when the margins before their first line
    // box resolve.
    let y = 0;
    let pending = 0;
    let reach = 0;
    let waiting: { top: number }[] = [];
    const resolve = () => {
      y += pending;
      pending = 0;
      for (const box of waiting) box.top = y;
      waiting = [];
    };
    const firstPara = (box: Box): number | null => {
      for (const child of box.children) {
        if (child.kind === "para") return child.index;
        if (child.kind === "table") continue;
        const found = firstPara(child);
        if (found !== null) return found;
      }
      return null;
    };
    const placeTable = async (table: Table): Promise<void> => {
      reach = Math.max(reach, table.left + table.width);
      // A table's margins do not collapse with border-spacing in the way;
      // its own (authored) margins are zero in Page's documents.
      resolve();
      const top = y;
      for (const stray of table.strays) {
        lineBoxes[stray.index] = false;
        tops[stray.index] = top;
      }
      y += spacing;
      // Two passes. Each cell's content is laid out where its row would start
      // if rows were only as tall as their single-row cells (a cell's content
      // does not depend on where it sits: its floats are its own). Then
      // the rows are sized as Chromium sizes them — a cell spanning rows that
      // is taller than they are shares the extra among them, in proportion
      // to their heights (evenly when they have none) — and each cell's
      // content moves to its row's final place and is centred in its span.
      const laid: {
        cell: Table["rows"][number]["cells"][number];
        own: number;
        paras: number[];
        paints: readonly [number, number];
        floated: readonly [number, number];
        start: number;
        provisional: number;
      }[] = [];
      const heights: number[] = [];
      for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
        const rowTop = y;
        for (const cell of requireIndexed(table.rows, rowIndex, "Table row").cells) {
          // Each cell is its own block formatting context: its children's
          // margins stay inside it.
          const outer = { y, pending, waiting, floats };
          y = rowTop;
          pending = 0;
          waiting = [];
          // Its floats stay inside it and wrap only its own lines.
          floats = [];
          const floatsBefore = floatBoxes.length;
          const paras: number[] = [];
          const paintsBefore = background.length;
          const collect = (item: Box | Para | Table) => {
            if (item.kind === "para") paras.push(item.index);
            else if (item.kind === "box") item.children.forEach(collect);
          };
          cell.box.children.forEach(collect);
          for (const child of cell.box.children) await place(child, false);
          resolve();
          // The cell contains its floats.
          const own = Math.max(y, ...floats.map((float) => float.bottom)) - rowTop;
          ({ y, pending, waiting, floats } = outer);
          laid.push({
            cell,
            own,
            paras,
            paints: [paintsBefore, background.length] as const,
            floated: [floatsBefore, floatBoxes.length] as const,
            start: rowIndex,
            provisional: rowTop,
          });
        }
        heights[rowIndex] = Math.max(
          0,
          ...laid
            .filter((entry) => entry.start === rowIndex && entry.cell.rowSpan === 1)
            .map((entry) => entry.own),
        );
        y = rowTop + requireIndexed(heights, rowIndex, "Table row height") + spacing;
      }
      for (const entry of laid
        .filter((entry) => entry.cell.rowSpan > 1)
        .sort((a, b) => a.cell.rowSpan - b.cell.rowSpan)) {
        const rows = heights.slice(entry.start, entry.start + entry.cell.rowSpan);
        const have = rows.reduce((sum, value) => sum + value, 0) + spacing * (rows.length - 1);
        if (entry.own <= have) continue;
        const total = rows.reduce((sum, value) => sum + value, 0);
        rows.forEach((value, offset) => {
          const index = entry.start + offset;
          heights[index] =
            requireIndexed(heights, index, "Spanned row height") +
            ((entry.own - have) * (total ? value : 1)) / (total || rows.length);
        });
      }
      const rowTops: number[] = [];
      for (let rowIndex = 0, at = top + spacing; rowIndex < heights.length; rowIndex++) {
        rowTops[rowIndex] = at;
        at += requireIndexed(heights, rowIndex, "Table row height") + spacing;
      }
      y = (rowTops.at(-1) ?? top + spacing) + (heights.at(-1) ?? -spacing) + spacing;
      const backgrounds: RichBoxPaint[] = [];
      for (const { cell, own, paras, paints, floated, start, provisional } of laid) {
        const rowTop = requireIndexed(rowTops, start, "Table row position");
        const end = start + cell.rowSpan - 1;
        const span =
          requireIndexed(rowTops, end, "Table span position") +
          requireIndexed(heights, end, "Table span height") -
          rowTop;
        // `vertical-align: middle` (the user agent's for table rows).
        const offset = rowTop - provisional + (span - own) / 2;
        for (const index of paras) {
          tops[index] = requireIndexed(tops, index, "Paragraph top") + offset;
          areas[index] = { left: cell.left, top: rowTop, width: cell.width, height: span };
        }
        for (let index = floated[0]; index < floated[1]; index++) {
          const box = requireIndexed(floatBoxes, index, "Rich float box");
          floatBoxes[index] = { ...box, rect: { ...box.rect, top: box.rect.top + offset } };
        }
        for (let index = paints[0]; index < paints[1]; index++) {
          const item = requireIndexed(background, index, "Rich background paint");
          if (item.kind !== "text") background[index] = { ...item, top: item.top + offset };
        }
        if (cell.box.background)
          backgrounds.push({
            kind: "rect",
            layer: "background",
            left: cell.left,
            top: rowTop,
            width: cell.width,
            height: span,
            color: cell.box.background,
          });
      }
      // A cell's background is behind its content.
      background.unshift(...backgrounds);
    };
    /** Shape a paragraph at `top` around the floats that reach it. */
    const wrap = async (index: number, top: number): Promise<SkiaRichParagraph> => {
      const { plan, paragraph } = requireIndexed(shaped, index, "Shaped paragraph");
      if (!floats.length) return paragraph;
      const box = Math.max(0, width - plan.insetLeft - plan.insetRight);
      const bands = wrapBands(floats, top, plan.insetLeft, box, width);
      return bands.length ? reshape(index, bands) : paragraph;
    };
    const place = async (item: Box | Para | Table, root: boolean): Promise<void> => {
      if (item.kind === "table") {
        await placeTable(item);
        return;
      }
      if (item.kind === "para") {
        const shapedParagraph = requireIndexed(shaped, item.index, "Shaped paragraph");
        if (item.collapsible && !shapedParagraph.paragraph.offsets.text.length) {
          lineBoxes[item.index] = false;
          tops[item.index] = y + pending;
          return;
        }
        resolve();
        const top = y;
        tops[item.index] = top;
        let paragraph = await wrap(item.index, top);
        // This paragraph's own floats, in order: each goes against its side
        // at the top of the line its anchor is on (beside what floats are
        // already there), and the text from that line on wraps around it.
        for (const object of objectsByPlan.get(item.index) ?? []) {
          if (paragraph.unavailable) break;
          const float = object.art.placement.float;
          if (float === "none") continue;
          const { plan } = shapedParagraph;
          const anchor = paragraph.lineBox(paragraph.line(object.offset, 1));
          const { margin } = object.art.placement;
          const height = margin.top + object.art.height + margin.bottom;
          const floatTop = top + anchor.top;
          const room = Math.max(0, width - plan.insetLeft - plan.insetRight);
          const insets = floatInsets(
            floats,
            floatTop,
            floatTop + height,
            plan.insetLeft,
            room,
            width,
          );
          const artWidth = Math.min(object.art.width, room);
          const left =
            float === "left"
              ? plan.insetLeft + insets.left + margin.left
              : width - plan.insetRight - insets.right - margin.right - artWidth;
          floats.push({
            side: float,
            top: floatTop,
            bottom: floatTop + height,
            width: float === "left" ? left + artWidth + margin.right : width - (left - margin.left),
          });
          floatBoxes.push({
            path: object.path,
            art: object.art,
            rect: { left, top: floatTop + margin.top, width: artWidth, height: object.art.height },
          });
          paragraph = await reshape(
            item.index,
            wrapBands(floats, top, plan.insetLeft, room, width),
          );
        }
        y += paragraph.height;
        return;
      }
      pending = Math.max(pending, item.margin.top);
      const edge = { top: 0 };
      const before = item.border.top + item.padding.top;
      if (root || before > 0) {
        resolve();
        edge.top = y;
        y += before;
      } else waiting.push(edge);
      for (const child of item.children) await place(child, false);
      const after = item.padding.bottom + item.border.bottom;
      if (waiting.includes(edge)) {
        // Nothing inside made a line box: the box's margins collapse through.
        waiting = waiting.filter((value) => value !== edge);
        edge.top = y + pending;
      }
      if (root || after > 0) resolve();
      // The page contains its floats (it is a block formatting context).
      if (root) y = Math.max(y, ...floats.map((float) => float.bottom));
      y += after;
      const bottom = y;
      if (!root) pending = Math.max(pending, item.margin.bottom);
      else resolve();
      const rect = {
        left: item.left,
        top: edge.top,
        width: Math.max(0, width - item.left - item.right),
        height: Math.max(0, bottom - edge.top),
      };
      if (!root && item.background)
        background.push({ kind: "rect", layer: "background", ...rect, color: item.background });
      if (!root) background.push(...item.borderPaint(rect));
      if (item.marker) {
        const para = firstPara(item);
        if (para !== null) markers.push({ box: item, para });
      }
    };
    await place(tree, true);
    const paints: RichBoxPaint[] = [...background];
    try {
      for (const { box, para } of markers) {
        const computed = box.computed;
        const marker = box.marker;
        if (!marker) throw new Error("Rich list marker has no marker content");
        const { style, missingFamilies } = skiaRichTypography(computed, fonts);
        missingFamilies.forEach((name) => missing.add(name));
        const label = marker.kind === "text" ? marker.text : "x";
        const shape = await (cache ?? SkiaRichParagraph).prepare(
          text,
          label,
          {
            ...style,
            // The marker's own line, at the font's natural metrics: its
            // ascent is the primary font's.
            lineHeight: marker.kind === "symbol" ? undefined : style.lineHeight,
            letterSpacing: (computed.text.letterSpacing ?? inheritedLetterSpacing) / computed.size,
            align: "left",
          },
          1e6,
          paint.color(computed.foreground),
          [],
          paint,
          signal,
          "pre-wrap",
        );
        const owner = requireIndexed(shaped, para, "Shaped paragraph owner");
        const baseline =
          requireIndexed(tops, para, "Paragraph top") + owner.paragraph.firstBaseline;
        const contentLeft = box.left + box.border.left + box.padding.left;
        // A right-to-left item's marker sits outside its right edge, mirrored.
        const rtl = style.direction === "rtl";
        const contentRight = width - box.right - box.border.right - box.padding.right;
        if (marker.kind === "text") {
          paints.push({
            kind: "text",
            layer: "foreground",
            paragraph: shape,
            left: rtl ? contentRight : contentLeft - shape.caret(label.length).left,
            top: baseline - shape.firstBaseline,
          });
          continue;
        }
        // Chromium's symbol marker (ListMarker::RelativeSymbolMarkerRect):
        // in whole pixels of the primary font's ascent, a bullet of
        // (ascent·⅔ + 1) / 2 sitting 3·(ascent − ascent·⅔) / 2 below the
        // marker box's top, which starts ascent·⅔ + 8 before the content.
        const ascent = Math.round(shape.firstAscent);
        shape.dispose();
        const offset = Math.floor((ascent * 2) / 3);
        const bullet = Math.floor((offset + 1) / 2);
        const rect = {
          left: rtl ? contentRight + offset + 8 - 1 - bullet : contentLeft - (offset + 8) + 1,
          top: baseline - ascent + Math.floor((3 * (ascent - offset)) / 2),
          width: bullet,
          height: bullet,
        };
        const color = paint.color(computed.foreground);
        paints.push(
          marker.shape === "square"
            ? { kind: "rect", layer: "foreground", ...rect, color }
            : marker.shape === "disc"
              ? { kind: "oval", layer: "foreground", ...rect, color }
              : {
                  kind: "oval",
                  layer: "foreground",
                  left: rect.left + 0.5,
                  top: rect.top + 0.5,
                  width: rect.width - 1,
                  height: rect.height - 1,
                  color,
                  stroke: 1,
                },
        );
      }
    } catch (error) {
      for (const item of paints) if (item.kind === "text") item.paragraph.dispose();
      throw error;
    }
    const objectBoxes: RichObjectBox[] = [];
    for (const [index, placed] of objectsByPlan) {
      if (!lineBoxes[index]) continue;
      const { paragraph, plan } = requireIndexed(shaped, index, "Shaped paragraph");
      if (paragraph.unavailable) continue;
      const boxes = paragraph.placeholders;
      if (boxes.length !== placed.length)
        throw new Error("Native rich objects and their boxes disagree");
      placed.forEach(({ path, art }, at) => {
        if (art.placement.float !== "none") return;
        const box = requireIndexed(boxes, at, "Rich object placeholder box");
        const { margin } = art.placement;
        const rect = {
          left: plan.insetLeft + box.left + margin.left,
          top: requireIndexed(tops, index, "Paragraph top") + box.top + margin.top,
          width: box.width - margin.left - margin.right,
          height: art.height,
        };
        paints.push({ kind: "art", layer: "foreground", document: art.document, ...rect });
        objectBoxes.push({ path, ...rect });
      });
    }
    for (const { path, art, rect } of floatBoxes) {
      paints.push({ kind: "art", layer: "foreground", document: art.document, ...rect });
      objectBoxes.push({ path, ...rect });
    }
    // Document order, as the objects' ids are read.
    objectBoxes.sort((a, b) =>
      compareRichTreePoints({ path: a.path, offset: 0 }, { path: b.path, offset: 0 }),
    );
    return { tops, lineBoxes, height: y, paints, areas, objects: objectBoxes, width: reach };
  };
  // A cell past the editor's right edge (an overflowing table) states its box
  // width instead of a negative right inset.
  const placed = plans.map((plan) =>
    plan.insetRight < 0
      ? { ...plan, insetRight: 0, boxWidth: Math.max(0, width - plan.insetLeft - plan.insetRight) }
      : plan,
  );
  return SkiaRichDocument.prepare(
    text,
    placed,
    width,
    paint,
    signal,
    source,
    [...missing],
    arrange,
    cache,
  );
}
