// bun scripts/atlas/verify-territories.ts <territory-inclusive 2000 or 2020 ISO>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchAddress } from "../../apps/atlas/address-search.ts";
import { buildSearchIndex, candidates } from "../../apps/atlas/search-index.ts";
import { openAddressShard } from "../../apps/atlas/tiger/address3.ts";
import { openTigerSource, planTiger, tigerTowns } from "../../apps/atlas/tiger/plan.ts";
import { DEFAULT_TRIP } from "../../apps/atlas/trip.ts";
import { CD_BYTES } from "./tiger/disc.ts";
import { tigerFilesFromIso } from "./tiger/iso-files.ts";

const path = process.argv[2];
assert(path, "pass the path to a 2000 or 2020 ISO");
const bytes = readFileSync(path);
assert(bytes.length <= CD_BYTES, `ISO exceeds the CD limit: ${String(bytes.length)} bytes`);
const files = await tigerFilesFromIso(bytes);
const source = await openTigerSource(files);
const year = source.year;
assert(year === 2000 || year === 2020, "expected the 2000 or 2020 edition");
const edition = `atlas-${String(year)}`;
const index = buildSearchIndex({ cities: tigerTowns(source.places), roads: [], pins: [] });
function city(query: string, label = query) {
  const hit = candidates(index, query).find((c) => c.label === label);
  assert(hit, `Find missed ${query}`);
  return hit;
}

for (const [from, to] of [
  [city("Pago Pago, AS"), city("Tafuna, AS")],
  [city("Hagåtña, Guam", "Hagåtña, GU"), city("Tamuning, Guam", "Tamuning, GU")],
  [city("Garapan, MP"), city("San Vicente, MP")],
  [city("San Juan, PR"), city("Bayamón, PR")],
  [city("Cruz Bay, VI"), city("Coral Bay, VI")],
] as const) {
  const route = await planTiger(
    source,
    { states: [], cities: [] },
    {
      edition,
      stops: [from, to],
      options: { objective: "shortest", avoidTolls: false, avoidFerries: false },
      trip: DEFAULT_TRIP,
      roundTrip: false,
      departDate: 0,
    },
  );
  assert.equal(route.failedLeg, undefined);
  assert(route.itinerary.steps.some((s) => s.road && s.path.length >= 2));
  console.log(`${from.label} → ${to.label}: ${String(route.itinerary.steps.length)} steps`);
}

const address =
  year === 2000 ? "104 Calle Fortaleza, San Juan, PR" : "104 Calle de la Fortaleza, San Juan, PR";
const result = await searchAddress(
  source,
  (st) => {
    const blob = files.address[st];
    assert(blob, `missing address shard for ${st}`);
    return openAddressShard(blob, (id) => source.homeTile(id));
  },
  edition,
  address,
);
assert(result.kind === "hits" && result.hits.length === 1, address);
const hit = result.hits[0];
assert(hit?.detail.includes("San Juan, PR 00901"));
assert(
  hit.lon > -66.118 && hit.lon < -66.117 && hit.lat > 18.464 && hit.lat < 18.465,
  "wrong block",
);
console.log(`${address}: ${String(hit.lat)}, ${String(hit.lon)}`);
console.log(
  `ISO: ${String(bytes.length)} bytes. Guam block matching remains unverified (no Census ranges).`,
);
