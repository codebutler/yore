import { propertyAt } from "../../std/record.ts";
import type { RichFontChoice, RichTypingFont } from "./rich-editing-contract.ts";
export type { RichFontChoice, RichTypingFont } from "./rich-editing-contract.ts";
import { richTextColorAttribute, richTextColorValue } from "./rich-text-color-value.ts";
// Parsing persisted rich-document style attributes, not toolkit presentation CSS.
// Keep declarations ordered: shorthand expansion and inherited/computed values
// belong to the rich formatting resolver, not to this syntax boundary.
import {
  parse,
  generate,
  matchProperty,
  decodeIdentifier,
  encodeIdentifier,
  walk,
} from "../../../vendor/css-parser/css-parser.mjs";

interface SyntaxNode {
  type: string;
  property?: string;
  important?: boolean | string;
  value?: SyntaxNode | string;
  name?: string;
  unit?: string;
  children?: { forEach(callback: (node: SyntaxNode) => void): void };
}
export interface RichStyleDeclaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
  /** Deferred values need variable/context resolution before grammar validation.
   * Invalid declarations remain observable but cannot win the cascade. */
  readonly validity: "valid" | "invalid" | "deferred";
}

export function parseRichStyle(source: string): readonly RichStyleDeclaration[] {
  const ast = parse(source, { context: "declarationList" }) as SyntaxNode;
  const declarations: RichStyleDeclaration[] = [];
  ast.children?.forEach((node) => {
    if (
      node.type !== "Declaration" ||
      !node.value ||
      typeof node.value === "string" ||
      node.property === undefined
    )
      return;
    const decoded = decodeIdentifier(node.property);
    const property = decoded.startsWith("--") ? decoded : decoded.toLowerCase();
    const important =
      node.important === true ||
      (typeof node.important === "string" &&
        decodeIdentifier(node.important).toLowerCase() === "important");
    let deferred = property.startsWith("--");
    let invalidAngle = false;
    walk(node.value, (value: SyntaxNode) => {
      // The grammar matcher compares token spellings. Canonicalize escaped
      // identifiers without changing their decoded CSS meaning first.
      if ((value.type === "Identifier" || value.type === "Function") && value.name)
        value.name = encodeIdentifier(decodeIdentifier(value.name));
      if (value.type === "Dimension" && value.unit)
        value.unit = encodeIdentifier(decodeIdentifier(value.unit));
      if ((property === "font-style" || property === "font") && value.type === "Dimension") {
        const factor = propertyAt(
          { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 } as Record<string, number>,
          value.unit?.toLowerCase() ?? "",
        );
        if (factor !== undefined && Math.abs(Number(value.value) * factor) > 90)
          invalidAngle = true;
      }
      if (
        value.type === "Function" &&
        ["var", "env", "attr", "calc", "min", "max", "clamp"].includes(
          decodeIdentifier(value.name ?? "").toLowerCase(),
        )
      )
        deferred = true;
    });
    const hasInvalidAngle = () => invalidAngle;
    const isDeferred = () => deferred;
    const invalidPriority = !!node.important && !important;
    const validity =
      invalidPriority || (hasInvalidAngle() && !isDeferred())
        ? "invalid"
        : deferred
          ? "deferred"
          : matchProperty(property, node.value).error
            ? "invalid"
            : "valid";
    declarations.push(
      Object.freeze({ property, value: generate(node.value), important, validity }),
    );
  });
  return Object.freeze(declarations);
}

export type RichSpecifiedValue =
  | { readonly kind: "absent" }
  | { readonly kind: "value"; readonly declaration: RichStyleDeclaration }
  | {
      readonly kind: "unresolved";
      readonly declaration: RichStyleDeclaration;
      readonly reason: "context" | "shorthand";
    };

/** Select an inline declaration without pretending to compute CSS. Callers name
 * shorthands that reset their property (e.g. font for font-weight), so an
 * unexpanded shorthand cannot silently expose an older longhand value. */
