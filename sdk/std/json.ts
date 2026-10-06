// JSON text to values and back, with each value typed as a `JsonValue`
// (what JSON can carry: objects, arrays, strings, numbers, booleans, null)
// so a caller says what crossed instead of casting.
//
// In Wren it is `import "std/json" for JSON`, written in Wren itself
// (sdk/std/json.wren); HAND_WRITTEN_TWINS in sdk/wren/reference.ts joins
// the two in Help.

import type { JsonValue } from "./json-value.ts";

/**
 * Reads JSON text into a value: objects, arrays, strings, numbers, booleans
 * and null. Throws a SyntaxError when the text is not JSON.
 *
 * @example
 * ```ts
 * import { parse } from "../../sdk/std/json.ts";
 * const settings = parse('{"size": 14}'); // { size: 14 }
 * ```
 */
export function parse(text: string): JsonValue {
  return JSON.parse(text) as JsonValue;
}

/**
 * Writes a value as compact JSON text.
 *
 * @example
 * ```ts
 * import { stringify } from "../../sdk/std/json.ts";
 * stringify({ size: 14 }); // '{"size":14}'
 * ```
 */
export function stringify(value: JsonValue): string {
  return JSON.stringify(value);
}
