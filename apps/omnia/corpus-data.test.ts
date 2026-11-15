import { expect, test } from "bun:test";
import {
  bucketIndex,
  dictionaryIndex,
  articles,
  definitions,
  documentIds,
  postingShard,
} from "./corpus-data.ts";

test("Omnia corpus decoders preserve original records, strings and extra metadata", () => {
  const index = [{ id: "a", title: "  Élan ", bucket: "aa", extra: 12 }];
  expect(bucketIndex(index)).toBe(index);
  expect(bucketIndex(index)[0]).toBe(index[0]);
  const dictionary = [{ word: "Word", letter: "w" }];
  expect(dictionaryIndex(dictionary)).toBe(dictionary);
  const article = [{ id: "a", title: "Élan", html: "<p>original</p>" }];
  expect(articles(article)).toBe(article);
  const defs = [{ word: "Word", def: "original\ntext" }];
  expect(definitions(defs)).toBe(defs);
  const ids = ["a", "b"];
  expect(documentIds(ids)).toBe(ids);
});

test("Omnia keeps legacy absent or null article HTML for the existing missing-content fallback", () => {
  const legacy = [
    { id: "a", title: "A" },
    { id: "b", title: "B", html: null },
  ];
  expect(articles(legacy)).toBe(legacy);
  expect(() => articles([{ id: "a", title: "A", html: 42 }])).toThrow(TypeError);
});

test("Omnia rejects malformed corpus rows at JSON admission", () => {
  for (const invalid of [null, {}, "rows", [null], [42], [{ id: "a" }]]) {
    expect(() => bucketIndex(invalid)).toThrow(TypeError);
    expect(() => dictionaryIndex(invalid)).toThrow(TypeError);
    expect(() => articles(invalid)).toThrow(TypeError);
    expect(() => definitions(invalid)).toThrow(TypeError);
  }
  expect(() => documentIds(["a", 42])).toThrow(TypeError);
  expect(bucketIndex([])).toEqual([]);
});

test("Omnia search postings retain tuple values and reject malformed maps", () => {
  const shard = {
    hello: [
      [0, 2],
      [5, 1],
    ],
  };
  expect(postingShard(shard)).toBe(shard);
  expect(postingShard({})).toEqual({});
  for (const invalid of [
    null,
    [],
    { hello: null },
    { hello: [1, 2] },
    { hello: [[1]] },
    { hello: [[1, "2"]] },
    { hello: [[1, 2, 3]] },
  ]) {
    expect(() => postingShard(invalid)).toThrow(TypeError);
  }
});
