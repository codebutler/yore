import { propertyAt } from "../../std/record.ts";
import { parse, decodeIdentifier } from "../../../vendor/css-parser/css-parser.mjs";
import {
  expandRichFontDeclarations,
  parseRichStyle,
  richSpecifiedValue,
  richFontChoiceValue,
  isRichGenericFontFamily,
  richFontSizeKeywords as sizes,
  type RichFontChoice,
} from "./rich-text-style.ts";

interface ValueNode {
  type: string;
  value?: string;
  name?: string;
  children?: { forEach(fn: (node: ValueNode) => void): void };
}
function familyKey(value: string): string | null {
  try {
    const ast = parse(value, { context: "value" }) as ValueNode;
    const families: string[] = [],
      parts: string[] = [];
    let valid = true,
      quoted = false;
    const key = () => {
      const name = parts.join(" ");
      return isRichGenericFontFamily(name) ? `${quoted ? "literal" : "generic"}:${name}` : name;
    };
    ast.children?.forEach((node) => {
      if (node.type === "Identifier") {
        if (node.name === undefined) throw new Error("CSS identifier has no name");
        parts.push(decodeIdentifier(node.name).toLowerCase());
      } else if (node.type === "String") {
        if (node.value === undefined) throw new Error("CSS string has no value");
        parts.push(node.value.toLowerCase());
        quoted = true;
      } else if (node.type === "Operator" && node.value === ",") {
        families.push(key());
        parts.length = 0;
        quoted = false;
      } else valid = false;
    });
    families.push(key());
    const allValid = () => valid;
    return allValid() && families.every(Boolean) ? JSON.stringify(families) : null;
  } catch {
    return null;
  }
}
export interface RichFontChoiceContext {
  readonly family: string | null;
  readonly size: string | null;
}
export const initialRichFontChoice: RichFontChoiceContext = { family: null, size: "medium" };
export function richFontChoiceMatches(
  context: RichFontChoiceContext,
  choice: RichFontChoice,
): boolean {
  const { property, value } = richFontChoiceValue(choice);
  return context[property] === (property === "family" ? familyKey(value) : value);
}

/** Resolve only values needed to compare explicit family/size commands. Relative
 * sizes and context-dependent CSS stay unknown rather than becoming defaults. */
export function resolveRichFontChoice(
  parent: RichFontChoiceContext,
  node: {
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
): RichFontChoiceContext {
  const tag = node.namespace === "http://www.w3.org/1999/xhtml" ? node.tagName : undefined;
  let family = parent.family,
    size = tag && /^(H[1-6]|SMALL|BIG|SUB|SUP)$/.test(tag) ? null : parent.size;
  if (tag && ["PRE", "CODE", "KBD", "SAMP", "TT"].includes(tag)) family = familyKey("monospace");
  const ua = { family, size };
  if (tag === "FONT") {
    if (node.attributes.face) family = familyKey(node.attributes.face);
    const raw = propertyAt(node.attributes, "size")?.trim();
    const match = raw?.match(/^([+-]?)(\d+)/);
    if (match) {
      const value = Number(match[2]) * (match[1] === "-" ? -1 : 1) + (match[1] ? 3 : 0);
      size = sizes[Math.min(7, Math.max(1, value)) - 1] ?? null;
    }
  }
  const defaults = { family, size };
  const declarations = expandRichFontDeclarations(
    parseRichStyle(propertyAt(node.attributes, "style") ?? ""),
  );
  for (const property of ["family", "size"] as const) {
    const specified = richSpecifiedValue(declarations, `font-${property}`, ["font"]);
    if (specified.kind === "absent") continue;
    let value: string | null = null;
    if (
      specified.declaration.validity !== "deferred" &&
      (specified.kind === "value" || specified.declaration.property === "all")
    ) {
      const raw = specified.declaration.value,
        lower = raw.toLowerCase();
      if (lower === "inherit" || lower === "unset") value = parent[property];
      else if (lower === "initial") value = initialRichFontChoice[property];
      else if (lower === "revert") value = ua[property];
      else if (lower === "revert-layer") value = defaults[property];
      else if (property === "family") value = familyKey(raw);
      else if (sizes.includes(lower) || /^\d+(?:\.\d+)?px$/.test(lower)) value = lower;
    }
    if (property === "family") family = value;
    else size = value;
  }
  return { family, size };
}
