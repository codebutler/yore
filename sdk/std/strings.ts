/**
 * Unicode case conversion and glob pattern matching shared by Wren programs and TypeScript apps.
 *
 * @example
 * ```wren
 * import "std/strings" for Strings
 * System.print(Strings.upcase("café")) //> CAFÉ
 * System.print(Strings.downcase("HELLO")) //> hello
 * System.print(Strings.globMatch("report.wren", "*.wren")) //> true
 * ```
 *
 * @example
 * ```ts
 * import { downcase, globMatch, upcase } from "../../sdk/std/strings.ts";
 * upcase("café"); // "CAFÉ"
 * downcase("HELLO"); // "hello"
 * globMatch("report.wren", "*.wren"); // true
 * ```
 *
 * @wren-service
 * @wren-thread vm
 */

/**
 * Converts `text` to uppercase using Unicode case mapping.
 *
 * @example
 * ```wren
 * import "std/strings" for Strings
 * System.print(Strings.upcase("hello, world!")) //> HELLO, WORLD!
 * ```
 *
 * @example
 * ```ts
 * import { upcase } from "../../sdk/std/strings.ts";
 * upcase("hello, world!"); // "HELLO, WORLD!"
 * ```
 */
export function upcase(text: string): string {
  return text.toUpperCase();
}

/**
 * Converts `text` to lowercase using Unicode case mapping.
 *
 * @example
 * ```wren
 * import "std/strings" for Strings
 * System.print(Strings.downcase("Hello, World!")) //> hello, world!
 * ```
 *
 * @example
 * ```ts
 * import { downcase } from "../../sdk/std/strings.ts";
 * downcase("Hello, World!"); // "hello, world!"
 * ```
 */
export function downcase(text: string): string {
  return text.toLowerCase();
}

function matchAtom(s: readonly string[], si: number, p: readonly string[], pi: number): number {
  const ch = p[pi];
  const target = s[si];
  if (ch === undefined || target === undefined) return -1;
  if (ch === "?") return pi + 1;
  if (ch === "\\") {
    if (pi + 1 >= p.length) return target === "\\" ? pi + 1 : -1;
    return target === p[pi + 1] ? pi + 2 : -1;
  }
  if (ch === "[") {
    let i = pi + 1;
    let matched = false;
    const targetCode = target.codePointAt(0);
    if (targetCode === undefined) return -1;
    while (i < p.length && p[i] !== "]") {
      let startChar = p[i];
      if (startChar === "\\" && i + 1 < p.length) {
        startChar = p[i + 1];
        i += 2;
      } else {
        i++;
      }
      if (startChar === undefined) return -1;
      if (i < p.length && p[i] === "-" && i + 1 < p.length && p[i + 1] !== "]") {
        i++;
        let endChar = p[i];
        if (endChar === "\\" && i + 1 < p.length) {
          endChar = p[i + 1];
          i += 2;
        } else {
          i++;
        }
        const lo = startChar.codePointAt(0);
        const hi = endChar?.codePointAt(0);
        if (lo !== undefined && hi !== undefined) {
          const min = Math.min(lo, hi);
          const max = Math.max(lo, hi);
          if (targetCode >= min && targetCode <= max) matched = true;
        }
      } else if (target === startChar) {
        matched = true;
      }
    }
    if (i >= p.length || p[i] !== "]") return -1;
    return matched ? i + 1 : -1;
  }
  return target === ch ? pi + 1 : -1;
}

/**
 * Whether `text` matches the Tcl-style glob `pattern`.
 *
 * Supports `*` (any sequence of characters), `?` (any single character),
 * `[abc]` / `[a-z]` character classes, and `\x` escapes for literal matching.
 *
 * @example
 * ```wren
 * import "std/strings" for Strings
 * System.print(Strings.globMatch("notes.txt", "*.txt")) //> true
 * System.print(Strings.globMatch("item3", "item[0-9]")) //> true
 * ```
 *
 * @example
 * ```ts
 * import { globMatch } from "../../sdk/std/strings.ts";
 * globMatch("notes.txt", "*.txt"); // true
 * globMatch("item3", "item[0-9]"); // true
 * ```
 */
export function globMatch(text: string, pattern: string): boolean {
  const s = Array.from(text);
  const p = Array.from(pattern);
  let si = 0;
  let pi = 0;
  let starPi = -1;
  let starSi = 0;

  while (si < s.length) {
    if (pi < p.length && p[pi] === "*") {
      while (pi < p.length && p[pi] === "*") pi++;
      if (pi === p.length) return true;
      starPi = pi;
      starSi = si;
      continue;
    }
    if (pi < p.length) {
      const nextPi = matchAtom(s, si, p, pi);
      if (nextPi >= 0) {
        si++;
        pi = nextPi;
        continue;
      }
    }
    if (starPi >= 0) {
      starSi++;
      si = starSi;
      pi = starPi;
      continue;
    }
    return false;
  }

  while (pi < p.length && p[pi] === "*") pi++;
  return pi === p.length;
}
