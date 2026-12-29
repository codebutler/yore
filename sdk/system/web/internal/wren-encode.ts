// Pure encoders that turn JS request/store data into the Wren source the page
// renderer (render.ts) runs ahead of a page's scripts. Kept leaf (no VM, no
// storage, no DOM) so it imports cleanly under `bun test`.
import { wrenString } from "../../../std/wren-literal.ts";

/** Entries one list of a prime holds: a function's constants are limited. */
const MOST_ENTRIES = 1000;

/** `s` as a Wren string literal (std/wren-literal). Half a surrogate pair is no
 *  text: Wren takes it for one character, and it comes back as three. */
export function wrenStrExpr(s: unknown) {
  return wrenString(String(s).replace(/\p{Surrogate}/gu, "\ufffd"));
}

// A single value → Wren source. Finite numbers and booleans become literals
// of their own; everything else is text.
export function wrenValueExpr(v: unknown) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v == null) return "null";
  return wrenStrExpr(v);
}

// A {key,value} object → two parallel Wren list expressions of equal length
// ({ keys, vals }), so the runtime can zip them into a map.
export function wrenKeysVals(obj: object | null | undefined) {
  const keys = [];
  const vals = [];
  for (const [k, v] of Object.entries(obj || {})) {
    keys.push(wrenStrExpr(k));
    vals.push(wrenValueExpr(v));
  }
  return { keys: "[" + keys.join(",") + "]", vals: "[" + vals.join(",") + "]" };
}

/** Lines that give `target.prime(keys, vals)` all of `obj`, however much it
 *  is: each part in a function of its own. */
export function wrenPrime(target: string, obj: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(obj);
  const lines = [];
  for (let i = 0; i < entries.length; i += MOST_ENTRIES) {
    const part = wrenKeysVals(Object.fromEntries(entries.slice(i, i + MOST_ENTRIES)));
    lines.push(`Fn.new { ${target}.prime(${part.keys}, ${part.vals}) }.call()\n`);
  }
  return lines.join("");
}
