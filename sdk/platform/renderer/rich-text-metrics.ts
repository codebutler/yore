import { propertyAt } from "../../std/record.ts";
import { parse, decodeIdentifier } from "../../../vendor/css-parser/css-parser.mjs";
import {
  expandRichFontDeclarations,
  richSpecifiedValue,
  type RichStyleDeclaration,
} from "./rich-text-style.ts";

export type RichAbsoluteSize =
  | "xx-small"
  | "x-small"
  | "small"
  | "medium"
  | "large"
  | "x-large"
  | "xx-large"
  | "xxx-large";
export interface RichTextMetrics {
  readonly size: number;
  /** Unitless line height remains a multiplier when inherited. Computed
   * percentages and lengths retain their pixel value in descendants. */
  readonly lineHeight: "normal" | number | { readonly unit: "px"; readonly value: number };
}
export interface RichMetricEnvironment {
  readonly rootSize: number;
  /** Host-resolved absolute-size ladder, independent of the element's size. */
  readonly absoluteSizes: Readonly<Record<RichAbsoluteSize, number>>;
}
interface ValueNode {
  readonly type: string;
  readonly value?: string;
  readonly name?: string;
  readonly unit?: string;
  readonly children?: { forEach(fn: (node: ValueNode) => void): void };
}

function scalar(value: string): { value: number; unit: string } | null {
  const nodes: ValueNode[] = [];
  (parse(value, { context: "value" }) as ValueNode).children?.forEach((node) => nodes.push(node));
  if (nodes.length !== 1) return null;
  const node = nodes[0];
  if (!node) return null;
  if (!["Dimension", "Percentage", "Number"].includes(node.type)) return null;
  const numeric = Number(node.value);
  if (!Number.isFinite(numeric)) return null;
  return {
    value: numeric,
    unit: node.type === "Percentage" ? "%" : decodeIdentifier(node.unit ?? "").toLowerCase(),
  };
}

function pixels(value: string, relative: number, root: number): number | null {
  const token = scalar(value);
  if (!token) return null;
  const factors: Readonly<Record<string, number>> = {
    px: 1,
    pt: 96 / 72,
    pc: 16,
    in: 96,
    cm: 96 / 2.54,
    mm: 96 / 25.4,
    q: 96 / 101.6,
    em: relative,
    rem: root,
    "%": relative / 100,
  };
  const factor = propertyAt(factors, token.unit);
  if (factor !== undefined) return token.value * factor;
  return token.unit === "" && token.value === 0 ? 0 : null;
}

/** Resolve inherited rich-document metrics without asking a browser to mutate
 * or reinterpret the admitted tree. Profile and reverted-origin defaults are
 * explicit inputs: inline `revert` must not be confused with inheritance.
 * Deferred expressions and font-relative metrics require additional host
 * context and reject here; unknown never means the default font size. */
export function resolveRichTextMetrics(
  parent: RichTextMetrics,
  declarations: readonly RichStyleDeclaration[],
  environment: RichMetricEnvironment,
  defaults: RichTextMetrics = parent,
  reverted: RichTextMetrics = defaults,
): RichTextMetrics {
  const expanded = expandRichFontDeclarations(declarations);
  const specified = (property: string): string | null => {
    const winner = richSpecifiedValue(expanded, property, ["font"]);
    if (winner.kind === "absent") return null;
    if (
      winner.declaration.validity === "deferred" ||
      (winner.kind === "unresolved" && winner.declaration.property !== "all")
    )
      throw new Error(`Unresolved rich ${property}: ${winner.declaration.value}`);
    return winner.declaration.value.toLowerCase();
  };
  const sizeValue = specified("font-size");
  let size: number | null = defaults.size;
  if (sizeValue === "inherit" || sizeValue === "unset") size = parent.size;
  else if (sizeValue === "initial") size = environment.absoluteSizes.medium;
  else if (sizeValue === "revert") size = reverted.size;
  else if (sizeValue === "revert-layer") size = defaults.size;
  else if (sizeValue === "larger") size = parent.size * 1.2;
  else if (sizeValue === "smaller") size = parent.size / 1.2;
  else if (sizeValue !== null)
    size = Object.hasOwn(environment.absoluteSizes, sizeValue)
      ? environment.absoluteSizes[sizeValue as RichAbsoluteSize]
      : pixels(sizeValue, parent.size, environment.rootSize);
  if (size === null || !Number.isFinite(size) || size <= 0)
    throw new Error(`Unresolved or unsupported rich font-size: ${String(sizeValue)}`);

  const lineValue = specified("line-height");
  let lineHeight = defaults.lineHeight;
  if (lineValue === "inherit" || lineValue === "unset") lineHeight = parent.lineHeight;
  else if (lineValue === "initial" || lineValue === "normal") lineHeight = "normal";
  else if (lineValue === "revert") lineHeight = reverted.lineHeight;
  else if (lineValue === "revert-layer") lineHeight = defaults.lineHeight;
  else if (lineValue !== null) {
    const token = scalar(lineValue);
    if (token?.unit === "" && token.value >= 0) lineHeight = token.value;
    else {
      const value = pixels(lineValue, size, environment.rootSize);
      if (value === null || !Number.isFinite(value) || value < 0)
        throw new Error(`Unresolved or unsupported rich line-height: ${lineValue}`);
      lineHeight = Object.freeze({ unit: "px", value });
    }
  }
  const height =
    typeof lineHeight === "number"
      ? lineHeight
      : typeof lineHeight === "object"
        ? lineHeight.value
        : null;
  if (height !== null && (!Number.isFinite(height) || height < 0))
    throw new Error("Unresolved or unsupported rich line-height context");
  return Object.freeze({ size, lineHeight });
}
