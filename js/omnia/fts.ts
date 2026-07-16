// Omnia full-text search — the shared, pure tokenizer + ranking primitives
// behind the encyclopedia's "Full text" mode (issue #287).
//
// This module is imported by BOTH the build-time inverted-index pass
// (scripts/omnia/build-fts-index.mjs) and the app's query path
// (js/apps/omnia/index.js), so the two MUST agree on exactly how text is
// split into tokens and how a shard is named — that's the whole point of
// hoisting it here. It is a browser-free leaf module (no DOM, no VFS, no
// storage at import) so it loads clean under `bun test`.
//
// The index is an inverted index word → [articles], sharded by the token's
// first letter so the app fetches only the slices a query actually touches
// (consistent with Omnia's lazy-load / no-runtime-fetch model — the shards
// live on the mounted disc, never the network).

// A small, conventional English stoplist. Pruning these keeps the postings
// for the highest-frequency words (which carry almost no signal) off the
// disc — they'd otherwise dominate the index size. Kept deliberately short:
// over-pruning hurts phrase-ish queries ("war of the roses").
export const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from had has have he her his in into is it its " +
    "of on or that the their they this to was were which who will with you your"
  ).split(" "),
);

// The minimum token length we index. One- and two-letter tokens are almost
// all noise (roman numerals, abbreviations, OCR debris) and balloon the index.
export const MIN_TOKEN_LEN = 3;
export const MAX_TOKEN_LEN = 30;

// Split a run of plain text into normalized search tokens. Lowercased,
// letters/digits only (apostrophes dropped so "Aristotle's" → "aristotles"
// folds toward "aristotle"… not perfect, but stemming is out of scope here),
// stopwords and out-of-range lengths removed. Returns tokens in order, with
// duplicates kept so the caller can count term frequency.
export function tokenize(text: string) {
  if (!text) return [];
  const out = [];
  // Letters + digits become token chars; everything else is a boundary. We
  // fold apostrophes away first so possessives/contractions don't fragment.
  const cleaned = text.toLowerCase().replace(/['’]/g, "");
  for (const m of cleaned.matchAll(/[a-z0-9]+/g)) {
    const t = m[0];
    if (t.length < MIN_TOKEN_LEN || t.length > MAX_TOKEN_LEN) continue;
    if (STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

// The query's distinct terms (order-independent, deduped). If every word was
// a stopword/too-short (e.g. "the it"), fall back to the raw short tokens so a
// search still does *something* rather than silently returning everything.
export function queryTerms(q: string) {
  const terms = [...new Set(tokenize(q))];
  if (terms.length) return terms;
  const raw = (q || "").toLowerCase().match(/[a-z0-9]+/g);
  return raw ? [...new Set(raw)] : [];
}

// Which shard a token's postings live in: its first character, a–z, with
// everything else (digits, the rare leading non-letter) bucketed into "0".
// Single-letter prefix keeps the shard count tiny (27) and the per-shard
// size manageable for a ~40k-article corpus.
export function shardKey(token: string) {
  const c = token[0];
  return c >= "a" && c <= "z" ? c : "0";
}

// Group a list of tokens by shard key → Map<shardKey, token[]> (deduped).
// Used by the query path to fetch each needed shard exactly once.
export function shardsForTerms(terms: Iterable<string>) {
  const by = new Map();
  for (const t of new Set(terms)) {
    const k = shardKey(t);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(t);
  }
  return by;
}

// Rank candidate documents for a full-text query.
//
//   terms       distinct query terms (from queryTerms)
//   postingsFor (term) → Map<docId, tf> | undefined   per-term postings
//   titleOf     (docId) → string | undefined          for the title-hit boost
//
// AND semantics: a document must contain EVERY term to be a candidate (the
// classic "all words present" behaviour). Score = summed term frequency,
// with a strong boost when a term also appears in the title (a title hit is
// what the user most likely wants — "Aristotle" the article over the 900
// articles that merely mention him). Ties break alphabetically by title for
// a stable, deterministic order. Returns docIds best-first.
export function rankDocs(
  terms: any[],
  postingsFor: {
    (term: any): Map<number, unknown>;
    (term: any): Map<number, unknown>;
    (term: any): Map<number, unknown>;
    (term: any): Map<number, unknown>;
    (term: any): Map<number, unknown>;
    (term: string): Map<number, number>;
    (arg0: any): any;
  },
  titleOf: {
    (d: any): any;
    (d: any): any;
    (): string;
    (): string;
    (d: any): any;
    (docNum: number): string;
    (arg0: any): any;
  },
) {
  if (!terms.length) return [];
  // Start from the rarest term's postings and intersect inward — cheapest
  // candidate set first.
  const lists = terms.map((t: any) => ({ t, p: postingsFor(t) || new Map() }));
  lists.sort((a: { p: { size: number } }, b: { p: { size: number } }) => a.p.size - b.p.size);
  if (!lists[0].p.size) return []; // a term with no postings → empty AND result

  const scores = new Map();
  for (const [docId, tf] of lists[0].p) scores.set(docId, tf);
  for (let i = 1; i < lists.length; i++) {
    const p = lists[i].p;
    for (const docId of Array.from(scores.keys())) {
      const tf = p.get(docId);
      if (tf === undefined) scores.delete(docId);
      else scores.set(docId, scores.get(docId) + tf);
    }
    if (!scores.size) return [];
  }

  // Title boost: +1000 per term that also occurs in the title.
  const lowTerms = terms;
  const ranked = [...scores.keys()].map((docId) => {
    const title = (titleOf(docId) || "").toLowerCase();
    let boost = 0;
    for (const t of lowTerms) if (title.includes(t)) boost += 1000;
    return { docId, score: scores.get(docId) + boost, title };
  });
  ranked.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return ranked.map((r) => r.docId);
}
