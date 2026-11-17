import { propertyAt } from "../../std/record.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";
import {
  richTextColorValue,
  richTextColorAttribute,
  decodeRichTextColor,
} from "./rich-text-color-value.ts";
import type { ThemeColor } from "./types.ts";

export interface RichTextColorContext {
  readonly value: string | null;
  readonly deferred: boolean;
}
export const initialRichTextColor: RichTextColorContext = { value: null, deferred: false };
export function richTextColorAttributes(color: ThemeColor): Readonly<Record<string, string>> {
  return { [richTextColorAttribute]: richTextColorValue(color) };
}
export function richTextColorMatches(context: RichTextColorContext, color: ThemeColor): boolean {
  return context.value !== null && context.value === richTextColorValue(color);
}
/** Compare persisted expressions without resolving theme colors to host RGB.
 * A descendant custom-property scope invalidates inherited deferred expressions. */
export function resolveRichTextColor(
  parent: RichTextColorContext,
  node: {
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
): RichTextColorContext {
  const encoded = propertyAt(node.attributes, richTextColorAttribute);
  if (encoded !== undefined) {
    const color = decodeRichTextColor(encoded);
    return { value: richTextColorValue(color), deferred: !("rgb" in color) };
  }
  const declarations = parseRichStyle(propertyAt(node.attributes, "style") ?? "");
  const inherited =
    parent.deferred &&
    (propertyAt(node.attributes, "class") ||
      declarations.some((declaration) => declaration.property.startsWith("--")))
      ? initialRichTextColor
      : parent;
  const tag = node.namespace === "http://www.w3.org/1999/xhtml" ? node.tagName : undefined;
  const ua =
    tag === "A" && propertyAt(node.attributes, "href") !== undefined
      ? initialRichTextColor
      : inherited;
  const defaults =
    tag === "FONT" && propertyAt(node.attributes, "color") !== undefined
      ? initialRichTextColor
      : ua;
  const specified = richSpecifiedValue(declarations, "color");
  if (specified.kind === "absent") return defaults;
  const raw = specified.declaration.value,
    lower = raw.toLowerCase();
  if (lower === "inherit" || lower === "unset" || lower === "currentcolor") return inherited;
  if (lower === "initial") return initialRichTextColor;
  if (lower === "revert") return ua;
  if (lower === "revert-layer") return defaults;
  if (specified.declaration.property !== "color") return initialRichTextColor;
  return initialRichTextColor;
}
