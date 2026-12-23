// The one way a string becomes Wren source. A value a program is given is
// better handed over as data (a host call's answer, a block's argument); where
// it has to be spelled in source, it is spelled here. JSON's quoting is not
// enough: Wren interpolates `%(…)` in a string literal, so a file name, an app
// name or a rule's message could run code, and a lone `%` does not compile.

/**
 * `text` as a Wren string literal, quotes included. Every character stands
 * for itself: quotes, backslashes and controls are escaped, and so is `%`,
 * which Wren would interpolate.
 *
 * @example
 * ```ts
 * import { wrenString } from "../../sdk/std/wren-literal.ts";
 *
 * const line = `System.print(${wrenString("50% off")})`; // System.print("50\% off")
 * ```
 */
export function wrenString(text: string): string {
  // JSON's escapes (\" \\ \b \f \n \r \t \uXXXX) are all Wren's too.
  return JSON.stringify(text).replace(/%/g, "\\%");
}

/** Wren's reserved words: no name in a program may be one. */
export const WREN_KEYWORDS: ReadonlySet<string> = new Set([
  "as",
  "break",
  "class",
  "construct",
  "continue",
  "else",
  "false",
  "for",
  "foreign",
  "if",
  "import",
  "in",
  "is",
  "null",
  "return",
  "static",
  "super",
  "this",
  "true",
  "var",
  "while",
]);

/** The classes of Wren's core: every module has them, so a second one of the
 *  name does not compile (wren-literal.test.ts holds the list to the VM's). */
const WREN_CORE_CLASSES: ReadonlySet<string> = new Set([
  "Bool",
  "Class",
  "ClassAttributes",
  "Fiber",
  "Fn",
  "List",
  "Map",
  "MapEntry",
  "MapKeySequence",
  "MapSequence",
  "MapValueSequence",
  "Null",
  "Num",
  "Object",
  "Range",
  "Sequence",
  "SkipSequence",
  "String",
  "StringByteSequence",
  "StringCodePointSequence",
  "System",
  "TakeSequence",
  "WhereSequence",
]);

/** Whether `text` can stand where a Wren program has a name: the shape, the
 *  reserved words and the compiler's longest name (64). Text from a file is
 *  written into source as a name only when this says so; as anything else it
 *  is `wrenString`. */
export function isWrenName(text: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(text) && !WREN_KEYWORDS.has(text);
}

/** Whether a module can declare a class called `text`. */
export function isWrenClassName(text: string): boolean {
  return isWrenName(text) && /^[A-Z]/.test(text) && !WREN_CORE_CLASSES.has(text);
}
