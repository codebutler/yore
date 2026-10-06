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
        const factor = (
          { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 } as Record<string, number>
        )[value.unit?.toLowerCase() ?? ""];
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
    const invalidPriority = !!node.important && !important;
    const validity =
      invalidPriority || (invalidAngle && !deferred)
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
