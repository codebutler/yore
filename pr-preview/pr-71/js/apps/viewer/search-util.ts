// Pure, browser-free find-in-document helpers for the Viewer (ported verbatim
// from v1 legacy/apps/viewer/viewer-util.js:46-71). No pdf.js / DOM imports, so
// it unit-tests under `bun test`. The page text these operate on comes from the
// PdfView controller's pageText(idx); the DOM highlighter (wrapping matches in
// the text layer) is the find-UI slice that builds on this.

/**
 * All (case-insensitive) occurrence start-indices of `query` in `text`.
 * Non-overlapping, left-to-right — the same order the DOM highlighter walks the
 * rendered text layer, so the k-th hit lines up across both.
 */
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

export interface Snippet {
  before: string;
  match: string;
  after: string;
}

/**
 * A short before/match/after window around a match, for the results list.
 * Collapses runs of whitespace and adds ellipses when the context is cut.
 */
export function snippet(text: string, at: number, len: number, ctx = 32): Snippet {
  const clean = (s: string): string => s.replace(/\s+/g, " ");
  const beforeRaw = text.slice(Math.max(0, at - ctx), at);
  const matchRaw = text.slice(at, at + len);
  const afterRaw = text.slice(at + len, at + len + ctx);
  return {
    before: (at - ctx > 0 ? "…" : "") + clean(beforeRaw),
    match: clean(matchRaw),
    after: clean(afterRaw) + (at + len + ctx < text.length ? "…" : ""),
  };
}
