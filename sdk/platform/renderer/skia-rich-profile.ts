import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { RichDocumentSource } from "./rich-document-source.ts";
import { richStyleFlow, type RichComputedStyle, type RichStyleFlow } from "./rich-style-flow.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";
import { richCssColor } from "./rich-css-color.ts";
import { richTextColorAttribute } from "./rich-text-color-value.ts";
import { richBlockBackground } from "./rich-text-paint.ts";
import { richListOrdinals } from "./rich-list-numbering.ts";
import {
  SkiaRichDocument,
  type RichArrangement,
  type RichBoxPaint,
  type RichParagraphPlan,
  type RichShapedParagraph,
} from "./skia-rich-document.ts";
import { SkiaRichParagraph } from "./skia-rich-paragraph.ts";
import { skiaRichParagraphPlan, skiaRichTypography } from "./skia-rich-plan.ts";
import type { SkiaText } from "./skia-text.ts";
import type { StyledParagraphPaint } from "./skia-paragraph.ts";
import type { InputColor } from "./skia-api.ts";
import type { ThemeColor } from "./types.ts";
import { WINDOW_TYPOGRAPHY } from "../font-assets.ts";

// The window body's letter spacing is a length once computed (0.42px), and
// every block of the document inherits that length, whatever its font size.
const inheritedLetterSpacing = WINDOW_TYPOGRAPHY.letterSpacing * WINDOW_TYPOGRAPHY.size;

const html = "http://www.w3.org/1999/xhtml";
const tags = new Set([
  "P",
  "DIV",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "LI",
  "BLOCKQUOTE",
  "PRE",
  "HR",
  "SPAN",
  "BR",
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "STRIKE",
  "SUB",
  "SUP",
  "A",
  "FONT",
  "SMALL",
  "BIG",
]);
const padding = { top: 16, right: 20, bottom: 16, left: 20 } as const;
const properties = new Set([
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "color",
  "text-align",
  "text-decoration",
  "text-decoration-line",
  "background-color",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
]);
const attributes = new Set([
  "style",
  "align",
  "dir",
  "face",
  "size",
  "color",
  "href",
  "start",
  "reversed",
  "value",
  richTextColorAttribute,
]);

/** This compiler is deliberately not capability admission for the complete
 * word-processor profile. It realizes Page's paragraph, list, quote, code,
 * rule and inline-formatting vocabulary while the table and object
 * realizations are being added. Validate the entire tree before allocating
 * shapes: unsupported formatting must never be silently flattened into
 * plain text. */
function admit(root: RichTextTreeNode): void {
  const visit = (node: RichTextTreeNode): void => {
    if (node.nodeType === 3 || node.nodeType === 8) return;
    if (node.nodeType !== 11) {
      if (node.namespace !== html || !tags.has(node.tagName ?? ""))
        throw new Error(
          `Native rich document layout is not implemented for ${node.tagName ?? node.nodeType}`,
        );
      for (const name of Object.keys(node.attributes))
        if (!attributes.has(name))
          throw new Error(`Native rich document attribute is not implemented: ${name}`);
      for (const declaration of parseRichStyle(node.attributes.style ?? ""))
        if (declaration.validity !== "invalid" && !properties.has(declaration.property))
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
  readonly children: readonly (Box | Para)[];
}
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
        margin: em(0.5, 0.3),
        padding: none,
        border: none,
        background: null,
        borderPaint: nothing,
      };
    case "BLOCKQUOTE": {
      const color = paint.color({ token: "accent", opacity: 0.4 });
      return {
        margin: em(0.5, 0.5),
        padding: { top: 4, right: 0, bottom: 4, left: 12 },
        border: { top: 0, right: 0, bottom: 0, left: 3 },
        background: null,
        borderPaint: (box) => [{ kind: "rect", layer: "background", ...box, width: 3, color }],
      };
    }
    case "PRE": {
      const color = paint.color({ token: "accent", opacity: 0.3 });
      return {
        margin: em(0.5, 0.5),
        padding: { top: 8, right: 10, bottom: 8, left: 10 },
        border: { top: 1, right: 1, bottom: 1, left: 1 },
        background: { token: "accent", opacity: 0.06 },
        borderPaint: (box) => sides(box, 1, color, color),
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

/** Authored margins, in pixels (px, pt, em of the box's own size, or 0). */
function authoredMargins(
  attributes: Readonly<Record<string, string>>,
  size: number,
  base: Edges,
): Edges {
  const declarations = parseRichStyle(attributes.style ?? "");
  const length = (value: string): number => {
    const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|pt|em)?$/i.exec(value.trim());
    if (!match || (!match[2] && Number(match[1]) !== 0))
      throw new Error(`Native rich margin is not implemented: ${value}`);
    const n = Number(match[1]);
    const unit = match[2]?.toLowerCase();
    const px = unit === "pt" ? (n * 4) / 3 : unit === "em" ? n * size : n;
    if (px < 0) throw new Error(`Native rich negative margin is not implemented: ${value}`);
    return px;
  };
  const result = { ...base };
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
        values[3] ?? values[1] ?? values[0],
      ];
      result[side] = length(pick[sidesOrder.indexOf(side)]);
    } else throw new Error("Native rich margin is not resolved");
  }
  return result;
}

