// Drops non-JSONable values (DOM nodes, functions, cycles) so a value
// can cross any JSON boundary (Wren stdlib bridge, Butler tool result)
// without exploding. Used as a `serialize:` hook on createAppDispatcher
// and by Butler's tell_app to keep tool results LLM-friendly.

function jsonReplacer(_key: any, value: { toString: () => any; }) {
  if (value == null) return value;
  if (typeof Element !== "undefined" && value instanceof Element) return undefined;
  if (typeof Node !== "undefined" && value instanceof Node) return undefined;
  if (typeof value === "function") return undefined;
  if (typeof value === "bigint") return value.toString();
  return value;
}

export function safeJsonable(value: any) {
  try {
    return JSON.parse(JSON.stringify(value, jsonReplacer));
  } catch {
    return null;
  }
}
