// Drops non-JSONable values (DOM nodes, functions, cycles) so a value
// can cross any JSON boundary (Wren stdlib bridge, Butler tool result)
// without exploding. Used as a `serialize:` hook on createAppDispatcher
// and by Butler's tell_app to keep tool results LLM-friendly.

import { isDocumentNode } from "../../../platform/serialization.ts";
import type { JsonValue } from "../../../std/json-value.ts";

function jsonReplacer(_key: string, value: unknown) {
  if (value == null) return value;
  if (typeof value === "object" && isDocumentNode(value)) return undefined;
  if (typeof value === "function") return undefined;
  if (typeof value === "bigint") return value.toString();
  return value;
}

export function safeJsonable(value: unknown) {
  try {
    // The native JSON round trip proves JSON grammar, not an application schema.
    // Avoid an additional recursive walk that could reject deeply nested valid JSON.
    return JSON.parse(JSON.stringify(value, jsonReplacer)) as JsonValue;
  } catch {
    return null;
  }
}
