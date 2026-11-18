// planTiger and friends (apps/atlas/tiger/plan.ts) over the committed
// statewide CT 1992 disc (test-fixtures/atlas-1992-ct.iso), its files read
// as Blobs the way the routing worker gets them. The ISO is read through the
// `internal/` ISO parser, so this test lives under scripts/.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";
import type { TigerFiles } from "../../../apps/atlas/data-source.ts";
import { bearingDeg, TOWARD_DEGREES, type Step } from "../../../apps/atlas/itinerary.ts";
import type { PlanRequest } from "../../../apps/atlas/route-plan.ts";
import { DEFAULT_TRIP } from "../../../apps/atlas/trip.ts";
import { matchEntries, parseAddress } from "../../../apps/atlas/tiger/address.ts";
import {
  addressShardReader,
  type PlacesFile,
  type TigerGraph,
} from "../../../apps/atlas/tiger/format.ts";
import { buildSearchIndex, candidates } from "../../../apps/atlas/search-index.ts";
import { byteBudget } from "../../../apps/atlas/tiger/graph-router.ts";
import {
  addressCandidates,
  openTigerSource,
  planTiger,
  tigerTimeMatrix,
  tigerTowns,
  type TigerSource,
} from "../../../apps/atlas/tiger/plan.ts";

const MIDDLETOWN = { lon: -72.6506, lat: 41.5623, label: "Middletown" };
const OLD_SAYBROOK = { lon: -72.3762, lat: 41.2918, label: "Old Saybrook" };
const MI = 1609.344;

