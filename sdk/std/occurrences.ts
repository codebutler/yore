// Finding a string in text — pure, bun-tested (occurrences.test.ts). A PDF's
// Find (sdk/platform/vendors/pdfjs.ts) lists each match with the text around
// it and marks the same matches in the page's text layer, so both walk the
// text with `findMatches`, in the same order.

/** The text around one match, for a list of results. */
export interface Snippet {
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

/** Where `query` starts in `text`: case ignored, left to right, never
 *  overlapping (`"aaaa"` holds `"aa"` at 0 and 2). Nothing for an empty
 *  text or query. */
export function findMatches(text: string, query: string): number[] {
  const out: number[] = [];
  if (!text || !query) return out;
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  let i = hay.indexOf(needle);
  while (i !== -1) {
    out.push(i);
    i = hay.indexOf(needle, i + needle.length);
  }
  return out;
}

/** The match of `len` characters at `at`, with up to `context` characters
 *  each side: whitespace runs read as one space, and "…" says the text goes
 *  on. */
export function snippet(text: string, at: number, len: number, context = 32): Snippet {
  const clean = (s: string) => s.replace(/\s+/g, " ");
  return {
    before: (at - context > 0 ? "…" : "") + clean(text.slice(Math.max(0, at - context), at)),
    match: clean(text.slice(at, at + len)),
    after:
      clean(text.slice(at + len, at + len + context)) +
      (at + len + context < text.length ? "…" : ""),
  };
}
