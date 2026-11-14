import { requiredValue } from "./invariant.ts";
import type { EditingSelection } from "./editing-session-contract.ts";

/** Literal search uses the previous editor's Unicode compatibility normalization
 * while returning offsets into the unchanged UTF-16 document. KMP keeps repeated
 * prefixes linear; only query-sized offset storage is retained. */
export function* editorOccurrences(text: string, query: string, from = 0, to = text.length) {
  const needle = query.normalize("NFKD");
  if (!needle) return;
  const prefix = new Uint32Array(needle.length);
  for (let i = 1, matched = 0; i < needle.length; i++) {
    while (matched && needle[i] !== needle[matched]) matched = prefix[matched - 1];
    if (needle[i] === needle[matched]) matched++;
    prefix[i] = matched;
  }
  const starts = new Float64Array(needle.length);
  let matched = 0,
    count = 0;
  for (let offset = from; offset < to; ) {
    const start = offset;
    const point = String.fromCodePoint(
      requiredValue(
        text.codePointAt(offset),
        "editor-occurrences.ts: expected text.codePointAt(offset)",
      ),
    );
    offset += point.length;
    if (offset > to) break;
    const normalized = point.normalize("NFKD");
    for (let i = 0; i < normalized.length; i++) {
      starts[count % needle.length] = start;
      while (matched && normalized[i] !== needle[matched]) matched = prefix[matched - 1];
      if (normalized[i] === needle[matched]) matched++;
      count++;
      if (matched === needle.length) {
        yield { from: starts[(count - needle.length) % needle.length], to: offset };
        matched = 0;
        // One match consumes the original code point, even if its normalization
        // expands (for example a ligature). Never select a byte range twice.
        break;
      }
    }
  }
}

export function selectEditorOccurrences(
  text: string,
  ranges: readonly EditingSelection[],
  primary: number,
  wordAt: (offset: number) => { from: number; to: number } | null,
  all: boolean,
): { ranges: readonly EditingSelection[]; primary: number; reveal?: number } | null {
  const bounds = ranges.map((r) => ({
    from: Math.min(r.anchor, r.focus),
    to: Math.max(r.anchor, r.focus),
  }));
  if (all && (ranges.length !== 1 || bounds[0].from === bounds[0].to)) return null;
  if (bounds.some((r) => r.from === r.to)) {
    const words = ranges.map((r) => {
      const word = wordAt(r.focus);
      return word ? { anchor: word.from, focus: word.to } : { anchor: r.focus, focus: r.focus };
    });
    return words.some((r, i) => r.anchor !== ranges[i].anchor || r.focus !== ranges[i].focus)
      ? { ranges: words, primary }
      : null;
  }
  const query = text.slice(bounds[0].from, bounds[0].to);
  if (bounds.some((r) => text.slice(r.from, r.to) !== query)) return null;
  if (all) {
    const matches: EditingSelection[] = [];
    let main = 0;
    for (const match of editorOccurrences(text, query)) {
      // Same selection-count guard as the prior search keymap.
      if (matches.length > 1000) return null;
      if (match.from === bounds[primary].from) main = matches.length;
      matches.push({ anchor: match.from, focus: match.to });
    }
    return matches.length ? { ranges: matches, primary: main } : null;
  }
  const main = bounds[primary],
    word = wordAt(ranges[primary].focus);
  const wholeWord = word?.from === main.from && word.to === main.to;
  const last = bounds[bounds.length - 1];
  for (const [from, to] of [
    [last.to, text.length],
    [0, Math.max(0, last.from - 1)],
  ]) {
    for (const match of editorOccurrences(text, query, from, to)) {
      if (bounds.some((r) => r.from === match.from)) continue;
      const foundWord = wholeWord ? wordAt(match.from) : null;
      if (wholeWord && (foundWord?.from !== match.from || foundWord.to !== match.to)) continue;
      return {
        ranges: [...ranges, { anchor: match.from, focus: match.to }],
        primary,
        reveal: match.to,
      };
    }
  }
  return null;
}