/** The disc's routing, place and address files as Blobs (as the worker gets them). */
async function fixtureFiles(): Promise<TigerFiles> {
  const iso = new Uint8Array(
    readFileSync(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct.iso")),
  );
  const { root } = await parseIso(iso);
  const file = (path: string): Uint8Array => {
    let node: IsoNode = root;
    for (const part of path.split("/").filter(Boolean)) {
      const next = node.children?.find((c) => c.name === part);
      if (!next) throw new Error(`${path}: not on the disc`);
      node = next;
    }
    return iso.subarray(node.lba * 2048, node.lba * 2048 + node.size);
  };
  const blob = (path: string) => new Blob([file(path).slice()]);
  const meta = JSON.parse(gunzipSync(file("/meta.json")).toString()) as {
    tiger: { year: number; states: string[] } & Record<
      "graph" | "graphGeom" | "local" | "places" | "highways" | "address",
      string
    >;
  };
  const t = meta.tiger;
  return {
    format: "pmtiles",
    year: t.year,
    graph: blob(t.graph),
    graphGeom: blob(t.graphGeom),
    local: blob(t.local),
    places: blob(t.places),
    highways: blob(t.highways),
    address: Object.fromEntries(t.states.map((st) => [st, blob(t.address.replace("{ss}", st))])),
  };
}

const req = (
  stops: { lon: number; lat: number; label?: string }[],
  objective: "quickest" | "shortest" = "quickest",
): PlanRequest => ({
  edition: "atlas-1992",
  stops,
  options: { objective, avoidTolls: false, avoidFerries: false },
  trip: DEFAULT_TRIP,
  roundTrip: false,
  departDate: 0,
});

const roadRows = (steps: Step[]) => steps.filter((s) => s.road);

let src: TigerSource;
let files: TigerFiles;
beforeAll(async () => {
  files = await fixtureFiles();
  src = await openTigerSource(files);
}, 60_000);

describe("planTiger on the CT 1992 disc", () => {
  test("Middletown to Old Saybrook", async () => {
    const r = await planTiger(src, { states: [], cities: [] }, req([MIDDLETOWN, OLD_SAYBROOK]));
    expect(r.failedLeg).toBeUndefined();
    expect(r.editionUsed).toBe("atlas-1992");
    const steps = r.itinerary.steps;
    expect(steps.length).toBeGreaterThan(0);
    const rows = roadRows(steps);
    expect(
      rows.some(
        (s) =>
          (requiredFixtureValue(s.road, "expected s.road").kind === "I" &&
            requiredFixtureValue(s.road, "expected s.road").number === "95") ||
          (requiredFixtureValue(s.road, "expected s.road").kind === "S" &&
            requiredFixtureValue(s.road, "expected s.road").number === "9"),
      ),
    ).toBe(true);
    // Every road row is a TIGER road: a name or a number off the disc, never
    // a Natural Earth "Major Highway" type.
    for (const s of rows)
      expect(requiredFixtureValue(s.road, "expected s.road").name.length).toBeGreaterThan(0);
  }, 60_000);

  test("CT 9 shown with its name", async () => {
    const r = await planTiger(src, { states: [], cities: [] }, req([MIDDLETOWN, OLD_SAYBROOK]));
    expect(
      r.itinerary.steps.some((s) => s.road && s.road.kind === "S" && s.road.number === "9"),
    ).toBe(true);
    expect(r.itinerary.steps.map((s) => s.road)).toContainEqual({
      kind: "S",
      number: "9",
      name: "Chester Bowles Hwy",
    });
  }, 60_000);

  test("toward is in front: CT 9 south from Middletown is not toward Portland", async () => {
    // The browser's Middletown (its town point). On 1992 CT 9 is A21/A25
    // (primary, not limited-access) and meets Washington St (CT 66) at grade,
    // the old Middletown signal: "Turn right onto CT 9" is the data's own
    // answer, not "Merge".
    const mid = { lon: -72.660329, lat: 41.5503345, label: "Middletown, CT" };
    const r = await planTiger(src, { states: [], cities: [] }, req([mid, OLD_SAYBROOK]));
    const ct9 = requiredFixtureValue(
      r.itinerary.steps.find((s) => s.road?.kind === "S" && s.road.number === "9"),
      'expected r.itinerary.steps.find((s) => s.road?.kind === "S" && s.road.number ==',
    );
    expect(ct9.kind).toBe("turn");
    expect(ct9.heading).toBe("SE");
    expect(ct9.toward).not.toBe("Portland");
    const towns = new Map(tigerTowns(src.places).map((t) => [t.name, t]));
    for (const s of r.itinerary.steps) {
      if (!s.toward || s.legMeters <= 0 || s.toward === "Old Saybrook") continue;
      const t = requiredFixtureValue(towns.get(s.toward), "expected towns.get(s.toward)");
      const from = requiredFixtureValue(s.path[0], "expected s.path[0]");
      const to = requiredFixtureValue(s.path.at(-1), "expected s.path.at(-1)");
      const diff = Math.abs(
        ((bearingDeg(from, [t.lon, t.lat]) - bearingDeg(from, to) + 540) % 360) - 180,
      );
      expect(diff).toBeLessThanOrEqual(TOWARD_DEGREES);
    }
  }, 60_000);

  test("no route across water", async () => {
    // Out in the Atlantic, south of Block Island: no chain within any window.
    const sea = { lon: -71.6, lat: 40.4, label: "Sea" };
    const r = await planTiger(src, { states: [], cities: [] }, req([sea, OLD_SAYBROOK]));
    expect(r.failedLeg).toBe(0);
    expect(r.failure).toEqual({ reason: "unroutable" });
    expect(r.itinerary.steps).toEqual([]);
  }, 60_000);

  test("time matrix", async () => {
    const m = await tigerTimeMatrix(src, [MIDDLETOWN, OLD_SAYBROOK, { lon: -72.53, lat: 41.28 }]);
    expect(m.length).toBe(9);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        const v = requiredFixtureValue(m[i * 3 + j], "expected m[i * 3 + j]");
        expect(Number.isFinite(v)).toBe(true);
        if (i === j) expect(v).toBe(0);
        else expect(v).toBeGreaterThan(0);
      }
  }, 60_000);

  test("legs over the budget are approximate, both objectives", async () => {
    // A budget of one tile's bytes: the ellipse never fits, the leg stands
    // on the composite route and is listed by main roads.
    const tiny = { limit: 1, cost: () => 1 };
    const r = await planTiger(src, { states: [], cities: [] }, req([MIDDLETOWN, OLD_SAYBROOK]), {
      budget: tiny,
    });
    expect(r.failedLeg).toBeUndefined();
    expect(r.approximateLegs).toEqual([0]);
    for (const o of ["quickest", "shortest"] as const) {
      const ok = await planTiger(
        src,
        { states: [], cities: [] },
        req([MIDDLETOWN, OLD_SAYBROOK], o),
      );
      expect(ok.approximateLegs).toBeUndefined();
      const approx = await planTiger(
        src,
        { states: [], cities: [] },
        req([MIDDLETOWN, OLD_SAYBROOK], o),
        { budget: tiny },
      );
      expect(approx.approximateLegs).toEqual([0]);
      // By main roads is never shorter (or quicker) than exact.
      const cost = (x: typeof ok) => (o === "quickest" ? x.itinerary.seconds : x.itinerary.meters);
      expect(cost(approx)).toBeGreaterThanOrEqual(cost(ok) - 1e-6);
    }
  }, 120_000);

  test("three stops: the middle stop's window serves both legs", async () => {
    const CLINTON = { lon: -72.5276, lat: 41.2787, label: "Clinton" };
    const r = await planTiger(
      src,
      { states: [], cities: [] },
      req([MIDDLETOWN, OLD_SAYBROOK, CLINTON]),
    );
    expect(r.failedLeg).toBeUndefined();
    const stops = r.itinerary.steps.filter((s) => s.kind === "stop" || s.kind === "arrive");
    expect(stops.length).toBe(2);
    const one = await planTiger(src, { states: [], cities: [] }, req([MIDDLETOWN, OLD_SAYBROOK]));
    const two = await planTiger(src, { states: [], cities: [] }, req([OLD_SAYBROOK, CLINTON]));
    expect(r.itinerary.meters).toBeCloseTo(one.itinerary.meters + two.itinerary.meters, 3);
  }, 60_000);

  test("round trip", async () => {
    const r = await planTiger(
      src,
      { states: [], cities: [] },
      {
        ...req([MIDDLETOWN, OLD_SAYBROOK]),
        roundTrip: true,
      },
    );
    expect(r.failedLeg).toBeUndefined();
    expect(r.itinerary.roundTrip).toBe(true);
    const back = await planTiger(src, { states: [], cities: [] }, req([OLD_SAYBROOK, MIDDLETOWN]));
    const out = await planTiger(src, { states: [], cities: [] }, req([MIDDLETOWN, OLD_SAYBROOK]));
    expect(r.itinerary.meters).toBeCloseTo(out.itinerary.meters + back.itinerary.meters, 3);
  }, 60_000);

  test("a later leg fails: the legs before it are kept", async () => {
    const sea = { lon: -71.6, lat: 40.4, label: "Sea" };
    const r = await planTiger(
      src,
      { states: [], cities: [] },
      req([MIDDLETOWN, OLD_SAYBROOK, sea]),
    );
    expect(r.failedLeg).toBe(1);
    expect(r.failure).toEqual({ reason: "unroutable" });
    expect((r.itinerary.meters / MI).toFixed(1)).toBe("25.8");
  }, 60_000);

  test("address cores are each looked up once", async () => {
    const shard = await addressShardReader(
      requiredFixtureValue(files.address["09"], 'expected files.address["09"]'),
    );
    const asked: string[] = [];
    const spy = {
      lookup: (c: string) => {
        asked.push(c);
        return shard.lookup(c);
      },
    };
    // Typed without its street type: the parse list holds both readings.
    const p = parseAddress("181 Cow Hill, Clinton, CT");
    if (p.kind !== "query") throw new Error(`parse: ${p.kind}`);
    const entries = await addressCandidates(spy, p.queries);
    expect(asked.length).toBe(new Set(p.queries.map((q) => q.core)).size);
    expect(new Set(asked).size).toBe(asked.length);
    expect(entries.some((e) => e.core === "COW HILL")).toBe(true);
    const clinton = requiredFixtureValue(
      src.places.localities.find((l) => l.kind === "cousub" && l.name === "Clinton"),
      'expected src.places.localities.find((l) => l.kind === "cousub" && l.name === "C',
    );
    const hits = matchEntries(p.queries, entries, {
      places: new Set(),
      cousubs: new Set([clinton.code]),
    });
    expect(hits.length).toBeGreaterThan(0);
  }, 60_000);

  test("a leg the rings cannot join within the budget fails with the miles searched", async () => {
    // A graph with no nodes: no window reaches it, so the two far-apart
    // windows never join, and a one-tile budget stops the rings at once.
    const empty: TigerGraph = {
      nodeLon: new Int32Array(0),
      nodeLat: new Int32Array(0),
      nodeLayer: new Uint8Array(0),
      first: new Uint32Array(1),
      adjEdge: new Uint32Array(0),
      edgeA: new Uint32Array(0),
      edgeB: new Uint32Array(0),
      edgeCm: new Uint32Array(0),
      edgeRoad: new Uint32Array(0),
      geomOffset: new Float64Array(1),
      tlidFirst: new Uint32Array(1),
      tlids: new Float64Array(0),
      roads: [],
    };
    const GREENWICH = { lon: -73.6285, lat: 41.0262 };
    const THOMPSON = { lon: -71.8626, lat: 41.9584 };
    const r = await planTiger(
      { ...src, graph: empty },
      { states: [], cities: [] },
      req([GREENWICH, THOMPSON]),
      { budget: byteBudget((tx, ty) => src.tiles.bytes(tx, ty), 1) },
    );
    expect(r.failedLeg).toBe(0);
    // The windows grew to MAX_WINDOW_RADIUS (8 tiles): 8.5 × 0.05° ≈ 29 mi.
    expect(r.failure).toEqual({ reason: "budget", miles: 29 });
    expect(r.itinerary.steps).toEqual([]);
  }, 60_000);

  test("the trimmed leg network describes the route as the full one does", async () => {
    for (const o of ["quickest", "shortest"] as const) {
      const trimmed = await planTiger(
        src,
        { states: [], cities: [] },
        req([MIDDLETOWN, OLD_SAYBROOK], o),
      );
      const full = await planTiger(
        src,
        { states: [], cities: [] },
        req([MIDDLETOWN, OLD_SAYBROOK], o),
        { trim: false },
      );
      const rows = (r: typeof full) =>
        r.itinerary.steps.map((s) => ({
          kind: s.kind,
          side: s.side,
          road: s.road,
          heading: s.heading,
          leg: Math.round(s.legMeters),
        }));
      expect(rows(trimmed)).toEqual(rows(full));
      expect(trimmed.itinerary.seconds).toBeCloseTo(full.itinerary.seconds, 6);
    }
  }, 120_000);

  test("towns: one per name and county, county names", () => {
    const towns = tigerTowns(src.places);
    const clinton = towns.filter((t) => t.name === "Clinton");
    expect(clinton.length).toBe(1);
    expect(clinton[0]).toMatchObject({ state: "Connecticut", county: "Middlesex County" });
    const keys = towns.map((t) => `${t.name}|${String(t.county)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("known-answer itinerary", async () => {
    // Checked by eye against the map: Main St north out of Middletown, CT 9
    // south down the river for most of the way, then CT 154 and US 1 into
    // Old Saybrook — 25.8 mi.
    const r = await planTiger(src, { states: [], cities: [] }, req([MIDDLETOWN, OLD_SAYBROOK]));
    const rows = r.itinerary.steps.map((s) => [
      s.kind,
      s.road ? `${s.road.kind} ${s.road.number ?? ""} ${s.road.name}` : "",
      s.heading,
      (s.legMeters / MI).toFixed(1),
    ]);
    expect(rows).toEqual([
      ["depart", "S 17A Main St", "N", "0.6"],
      ["turn", "S 9 Chester Bowles Hwy", "SE", "22.8"],
      ["turn", "S 154 Middlesex Tpke", "S", "1.7"],
      ["bear", "US 1 Boston Post Road", "S", "0.3"],
      ["bear", "S 154 College St", "S", "0.4"],
      ["arrive", "", "S", "0.0"],
    ]);
    expect((r.itinerary.meters / MI).toFixed(1)).toBe("25.8");
  }, 60_000);
});

test("tigerTowns weighs each town by its roads (Find's ranking)", () => {
  const loc = (kind: "place" | "cousub", name: string, county: string, roads?: number) => ({
    kind,
    state: "25",
    county,
    code: `${kind}${name}`,
    name,
    lon: -71,
    lat: 42,
    ...(roads !== undefined ? { roads } : {}),
  });
  const towns = tigerTowns({
    localities: [
      loc("cousub", "Boston", "025", 21_000),
      loc("place", "Boston", "025", 20_500),
      loc("place", "Quincy", "021", 3_000),
      loc("cousub", "Old", "001"),
    ],
    counties: { "25025": "Suffolk", "25021": "Norfolk", "25001": "Barnstable" },
    zips: {},
  });
  // One row for Boston (the place), weighed by the larger filing.
  expect(towns.map((t) => [t.name, t.weight])).toEqual([
    ["Boston", 21_000],
    ["Quincy", 3_000],
    ["Old", undefined],
  ]);
});

test("Find ranks real national towns by size: Boston, Springfield, Portland", () => {
  // Every Boston, Springfield and Portland locality of the national 2006 disc
  // (places.json, Task 18b build), with their counties.
  const places = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../test-fixtures/tiger/towns-2006-national.json"),
      "utf8",
    ),
  ) as PlacesFile;
  const index = buildSearchIndex({ cities: tigerTowns(places), roads: [], pins: [] });
  const top = (q: string, n: number) => candidates(index, q, n).map((c) => c.label);
  expect(top("Boston", 1)).toEqual(["Boston, MA"]);
  expect(top("Springfield", 3)).toEqual(["Springfield, MO", "Springfield, MA", "Springfield, IL"]);
  expect(top("Portland", 2)).toEqual(["Portland, OR", "Portland, ME"]);
  // Deterministic: the same order every build of the index.
  const again = buildSearchIndex({ cities: tigerTowns(places), roads: [], pins: [] });
  expect(candidates(again, "Boston", 50)).toEqual(candidates(index, "Boston", 50));
});
