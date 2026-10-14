const WORD_CHARACTER = /[A-Za-z'-]/;

/** The word around `index` in `text` — letters, apostrophes and hyphens,
 *  trimmed of leading and trailing apostrophes and hyphens — or "" when
 *  nothing word-shaped touches it. `index` is a caret offset: the run grows
 *  left from the character before it and right from the one at it. Both
 *  renderers' double-click word lookup (`Widget.onWordDoubleClick`) use it.
 *  Latin letters only; words in other scripts read as "". */
export function wordAround(text: string, index: number): string {
  const isWord = (c: string | undefined) => c !== undefined && WORD_CHARACTER.test(c);
  let start = Math.max(0, Math.min(index, text.length));
  let end = start;
  while (start > 0 && isWord(text[start - 1])) start--;
  while (end < text.length && isWord(text[end])) end++;
  return text.slice(start, end).replace(/^['-]+|['-]+$/g, "");
}
