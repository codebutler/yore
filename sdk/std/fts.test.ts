import { required as requiredFixtureValue } from "./testing/required.ts";
import { test, expect } from "bun:test";
import {
  tokenize,
  queryTerms,
  shardKey,
  shardsForTerms,
  rankDocs,
  STOPWORDS,
  buildMemoryIndex,
  searchMemoryIndex,
} from "./fts.ts";

test("tokenize lowercases, drops short tokens, stopwords and punctuation", () => {
  expect(tokenize("Aristotle was born in Stagira.")).toEqual(["aristotle", "born", "stagira"]);
  // "was"/"in" are stopwords; nothing under 3 chars survives.
  expect(tokenize("of it a to")).toEqual([]);
});

test("tokenize folds apostrophes and keeps duplicates for tf", () => {
  expect(tokenize("Aristotle's Aristotle")).toEqual(["aristotles", "aristotle"]);
  expect(tokenize("war war war")).toEqual(["war", "war", "war"]);
});

test("tokenize handles digits and empty input", () => {
  expect(tokenize("Volume 1911 edition")).toEqual(["volume", "1911", "edition"]);
  expect(tokenize("")).toEqual([]);
  expect(tokenize(null)).toEqual([]);
});

test("queryTerms dedupes and falls back when all-stopword", () => {
  expect(queryTerms("Stagira stagira birthplace").sort()).toEqual(["birthplace", "stagira"]);
  // All stopwords/short → fall back to raw tokens so the search isn't a no-op.
  expect(queryTerms("the it").sort()).toEqual(["it", "the"]);
  expect(queryTerms("")).toEqual([]);
});

test("shardKey buckets by first letter, non-letters into 0", () => {
  expect(shardKey("aristotle")).toBe("a");
  expect(shardKey("zebra")).toBe("z");
  expect(shardKey("1911")).toBe("0");
});

test("shardsForTerms groups deduped terms by shard", () => {
  const by = shardsForTerms(["apple", "art", "banana", "apple"]);
  expect([...by.keys()].sort()).toEqual(["a", "b"]);
  expect(
    requiredFixtureValue(
      by.get("a"),
      'shardsForTerms groups deduped terms by shard requires by.get("a")',
    ).sort(),
  ).toEqual(["apple", "art"]);
  expect(by.get("b")).toEqual(["banana"]);
});

test("STOPWORDS contains common words but not content words", () => {
  expect(STOPWORDS.has("the")).toBe(true);
  expect(STOPWORDS.has("stagira")).toBe(false);
});

// ── rankDocs ────────────────────────────────────────────────────────────
function postingsTable(map: Partial<Record<string, Record<number, number>>>) {
  // map: term → { docId: tf }
  return (term: string): Map<number, number> | undefined => {
    const e = map[term];
    return e ? new Map(Object.entries(e).map(([d, tf]) => [Number(d), tf])) : undefined;
  };
}

test("rankDocs requires every term (AND) and sums term frequency", () => {
  const postings = postingsTable({
    war: { 1: 2, 2: 5 },
    roses: { 1: 1 }, // only doc 1 has both
  });
  const titles: Record<number, string> = { 1: "Wars of the Roses", 2: "World War I" };
  const ranked = rankDocs(["war", "roses"], postings, (d) => titles[d]);
  expect(ranked).toEqual([1]); // doc 2 lacks "roses"
});

test("rankDocs boosts title hits above body-only mentions", () => {
  const postings = postingsTable({
    aristotle: { 1: 1, 2: 40 }, // doc 2 mentions him 40× in the body
  });
  const titles: Record<number, string> = { 1: "Aristotle", 2: "Stagira" };
  const ranked = rankDocs(["aristotle"], postings, (d) => titles[d]);
  // Title hit (doc 1) wins despite far lower term frequency.
  expect(ranked).toEqual([1, 2]);
});

test("rankDocs returns empty when a term has no postings", () => {
  const postings = postingsTable({ war: { 1: 1 } });
  expect(rankDocs(["war", "missing"], postings, () => "x")).toEqual([]);
  expect(rankDocs([], postings, () => "x")).toEqual([]);
});

test("rankDocs ties break alphabetically by title", () => {
  const postings = postingsTable({ x: { 1: 1, 2: 1 } });
  const titles: Record<number, string> = { 1: "Zeta", 2: "Alpha" };
  expect(rankDocs(["x"], postings, (d) => titles[d])).toEqual([2, 1]);
});

// ── buildMemoryIndex / searchMemoryIndex ────────────────────────────────

test("memory index finds body-only terms and ranks title hits first", () => {
  const index = buildMemoryIndex([
    {
      id: "aristotle",
      title: "Aristotle",
      text: "Greek philosopher born in Stagira.",
    },
    {
      id: "stagira",
      title: "Stagira",
      text: "Birthplace of Aristotle on the Chalcidice peninsula.",
    },
  ]);
  // Body-only mention of Stagira in Aristotle's article — plus the titled article.
  expect(searchMemoryIndex(index, "stagira")).toEqual(["stagira", "aristotle"]);
  // Title hit for Aristotle ranks above the body mention in Stagira.
  expect(searchMemoryIndex(index, "aristotle")).toEqual(["aristotle", "stagira"]);
  // AND: both terms required.
  expect(searchMemoryIndex(index, "aristotle chalcidice")).toEqual(["stagira"]);
  expect(searchMemoryIndex(index, "")).toEqual([]);
});
