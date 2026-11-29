/** @import { infer as ZodInfer } from "zod" */
import { test, expect } from "bun:test";
import {
  buildIndex,
  stripHtml,
  metadataSchema,
  shardSchema,
  documentIdsSchema,
} from "./build-fts-index.mjs";
import { queryTerms, shardsForTerms, rankDocs } from "../../sdk/std/fts.ts";

const CORPUS = [
  { id: "aristotle", title: "Aristotle", html: "<p>The philosopher, born in <a>Stagira</a>.</p>" },
  { id: "plato", title: "Plato", html: "<p>Student of Socrates, teacher of Aristotle.</p>" },
  { id: "stagira", title: "Stagira", html: "<p>A town, birthplace of Aristotle.</p>" },
];

test("stripHtml removes tags and decodes entities", () => {
  expect(stripHtml("<p>a &amp; b &lt;c&gt;</p>")).toBe(" a & b <c> ");
  expect(stripHtml("")).toBe("");
});

test("buildIndex emits meta, docs and per-letter shards", () => {
  const files = buildIndex(CORPUS);
  const meta = metadataSchema.parse(JSON.parse(files["meta.json"]));
  expect(meta.version).toBe(1);
  expect(meta.docs).toBe(3);
  expect(documentIdsSchema.parse(JSON.parse(files["docs.json"]))).toEqual([
    "aristotle",
    "plato",
    "stagira",
  ]);
  // "aristotle" appears in all three articles' text.
  const aShard = shardSchema.parse(JSON.parse(files["a.json"]));
  expect(aShard.aristotle.map((p) => p[0])).toEqual([0, 1, 2]);
  // Postings are [docNum, tf]; Stagira's article mentions Aristotle once.
  expect(meta.shards).toContain("a");
  expect(meta.shards).toContain("s");
});

test("buildIndex is deterministic (byte-identical on a clean tree)", () => {
  expect(buildIndex(CORPUS)).toEqual(buildIndex(CORPUS));
});

// End-to-end: build the index, then query it through the same primitives the
// app uses, to prove the build/query halves agree on tokenization + sharding.
test("round-trip: full-text query finds body-only mentions, ranks title hits first", () => {
  const files = buildIndex(CORPUS);
  const docIds = documentIdsSchema.parse(JSON.parse(files["docs.json"]));
  /** @type {Record<string,ZodInfer<typeof shardSchema> | undefined>} */
  const shards = {};
  for (const [name, content] of Object.entries(files)) {
    if (/^[a-z0]\.json$/.test(name))
      shards[name.slice(0, -5)] = shardSchema.parse(JSON.parse(content));
  }
  /** @type {Record<string,string | undefined>} */
  const titleById = { aristotle: "Aristotle", plato: "Plato", stagira: "Stagira" };

  /** @param {string} q */
  function search(q) {
    const terms = queryTerms(q);
    const loaded = shardsForTerms(terms); // just to mirror the app shape
    expect(loaded.size).toBeGreaterThan(0);
    /** @param {string} term */
    const postingsFor = (term) => {
      const first = term.charAt(0);
      const arr = shards[first >= "a" && first <= "z" ? first : "0"]?.[term];
      return arr ? new Map(arr) : undefined;
    };
    /** @param {number} docNum */
    const titleOf = (docNum) => {
      const id = docIds[docNum];
      return id === undefined ? undefined : titleById[id];
    };
    return rankDocs(terms, postingsFor, titleOf).map((d) => docIds[d]);
  }

  // "Stagira" is a body word in the Aristotle article — title search would miss
  // it; full-text finds both the Stagira article (title hit, first) and Aristotle.
  expect(search("Stagira")).toEqual(["stagira", "aristotle"]);
  // AND semantics across two terms.
  expect(search("birthplace Aristotle")).toEqual(["stagira"]);
  // No matches.
  expect(search("Nietzsche")).toEqual([]);
});
