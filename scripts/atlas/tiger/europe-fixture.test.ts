import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { openTigerSource, tigerTowns } from "../../../apps/atlas/tiger/plan.ts";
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
  expect(classes).toEqual(["A", "L"]);
});
