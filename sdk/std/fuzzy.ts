// Fuzzy matching for quick-open lists — pure, bun-tested (fuzzy.test.ts).
// A query matches a text when its characters appear in it in order, case
// ignored; the score rewards what a person typing a name means: characters
// at word starts (`gtd` → getThemeData, `NH` → newHandler), runs of
// consecutive characters, a match at the very start, and short texts. A query
// found whole, as one run (`dancer` in "Fractical_dancer"), ranks above every
// scattered match however many word starts those hit. The matched characters
// come back so a list can mark them.

import { requiredItem } from "./array.ts";

export interface FuzzyMatch {
  readonly score: number;
  /** Indexes into the text of the characters the query matched, in order. */
  readonly marks: readonly number[];
}

function requiredChar(text: string, index: number): string {
  if (index < 0 || index >= text.length)
    throw new Error(`Fuzzy text index invariant failed at ${String(index)}.`);
  return text.charAt(index);
}

/** Whether `text[i]` starts a word: the first character, one after `_`,
 *  `.`, space or `-`, a capital after a lowercase letter, a digit run. */
function wordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = requiredChar(text, i - 1);
  const ch = requiredChar(text, i);
  if (prev === "_" || prev === "." || prev === " " || prev === "-" || prev === "/") return true;
  if (/[A-Z]/.test(ch) && /[a-z0-9]/.test(prev)) return true;
  return /[0-9]/.test(ch) && !/[0-9]/.test(prev);
}

/** What a match found as one run of the text scores above any scattered
 *  match, so a typed word always beats letters strewn across word starts. */
const RUN_TIER = 100;

/** The query as one run of the text: the occurrence at a word start, else
 *  the first; null when the text does not contain it. */
function runMatch(q: string, lq: string, text: string, lt: string): FuzzyMatch | null {
  let at = -1;
  for (let i = lt.indexOf(lq); i >= 0; i = lt.indexOf(lq, i + 1)) {
    if (at < 0) at = i;
    if (wordStart(text, i)) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const m = q.length;
  let score = RUN_TIER + m * 6 - 5 - Math.min(at, 10) * 0.2;
  if (wordStart(text, at)) score += 8;
  if (at === 0) score += 6;
  for (let i = 0; i < m; i++) if (requiredChar(text, at + i) === requiredChar(q, i)) score += 0.5;
  return { score, marks: Array.from({ length: m }, (_, i) => at + i) };
}

/** How well `query` matches `text`, or null when it does not. An empty
 *  query matches everything with score 0. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, "");
  if (!q) return { score: 0, marks: [] };
  const m = q.length;
  const n = text.length;
  if (m > n) return null;
  const lq = q.toLowerCase();
  const lt = text.toLowerCase();
  const exact = lt === lq ? 20 : 0;
  const run = runMatch(q, lq, text, lt);
  // Shorter texts first among equals; an exact name wins outright.
  if (run) return { score: run.score + exact - n * 0.05, marks: run.marks };
  // Quick reject: not a subsequence.
  for (let i = 0, j = 0; i < m; i++, j++) {
    j = lt.indexOf(requiredChar(lq, i), j);
    if (j < 0) return null;
  }
  // best[i][j]: the best score with query[i] matched at text[j]; from[i][j]
  // the position query[i-1] was matched at.
  const NONE = -Infinity;
  const best: number[][] = [];
  const from: number[][] = [];
  for (let i = 0; i < m; i++) {
    best.push(Array.from({ length: n }, () => NONE));
    from.push(Array.from({ length: n }, () => -1));
    for (let j = i; j < n; j++) {
      if (requiredChar(lt, j) !== requiredChar(lq, i)) continue;
      let own = 1;
      if (wordStart(text, j)) own += 8;
      if (requiredChar(text, j) === requiredChar(q, i)) own += 0.5;
      if (i === 0) {
        requiredItem(best, i)[j] = own + (j === 0 ? 6 : 0) - Math.min(j, 10) * 0.2;
        continue;
      }
      for (let k = i - 1; k < j; k++) {
        const prev = requiredItem(requiredItem(best, i - 1), k);
        if (prev === NONE) continue;
        const gap = j - k - 1;
        const score = prev + own + (gap === 0 ? 5 : -Math.min(gap, 8) * 0.3);
        if (score > requiredItem(requiredItem(best, i), j)) {
          requiredItem(best, i)[j] = score;
          requiredItem(from, i)[j] = k;
        }
      }
    }
  }
  let end = -1;
  let top = NONE;
  for (let j = 0; j < n; j++)
    if (requiredItem(requiredItem(best, m - 1), j) > top) {
      top = requiredItem(requiredItem(best, m - 1), j);
      end = j;
    }
  if (end < 0) return null;
  const marks: number[] = [];
  for (let i = m - 1, j = end; i >= 0; i--) {
    marks.unshift(j);
    j = requiredItem(requiredItem(from, i), j);
  }
  return { score: top - n * 0.05, marks };
}

/** `items` that match `query`, best first (ties keep their order), with
 *  their marks. `text` is what an item is matched on. */
export function fuzzyFilter<T>(
  query: string,
  items: readonly T[],
  text: (item: T) => string,
): { item: T; marks: readonly number[] }[] {
  const scored: { item: T; marks: readonly number[]; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const match = fuzzyMatch(query, text(item));
    if (match) scored.push({ item, marks: match.marks, score: match.score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(({ item, marks }) => ({ item, marks }));
}