/** Compile native paragraph typography and the measured Page content padding.
 * The shared worker's tree is the only source; no HTML re-import or alternate
 * editing buffer is involved. Unsupported profile content rejects explicitly. */
export async function prepareSkiaRichProfile(
  text: Pick<SkiaText, "editingLayoutAsync" | "resolveFontFamily" | "fontFamilies">,
  root: RichTextTreeNode,
  width: number,
  paint: StyledParagraphPaint,
  signal: AbortSignal,
): Promise<SkiaRichDocument> {
  if (signal.aborted) throw signal.reason;
  if (!Number.isFinite(width) || width < 0)
    throw new RangeError("Invalid native rich profile width");
  admit(root);
  const serif = text.resolveFontFamily("Times New Roman");
  if (!serif) throw new Error("Native rich profile requires its Times New Roman font");
  const fonts = {
    named: (name: string) => text.resolveFontFamily(name),
    generic: (name: string): readonly string[] => {
      if (name === "serif") return serif;
      if (name === "monospace" || name === "ui-monospace") return text.fontFamilies("mono");
      if (name === "sans-serif") {
        const family = text.resolveFontFamily("Arial");
        if (family) return family;
      }
      throw new Error(`Native rich generic font is not resolved: ${name}`);
    },
    fallback: serif,
  };
  const css = (value: string) => richCssColor(value);
  const families = parseRichFontFamilies('"Times New Roman",Times,serif');
  const flow = richStyleFlow(
    root,
    {
      families,
      size: 14,
      lineHeight: 1.5,
      weight: 400,
      style: "normal",
      foreground: { token: "foreground", opacity: 1 },
      paragraph: { alignment: "start", direction: "ltr" },
    },
    {
      initialFamilies: parseRichFontFamilies("serif"),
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
    () => false,
  );
  const source = new RichDocumentSource(flow, () => false);
  const plans: RichParagraphPlan[] = [];
  const missing = new Set<string>();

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
    const margin = parent ? authoredMargins(node.attributes, size, own!.margin) : none;
    const boxPadding = parent ? own!.padding : padding;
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
    const symbol = (["disc", "circle", "square"] as const)[Math.min(2, lists.length)];
    let firstLine = !!marker;
    const children = item.children.map((child, index): Box | Para => {
      if (child.kind === "block") {
        const childNode = child.node;
        const childMarker: Marker | null =
          childNode.tagName === "LI"
            ? tag === "OL"
              ? {
                  kind: "text",
                  text: `${ordinals!.get(child.path[child.path.length - 1]) ?? index + 1}. `,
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
      );
      result.missingFamilies.forEach((name) => missing.add(name));
      const size = child.computed.size;
      plans.push({
        ...result.plan,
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
  if (flow.kind !== "block") throw new Error("Native rich profile requires a block flow");
  const tree = build(flow, null, [], null);
  if (!plans.length) throw new Error("Rich document layout requires an empty paragraph");

  // ── vertical layout, once every paragraph's height is known ──
  const arrange = async (
    shaped: readonly RichShapedParagraph[],
    signal: AbortSignal,
  ): Promise<RichArrangement> => {
    const tops: number[] = Array.from({ length: shaped.length }, () => 0);
    const lineBoxes: boolean[] = Array.from({ length: shaped.length }, () => true);
    const background: RichBoxPaint[] = [];
    const markers: { box: Box; para: number }[] = [];
    // CSS margin collapsing: adjoining margins (siblings, a block and its
    // first or last child when no border or padding separates them, and both
    // margins of an empty block) collapse to the largest. Boxes still waiting
    // for their top edge get it when the margins before their first line
    // box resolve.
    let y = 0;
    let pending = 0;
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
        const found = firstPara(child);
        if (found !== null) return found;
      }
      return null;
    };
    const place = (item: Box | Para, root: boolean): void => {
      if (item.kind === "para") {
        const { paragraph } = shaped[item.index];
        if (item.collapsible && !paragraph.offsets.text.length) {
          lineBoxes[item.index] = false;
          tops[item.index] = y + pending;
          return;
        }
        resolve();
        tops[item.index] = y;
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
      item.children.forEach((child) => place(child, false));
      const after = item.padding.bottom + item.border.bottom;
      if (waiting.includes(edge)) {
        // Nothing inside made a line box: the box's margins collapse through.
        waiting = waiting.filter((value) => value !== edge);
        edge.top = y + pending;
      }
      if (root || after > 0) resolve();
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
    place(tree, true);
    const paints: RichBoxPaint[] = [...background];
    try {
      for (const { box, para } of markers) {
        const computed = box.computed;
        const marker = box.marker!;
        const { style, missingFamilies } = skiaRichTypography(computed, fonts);
        missingFamilies.forEach((name) => missing.add(name));
        const label = marker.kind === "text" ? marker.text : "x";
        const shape = await SkiaRichParagraph.prepare(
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
        const owner = shaped[para];
        const baseline = tops[para] + owner.paragraph.firstBaseline;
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
    return { tops, lineBoxes, height: y, paints };
  };
  return SkiaRichDocument.prepare(text, plans, width, paint, signal, source, [...missing], arrange);
}
