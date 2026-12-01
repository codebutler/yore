// bun scripts/atlas/france/verify.ts <France ISO>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSearchIndex, candidates } from "../../../apps/atlas/search-index.ts";
import { openTigerSource, planTiger, tigerTowns } from "../../../apps/atlas/tiger/plan.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import { openTiledSource } from "../../../apps/atlas/tiled-source.ts";
import { isoReader, tigerFilesFromIso } from "../tiger/iso-files.ts";
const path = process.argv[2];
assert(path, "Pass the path to the France ISO");
const bytes = readFileSync(path);
const file = await isoReader(bytes);
const files = await tigerFilesFromIso(bytes);
const src = await openTigerSource(files);
const index = buildSearchIndex({ cities: tigerTowns(src.places), roads: [], pins: [] });
function commune(query: string, lon: number, lat: number) {
  const hit = candidates(index, query).find(
    (c) => Math.abs(c.lon - lon) < 0.12 && Math.abs(c.lat - lat) < 0.12,
  );
  assert(hit, "Find missed " + query);
  return hit;
}
// Consecutive vintages can disagree on the same INSEE code.
const examples: Record<number, [string, string]> = {
  1999: ["01165", "AMAREINS-FRANCHELEINS-CESSEINS"],
  2000: ["01165", "FRANCHELEINS"],
  2001: ["39238", "FRASNE-LES-MEULIERES"],
  2003: ["07006", "ALBON-D'ARDECHE"],
  2006: ["71443", "SAINT-LOUP-GEANGES"],
  2007: ["12133", "LUC-LA-PRIMAUBE"],
};
const example = examples[src.year];
assert(example);
const locality = src.places.localities.find((p) => p.code === example[0]);
assert.equal(locality?.name, example[1]);
assert(locality);
commune(example[1], locality.lon, locality.lat);
const tiles = await openTiledSource(new Blob([file("/boundaries.pmtiles").slice()]));
const loaded = new Promise<void>((resolve) => {
  tiles.onLoad = resolve;
});
const nearParis = (x: number, y: number): [number, number] => [2.34 + x / 5000, 48.87 - y / 5000];
tiles.refresh(64, 64, nearParis);
await loaded;
tiles.refresh(64, 64, nearParis);
assert(
  tiles.boundaries.some((b) =>
    b.pts.some(([x, y]) => Math.abs(x - 2.35) < 0.05 && Math.abs(y - 48.86) < 0.05),
  ),
  "Paris boundaries misplaced",
);
const edition = "atlas-france-" + String(src.year);
const result = await planTiger(
  src,
  { states: [], cities: [] },
  {
    edition,
    stops: [commune("Paris", 2.35, 48.86), commune("Marseille", 5.38, 43.3)],
    options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
    trip: DEFAULT_TRIP,
    roundTrip: false,
    departDate: 0,
  },
);
assert.equal(result.failedLeg, undefined);
assert.equal(result.editionUsed, edition);
const roads = result.itinerary.steps.map((s) => s.road?.name);
assert(roads.includes("A6") && roads.includes("A7"), JSON.stringify(roads));
console.log(edition, src.places.localities.length, "communes", roads.filter(Boolean).join(" → "));
