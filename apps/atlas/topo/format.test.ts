import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { atIndex } from "../must.ts";
import {
  TOPO_MAGIC,
  decodeBase64,
  decodeTopoDirectory,
  encodeBase64,
  encodeTopoTiles,
  readTopoHeader,
  selectTopoTiles,
  type TopoTileInput,
} from "./format.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const tile = (over: Partial<TopoTileInput> = {}): TopoTileInput => ({
  z: 8,
  west: -73,
  south: 41,
  east: -72,
  north: 42,
  year: 1956,
  scale: 250_000,
  sheet: "Hartford NK 18-09",
  mime: 0,
  bytes: new Uint8Array([1, 2, 3, 4]),
  ...over,
});

describe("ATT1 topo format", () => {
  test("round-trips deterministically across zoom levels and sheets", () => {
    const a = tile({ sheet: "Hartford", west: -73, south: 41, east: -72, north: 42, year: 1956 });
    const b = tile({
      z: 6,
      sheet: "New England Overview",
      west: -74,
      south: 40,
      east: -70,
      north: 44,
      year: 1962,
      mime: 1,
      bytes: new Uint8Array([9, 8, 7]),
    });

    const bytes1 = encodeTopoTiles([a, b], deflate);
    const bytes2 = encodeTopoTiles([b, a], deflate);
    expect(bytes1).toEqual(bytes2);
    expect(String.fromCharCode(...bytes1.subarray(0, 4))).toBe(TOPO_MAGIC);

    const hdr = readTopoHeader(bytes1);
    expect(hdr.count).toBe(2);
    const rawDir = new Uint8Array(
      inflateRawSync(bytes1.subarray(hdr.dirOffset, hdr.dirOffset + hdr.dirLen)),
    );
    const ix = decodeTopoDirectory(rawDir, hdr.dirOffset);
    expect(ix.count).toBe(2);
    expect(ix.levels).toEqual([6, 8]);
    const e0 = atIndex(ix.entries, 0);
    expect(e0.sheet).toBe("New England Overview");
    expect(e0.mime).toBe(1);
    expect(bytes1.subarray(e0.offset, e0.offset + e0.length)).toEqual(new Uint8Array([9, 8, 7]));
  });

  test("selectTopoTiles chooses zoom level, filters by year, and deduplicates quads", () => {
    const encoded = encodeTopoTiles(
      [
        tile({ z: 6, west: -74, south: 40, east: -70, north: 44, year: 1965, sheet: "Coarse" }),
        tile({ z: 8, west: -73, south: 41, east: -72, north: 42, year: 1948, sheet: "Old 1948" }),
        tile({ z: 8, west: -73, south: 41, east: -72, north: 42, year: 1962, sheet: "New 1962" }),
        tile({ z: 8, west: -72, south: 41, east: -71, north: 42, year: 0, sheet: "Undated East" }),
        tile({ z: 8, west: -71, south: 41, east: -70, north: 42, year: 1955, sheet: "EastQuad" }),
      ],
      deflate,
    );
    const hdr = readTopoHeader(encoded);
    const ix = decodeTopoDirectory(
      new Uint8Array(inflateRawSync(encoded.subarray(hdr.dirOffset, hdr.dirOffset + hdr.dirLen))),
      hdr.dirOffset,
    );

    // Wide span picks coarse overview (width 4° <= 8 * 1.5):
    const wide = selectTopoTiles(ix, [-74, 40, -70, 44], 8, 1970);
    expect(wide.map((t) => t.sheet)).toEqual(["Coarse"]);

    // Narrow span picks detailed z=8, excludes future 1962 sheet and undated East on 1955 view:
    const yr1955 = selectTopoTiles(ix, [-72.8, 41.2, -71.2, 41.8], 1.6, 1955);
    expect(yr1955.map((t) => t.sheet)).toEqual(["Old 1948"]);

    // Modern / null year picks latest year per quad AND includes undated sheet:
    const modern = selectTopoTiles(ix, [-72.8, 41.2, -71.2, 41.8], 1.6, null);
    expect(modern.map((t) => t.sheet).sort()).toEqual(["New 1962", "Undated East"]);
  });

  test("base64 encodes and decodes arbitrary byte lengths without DOM globals", () => {
    for (const len of [0, 1, 2, 3, 4, 7, 16, 255]) {
      const sample = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
      const b64 = encodeBase64(sample);
      expect(b64).toBe(Buffer.from(sample).toString("base64"));
      expect(decodeBase64(b64)).toEqual(sample);
    }
    expect(() => decodeBase64("abc")).toThrow(/length/);
    expect(() => decodeBase64("ab$d")).toThrow(/character/);
  });

  test("rejects bad headers and corrupt directories", () => {
    expect(() => readTopoHeader(new Uint8Array(10))).toThrow(/truncated/);
    expect(() => readTopoHeader(new Uint8Array(24))).toThrow(/magic/);
    const encoded = encodeTopoTiles([tile()], deflate);
    const hdr = readTopoHeader(encoded);
    const raw = new Uint8Array(
      inflateRawSync(encoded.subarray(hdr.dirOffset, hdr.dirOffset + hdr.dirLen)),
    );
    expect(() => decodeTopoDirectory(raw.subarray(0, raw.length - 1), hdr.dirOffset)).toThrow();
    expect(() => decodeTopoDirectory(raw, hdr.dirOffset - 1)).toThrow(/dirOffset/);
  });
});
