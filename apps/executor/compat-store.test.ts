import { describe, expect, test } from "bun:test";
import { filterEntries, categoriesOf, type CompatEntry } from "./compat-store.ts";

const entries: CompatEntry[] = [
  { app_id: 1, name: "MacWrite Pro", rating: "HIGH", category: "Word Processor", comments: [] },
  { app_id: 2, name: "Glider 4.0", rating: "MEDIUM", category: "Game", comments: [] },
  { app_id: 3, name: "PageMaker", rating: "NONE", category: "Desktop Publishing", comments: [] },
  { app_id: 4, name: "Maelstrom", rating: "HIGH", category: "Game", comments: [] },
  { app_id: 5, name: "Mystery App", rating: "LOW", comments: [] }, // no category (unarchived)
];

describe("filterEntries", () => {
  test("empty filter returns everything", () => {
    expect(filterEntries(entries, { name: "", category: "", rating: "" })).toHaveLength(5);
  });
  test("name is a case-insensitive substring match", () => {
    const hits = filterEntries(entries, { name: "mac", category: "", rating: "" });
    expect(hits.map((e) => e.name)).toEqual(["MacWrite Pro"]);
    expect(filterEntries(entries, { name: "  GLIDER ", category: "", rating: "" })).toHaveLength(1);
  });
  test("category and rating are exact matches, combinable", () => {
    expect(filterEntries(entries, { name: "", category: "Game", rating: "" })).toHaveLength(2);
    expect(filterEntries(entries, { name: "", category: "Game", rating: "HIGH" })).toHaveLength(1);
    expect(filterEntries(entries, { name: "x", category: "Game", rating: "HIGH" })).toHaveLength(0);
  });
});

describe("categoriesOf", () => {
  test("distinct, sorted, skips missing", () => {
    expect(categoriesOf(entries)).toEqual(["Desktop Publishing", "Game", "Word Processor"]);
  });
});
