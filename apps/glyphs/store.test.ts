import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { loadGlyphData, joinPairs, ALL_SET_ID } from "./store.ts";

const read = async (path: string) =>
  new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url)));

test("the host reader loads the actual corpus, emoji mapping and attribution", async () => {
  const requested: string[] = [];
  const data = await loadGlyphData((path) => {
    requested.push(path);
    return read(path);
  });
  expect(requested.sort()).toEqual([
    "img/icons/dotto/emoji-map.json",
    "img/icons/manifest.json",
    "img/icons/noun-project/attribution.json",
  ]);
  expect(joinPairs(data, ALL_SET_ID)).toHaveLength(2494);
  expect(data.nounAttribution["cat.svg"]?.creator).toBe("Lisa Krymova");
  expect(Object.keys(data.dottoFileToEmoji).length).toBeGreaterThan(100);
});

test("malformed manifest degrades explicitly while independent sidecars still load", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const data = await loadGlyphData((path) =>
      path.endsWith("manifest.json")
        ? Promise.resolve(new TextEncoder().encode('{"icons": [7]}'))
        : read(path),
    );
    expect(joinPairs(data, ALL_SET_ID)).toHaveLength(0);
    expect(data.nounAttribution["cat.svg"]?.creator).toBe("Lisa Krymova");
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test("missing corpus reads warn for every file and produce empty data", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const data = await loadGlyphData(async () => {
      throw new Error("Missing asset");
    });
    expect(data).toEqual({ manifest: {}, dottoFileToEmoji: {}, nounAttribution: {} });
    expect(warn).toHaveBeenCalledTimes(3);
  } finally {
    warn.mockRestore();
  }
});
