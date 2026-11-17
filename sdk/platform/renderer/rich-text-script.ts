import { propertyAt } from "../../std/record.ts";
import { parseRichStyle } from "./rich-text-style.ts";
export type RichScriptState = "baseline" | "subscript" | "superscript" | null;

/** Semantic script ancestry. Authored positioning and conflicting nested
 * scripts require more layout context than a tag-based command can resolve. */
export function resolveRichScript(
  parent: RichScriptState,
  node: {
    readonly nodeType: number;
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
): RichScriptState {
  if (node.nodeType === 11 || node.nodeType === 3) return parent;
  if (node.namespace !== "http://www.w3.org/1999/xhtml" || propertyAt(node.attributes, "class"))
    return null;
  if (
    parseRichStyle(propertyAt(node.attributes, "style") ?? "").some(
      (value) =>
        value.validity !== "invalid" &&
        ["vertical-align", "font-variant-position", "all", "display"].includes(value.property),
    )
  )
    return null;
  const own =
    node.tagName === "SUB" ? "subscript" : node.tagName === "SUP" ? "superscript" : "baseline";
  if (own === "baseline") return parent;
  return parent === "baseline" || parent === own ? own : null;
}
