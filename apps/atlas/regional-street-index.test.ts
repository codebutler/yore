import { expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { openRegionalStreetIndex } from "./regional-street-index.ts";
import { buildSearchIndex, search, type StreetName } from "./search-index.ts";

const gzip = (text: string) => new Blob([new Uint8Array(gzipSync(text))]);

test("the worker index returns the in-window street matches across UTF-8 and JSON chunk boundaries", async () => {
  const rows: StreetName[] = Array.from({ length: 9000 }, (_, i) => ({
    name:
      ["Damrak", "Damraksteeg", 'Rue "du Pont", [est]', "Église }{", "Dám\\rak", "De Amstel RAK"][
        i % 6
      ] ?? "",
    district: String(i),
    lon: 4,
    lat: 52,
    extent: [3, 51, 5, 53],
  }));
  const worker = await openRegionalStreetIndex(gzip(JSON.stringify(rows)));
  const index = buildSearchIndex({ streets: rows, cities: [], roads: [], pins: [] });
  expect(worker.count).toBe(rows.length);
  for (const q of ["Damrak", "dmrk", "Église", "du Pont", "[", "Dám\\rak", "xyz"]) {
    const expected = search(index, q, 7);
    expect(worker.search(q, 7)).toEqual({
      hits: expected.groups[0]?.items ?? [],
      total: expected.total,
    });
  }
});

test("the streaming reader rejects partial and malformed arrays", async () => {
  for (const input of ["", "[", "[ ] extra", "[,]", "[{},]", "[null]"])
    expect(
      await openRegionalStreetIndex(gzip(input)).then(
        () => false,
        () => true,
      ),
    ).toBe(true);
  expect((await openRegionalStreetIndex(gzip(" \n[] "))).count).toBe(0);
});

test("an exact regional street is selectable before a distant fuzzy city", () => {
  const index = buildSearchIndex({
    cities: [{ name: "Bischwind am Raueneck", lon: 10.7, lat: 50.1 }],
    roads: [],
    pins: [],
  });
  const street = {
    id: "street:N52E4|Damrak",
    label: "Damrak",
    detail: "N52E4",
    lon: 4.89,
    lat: 52.37,
    marks: [],
  };
  expect(search(index, "Damrak", 1, null, null, null, { hits: [street], total: 81 })).toEqual({
    groups: [{ kind: "streets", items: [street] }],
    total: 82,
  });
});

test("a town qualifies a street before the result limit", async () => {
  const rows = ["Diemen", "Amsterdam"].map((district) => ({
    name: "Damrak",
    district,
    lon: 4.895,
    lat: 52.375,
    extent: [4.89, 52.37, 4.9, 52.38],
  }));
  const index = await openRegionalStreetIndex(gzip(JSON.stringify(rows)));
  expect(index.search("damrak, amsterdam", 1)).toMatchObject({
    total: 1,
    hits: [{ label: "Damrak", detail: "Amsterdam" }],
  });
  expect(index.search("damrak, Parijs", 1).total).toBe(0);
});
