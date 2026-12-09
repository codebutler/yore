// bun scripts/atlas/verify-territories.ts <territory-inclusive TIGER ISO>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchAddress } from "../../apps/atlas/address-search.ts";
import { buildSearchIndex, candidates } from "../../apps/atlas/search-index.ts";
import { openAddressShard } from "../../apps/atlas/tiger/address3.ts";
import { openTigerSource, planTiger, tigerTowns } from "../../apps/atlas/tiger/plan.ts";
import { DEFAULT_TRIP } from "../../apps/atlas/trip.ts";
import { CD_BYTES } from "./tiger/disc.ts";
import { tigerFilesFromIso } from "./tiger/iso-files.ts";
import { isSourceYear } from "./tiger/sources.ts";
import { territoryExpectations } from "./tiger/territory-checks.ts";

async function verifyIso(path: string): Promise<void> {
  const bytes = readFileSync(path);
  assert(bytes.length <= CD_BYTES, `ISO exceeds the CD limit: ${String(bytes.length)} bytes`);
  const files = await tigerFilesFromIso(bytes);
  const source = await openTigerSource(files);
  const year = source.year;
  assert(isSourceYear(year), `unexpected TIGER edition year: ${String(year)}`);
  const edition = `atlas-${String(year)}`;
  const expectations = territoryExpectations(year);
  const index = buildSearchIndex({ cities: tigerTowns(source.places), roads: [], pins: [] });

  function city(query: string, label: string) {
    const hit = candidates(index, query).find((c) => c.label === label);
    assert(hit, `Find missed ${query} (${label})`);
    return hit;
  }

  for (const [fromSpec, toSpec] of expectations.routes) {
    const from = city(fromSpec.query, fromSpec.label);
    const to = city(toSpec.query, toSpec.label);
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

  const addrSpec = expectations.address;
  let matched: { query: string; label: string; detail: string; lon: number; lat: number } | null =
    null;
  for (const query of addrSpec.queries) {
    const result = await searchAddress(
      source,
      (st) => {
        const blob = files.address[st];
        assert(blob, `missing address shard for ${st}`);
        return openAddressShard(blob, (id) => source.homeTile(id));
      },
      edition,
      query,
    );
    if (result.kind === "hits" && result.hits.length === 1) {
      const first = result.hits[0];
      assert(first, "missing hit");
      matched = {
        query,
        label: first.label,
        detail: first.detail,
        lon: first.lon,
        lat: first.lat,
      };
      break;
    }
  }
  assert(
    matched,
    `San Juan block lookup missed all candidates (${addrSpec.queries.join(" | ")}) on ${edition}`,
  );
  assert(
    matched.detail.includes(addrSpec.detail),
    `expected ${addrSpec.detail}, got ${matched.detail}`,
  );
  assert(
    matched.lon > addrSpec.lonMin &&
      matched.lon < addrSpec.lonMax &&
      matched.lat > addrSpec.latMin &&
      matched.lat < addrSpec.latMax,
    `wrong block coordinates (${String(matched.lat)}, ${String(matched.lon)})`,
  );
  console.log(
    `${matched.query} (${matched.label}): ${String(matched.lat)}, ${String(matched.lon)}`,
  );
  console.log(
    `ISO: ${String(bytes.length)} bytes. Guam block matching remains unverified (no Census ranges).`,
  );
}

const pathArg = process.argv[2];
assert(pathArg, "pass the path to a territory-inclusive TIGER ISO");
await verifyIso(pathArg);
