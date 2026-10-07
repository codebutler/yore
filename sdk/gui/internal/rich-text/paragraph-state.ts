import {
  resolveRichParagraphAttributes,
  type RichParagraphContext,
} from "../../../platform/renderer/rich-text-style.ts";
import type { OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type { RichDocumentSnapshot } from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";
import { selectedRichParagraphs, type RichParagraphTag } from "./block-format.ts";

export interface RichParagraphFormatState {
  readonly tag: RichParagraphTag | null;
  readonly alignment: "left" | "center" | "right" | "justify" | null;
}

/** First selected paragraph, independent of selection direction. CSS variables,
 * revert and automatic direction remain unknown until a host resolves them. */
export function richParagraphFormatState(
  document: RichDocumentSnapshot,
  options: OffsetMapOpts = {},
): RichParagraphFormatState {
  let target: RichHtmlNode | undefined;
  try {
    target = selectedRichParagraphs(document, options).values().next().value;
  } catch {
    return Object.freeze({ tag: null, alignment: null });
  }
  if (!target) return Object.freeze({ tag: null, alignment: null });
  let found: RichParagraphContext | undefined;
  const visit = (node: RichHtmlNode, parent: RichParagraphContext): void => {
    if (found || options.isEmbed?.(node)) return;
    const context = resolveRichParagraphAttributes(parent, node.attributes);
    if (node === target) {
      found = context;
      return;
    }
    for (const child of node.childNodes) visit(child, context);
  };
  visit(document.root, { alignment: "start", direction: "ltr" });
  let alignment = found?.alignment ?? null;
  if (alignment === "start" || alignment === "end") {
    const direction = found?.direction;
    alignment =
      direction === "ltr" || direction === "rtl"
        ? (alignment === "start") === (direction === "ltr")
          ? "left"
          : "right"
        : null;
  }
  return Object.freeze({
    tag: target.tagName as RichParagraphTag,
    alignment: ["left", "center", "right", "justify"].includes(alignment ?? "")
      ? (alignment as RichParagraphFormatState["alignment"])
      : null,
  });
}
