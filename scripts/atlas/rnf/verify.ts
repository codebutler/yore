// Read a staged Canada image through the worker's address, place and routing readers.
import assert from "node:assert/strict";
import { searchAddress } from "../../../apps/atlas/address-search.ts";
import { must } from "../../../apps/atlas/must.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { openTigerSource, planTiger } from "../../../apps/atlas/tiger/plan.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import { tigerFilesFromIso } from "../tiger/iso-files.ts";

const path = process.argv[2];
assert(path, "Expected RNF ISO");
const files = await tigerFilesFromIso(Bun.mmap(path, { shared: false }));
const src = await openTigerSource(files);
const edition = "atlas-canada-" + String(src.year);
const result = await searchAddress(
  src,
  (state) => openAddressShard(must(files.address[state], state), (id) => src.homeTile(id)),
  edition,
  "100 Queen St W, Toronto",
  console.log,
);
assert(
  result.kind === "hits" &&
    result.hits.some((h) => Math.abs(h.lon + 79.383) < 0.003 && Math.abs(h.lat - 43.652) < 0.002),
  JSON.stringify(result),
);
const index = await src.regionalStreets?.();
assert(
  index
    ? index.search("Queen ST W, Toronto", 10).hits.some((s) => s.detail === "Toronto")
    : src.streets?.some((s) => s.name === "Queen ST W" && s.district === "Toronto"),
);
const stops = ["Toronto", "Ottawa"].map((name) => {
  const place = src.places.localities.find((p) => p.name === name && p.state === "CA35");
  assert(place);
  return { lon: place.lon, lat: place.lat, label: name };
});
console.log(edition, result.hits, stops);
if (!process.argv.includes("--measure-routing")) {
  assert.equal(files.graph, null, "Release image contains an unqualified graph");
  process.exit(0);
}
const route = await planTiger(
  src,
  { states: [], cities: [] },
  {
    edition,
    stops,
    options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
    trip: DEFAULT_TRIP,
    roundTrip: false,
    departDate: 0,
  },
);
assert.equal(route.failedLeg, undefined, JSON.stringify(route.failure));
assert.equal(route.editionUsed, edition);
assert(
  route.itinerary.meters > 360000 && route.itinerary.meters < 550000,
  String(route.itinerary.meters),
);
console.log(
  edition,
  result.hits,
  stops,
  route.itinerary.meters,
  route.itinerary.steps.map((step) => step.road?.name).filter(Boolean),
);
