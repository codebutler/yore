import { propertyAt } from "../../std/record.ts";
import { RICH_TEXT_PAGE_BLOCKS } from "./rich-text-profiles.ts";
import {
  parseRichStyle,
  richSpecifiedValue,
  type RichStyleDeclaration,
} from "./rich-text-style.ts";
import {
  decodeRichTextColor,
  normalizeRichTextColor,
  richTextColorAttribute,
} from "./rich-text-color-value.ts";
import type { ThemeColor } from "./types.ts";

export interface RichForegroundEnvironment {
  /** Initial foreground for this element's resolved color-scheme context. */
  readonly initial: ThemeColor;
  /** UA link state (including visited policy) is supplied by the host. */
  readonly link: ThemeColor;
  readonly mark: ThemeColor;
  css(value: string): ThemeColor;
}

/** Resolve foreground only. Theme colors retain their tokens through document
 * inheritance; background boxes and propagated decorations have separate owners. */
export function resolveRichForeground(
  parent: ThemeColor,
  node: {
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
  host: RichForegroundEnvironment,
): ThemeColor {
  const tag = node.namespace === "http://www.w3.org/1999/xhtml" ? node.tagName : undefined;
  const ua =
    tag === "A" && propertyAt(node.attributes, "href") !== undefined
      ? host.link
      : tag === "MARK"
        ? host.mark
        : parent;
  let defaults: ThemeColor = ua;
  const authoredColor = propertyAt(node.attributes, "color");
  if (tag === "FONT" && authoredColor) defaults = host.css(authoredColor);
  if (tag === "A") defaults = RICH_TEXT_PAGE_BLOCKS.link;
  if (tag === "BLOCKQUOTE") defaults = RICH_TEXT_PAGE_BLOCKS.quote.foreground;
  let declarations = parseRichStyle(propertyAt(node.attributes, "style") ?? "");
  if (declarations.some((value) => value.property.startsWith("--")))
    throw new Error("Rich foreground custom-property scope is unresolved");
  const encoded = propertyAt(node.attributes, richTextColorAttribute);
  const semantic = encoded === undefined ? null : decodeRichTextColor(encoded);
  let replacement: RichStyleDeclaration | undefined;
  if (semantic) {
    // DOM attribute realization replaces color in place without a priority.
    // A later all reset or independently important all can still win.
    replacement = { property: "color", value: "semantic", important: false, validity: "valid" };
    const previous = richSpecifiedValue(
      declarations.filter((value) => value.property === "color"),
      "color",
    );
    const replaced: RichStyleDeclaration[] = [];
    for (const declaration of declarations) {
      if (declaration.property !== "color") replaced.push(declaration);
      else if (previous.kind !== "absent" && declaration === previous.declaration)
        replaced.push(replacement);
    }
    if (previous.kind === "absent") replaced.push(replacement);
    declarations = replaced;
  }
  const winner = richSpecifiedValue(declarations, "color");
  let color = defaults;
  if (winner.kind !== "absent") {
    const declaration = winner.declaration;
    const value = declaration.value.toLowerCase();
    if (declaration === replacement) {
      if (!semantic) throw new Error("Rich foreground replacement has no semantic color");
      color = semantic;
    } else if (value === "inherit" || value === "unset" || value === "currentcolor") color = parent;
    else if (value === "initial") color = host.initial;
    else if (value === "revert") color = ua;
    else if (value === "revert-layer") color = defaults;
    else if (declaration.validity === "deferred" || winner.kind === "unresolved")
      throw new Error(`Unresolved rich foreground: ${declaration.value}`);
    else color = host.css(declaration.value);
  }
  if ("token" in color && color.token === "inherit") color = parent;
  return normalizeRichTextColor(color);
}
