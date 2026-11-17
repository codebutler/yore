// scripts/build-atlas-data-iso.test.js
import { test, expect } from "bun:test";
import { buildIso } from "./lib/iso-builder.ts";
import { sha256Hex } from "../sdk/system/packages/internal/verify.ts";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { buildAtlasDiscFiles, datasetFromSource, VOLUME_LABEL } from "./build-atlas-data-iso.mjs";

// A tiny synthetic dataset exercising every layer (incl. the optional ones the
// --from-base bootstrap omits) so the shard layout + determinism are covered
// without depending on the committed fixture.
const DATASET = {
  bbox: [-125, 24, -66.5, 49.5],
  states: [
    {
      name: "Test",
      rings: [
        [
          [-100, 40],
          [-99, 40],
          [-99, 41],
          [-100, 40],
        ],
      ],
    },
  ],
  lakes: [
    {
      rings: [
        [
          [-90, 45],
          [-89, 45],
          [-89, 46],
          [-90, 45],
        ],
      ],
    },
  ],
  roads: [
    {
      pts: [
        [-100, 40],
        [-95, 41],
        [-90, 42],
      ],
    },
  ],
  cities: [{ lon: -97, lat: 40, name: "Testville", state: "NE", pop: 1000, cap: 1 }],
  counties: [
    {
      name: "Testco",
      state: "31",
      rings: [
        [
          [-99, 40],
          [-98, 40],
          [-98, 41],
          [-99, 40],
        ],
      ],
    },
  ],
  secondaryRoads: [
    {
      pts: [
        [-98, 40],
        [-97, 40],
      ],
      cls: "S",
    },
  ],
  builtFrom: "unit-test",
};

test("atlas-data disc build is deterministic", async () => {
  const a = buildIso({ volumeLabel: VOLUME_LABEL, files: buildAtlasDiscFiles(DATASET) });
  const b = buildIso({ volumeLabel: VOLUME_LABEL, files: buildAtlasDiscFiles(DATASET) });
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});

test("disc layout includes a shard per present layer", () => {
  const files = buildAtlasDiscFiles(DATASET);
  for (const path of [
    "/meta.json",
    "/geometry/states.json",
    "/geometry/counties.json",
    "/water/lakes.json",
    "/roads/primary.json",
    "/roads/secondary.json",
    "/places/cities.json",
  ]) {
    expect(files[path]).toBeInstanceOf(Uint8Array);
  }
});

test("optional layers are omitted when absent", () => {
  const lean = {
    bbox: DATASET.bbox,
    states: DATASET.states,
    lakes: DATASET.lakes,
    roads: DATASET.roads,
    cities: DATASET.cities,
    builtFrom: "lean",
  };
  const files = buildAtlasDiscFiles(lean);
  expect(files["/geometry/counties.json"]).toBeUndefined();
  expect(files["/roads/secondary.json"]).toBeUndefined();
  expect(files["/geometry/states.json"]).toBeInstanceOf(Uint8Array);
});

/** @param {Uint8Array | undefined} u8
 * @returns {unknown} */
const gunzipJson = (u8) => {
  if (!u8) throw new Error("missing shard");
  return JSON.parse(gunzipSync(Buffer.from(u8)).toString("utf8"));
};
/** @typedef {{routing?: number, layers: Record<string, number>}} DiscMeta */
/** @param {Uint8Array | undefined} u8 */
const gunzipMeta = (u8) => /** @type {DiscMeta} */ (gunzipJson(u8));

// The road attributes routing needs (scripts/build-mapdata.mjs roadAttributes).
const ROUTING_ROADS = [
  {
    name: "80",
    type: "Major Highway",
    lvl: "I",
    toll: 1,
    xw: 1,
    alt: "Lincoln Hwy",
    pts: [
      [-100.12345, 40.5],
      [-99, 40.6],
    ],
  },
  {
    name: "Ferry",
    type: "Ferry Route",
    lvl: "F",
    pts: [
      [-122.4, 47.6],
      [-122.5, 47.6],
    ],
  },
];

test("a disc with routing roads carries them whole and says so in meta.routing", () => {
  const states = [{ name: "Alaska", abbr: "AK", rings: [] }];
  const towns = [{ name: "Fairbanks", state: "Alaska", lon: -147.7, lat: 64.8, pop: 1, rank: 5 }];
  const files = buildAtlasDiscFiles({
    ...DATASET,
    routing: { roads: ROUTING_ROADS, states, towns },
  });
  const routing = /** @type {{roads: unknown[], states: unknown[], towns: unknown[]}} */ (
    gunzipJson(files["/roads/routing.json"])
  );
  expect(routing.roads).toEqual(ROUTING_ROADS);
  expect(routing.states).toEqual(states);
  expect(routing.towns).toEqual(towns);
  const meta = gunzipMeta(files["/meta.json"]);
  expect(meta.routing).toBe(1);
  expect(meta.layers.routing).toBe(2);
});