export function richSpecifiedValue(
  declarations: readonly RichStyleDeclaration[],
  property: string,
  shorthands: readonly string[] = [],
): RichSpecifiedValue {
  let winner: RichStyleDeclaration | undefined;
  const allApplies =
    !property.startsWith("--") && property !== "direction" && property !== "unicode-bidi";
  for (const declaration of declarations) {
    if (
      declaration.validity === "invalid" ||
      (declaration.property !== property &&
        !shorthands.includes(declaration.property) &&
        !(allApplies && declaration.property === "all"))
    )
      continue;
    if (winner?.important && !declaration.important) continue;
    winner = declaration;
  }
  if (!winner) return { kind: "absent" };
  if (winner.property !== property)
    return { kind: "unresolved", declaration: winner, reason: "shorthand" };
  if (winner.validity === "deferred")
    return { kind: "unresolved", declaration: winner, reason: "context" };
  return { kind: "value", declaration: winner };
}

const fontComponents = [
  "font-style",
  "font-variant",
  "font-weight",
  "font-stretch",
  "font-size",
  "line-height",
  "font-family",
] as const;
const globalKeywords = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);

/** Expand the word-processor font components in source order. System fonts and
 * context expressions remain as font declarations until their context is known.
 * The original style attribute is never rewritten by this read-side projection. */
export function expandRichFontDeclarations(
  declarations: readonly RichStyleDeclaration[],
): readonly RichStyleDeclaration[] {
  return Object.freeze(
    declarations.flatMap((declaration) => {
      if (declaration.property !== "font" || declaration.validity !== "valid") return [declaration];
      const keyword = declaration.value.toLowerCase();
      if (globalKeywords.has(keyword))
        return fontComponents.map((property) =>
          Object.freeze({ ...declaration, property, value: keyword }),
        );
      const ast = parse(declaration.value, { context: "value" }) as SyntaxNode;
      const match = matchProperty("font", ast);
      const parts = new Map<string, string[]>();
      let family = false;
      ast.children?.forEach((node) => {
        const trace = match.getTrace(node) as { type: string; name: string }[] | null;
        let property = trace?.find(
          (item) => item.type === "Property" && item.name !== "font",
        )?.name;
        if (trace?.some((item) => item.type === "Type" && item.name === "font-variant-css2"))
          property = "font-variant";
        if (trace?.some((item) => item.type === "Type" && item.name === "font-width-css3"))
          property = "font-stretch";
        if (property === "font-family") family = true;
        // Commas in a family list belong to the enclosing font production.
        if (family) property = "font-family";
        if (property) parts.set(property, [...(parts.get(property) ?? []), generate(node)]);
      });
      if (!parts.has("font-size") || !parts.has("font-family")) return [declaration];
      return fontComponents.map((property) =>
        Object.freeze({
          ...declaration,
          property,
          value: parts.get(property)?.join(" ") ?? "normal",
        }),
      );
    }),
  );
}

export interface RichFontEmphasis {
  /** null means the value still requires context, never "normal". */
  readonly weight: number | null;
  readonly style: string | null;
}
export const initialRichFontEmphasis: RichFontEmphasis = Object.freeze({
  weight: 400,
  style: "normal",
});

/** Resolve inherited font weight/style after inline priority and shorthand
 * expansion. Defaults are the element's user-agent semantic-tag values before its
 * inline declarations (for example B's bolder UA default), not initial values. */
