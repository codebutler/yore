import { requiredValue as checkedInvariant } from "../required-value.ts";
/** True when `prefix` (a line's text up to the caret) ends inside a string
 *  literal or a line comment. Deliberately a per-line scan and not a syntax
 *  tree walk. Known gaps:
 *  block comments and Wren's triple-quoted raw strings spanning lines. */
export function inLiteralOrComment(prefix: string): boolean {
  let inString = false;
  for (let i = 0; i < prefix.length; i++) {
    const ch = prefix[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "/" && prefix[i + 1] === "/") {
      return true;
    }
  }
  return inString;
}

const KEYWORDS = new Set(
  "as break class construct continue else false for foreign if import in is null return static super this true var while".split(
    " ",
  ),
);

/** The expression at `index` of `text` (one line): a name, or a dotted chain
 *  of names ending with the word at `index` — what a data tip evaluates.
 *  `this.x` and `_field` count; keywords, numbers, strings and comments do
 *  not. Returns its [start, end) in the line. Exported for tests. */
export function expressionAt(text: string, index: number): { start: number; end: number } | null {
  const word = /[A-Za-z0-9_]/;
  if (!word.test(text[index] ?? "")) {
    if (!word.test(text[index - 1] ?? "")) return null;
    index--;
  }
  let end = index;
  while (word.test(text[end] ?? "")) end++;
  let start = index;
  for (;;) {
    while (start > 0 && word.test(checkedInvariant(text[start - 1], "required text[start - 1]")))
      start--;
    // Take the name before a dot, as long as one is there — through its
    // subscripts (`list[0].name`).
    if (text[start - 1] === "." && text[start - 2] !== ".") {
      let k = start - 2;
      while (text[k] === "]") {
        let depth = 0;
        let open = -1;
        for (let j = k; j >= 0; j--) {
          if (text[j] === "]") depth++;
          else if (text[j] === "[" && --depth === 0) {
            open = j;
            break;
          }
        }
        if (open < 0) break;
        k = open - 1;
      }
      if (word.test(text[k] ?? "")) {
        start = k + 1;
        continue;
      }
    }
    break;
  }
  const expression = text.slice(start, end);
  if (!/^[A-Za-z_]\w*(\[[^\]]*\])*(\.[A-Za-z_]\w*(\[[^\]]*\])*)*$/.test(expression)) return null;
  if (KEYWORDS.has(expression) && expression !== "this") return null;
  if (inLiteralOrComment(text.slice(0, start))) return null;
  return { start, end };
}
