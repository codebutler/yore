import { parseRichStyle, richSpecifiedValue } from "./rich-text-style.ts";

export type RichDecorationMark = "underline" | "strikeThrough";
const lines = ["underline", "overline", "line-through", "blink"];

/** The decoration introduced by this element, not decorations propagated from
 * ancestors. Unknown/context-dependent author values cannot safely be removed. */
export function richOwnDecoration(tag: string, attributes: Readonly<Record<string, string>>) {
  const specified = richSpecifiedValue(
    parseRichStyle(attributes.style ?? ""),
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
    style: `${attributes.style ?? ""}; text-decoration-line: ${remaining.join(" ") || "none"}${own.important ? " !important" : ""}`,
  };
}

/** Paint just the removed line on an unselected inline segment. The segment is
 * placed directly inside the original block, retaining its font/color context. */
export function richDecorationSegmentAttributes(
  attributes: Readonly<Record<string, string>>,
  mark: RichDecorationMark,
): Readonly<Record<string, string>> {
  const declarations = parseRichStyle(attributes.style ?? "");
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
