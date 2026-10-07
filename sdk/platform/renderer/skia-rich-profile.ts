import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { RichDocumentSource } from "./rich-document-source.ts";
import { richStyleFlow, type RichStyleFlow } from "./rich-style-flow.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
import { parseRichStyle } from "./rich-text-style.ts";
import { richCssColor } from "./rich-css-color.ts";
import { richTextColorAttribute } from "./rich-text-color-value.ts";
import { SkiaRichDocument, type RichParagraphPlan } from "./skia-rich-document.ts";
import { skiaRichParagraphPlan } from "./skia-rich-plan.ts";
import type { SkiaText } from "./skia-text.ts";
import type { StyledParagraphPaint } from "./skia-paragraph.ts";
import { WINDOW_TYPOGRAPHY } from "../font-assets.ts";

// The window body's letter spacing is a length once computed (0.42px), and
// every block of the document inherits that length, whatever its font size.
const inheritedLetterSpacing = WINDOW_TYPOGRAPHY.letterSpacing * WINDOW_TYPOGRAPHY.size;

const html = "http://www.w3.org/1999/xhtml";
const tags = new Set([
  "P",
  "DIV",
  "H1",
  "H3",
  "H4",
  "H5",
  "H6",
  "SPAN",
  "BR",
  "B",
  "STRONG",
  "I",
  "EM",
  "FONT",
  "SMALL",
  "BIG",
]);
// Block margins in em of the block's own size, as Page computes them: the
// word-processor recipe's h1/h3 rules; the base sheet resets the others to 0.
// H2 also inherits the global h2 rule (Cairo, uppercase, spacing), so it stays
// unadmitted until that context is reproduced.
const blockMargins: Readonly<Record<string, readonly [number, number]>> = {
  H1: [0.5, 0.3],
  H3: [0.5, 0.3],
};
const padding = { top: 16, right: 20, bottom: 16, left: 20 } as const;
const properties = new Set([
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "color",
]);
const attributes = new Set([
  "style",
  "align",
  "dir",
  "face",
  "size",
  "color",
  richTextColorAttribute,
]);

/** This compiler is deliberately not capability admission for the complete
 * word-processor profile. It realizes its paragraph/inline-font subset while
 * the block, decoration and object realizations are being added. Validate the
 * entire tree before allocating shapes: unsupported formatting must never be
 * silently flattened into plain text. */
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
        css: richCssColor,
      }),
    },
    () => false,
  );
  const source = new RichDocumentSource(flow, () => false);
  const plans: RichParagraphPlan[] = [];
  const missing = new Set<string>();
  // CSS margin collapsing: adjoining margins (siblings, a block and its first
  // or last child, and both margins of an empty block) collapse to the largest.
  // Admitted blocks have no border or padding, so every margin between two
  // line boxes adjoins; the root's padding keeps its children's margins in.
  let collapsed = 0;
  let applied = 0;
  const margin = (value: number) => {
    collapsed = Math.max(collapsed, value);
  };
  const visit = (item: RichStyleFlow): void => {
    if (item.kind === "block") {
      const [top, bottom] =
        item.node.nodeType === 1 ? (blockMargins[item.node.tagName ?? ""] ?? [0, 0]) : [0, 0];
      margin(top * item.computed.size);
      item.children.forEach(visit);
      margin(bottom * item.computed.size);
      return;
    }
    const result = skiaRichParagraphPlan(
      item,
      {
        gapBefore: (plans.length ? 0 : padding.top) + collapsed - applied,
        insetLeft: padding.left,
        insetRight: padding.right,
        whitespace: "normal",
      },
      fonts,
      paint,
    );
    const collapseEmpty = item.path.length > 0 && item.source.hardBreaks.length === 0;
    plans.push({
      ...result.plan,
      style: {
        ...result.plan.style,
        wordBreak: "normal",
        letterSpacing: inheritedLetterSpacing / item.computed.size,
      },
      collapseEmpty,
    });
    // An empty block has no line box: margins keep collapsing through it.
    // Collapsible white space alone makes no line box either.
    if (collapseEmpty && /^[ \t\n\r]*$/.test(item.source.text)) applied = collapsed;
    else collapsed = applied = 0;
    result.missingFamilies.forEach((name) => missing.add(name));
  };
  visit(flow);
  plans[plans.length - 1] = {
    ...plans[plans.length - 1],
    gapAfter: collapsed - applied + padding.bottom,
  };
  return SkiaRichDocument.prepare(text, plans, width, paint, signal, source, [...missing]);
}
