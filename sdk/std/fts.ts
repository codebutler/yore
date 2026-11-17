// Full-text search — shared, pure tokenizer + ranking primitives.
//
// Used by:
//   - Omnia encyclopedia (issue #287): build-time sharded inverted index on
//     the disc (`scripts/omnia/build-fts-index.mjs`) + runtime query path
//   - historically Blog (now merged into Beacon): in-memory inverted index
//
// Callers MUST agree on tokenize / shardKey — that's why this lives once.
// Browser-free leaf (no DOM / VFS / storage at import) so it loads under
// `bun test`.

import { requiredItem } from "./array.ts";

/** English stoplist — short on purpose; over-pruning hurts phrase-ish queries. */
export const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from had has have he her his in into is it its " +
    "of on or that the their they this to was were which who will with you your"
  ).split(" "),
);

/** One- and two-letter tokens are mostly noise and balloon the index. */
export const MIN_TOKEN_LEN = 3;
export const MAX_TOKEN_LEN = 30;

/**
 * Split plain text into normalized search tokens. Lowercased, letters/digits
 * only (apostrophes dropped so "Aristotle's" → "aristotles"), stopwords and
 * out-of-range lengths removed. Duplicates kept so callers can count TF.
 */
export function tokenize(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  const cleaned = text.toLowerCase().replace(/['’]/g, "");
  for (const m of cleaned.matchAll(/[a-z0-9]+/g)) {
    const t = m[0];
    if (t.length < MIN_TOKEN_LEN || t.length > MAX_TOKEN_LEN) continue;
    if (STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

/**
 * Distinct query terms. If every word was a stopword/too-short (e.g. "the it"),
 * fall back to the raw short tokens so a search still does something.
 */
export function queryTerms(q: string): string[] {
  const terms = [...new Set(tokenize(q))];
  if (terms.length) return terms;
  const raw = (q || "").toLowerCase().match(/[a-z0-9]+/g);
  return raw ? [...new Set(raw)] : [];
}

/**
 * Shard key for a token: first character a–z, else "0". Used by Omnia's
 * on-disc index so the app fetches only the slices a query touches.
 */
export function shardKey(token: string): string {
  const c = token[0];
  if (c === undefined) return "0";
  return c >= "a" && c <= "z" ? c : "0";
}

/** Group tokens by shard key → Map<shardKey, token[]> (deduped). */
export function shardsForTerms(terms: Iterable<string>): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const t of new Set(terms)) {
    const k = shardKey(t);
    let list = by.get(k);
    if (!list) by.set(k, (list = []));
    list.push(t);
  }
  return by;
}

/**
 * Rank candidate documents for a full-text query.
 *
 *   terms       distinct query terms (from queryTerms)
 *   postingsFor (term) → Map<docId, tf> | undefined
 *   titleOf     (docId) → string | undefined   for the title-hit boost
 *
 * AND semantics: every term must be present. Score = summed TF, with a
 * strong boost when a term also appears in the title. Ties break
 * alphabetically by title. Returns docIds best-first.
 */
export function rankDocs(
  terms: string[],
  postingsFor: (term: string) => Map<number, number> | undefined,
  titleOf: (docId: number) => string | undefined,
): number[] {
  if (!terms.length) return [];
  const lists = terms.map((t) => ({ t, p: postingsFor(t) || new Map<number, number>() }));
  lists.sort((a, b) => a.p.size - b.p.size);
  const first = lists[0];
  if (!first || !first.p.size) return [];

  const scores = new Map<number, number>();
  for (const [docId, tf] of first.p) scores.set(docId, tf);
  for (let i = 1; i < lists.length; i++) {
    const list = lists[i];
    if (!list) continue;
    const p = list.p;
    for (const docId of Array.from(scores.keys())) {
      const tf = p.get(docId);
      if (tf === undefined) scores.delete(docId);
      else scores.set(docId, (scores.get(docId) || 0) + tf);
    }
    if (!scores.size) return [];
  }

  const ranked = [...scores.keys()].map((docId) => {
    const title = (titleOf(docId) || "").toLowerCase();
    let boost = 0;
    for (const t of terms) if (title.includes(t)) boost += 1000;
    return { docId, score: (scores.get(docId) || 0) + boost, title };
  });
  ranked.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return ranked.map((r) => r.docId);
}

// ── In-memory inverted index (small corpora) ─────────────────────────────

export interface MemoryFtsDoc {
  /** Stable id returned by search (e.g. post slug). */
  id: string;
  /** Title text — also indexed, and used for the title-hit boost. */
  title: string;
  /** Body (and any other searchable fields) as plain text. */
  text: string;
}

export interface MemoryFtsIndex {
  /** docNum → id */
  ids: string[];
  /** docNum → title (for rankDocs boost) */
  titles: string[];
  /** token → Map<docNum, tf> */
  postings: Map<string, Map<number, number>>;
}

/** Build an in-memory inverted index. Title is indexed alongside body. */
export function buildMemoryIndex(docs: readonly MemoryFtsDoc[]): MemoryFtsIndex {
  const ids: string[] = [];
  const titles: string[] = [];
  const postings = new Map<string, Map<number, number>>();
  for (const doc of docs) {
    const docNum = ids.length;
    ids.push(doc.id);
    titles.push(doc.title);
    for (const tok of tokenize(`${doc.title} ${doc.text}`)) {
      let m = postings.get(tok);
      if (!m) postings.set(tok, (m = new Map<number, number>()));
      m.set(docNum, (m.get(docNum) || 0) + 1);
    }
  }
  return { ids, titles, postings };
}

/** Ranked document ids for a query, or [] when empty / no matches. */
export function searchMemoryIndex(index: MemoryFtsIndex, query: string): string[] {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const ranked = rankDocs(
    terms,
    (term) => index.postings.get(term),
    (docNum) => index.titles[docNum],
  );
  return ranked.map((n) => requiredItem(index.ids, n));
}