test("a disc without routing roads has no routing marker", () => {
  const files = buildAtlasDiscFiles(DATASET);
  expect(files["/roads/routing.json"]).toBeUndefined();
  expect(gunzipMeta(files["/meta.json"]).routing).toBeUndefined();
});

test("drawn roads keep their attributes", () => {
  const roads = [
    {
      ...ROUTING_ROADS[0],
      pts: [
        [-100, 40],
        [-99, 41],
      ],
    },
  ];
  const files = buildAtlasDiscFiles({ ...DATASET, roads });
  expect(gunzipJson(files["/roads/primary.json"])).toEqual(roads);
});

test("the source build keeps Natural Earth's road fields and corrections", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-src-"));
  /** @param {unknown[]} features */
  const fc = (features) => JSON.stringify({ type: "FeatureCollection", features });
  const ring = [
    [-150, 60],
    [-148, 60],
    [-148, 62],
    [-150, 60],
  ];
  writeFileSync(
    join(dir, "ne_10m_admin_1_states_provinces.json"),
    fc([
      {
        type: "Feature",
        properties: { iso_a2: "US", name: "Alaska", postal: "AK" },
        geometry: { type: "Polygon", coordinates: [ring] },
      },
    ]),
  );
  writeFileSync(join(dir, "ne_10m_lakes.json"), fc([]));
  writeFileSync(
    join(dir, "ne_10m_populated_places.json"),
    fc([
      {
        type: "Feature",
        properties: {
          ADM0_A3: "PRI",
          SOV_A3: "USA",
          NAME: "San Juan",
          ADM0NAME: "Puerto Rico",
          ADM1NAME: null,
          POP_MAX: 2000000,
          SCALERANK: 2,
        },
        geometry: { type: "Point", coordinates: [-66.1, 18.45] },
      },
      {
        type: "Feature",
        properties: {
          ADM0_A3: "DOM",
          SOV_A3: "DOM",
          NAME: "Santo Domingo",
          ADM1NAME: "Distrito Nacional",
          POP_MAX: 2000000,
          SCALERANK: 1,
        },
        geometry: { type: "Point", coordinates: [-69.9, 18.47] },
      },
      {
        type: "Feature",
        properties: {
          ADM0_A3: "USA",
          NAME: "Fairbanks",
          ADM1NAME: "Alaska",
          POP_MAX: 30000,
          SCALERANK: 5,
        },
        geometry: { type: "Point", coordinates: [-147.7164, 64.8378] },
      },
    ]),
  );
  /** @param {number} uident
   * @param {Record<string, unknown>} props
   * @param {[number, number][]} coordinates */
  const road = (uident, props, coordinates) => ({
    type: "Feature",
    properties: { sov_a3: "USA", uident, ...props },
    geometry: { type: "LineString", coordinates },
  });
  // The reviewed corrections must each match one feature, so the fixture
  // carries the feature each fix names.
  const { fixes } =
    /** @type {{fixes: {uident: number, match: Record<string, unknown>, set: Record<string, unknown>}[]}} */ (
      JSON.parse(readFileSync(new URL("./atlas/ne-road-fixes.json", import.meta.url), "utf8"))
    );
  const fixed = fixes.map((fx) =>
    road(fx.uident, { type: "Major Highway", ...fx.match }, [
      [-97, 40.8],
      [-97.1, 40.81],
    ]),
  );
  const roads = [
    ...fixed,
    road(
      1,
      {
        name: "1",
        type: "Major Highway",
        level: "Federal",
        toll: 1,
        expressway: 1,
        namealt: "Alt",
      },
      [
        [-150.123456, 61.2],
        [-149.9, 61.25],
        [-149.8, 61.3],
      ],
    ),
  ];
  writeFileSync(join(dir, "ne_10m_roads.json"), fc(roads));
  const ds = datasetFromSource(dir);
  // Alaska is in the disc's box (the built-in map stops at the lower 48):
  // its roads, and the state and towns the itinerary names.
  expect(ds.routing.states).toEqual([{ name: "Alaska", abbr: "AK", rings: [ring] }]);
  // Puerto Rico's towns are US-sovereign; the Dominican Republic's are not.
  expect(ds.routing.towns.map((t) => [t.name, t.state])).toEqual([
    ["San Juan", "Puerto Rico"],
    ["Fairbanks", "Alaska"],
  ]);
  const ak = ds.routing.roads.find((r) => r.name === "1");
  expect(ak).toEqual({
    name: "1",
    type: "Major Highway",
    lvl: "US",
    toll: 1,
    xw: 1,
    alt: "Alt",
    pts: [
      [-150.12346, 61.2],
      [-149.9, 61.25],
      [-149.8, 61.3],
    ],
  });
  // Each corrected feature carries its corrected name (I-80, not I-70).
  const corrected = ds.routing.roads.filter((x) => x.pts[0]?.[0] === -97).map((x) => x.name);
  expect(corrected).toEqual(fixes.map((fx) => fx.set.name ?? fx.match.name));
  const drawn = ds.roads.find((r) => r.name === "1");
  expect(drawn).toMatchObject({ type: "Major Highway", lvl: "US", toll: 1, xw: 1, alt: "Alt" });
});