export function resolveRichFontEmphasis(
  parent: RichFontEmphasis,
  declarations: readonly RichStyleDeclaration[],
  defaults: RichFontEmphasis = parent,
  reverted: RichFontEmphasis = defaults,
): RichFontEmphasis {
  const expanded = expandRichFontDeclarations(declarations);
  const specified = (property: string) => {
    const result = richSpecifiedValue(expanded, property, ["font"]);
    if (result.kind === "absent") return { kind: "absent" as const };
    if (
      result.declaration.validity === "deferred" ||
      (result.kind === "unresolved" && result.declaration.property !== "all")
    )
      return { kind: "unresolved" as const };
    return { kind: "value" as const, value: result.declaration.value.toLowerCase() };
  };
  const weight = specified("font-weight"),
    style = specified("font-style");
  let resolvedWeight = defaults.weight,
    resolvedStyle = defaults.style;
  if (weight.kind === "unresolved") resolvedWeight = null;
  else if (weight.kind === "value") {
    const value = weight.value;
    if (value === "inherit" || value === "unset") resolvedWeight = parent.weight;
    else if (value === "initial" || value === "normal") resolvedWeight = 400;
    else if (value === "bold") resolvedWeight = 700;
    else if (value === "revert") resolvedWeight = reverted.weight;
    else if (value === "revert-layer") resolvedWeight = defaults.weight;
    else if (value === "bolder")
      resolvedWeight =
        parent.weight === null
          ? null
          : parent.weight < 350
            ? 400
            : parent.weight < 550
              ? 700
              : Math.max(900, parent.weight);
    else if (value === "lighter")
      resolvedWeight =
        parent.weight === null
          ? null
          : parent.weight < 550
            ? Math.min(100, parent.weight)
            : parent.weight < 750
              ? 400
              : 700;
    else resolvedWeight = Number(value);
  }
  if (style.kind === "unresolved") resolvedStyle = null;
  else if (style.kind === "value") {
    const value = style.value;
    if (value === "inherit" || value === "unset") resolvedStyle = parent.style;
    else if (value === "initial") resolvedStyle = "normal";
    else if (value === "revert") resolvedStyle = reverted.style;
    else if (value === "revert-layer") resolvedStyle = defaults.style;
    else resolvedStyle = value;
  }
  return Object.freeze({ weight: resolvedWeight, style: resolvedStyle });
}

/** Interpret persisted HTML formatting below the GUI boundary. The GUI document
 * owner supplies its structural node; it does not read raw CSS attributes. */
export function resolveRichElementFontEmphasis(
  parent: RichFontEmphasis,
  node: {
    readonly namespace: string | null;
    readonly tagName?: string;
    readonly attributes: Readonly<Record<string, string>>;
  },
): RichFontEmphasis {
  const tag = node.namespace === "http://www.w3.org/1999/xhtml" ? node.tagName : undefined;
  const declaration = (property: string, value: string): RichStyleDeclaration => ({
    property,
    value,
    important: false,
    validity: "valid",
  });
  const ua: RichStyleDeclaration[] = [];
  if (tag === "B" || tag === "STRONG") ua.push(declaration("font-weight", "bolder"));
  if (tag && /^(H[1-6]|TH)$/.test(tag)) ua.push(declaration("font-weight", "bold"));
  if (tag && ["I", "EM", "CITE", "DFN", "VAR", "ADDRESS"].includes(tag))
    ua.push(declaration("font-style", "italic"));
  const defaults = resolveRichFontEmphasis(parent, ua);
  // The word-processor profile's author rule is below inline declarations;
  // revert must still be able to return to the element's UA defaults.
  const profile = tag === "BLOCKQUOTE" ? [declaration("font-style", "italic")] : [];
  const style = node.attributes.style;
  return resolveRichFontEmphasis(
    parent,
    [...profile, ...(style ? parseRichStyle(style) : [])],
    defaults,
  );
}

