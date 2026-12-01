// Verify the staged release image through the same store, search and route
// readers as the worker. The stops are in central Amsterdam and Utrecht.
import assert from "node:assert/strict";
import { editionRoutes } from "../../../apps/atlas/editions.ts";
import { must } from "../../../apps/atlas/must.ts";
import { searchAddress } from "../../../apps/atlas/address-search.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { openTigerSource, planTiger } from "../../../apps/atlas/tiger/plan.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import { tigerFilesFromIso } from "../tiger/iso-files.ts";
const path = process.argv[2];
assert(path, "Expected an NWB edition ISO");
const files = await tigerFilesFromIso(Bun.mmap(path, { shared: false }));
const src = await openTigerSource(files);
const edition = "atlas-netherlands-" + String(src.year);
const index = await src.regionalStreets?.();
const hit = index?.search("Damrak, Amsterdam", 10).hits[0];
assert(hit?.label === "Damrak" && hit.detail === "Amsterdam");
const store = await openStreetStore(files.streets, files.classes);
const tile = store.find(Math.floor(hit.lon / 0.05), Math.floor(hit.lat / 0.05));
assert((await store.names(tile)).primary.some((n) => n?.name === "Damrak"));
// The 2026 Wegvakken export has no address ranges on its 20 Damrak
// sections. Keep the street lookup above and verify a surveyed number on
// the independently located Harlingen control section (wvkId 314551046).
const modern = src.year === 2026;
const result = await searchAddress(
  src,
  (st) =>
    openAddressShard(must(files.address[st], st + " address shard"), (id) => src.homeTile(id)),
  edition,
  modern ? "2 Alexiastraat, Harlingen" : "40 Damrak, Amsterdam",
);
assert(
  result.kind === "hits" &&
    result.hits.some(
      (h) =>
        Math.abs(h.lon - (modern ? 5.424 : 4.896)) < 0.005 &&
        Math.abs(h.lat - (modern ? 53.1665 : 52.376)) < 0.005,
    ),
  JSON.stringify(result),
);
console.log(edition, hit, result.hits[0]);
if (!editionRoutes(edition) && !process.argv.includes("--measure-routing")) {
  assert.equal(files.graph, null, "Unverified routing graph on release disc");
} else {
  assert(files.graph, "Expected routing graph");
  const route = await planTiger(
    src,
    { states: [], cities: [] },
    {
      edition,
      stops: [
        { lon: 4.896, lat: 52.376, label: "Amsterdam" },
        { lon: 5.119, lat: 52.09, label: "Utrecht" },
      ],
      options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
      trip: DEFAULT_TRIP,
      roundTrip: false,
      departDate: 0,
    },
  );
  assert.equal(route.failedLeg, undefined, JSON.stringify(route.failure));
  assert.equal(route.editionUsed, edition);
  assert(
    route.itinerary.meters > 32000 && route.itinerary.meters < 100000,
    "city-to-city distance",
  );
  assert(route.itinerary.steps.some((s) => s.road && s.path.length >= 2));
  console.log(route.itinerary.meters, "metres", route.itinerary.steps.length, "steps");
}
