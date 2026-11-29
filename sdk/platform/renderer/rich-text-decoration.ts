import { propertyAt } from "../../std/record.ts";
import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";

export type RichDecorationMark = "underline" | "strikeThrough";
const lines = ["underline", "overline", "line-through", "blink"];

/** The decoration introduced by this element, not decorations propagated from
 * ancestors. Unknown/context-dependent author values cannot safely be removed. */
export function richOwnDecoration(tag: string, attributes: Readonly<Record<string, string>>) {
  const specified = richSpecifiedValue(
    parseRichStyle(propertyAt(attributes, "style") ?? ""),
    "text-decoration-line",
    ["text-decoration"],
  );
  const defaults =
    tag === "U" ? ["underline"] : tag === "S" || tag === "STRIKE" ? ["line-through"] : [];
  if (specified.kind === "absent") return { lines: defaults, authored: false, important: false };
  const declaration = specified.declaration;
  if (declaration.validity !== "valid" || declaration.property === "all") return null;
  const value = declaration.value.toLowerCase();
  if (["inherit", "revert", "revert-layer"].includes(value)) return null;
  if (["initial", "unset", "none"].includes(value))
    return { lines: [], authored: true, important: declaration.important };
  // Validated decoration grammar limits line names to top-level identifiers.
  // Functions and colors cannot introduce one of these whitespace-delimited names.
  const words = value.split(/\s+/);
  return {
    lines: lines.filter((line) => words.includes(line)),
    authored: true,
    important: declaration.important,
  };
}

export function removeRichOwnDecoration(
  tag: string,
  attributes: Readonly<Record<string, string>>,
  mark: RichDecorationMark,
): Readonly<Record<string, string>> {
  const own = richOwnDecoration(tag, attributes);
  if (!own) throw new Error("Rich decoration removal requires resolved inline CSS");
  if (!own.authored) return attributes;
  const remaining = own.lines.filter(
    (line) => line !== (mark === "underline" ? "underline" : "line-through"),
  );
  return {
    ...attributes,
    style: `${propertyAt(attributes, "style") ?? ""}; text-decoration-line: ${remaining.join(" ") || "none"}${own.important ? " !important" : ""}`,
  };
}

/** Paint just the removed line on an unselected inline segment. The segment is
 * placed directly inside the original block, retaining its font/color context. */
export function richDecorationSegmentAttributes(
  attributes: Readonly<Record<string, string>>,
  mark: RichDecorationMark,
): Readonly<Record<string, string>> {
  const declarations = parseRichStyle(propertyAt(attributes, "style") ?? "");
  if (declarations.some((value) => value.property === "all" && value.validity !== "invalid"))
    throw new Error("Block decoration redistribution does not yet resolve all resets");
  const paint = declarations.filter(
    (value) =>
      value.property === "text-decoration" ||
      value.property.startsWith("text-decoration-") ||
      value.property === "text-underline-offset" ||
      value.property === "text-underline-position",
  );
  const style = paint.map(
    (value) => `${value.property}: ${value.value}${value.important ? " !important" : ""}`,
  );
  style.push(
    `text-decoration-line: ${mark === "underline" ? "underline" : "line-through"} !important`,
  );
  return { style: style.join("; ") };
}

export interface RichDecorationFormatState {
  readonly underline: boolean | null;
  readonly strikeThrough: boolean | null;
}
const unknown: RichDecorationFormatState = Object.freeze({ underline: null, strikeThrough: null });
export function resolveRichDecoration(
  parent: RichDecorationFormatState,
  node: {
    readonly nodeType: number;
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
): RichDecorationFormatState {
  if (node.nodeType === 11 || node.nodeType === 3) return parent;
  if (node.namespace !== "http://www.w3.org/1999/xhtml" || propertyAt(node.attributes, "class"))
    return unknown;
  // Inline-block boundaries and author stylesheets need host-independent style
  // resolution before they can claim propagation state.
  if (
    parseRichStyle(propertyAt(node.attributes, "style") ?? "").some(
      (value) => value.property === "display" && value.validity !== "invalid",
    )
  )
    return unknown;
  const own = richOwnDecoration(node.tagName ?? "", node.attributes);
  if (
    !own ||
    (node.tagName === "A" && propertyAt(node.attributes, "href") !== undefined && !own.authored)
  )
    return unknown;
  const combine = (inherited: boolean | null, line: string) =>
    own.lines.includes(line) ? true : inherited;
  return {
    underline: combine(parent.underline, "underline"),
    strikeThrough: combine(parent.strikeThrough, "line-through"),
  };
}
