import {
  parse,
  matchProperty,
  decodeIdentifier,
  encodeIdentifier,
} from "../../../vendor/css-parser/css-parser.mjs";
import {
  expandRichFontDeclarations,
  richSpecifiedValue,
  isRichGenericFontFamily,
  type RichStyleDeclaration,
} from "./rich-text-style.ts";

export interface RichFontFamily {
  readonly kind: "named" | "generic";
  readonly name: string;
}
interface ValueNode {
  type: string;
  name?: string;
  value?: string;
  children?: { forEach(fn: (node: ValueNode) => void): void };
}
const wide = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const generic = (name: string) =>
  isRichGenericFontFamily(name) || ["math", "emoji", "fangsong"].includes(name);

/** Authored family names stay distinct from unquoted CSS generic families. */
export function parseRichFontFamilies(value: string): readonly RichFontFamily[] {
  const ast = parse(value, { context: "value" }) as ValueNode;
  const nodes: ValueNode[] = [];
  ast.children?.forEach((node) => {
    if (node.type === "Identifier") {
      if (node.name === undefined) throw new Error("CSS identifier has no name");
      node.name = encodeIdentifier(decodeIdentifier(node.name));
    }
    nodes.push(node);
  });
  if (matchProperty("font-family", ast).error)
    throw new Error(`Invalid rich font-family: ${value}`);
  const families: RichFontFamily[] = [];
  let group: ValueNode[] = [];
  const flush = () => {
    if (!group.length) throw new Error("Empty rich font family");
    const first = group[0];
    if (!first) throw new Error("Empty rich font family");
    const quoted = group.length === 1 && first.type === "String";
    if (!quoted && group.some((node) => node.type !== "Identifier"))
      throw new Error("Unresolved rich font family");
    const name = quoted
      ? (first.value ?? "")
      : group
          .map((node) => {
            if (node.name === undefined) throw new Error("CSS identifier has no name");
            return decodeIdentifier(node.name);
          })
          .join(" ");
    const lower = name.toLowerCase();
    if (!quoted && wide.has(lower))
      throw new Error("CSS-wide font family needs inheritance context");
    families.push(
      Object.freeze({
        kind: !quoted && generic(lower) ? "generic" : "named",
        name: !quoted && generic(lower) ? lower : name,
      }),
    );
    group = [];
  };
  for (const node of nodes) {
    if (node.type === "Operator" && node.value === ",") flush();
    else group.push(node);
  }
  flush();
  return Object.freeze(families);
}

export function resolveRichFontFamilies(
  parent: readonly RichFontFamily[],
  declarations: readonly RichStyleDeclaration[],
  initial: readonly RichFontFamily[],
  defaults: readonly RichFontFamily[] = parent,
  reverted: readonly RichFontFamily[] = defaults,
): readonly RichFontFamily[] {
  const winner = richSpecifiedValue(expandRichFontDeclarations(declarations), "font-family", [
    "font",
  ]);
  let result = defaults;
  if (winner.kind !== "absent") {
    if (
      winner.declaration.validity === "deferred" ||
      (winner.kind === "unresolved" && winner.declaration.property !== "all")
    )
      throw new Error(`Unresolved rich font-family: ${winner.declaration.value}`);
    const value = winner.declaration.value;
    const keyword = decodeIdentifier(value).toLowerCase();
    if (keyword === "inherit" || keyword === "unset") result = parent;
    else if (keyword === "initial") result = initial;
    else if (keyword === "revert") result = reverted;
    else if (keyword === "revert-layer") result = defaults;
    else result = parseRichFontFamilies(value);
  }
  return Object.freeze(result.map((family) => Object.freeze({ ...family })));
}

/** OS/asset services resolve names; generic mappings and the final fallback
 * are explicit host policy. Missing names are observable, not fake successes. */
export function resolveRichFontStack(
  families: readonly RichFontFamily[],
  host: {
    named(name: string): readonly string[] | null;
    generic(name: string): readonly string[];
    readonly fallback: readonly string[];
  },
): { readonly aliases: readonly string[]; readonly missing: readonly string[] } {
  const aliases: string[] = [],
    missing: string[] = [];
  const append = (stack: readonly string[]) => {
    if (!stack.length || stack.some((alias) => !alias))
      throw new Error("Unresolved document font stack");
    for (const alias of stack) if (!aliases.includes(alias)) aliases.push(alias);
  };
  for (const family of families) {
    if (family.kind === "generic") append(host.generic(family.name));
    else {
      const stack = host.named(family.name);
      if (stack === null) missing.push(family.name);
      else append(stack);
    }
  }
  append(host.fallback);
  return Object.freeze({ aliases: Object.freeze(aliases), missing: Object.freeze(missing) });
}
