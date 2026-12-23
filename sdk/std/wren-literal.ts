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
