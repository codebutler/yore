/** Public entry.mjs surface of the pinned css-tree 3.2.1 bundle.
 * AST projections live with their consumers; parser results cross that boundary
 * as unknown. Matcher errors and traces follow lexer/Lexer.js and lexer/trace.js.
 */
export interface CssNode {
  type: string;
}
export interface MatchTrace {
  type: "Type" | "Property" | "Keyword";
  name: string;
}
export interface PropertyMatch {
  error: Error | null;
  getTrace(node: CssNode): MatchTrace[] | null;
}
export function parse(
  source: string,
  options?: { context?: string; parseCustomProperty?: boolean },
): unknown;
export function generate(node: CssNode): string;
export function walk(node: CssNode, visit: (node: CssNode) => void): void;
export function decodeIdentifier(value: string): string;
export function encodeIdentifier(value: string): string;
export function matchProperty(property: string, value: string | CssNode): PropertyMatch;
