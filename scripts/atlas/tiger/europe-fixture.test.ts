import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { openTigerSource, tigerTowns } from "../../../apps/atlas/tiger/plan.ts";
import { searchAddress } from "../../../apps/atlas/address-search.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { buildSearchIndex, search } from "../../../apps/atlas/search-index.ts";
import { isoMeta, isoReader, tigerFilesFromIso } from "./iso-files.ts";
const root = new URL("../../../test-fixtures/", import.meta.url);
const slug = "atlas-europe-2005-amsterdam-utrecht";
test("Europe 2005 draws and finds the surveyed Damrak and its cities", async () => {
  const bytes = readFileSync(new URL(slug + ".iso", root));
  const pin = JSON.parse(readFileSync(new URL("tiger/pins/" + slug + ".json", root), "utf8")) as {
    bytes: number;
    sha256: string;
    places: number;
  };
  expect(bytes.length).toBe(pin.bytes);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(pin.sha256);
  const meta = isoMeta(await isoReader(bytes));
  expect(meta).toMatchObject({
    region: "europe",
    datum: "WGS84",
    volumeLabel: "Atlas EUR 2005",
    tiger: { codes: "regional", year: 2005 },
  });
  const files = await tigerFilesFromIso(bytes);
  expect(files.graph).toBeNull();
  const src = await openTigerSource(files);
  const towns = tigerTowns(src.places);
  expect(src.places.localities).toHaveLength(pin.places);
  for (const name of ["Amsterdam", "Utrecht"])
    expect(towns.some((t) => t.name === name)).toBe(true);
  const index = buildSearchIndex({ streets: src.streets, roads: [], cities: towns, pins: [] });
  const hits = search(index, "Damrak").groups.flatMap((g) => g.items);
  const damrak = hits.find((h) => h.label === "Damrak");
  if (!damrak) throw new Error("Damrak missing from Find");
  expect(damrak.lon).toBeCloseTo(4.89507, 4);
  expect(damrak.lat).toBeCloseTo(52.37456, 4);
  const store = await openStreetStore(files.streets, files.classes);
  const classes: string[] = [];
  for (let i = 0; i < store.tiles; i++) {
    const names = await store.names(i);
    for (const [j, f] of names.primary.entries()) {
      if (f?.name !== "Damrak") continue;
      const geom = await store.geometry(i);
      classes.push(files.classes[geom.classIdx[j] ?? -1]?.[0] ?? "");
    }
  }
  expect([...new Set(classes)].sort()).toEqual(["A", "L"]);
  const lookup = (q: string) =>
    searchAddress(
      src,
      async (district) => {
        const file = files.address[district];
        if (!file) throw new Error("Missing address shard for " + district);
        return openAddressShard(file, (id) => src.homeTile(id));
      },
      "atlas-europe-2005",
      q,
    );
  const answer = await lookup("Damrak 1, Amsterdam");
  expect(answer.kind).toBe("hits");
  if (answer.kind !== "hits") throw new Error("Missing address");
  expect(answer.hits).toHaveLength(1);
  expect(answer.hits[0]).toMatchObject({ label: "Damrak 1", detail: "Amsterdam, 1012" });
  expect(answer.hits[0]?.lon).toBeCloseTo(4.89811, 4);
  expect(answer.hits[0]?.lat).toBeCloseTo(52.3773, 4);
  expect(await lookup("Damrak 1, 1012")).toEqual(answer);
  expect(await lookup("Damrak 1, Utrecht")).toMatchObject({ kind: "notFound" });
  expect(await lookup("Damrak 5000, Amsterdam")).toMatchObject({ kind: "notFound" });
});
