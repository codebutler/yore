// Some words of a file around what was looked for in it.
import { wordsIn } from "./words-db.ts";

/** Not many: a narrow panel shows but the beginning. */
const BEFORE = 14;
const LONGEST = 120;

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The place in `text` where one of `typed` begins a word, with what is around
 *  it, on one line; "" when none does. */
export function wordsAround(text: string, typed: string): string {
  const wanted = wordsIn(typed).map(plain);
  for (const { 0: word, index } of text.matchAll(/[\p{L}\p{N}\p{M}\p{Co}]+/gu)) {
    const is = plain(word);
    if (!wanted.some((each) => is.startsWith(each))) continue;
    const from = Math.max(0, index - BEFORE);
    // (From the beginning of a word.)
    const cut = from && /\s/.exec(text.slice(from, index));
    const start = cut ? from + cut.index + 1 : from;
    const line = text
      .slice(start, start + LONGEST)
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
      .trim();
    return `${start ? "…" : ""}${line}${start + LONGEST < text.length ? "…" : ""}`;
  }
  return "";
}