export const richFontSizeKeywords: readonly string[] = Object.freeze([
  "x-small",
  "small",
  "medium",
  "large",
  "x-large",
  "xx-large",
  "xxx-large",
]);
const generics = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
]);
export function isRichGenericFontFamily(value: string): boolean {
  return generics.has(value.toLowerCase());
}
export function richFontChoiceValue(choice: unknown): {
  property: "family" | "size";
  value: string;
} {
  if (
    !choice ||
    typeof choice !== "object" ||
    Object.keys(choice).length !== 1 ||
    !("family" in choice || "size" in choice)
  )
    throw new Error("Invalid rich font choice");
  if ("family" in choice) {
    if (
      typeof choice.family !== "string" ||
      !choice.family.trim() ||
      Array.from(choice.family).some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      throw new Error("Invalid rich font family");
    const name = choice.family.trim();
    return {
      property: "family",
      value: isRichGenericFontFamily(name) ? name.toLowerCase() : JSON.stringify(name),
    };
  }
  if (
    !("size" in choice) ||
    typeof choice.size !== "number" ||
    !Number.isInteger(choice.size) ||
    choice.size < 1 ||
    choice.size > 7
  )
    throw new Error("Invalid rich font size");
  const value = richFontSizeKeywords[choice.size - 1];
  if (value === undefined) throw new Error("Invalid rich font size");
  return { property: "size", value };
}
export function richFontChoiceAttributes(choice: RichFontChoice): Readonly<Record<string, string>> {
  const { property, value } = richFontChoiceValue(choice);
  return { style: `font-${property}: ${value}` };
}

/** Explicit caret overrides are semantic commands; CSS serialization stays in
 * the renderer boundary. Omitted properties continue inheriting document style. */
export function richTypingFontAttributes(font: RichTypingFont): Readonly<Record<string, string>> {
  const declarations: string[] = [];
  if (font.bold !== undefined) declarations.push(`font-weight: ${font.bold ? "bold" : "normal"}`);
  if (font.italic !== undefined)
    declarations.push(`font-style: ${font.italic ? "italic" : "normal"}`);
  if (font.family !== undefined)
    declarations.push(`font-family: ${richFontChoiceValue({ family: font.family }).value}`);
  if (font.size !== undefined)
    declarations.push(`font-size: ${richFontChoiceValue({ size: font.size }).value}`);
  return {
    ...(declarations.length ? { style: declarations.join("; ") } : {}),
    ...(font.color !== undefined
      ? { [richTextColorAttribute]: richTextColorValue(font.color) }
      : {}),
  };
}

/** Browser-compatible emphasis command state. Unresolved CSS remains explicit. */
export function richFontMarkActive(
  font: RichFontEmphasis,
  mark: "bold" | "italic",
): boolean | null {
  if (mark === "bold") return font.weight === null ? null : font.weight >= 600;
  return font.style === null ? null : font.style !== "normal";
}

/** Set paragraph alignment while retaining unrelated declarations. Match an
 * existing inline priority so `all`/text-align !important cannot defeat it. */
export function richParagraphAlignmentAttributes(
  attributes: Readonly<Record<string, string>>,
  alignment: "left" | "center" | "right" | "justify",
): Readonly<Record<string, string>> {
  const source = propertyAt(attributes, "style") ?? "";
  const winner = richSpecifiedValue(parseRichStyle(source), "text-align");
  if (winner.kind === "value" && winner.declaration.value.toLowerCase() === alignment)
    return attributes;
  type Item = object;
  const ast = parse(source, { context: "declarationList" }) as SyntaxNode & {
    children: {
      forEach(callback: (node: SyntaxNode, item: Item) => void): void;
      remove(item: Item): void;
      appendData(node: SyntaxNode): void;
    };
  };
  const remove: Item[] = [];
  ast.children.forEach((node: SyntaxNode, item: Item) => {
    if (
      node.type === "Declaration" &&
      decodeIdentifier(node.property ?? "").toLowerCase() === "text-align"
    )
      remove.push(item);
  });
  for (const item of remove) ast.children.remove(item);
  const important = winner.kind !== "absent" && winner.declaration.important;
  ast.children.appendData(
    parse(`text-align:${alignment}${important ? "!important" : ""}`, {
      context: "declaration",
    }) as SyntaxNode,
  );
  return Object.freeze({ ...attributes, style: generate(ast) });
}

export interface RichParagraphContext {
  readonly alignment: string | null;
  readonly direction: string | null;
}

/** Resolve persisted paragraph CSS at the platform syntax boundary. */
export function resolveRichParagraphAttributes(
  parent: RichParagraphContext,
  attributes: Readonly<Record<string, string>>,
): RichParagraphContext {
  const declarations = parseRichStyle(propertyAt(attributes, "style") ?? "");
  const property = (
    name: "text-align" | "direction",
    inherited: string | null,
    initial: string,
    legacy?: string,
  ): string | null => {
    const specified = richSpecifiedValue(declarations, name);
    if (specified.kind === "absent") return legacy ?? inherited;
    const value = specified.declaration.value.toLowerCase();
    if (value === "inherit" || value === "unset") return inherited;
    if (value === "initial") return initial;
    if (specified.kind === "unresolved" || value === "revert" || value === "revert-layer")
      return null;
    return value;
  };
  const dir = propertyAt(attributes, "dir")?.toLowerCase();
  const align = propertyAt(attributes, "align")?.toLowerCase();
  const context = {
    direction: property(
      "direction",
      parent.direction,
      "ltr",
      dir === "auto" ? "auto" : dir === "rtl" || dir === "ltr" ? dir : undefined,
    ),
    alignment: property(
      "text-align",
      parent.alignment,
      "start",
      align && ["left", "center", "right", "justify"].includes(align) ? align : undefined,
    ),
  };
  return Object.freeze(context);
}

/** Lower resolved logical paragraph alignment to host-independent physical
 * geometry. Unknown direction/alignment must be resolved before native shaping. */
export function richParagraphLayoutStyle(context: RichParagraphContext): {
  readonly direction: "ltr" | "rtl";
  readonly align: "left" | "right" | "center" | "justify";
} {
  const direction = context.direction;
  if (direction !== "ltr" && direction !== "rtl")
    throw new Error("Rich paragraph direction requires document context");
  let align = context.alignment;
  if (align === "start") align = direction === "rtl" ? "right" : "left";
  else if (align === "end") align = direction === "rtl" ? "left" : "right";
  if (align !== "left" && align !== "right" && align !== "center" && align !== "justify")
    throw new Error("Rich paragraph alignment requires document context");
  return Object.freeze({ direction, align });
}

/** Persist object wrap controls without rewriting unrelated declarations. */
export function richEmbedLayoutAttributes(
  attributes: Readonly<Record<string, string>>,
  layout: "left" | "right" | "inline",
): Readonly<Record<string, string>> {
  if (!["left", "right", "inline"].includes(layout)) throw new Error("Invalid rich object layout");
  type Item = object;
  const ast = parse(propertyAt(attributes, "style") ?? "", {
    context: "declarationList",
  }) as SyntaxNode & {
    children: {
      forEach(callback: (node: SyntaxNode, item: Item) => void): void;
      remove(item: Item): void;
      appendData(node: SyntaxNode): void;
    };
  };
  const remove: Item[] = [];
  const properties = new Set([
    "float",
    "margin",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
  ]);
  ast.children.forEach((node: SyntaxNode, item: Item) => {
    if (
      node.type === "Declaration" &&
      properties.has(decodeIdentifier(node.property ?? "").toLowerCase())
    )
      remove.push(item);
  });
  for (const item of remove) ast.children.remove(item);
  if (layout !== "inline") {
    ast.children.appendData(parse(`float:${layout}`, { context: "declaration" }) as SyntaxNode);
    ast.children.appendData(
      parse(`margin:${layout === "left" ? "0 12px 8px 0" : "0 0 8px 12px"}`, {
        context: "declaration",
      }) as SyntaxNode,
    );
  }
  const style = generate(ast);
  const result = { ...attributes };
  if (style) result.style = style;
  else delete result.style;
  return result.style === attributes.style ? attributes : Object.freeze(result);
}
