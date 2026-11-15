import { propertyAt } from "../../std/record.ts";
// The markup for a file that leaves the desktop (Page's HTML export): every
// theme colour the document carries as `data-yore-text-color` is written as
// the colour it paints now, since nothing outside can resolve a token, and the
// attribute is dropped — what the browser renderer writes after resolving its
// projection's live colours. Pure: the host supplies how a colour paints.

import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { decodeRichTextColor, richTextColorAttribute } from "./rich-text-color-value.ts";
import { richInnerHtml } from "./rich-text-html.ts";
import { parseRichStyle } from "./rich-text-style.ts";
import type { ThemeColor } from "./types.ts";

/** A colour as CSS serializes a computed one: `rgb(r, g, b)`, or
 *  `rgba(r, g, b, a)` when it is not opaque. */
export function computedCssColor(channels: readonly number[]): string {
  const [r, g, b, a] = channels;
  if (r === undefined || g === undefined || b === undefined || a === undefined)
    throw new RangeError("Computed rich text color requires four channels");
  const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  const alpha = Math.round(Math.min(1, Math.max(0, a)) * 1000) / 1000;
  return alpha === 1
    ? `rgb(${String(channel(r))}, ${String(channel(g))}, ${String(channel(b))})`
    : `rgba(${String(channel(r))}, ${String(channel(g))}, ${String(channel(b))}, ${String(alpha)})`;
}

/** The document's standalone HTML, colours resolved by `paint` (0–1 RGBA). */
export function richStandaloneHtml(
  root: RichTextTreeNode,
  paint: (color: ThemeColor) => readonly number[],
): string {
  const resolve = (node: RichTextTreeNode): RichTextTreeNode => {
    if (node.nodeType !== 1 && node.nodeType !== 11) return node;
    const childNodes = node.childNodes.map(resolve);
    const value = propertyAt(node.attributes, richTextColorAttribute);
    if (value === undefined) return { ...node, childNodes };
    const { [richTextColorAttribute]: _resolved, ...attributes } = node.attributes;
    // The browser's style attribute after `style.color = …`: the declarations
    // it had (priorities kept), then the colour, each `name: value;`.
    const declarations = parseRichStyle(propertyAt(attributes, "style") ?? "")
      .filter(
        (declaration) => declaration.validity !== "invalid" && declaration.property !== "color",
      )
      .map(
        (declaration) =>
          `${declaration.property}: ${declaration.value}${declaration.important ? " !important" : ""};`,
      );
    declarations.push(`color: ${computedCssColor(paint(decodeRichTextColor(value)))};`);
    return { ...node, childNodes, attributes: { ...attributes, style: declarations.join(" ") } };
  };
  return richInnerHtml(resolve(root));
}
