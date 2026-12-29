import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  admitGlyphData,
  filterPairs,
  joinPairs,
  loadGlyphData,
  ALL_SET_ID,
  SETS,
} from "./store.ts";

const asset = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../img/icons/${path}`, import.meta.url), "utf8"));
const read = (path: string): Promise<Uint8Array> =>
  Promise.resolve(new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url))));

test("Glyphs admits the bundled assets without dropping source records or metadata", () => {
  const manifest = asset("manifest.json");
  const emoji = asset("yore/yoremoji/emoji-map.json");
  const attribution = asset("noun-project/attribution.json");
  const data = admitGlyphData(manifest, emoji, attribution);
  expect(data.manifest).toBe(manifest);
  expect(data.nounAttribution).toBe(attribution);
  expect(typeof data.nounAttribution._comment).toBe("string");
  expect(Object.keys(data.yoremojiFileToEmoji).length).toBeGreaterThan(0);
  expect(joinPairs(data, "all").length).toBeGreaterThan(0);
  expect(joinPairs(data, "missing-set")).toEqual([]);
});

test("Glyphs preserves emoji inversion and empty sidecar fallbacks", () => {
  const attribution = {
    _comment: "Credit",
    "cat.svg": { name: "Cat", creator: "Artist", url: "https://example.test/cat" },
  };
  const data = admitGlyphData(
    { yoremoji: ["smile.svg", "face.svg"] },
    { "🙂": "smile.svg", "😀": "face.svg" },
    attribution,
  );
  expect(data.yoremojiFileToEmoji).toEqual({ "smile.svg": "🙂", "face.svg": "😀" });
  expect(
    filterPairs(joinPairs(data, "yoremoji"), "😀", data.yoremojiFileToEmoji).map((p) => p.file),
  ).toEqual(["face.svg"]);
  expect(data.nounAttribution).toBe(attribution);
  expect(admitGlyphData({}, {}, {})).toEqual({
    manifest: {},
    yoremojiFileToEmoji: {},
    nounAttribution: {},
  });
});

test("Glyphs rejects malformed generated fields at their admission boundary", () => {
  expect(() => admitGlyphData({ yoremoji: [7] }, {}, {})).toThrow("Invalid icon manifest");
  expect(() => admitGlyphData({}, { "🙂": {} }, {})).toThrow("Invalid Yoremoji map");
  expect(() => admitGlyphData({}, {}, { "cat.svg": { name: "Cat" } })).toThrow(
    "Invalid Noun Project attribution",
  );
  expect(() => admitGlyphData({}, {}, { _comment: 1 })).toThrow("Invalid Noun Project attribution");
});

test("the host reader loads the actual corpus, emoji mapping and attribution", async () => {
  const requested: string[] = [];
  const data = await loadGlyphData((path) => {
    requested.push(path);
    return read(path);
  });
  expect(requested.sort()).toEqual([
    "img/icons/manifest.json",
    "img/icons/noun-project/attribution.json",
    "img/icons/yore/yoremoji/emoji-map.json",
  ]);
  // Every set is there. The number is a floor: icons are added all the time.
  const pairs = joinPairs(data, ALL_SET_ID);
  expect(new Set(pairs.map((pair) => pair.set.id))).toEqual(new Set(SETS.map((set) => set.id)));
  expect(pairs.length).toBeGreaterThan(6000);
  expect(data.nounAttribution["cat.svg"]?.creator).toBe("Lisa Krymova");
  expect(Object.keys(data.yoremojiFileToEmoji).length).toBeGreaterThan(100);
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
    const data = await loadGlyphData(() => Promise.reject(new Error("Missing asset")));
    expect(data).toEqual({ manifest: {}, yoremojiFileToEmoji: {}, nounAttribution: {} });
    expect(warn).toHaveBeenCalledTimes(3);
  } finally {
    warn.mockRestore();
  }
});
