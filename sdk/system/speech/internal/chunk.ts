// Split long text into speakable chunks. The formant engines render
// synchronously on the main thread (or per-request in a worker), so one
// render call must stay short — speaking a whole document is done as a
// sequence of sentence-grouped chunks, each rendered just-in-time. Pure
// leaf module (bun-tested); the playback loop lives with the caller.
//
// Boundaries: blank lines (paragraphs) always split; within a paragraph,
// sentences pack together up to `maxLen` chars; a single overlong
// sentence hard-splits on word boundaries so no chunk exceeds maxLen
// (except a single unbroken word longer than maxLen, kept whole).

const DEFAULT_MAX = 280;

// End-of-sentence: terminal punctuation (optionally followed by closing
// quotes/parens) then whitespace.
const SENTENCE_RE = /[^.!?…]*[.!?…]+["')\]]*(?:\s+|$)|[^.!?…]+$/g;

function splitLongSentence(sentence: string, maxLen: number, out: string[]) {
  const words = sentence.split(/\s+/);
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= maxLen) cur += " " + w;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
}

/**
 * `text` in pieces a voice can say one at a time: whole paragraphs, sentences packed up to `maxLen` characters.
 *
 * A voice renders a whole piece before it says a word, so a long document is
 * spoken piece by piece. A sentence longer than `maxLen` (280 when none)
 * splits between words. The pieces are trimmed and none is empty.
 *
 * @example
 * ```wren
 * import "system/speech" for Speech
 * System.print(Speech.splitIntoChunks("One. Two.\n\nThree.")) //> [One. Two., Three.]
 * ```
 */
export function splitIntoChunks(text: string, maxLen: number = DEFAULT_MAX): string[] {
  const out = [];
  const paragraphs = String(text)
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  for (const para of paragraphs) {
    const sentences = para.match(SENTENCE_RE) || [para];
    let cur = "";
    for (const raw of sentences) {
      const s = raw.trim();
      if (!s) continue;
      if (s.length > maxLen) {
        if (cur) out.push(cur);
        cur = "";
        splitLongSentence(s, maxLen, out);
        continue;
      }
      if (!cur) cur = s;
      else if (cur.length + 1 + s.length <= maxLen) cur += " " + s;
      else {
        out.push(cur);
        cur = s;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}
