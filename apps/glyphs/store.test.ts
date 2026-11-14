import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { admitGlyphData, joinPairs } from "./store.ts";

const asset = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../img/icons/${path}`, import.meta.url), "utf8"));

test("Glyphs admits the bundled assets without dropping source records or metadata", () => {
  const manifest = asset("manifest.json");
  const emoji = asset("dotto/emoji-map.json");
  const attribution = asset("noun-project/attribution.json");
  const data = admitGlyphData(manifest, emoji, attribution);
  expect(data.manifest).toBe(manifest);
  expect(data.nounAttribution).toBe(attribution);
  expect(typeof data.nounAttribution._comment).toBe("string");
  expect(Object.keys(data.dottoFileToEmoji).length).toBeGreaterThan(0);
  expect(joinPairs(data, "all").length).toBeGreaterThan(0);
  expect(joinPairs(data, "missing-set")).toEqual([]);
});

test("Glyphs preserves emoji inversion and empty sidecar fallbacks", () => {
  const attribution = {
    _comment: "Credit",
    "cat.svg": { name: "Cat", creator: "Artist", url: "https://example.test/cat" },
  };
  const data = admitGlyphData(
    { dotto: ["smile.svg", "face.svg"] },
    { "🙂": "smile.svg", "😀": "face.svg" },
    attribution,
  );
  expect(data.dottoFileToEmoji).toEqual({ "smile.svg": "🙂", "face.svg": "😀" });
  expect(data.nounAttribution).toBe(attribution);
  expect(admitGlyphData({}, {}, {})).toEqual({
    manifest: {},
    dottoFileToEmoji: {},
    nounAttribution: {},
  });
});

test("Glyphs rejects malformed generated fields at their admission boundary", () => {
  expect(() => admitGlyphData({ dotto: [7] }, {}, {})).toThrow("Invalid icon manifest");
  expect(() => admitGlyphData({}, { "🙂": {} }, {})).toThrow("Invalid Dotto emoji map");
  expect(() => admitGlyphData({}, {}, { "cat.svg": { name: "Cat" } })).toThrow(
    "Invalid Noun Project attribution",
  );
  expect(() => admitGlyphData({}, {}, { _comment: 1 })).toThrow("Invalid Noun Project attribution");
});
