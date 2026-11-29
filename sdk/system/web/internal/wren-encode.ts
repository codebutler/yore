// Pure encoders that turn JS request/store data into Wren source the page
// renderer (render.js) injects ahead of a `<?wren ?>` block. Kept leaf +
// dependency-light (no VM, no storage, no DOM) so it imports cleanly under
// `bun test`.
//
// The one hard rule these enforce: untrusted strings are emitted as
// code-point lists decoded at runtime (`Dec.s([…])`), never as Wren string
// literals. Wren treats every '%' in a string literal as the start of
// `%( … )` interpolation — there is no valid literal form for a bare '%' —
// so building literals from untrusted text could both break rendering and
// (via `%(expr)`) execute injected code. Code points sidestep lexing
// entirely: any character, including '%', '"', '(', and newlines, is safe.

// `s` → a `Dec.s([…])` expression that rebuilds the string at runtime.
export function wrenStrExpr(s: unknown) {
  const codes = [];
  for (const ch of String(s)) codes.push(ch.codePointAt(0));
  return "Dec.s([" + codes.join(",") + "])";
}

// A single value → Wren source. Finite numbers and booleans become literals
// (cheap + readable); everything else goes through the code-point path.
export function wrenValueExpr(v: unknown) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v == null) return "null";
  return wrenStrExpr(v);
}

// A {key,value} object → two parallel Wren list expressions of equal length
// ({ keys, vals }), so the runtime can zip them into a map. Keys always go
// through the code-point path (query-param names are caller-supplied).
export function wrenKeysVals(obj: object | null | undefined) {
  const keys = [];
  const vals = [];
  for (const [k, v] of Object.entries(obj || {})) {
    keys.push(wrenStrExpr(k));
    vals.push(wrenValueExpr(v));
  }
  return { keys: "[" + keys.join(",") + "]", vals: "[" + vals.join(",") + "]" };
}
