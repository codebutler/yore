import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { NetRoad } from "./network.ts";
import { routingRoads, type RoutingFile } from "./router.ts";
import {
  buildFormerIndex,
  buildSearchIndex,
  candidates,
  formatPopulation,
  search,
  searchFormer,
  stateQualified,
} from "./search-index.ts";
import { tigerFilesFromIso } from "../../scripts/atlas/tiger/iso-files.ts";
import { openTigerSource, tigerTowns } from "./tiger/plan.ts";

const towns = [
  { name: "Hot Springs", state: "Arkansas", lon: -93.05, lat: 34.5, pop: 38_000 },
  { name: "Colorado Springs", state: "Colorado", lon: -104.82, lat: 38.83, pop: 587_000 },
  { name: "Palm Springs", state: "California", lon: -116.55, lat: 33.83, pop: 47_000 },
  { name: "Springfield", state: "Missouri", lon: -93.29, lat: 37.21, pop: 160_000 },
  { name: "Denver", state: "Colorado", lon: -104.99, lat: 39.74, pop: 2_000_000 },
];
const road = (name: string, lvl: NetRoad["lvl"], pts: [number, number][]): NetRoad => ({
  name,
  lvl,
  type: "Major Highway",
  toll: false,
  expressway: false,
  pts,
});
const sq = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];
// Wyoming west of -105, Nebraska east of it, both y 40..45.
const states = [
  { name: "Wyoming", rings: [sq(-111, 40, -105, 45)] },
  { name: "Nebraska", rings: [sq(-105, 40, -96, 45)] },
];
const roads = [
  road("80", "I", [
    [-110, 41],
    [-107, 41],
    [-105.5, 41],
  ]),
  road("80", "I", [
    [-104.5, 41],
    [-100, 41],
    [-97, 41],
  ]),
  road("30", "US", [
    [-109, 42],
    [-106, 42],
  ]),
];
const index = buildSearchIndex({
  cities: towns,
  roads,
  pins: [{ lon: -100, lat: 41, label: "Spring cabin" }],
  states,
});

describe("search index", () => {
  test("spring finds Colorado Springs first by population among Springs", () => {
    const names = requiredFixtureValue(
      search(index, "springs").groups[0],
      'expected search(index, "springs").groups[0]',
    ).items.map((h) => h.label);
    expect(names.slice(0, 3)).toEqual(["Colorado Springs", "Palm Springs", "Hot Springs"]);
    const spring = requiredFixtureValue(
      search(index, "spring").groups.find((g) => g.kind === "cities"),
      'expected search(index, "spring").groups.find((g) => g.kind === "cities")',
    );
    // Names that begin with the query come first (Springfield), then the Springs by size.
    expect(spring.items.map((h) => h.label)).toEqual([
      "Springfield",
      "Colorado Springs",
      "Palm Springs",
      "Hot Springs",
    ]);
    expect(requiredFixtureValue(spring.items[1], "expected spring.items[1]").detail).toBe(
      "CO · 587k",
    );
  });

  test("marks the matched characters", () => {
    const hit = requiredFixtureValue(
      requiredFixtureValue(
        search(index, "dnv").groups[0],
        'expected search(index, "dnv").groups[0]',
      ).items[0],
      'expected requiredFixtureValue(search(index, "dnv").groups[0], "expected search(',
    );
    expect(hit.label).toBe("Denver");
    expect(hit.marks).toEqual([0, 2, 3]);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          search(index, "den").groups[0],
          'expected search(index, "den").groups[0]',
        ).items[0],
        'expected requiredFixtureValue(search(index, "den").groups[0], "expected search(',
      ).marks,
    ).toEqual([0, 1, 2]);
  });

  test("I-80 groups as one highway per state", () => {
    const hw = requiredFixtureValue(
      search(index, "I-80").groups.find((g) => g.kind === "highways"),
      'expected search(index, "I-80").groups.find((g) => g.kind === "highways")',
    );
    expect(hw.items.map((h) => h.id).sort()).toEqual(["hwy:I-80|NE", "hwy:I-80|WY"]);
    const wy = requiredFixtureValue(
      hw.items.find((h) => h.id.endsWith("|WY")),
      'expected hw.items.find((h) => h.id.endsWith("|WY"))',
    );
    expect(wy.extent).toEqual([-110, 41, -105.5, 41]);
    expect(wy.detail.startsWith("WY · ")).toBe(true);
    // A typed "i80" finds it too; US-30 is its own highway.
    expect(
      requiredFixtureValue(
        search(index, "i80").groups[0],
        'expected search(index, "i80").groups[0]',
      ).items.length,
    ).toBe(2);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          search(index, "US-30").groups[0],
          'expected search(index, "US-30").groups[0]',
        ).items[0],
        'expected requiredFixtureValue(search(index, "US-30").groups[0], "expected searc',
      ).id,
    ).toBe("hwy:US-30|WY");
  });

  test("pins match by label", () => {
    const pins = requiredFixtureValue(
      search(index, "cabin").groups.find((g) => g.kind === "pins"),
      'expected search(index, "cabin").groups.find((g) => g.kind === "pins")',
    );
    expect(pins.items[0]).toMatchObject({ label: "Spring cabin", lon: -100, lat: 41 });
  });

  test("coordinates row", () => {
    const r = search(index, " 39.7392, -104.9903 ");
    expect(requiredFixtureValue(r.groups[0], "expected r.groups[0]").kind).toBe("coordinates");
    expect(requiredFixtureValue(r.groups[0], "expected r.groups[0]").items[0]).toMatchObject({
      lat: 39.7392,
      lon: -104.9903,
    });
    // lon, lat order is read when only it fits the map.
    expect(
      requiredFixtureValue(
        search(index, "-104.99, 39.74").groups[0],
        'expected search(index, "-104.99, 39.74").groups[0]',
      ).items[0],
    ).toMatchObject({ lat: 39.74 });
  });

  test("out-of-bbox coordinates give no row", () => {
    expect(search(index, "10, 20").groups.some((g) => g.kind === "coordinates")).toBe(false);
    expect(search(index, "61.2, -149.9").total).toBe(0);
  });

  test("empty query gives no groups", () => {
    expect(search(index, "")).toEqual({ groups: [], total: 0 });
    expect(search(index, "   ")).toEqual({ groups: [], total: 0 });
  });

  test("limit cuts the lists, total counts every match", () => {
    const r = search(index, "s", 2);
    expect(r.groups.reduce((n, g) => n + g.items.length, 0)).toBe(2);
    expect(r.total).toBeGreaterThan(2);
  });

  test("candidates: places, pins and coordinates, not highways", () => {
    const c = candidates(index, "spring");
    expect(c.map((x) => x.label)).toEqual([
      "Springfield, MO",
      "Colorado Springs, CO",
      "Palm Springs, CA",
      "Hot Springs, AR",
      "Spring cabin",
    ]);
    expect(candidates(index, "I-80")).toEqual([]);
    expect(candidates(index, "39.7, -105")[0]).toMatchObject({ detail: "Coordinates" });
  });

  test("prebuilt highways", () => {
    // A TIGER disc's rows replace the roads-derived ones, in their own order.
    const rows = [
      {
        id: "S9:CT",
        label: "CT 9",
        detail: "CT · 47 mi",
        lon: -72.5,
        lat: 41.5,
        extent: [-72.7, 41.2, -72.4, 41.8] as [number, number, number, number],
      },
      {
        id: "S17ALT:CT",
        label: "CT 17 Alt",
        detail: "CT · 2 mi",
        lon: -72.6,
        lat: 41.6,
        extent: [-72.61, 41.59, -72.59, 41.61] as [number, number, number, number],
      },
    ];
    const idx = buildSearchIndex({ cities: towns, roads, pins: [], states, highways: rows });
    expect(idx.highways.map((h) => h.id)).toEqual(["hwy:S9:CT", "hwy:S17ALT:CT"]);
    expect(search(idx, "I-80").groups.some((g) => g.kind === "highways")).toBe(false);
    const hw = requiredFixtureValue(
      search(idx, "CT 9").groups.find((g) => g.kind === "highways"),
      'expected search(idx, "CT 9").groups.find((g) => g.kind === "highways")',
    );
    expect(hw.items[0]).toMatchObject({
      label: "CT 9",
      detail: "CT · 47 mi",
      lon: -72.5,
      lat: 41.5,
      extent: [-72.7, 41.2, -72.4, 41.8],
    });
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          search(idx, "17 alt").groups[0],
          'expected search(idx, "17 alt").groups[0]',
        ).items[0],
        'expected requiredFixtureValue(search(idx, "17 alt").groups[0], "expected search',
      ).label,
    ).toBe("CT 17 Alt");
  });

  test("county detail", () => {
    const ct = [
      {
        name: "Middletown",
        state: "Connecticut",
        lon: -72.65,
        lat: 41.56,
        county: "Middlesex County",
      },
      {
        name: "Clinton",
        state: "Connecticut",
        lon: -72.53,
        lat: 41.28,
        county: "Middlesex County",
      },
      { name: "Clinton", state: "Connecticut", lon: -73.0, lat: 41.9, county: "Litchfield County" },
    ];
    const idx = buildSearchIndex({ cities: ct, roads: [], pins: [] });
    const town = requiredFixtureValue(
      requiredFixtureValue(
        search(idx, "Middletown").groups[0],
        'expected search(idx, "Middletown").groups[0]',
      ).items[0],
      'expected requiredFixtureValue(search(idx, "Middletown").groups[0], "expected se',
    );
    expect(town.detail).toBe("CT · Middlesex County");
    const clintons = requiredFixtureValue(
      search(idx, "Clinton").groups[0],
      'expected search(idx, "Clinton").groups[0]',
    ).items;
    expect(clintons.map((h) => h.detail).sort()).toEqual([
      "CT · Litchfield County",
      "CT · Middlesex County",
    ]);
    expect(new Set(clintons.map((h) => h.id)).size).toBe(2);
  });

  test("towns without a population rank by weight, largest first", () => {
    const tiger = [
      {
        name: "Boston",
        state: "Arkansas",
        lon: -93.8,
        lat: 35.7,
        county: "Franklin County",
        weight: 40,
      },
      {
        name: "Boston",
        state: "Arkansas",
        lon: -93.6,
        lat: 35.9,
        county: "Madison County",
        weight: 12,
      },
      {
        name: "Boston",
        state: "Massachusetts",
        lon: -71.09,
        lat: 42.32,
        county: "Suffolk County",
        weight: 9000,
      },
      {
        name: "Boston",
        state: "Georgia",
        lon: -83.79,
        lat: 30.79,
        county: "Thomas County",
        weight: 40,
      },
    ];
    const idx = buildSearchIndex({ cities: tiger, roads: [], pins: [] });
    // Equal weights keep the source's order (deterministic).
    expect(
      requiredFixtureValue(
        search(idx, "Boston").groups[0],
        'expected search(idx, "Boston").groups[0]',
      ).items.map((h) => h.detail),
    ).toEqual([
      "MA · Suffolk County",
      "AR · Franklin County",
      "GA · Thomas County",
      "AR · Madison County",
    ]);
    expect(
      requiredFixtureValue(candidates(idx, "Boston")[0], 'expected candidates(idx, "Boston")[0]')
        .label,
    ).toBe("Boston, MA");
  });

  test("formats populations", () => {
    expect(formatPopulation(587_432)).toBe("587k");
    expect(formatPopulation(1_234_000)).toBe("1.2M");
    expect(formatPopulation(2_000_000)).toBe("2M");
    expect(formatPopulation(850)).toBe("850");
    expect(formatPopulation(0)).toBe("");
  });
});

describe("a place qualified by its state", () => {
  test("reads the state after the last comma, by code or name", () => {
    expect(stateQualified("Hartford, CT")).toEqual({ name: "Hartford", abbr: "CT" });
    expect(stateQualified("hartford ,  ct ")).toEqual({ name: "hartford", abbr: "CT" });
    expect(stateQualified("Boston, Massachusetts")).toEqual({ name: "Boston", abbr: "MA" });
    expect(stateQualified("Washington, district of  columbia")).toEqual({
      name: "Washington",
      abbr: "DC",
    });
    expect(stateQualified("Hartford")).toBeNull();
    expect(stateQualified("Hartford, Nowhere")).toBeNull();
    expect(stateQualified(", CT")).toBeNull();
  });

  test("finds the towns of that name in that state only", () => {
    const hits = (q: string) =>
      search(index, q)
        .groups.find((g) => g.kind === "cities")
        ?.items.map((h) => h.label) ?? [];
    expect(hits("Springfield, MO")).toEqual(["Springfield"]);
    expect(hits("Springs, Colorado")).toEqual(["Colorado Springs"]);
    expect(hits("Denver, CO")[0]).toBe("Denver");
    expect(hits("Denver, AR")).toEqual([]);
    // A highway takes the state too: I-80 is in Wyoming and Nebraska.
    const hwy = search(index, "I-80, NE").groups.find((g) => g.kind === "highways");
    expect(hwy?.items.map((h) => h.detail.split(" · ")[0])).toEqual(["NE"]);
  });

  // A live check: Find said "No matches" for "Hartford, CT" on the 1992
  // national disc while Directions resolved it.
  for (const iso of ["atlas-1992-ct-street.iso"])
    test(`"Hartford, CT" finds Hartford on ${iso}`, async () => {
      const bytes = readFileSync(new URL(`../../test-fixtures/${iso}`, import.meta.url));
      const src = await openTigerSource(await tigerFilesFromIso(new Uint8Array(bytes)));
      const tiger = buildSearchIndex({
        cities: tigerTowns(src.places),
        roads: [],
        pins: [],
        highways: src.highways,
      });
      for (const q of ["Hartford, CT", "Hartford, Connecticut"]) {
        const cities = search(tiger, q).groups.find((g) => g.kind === "cities");
        expect(cities?.items[0]?.label).toBe("Hartford");
        expect(cities?.items[0]?.detail).toStartWith("CT");
      }
      expect(search(tiger, "Hartford, MA").total).toBe(0);
      expect(candidates(tiger, "Hartford, CT")[0]?.label).toBe("Hartford, CT");
    });
});

describe("search index on the real data", () => {
  const dir = new URL("./", import.meta.url);
  const us = JSON.parse(readFileSync(new URL("us.json", dir), "utf8")) as {
    states: { name: string; rings: [number, number][][] }[];
    towns: { name: string; state: string; lon: number; lat: number; pop: number }[];
  };
  const file = JSON.parse(readFileSync(new URL("us-routing.json", dir), "utf8")) as RoutingFile;
  const src = { cities: us.towns, roads: routingRoads(file), pins: [], states: us.states };

  test("builds fast and answers fast; real queries make sense", () => {
    buildSearchIndex(src); // warm
    const t0 = performance.now();
    const big = buildSearchIndex(src);
    const buildMs = performance.now() - t0;
    const t1 = performance.now();
    for (const q of ["den", "i-80", "springs", "co-470", "s", "new y"]) search(big, q);
    const queryMs = (performance.now() - t1) / 6;
    console.log(`[atlas-search] build ${buildMs.toFixed(1)} ms, query ${queryMs.toFixed(2)} ms`);
    // Timing is asserted off CI only: the shared runner measured 137 ms for a
    // ~55 ms build (#2393's merge to main). The log line above still reports it.
    if (!process.env.CI) {
      expect(buildMs).toBeLessThan(100);
      expect(queryMs).toBeLessThan(10);
    }
    const cs = requiredFixtureValue(
      requiredFixtureValue(
        search(big, "colorado springs").groups[0],
        'expected search(big, "colorado springs").groups[0]',
      ).items[0],
      'expected requiredFixtureValue(search(big, "colorado springs").groups[0], "expec',
    );
    expect(cs.detail.startsWith("CO · ")).toBe(true);
    const i80 = requiredFixtureValue(
      search(big, "I-80").groups.find((g) => g.kind === "highways"),
      'expected search(big, "I-80").groups.find((g) => g.kind === "highways")',
    ).items;
    const states80 = i80.map((h) => h.id.split("|")[1]);
    for (const state of ["CA", "NV", "UT", "WY", "NE", "IA", "IL"])
      expect(states80).toContain(state);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          search(big, "rawlins").groups[0],
          'expected search(big, "rawlins").groups[0]',
        ).items[0],
        'expected requiredFixtureValue(search(big, "rawlins").groups[0], "expected searc',
      ).detail.startsWith("WY"),
    ).toBe(true);
  });
});

describe("an edition's reach", () => {
  const road = (pts: [number, number][]): NetRoad => ({
    pts,
    name: "1",
    type: "Major Highway",
    lvl: "US",
    toll: false,
    expressway: false,
  });
  test("coordinates outside the lower 48 are found where the edition's roads reach", () => {
    const lower48 = buildSearchIndex({
      cities: [],
      roads: [
        road([
          [-100, 40],
          [-99, 40],
        ]),
      ],
      pins: [],
    });
    expect(search(lower48, "61.2181, -149.9003").groups).toEqual([]);
    const withAlaska = buildSearchIndex({
      cities: [],
      roads: [
        road([
          [-100, 40],
          [-99, 40],
        ]),
        road([
          [-150, 61],
          [-147, 65],
        ]),
      ],
      pins: [],
    });
    const hit = requiredFixtureValue(
      search(withAlaska, "61.2181, -149.9003").groups[0],
      'expected search(withAlaska, "61.2181, -149.9003").groups[0]',
    );
    expect(hit.kind).toBe("coordinates");
    expect(requiredFixtureValue(hit.items[0], "expected hit.items[0]")).toMatchObject({
      lat: 61.2181,
      lon: -149.9003,
    });
  });
});

describe("former places", () => {
  const place = {
    id: 1923651,
    name: "American LIterary Scientific and Military Academy (historical)",
    cls: "School",
    state: "CT",
    county: "Middlesex",
    lon: -72.655649,
    lat: 41.5559319,
    desc: null,
  };
  const idx = buildSearchIndex({ cities: towns, roads, pins: [], states });
  /** Find's groups with the worker's answer for `q` over `places`. */
  const find = (places: (typeof place)[], q: string, limit = 50) =>
    search(idx, q, limit, searchFormer(buildFormerIndex(places), q, limit));

  test("a former place is found, with its class, state and county", () => {
    const g = find([place], "literary").groups.find((x) => x.kind === "former");
    expect(g?.items[0]?.label).toBe(place.name);
    expect(g?.items[0]?.detail.startsWith("School · CT · Middlesex County")).toBe(true);
    expect(g?.items[0]?.id).toBe("former:1923651");
  });
  test("a description follows the detail, cut at 80 characters", () => {
    const long = "x".repeat(200);
    const items =
      find(
        [
          { ...place, desc: "A school." },
          { ...place, id: 2, desc: long },
        ],
        "literary",
      ).groups.find((x) => x.kind === "former")?.items ?? [];
    expect(items[0]?.detail).toBe("School · CT · Middlesex County — A school.");
    const cut = items[1]?.detail.split(" — ")[1] ?? "";
    expect(cut.length).toBe(80);
    expect(cut.endsWith("…")).toBe(true);
  });
  test("without former places there is no group, and stops never offer one", () => {
    expect(search(index, "literary").groups.some((x) => x.kind === "former")).toBe(false);
    expect(candidates(idx, "literary")).toEqual([]);
  });

  // The names a national query meets: whole names, name starts, names holding
  // the query at a word start and inside a word, and scattered letters.
  const names = [
    "Lit",
    "Little Rock (historical)",
    "Old Littleton",
    "Split Rock",
    "Lake Itasca",
    "Lily Tank",
    "Millet",
    "LIT",
    "Glitter Gulch",
    "Lost City",
    "Lincoln Town",
    "Little Lit",
    "Elm",
    "Pilot Knob",
  ];
  const many = Array.from({ length: 400 }, (_, i) => ({
    ...place,
    id: i,
    name: `${String(names[(i * 5) % names.length])} ${String(i)}`,
  }));
  /** Today's ranking of every place, as the pins group ranks its labels: the oracle. */
  const ranked = (places: (typeof place)[], q: string, limit: number) => {
    const pins = places.map((p) => ({ label: p.name, lon: p.lon, lat: p.lat }));
    const r = search({ towns: [], highways: [], pins, bbox: [-180, -90, 180, 90] }, q, limit);
    return { items: r.groups.find((g) => g.kind === "pins")?.items ?? [], total: r.total };
  };
  for (const q of ["l", "li", "lit", "lt", "it", "lim", "rock", "pilot k", "zz"])
    for (const limit of [1, 5, 50, 1000])
      test(`"${q}" (limit ${String(limit)}) ranks as ranking every place would`, () => {
        // Every name is unique (its number), so the labels name the places.
        const want = ranked(many, q, limit);
        const got = searchFormer(buildFormerIndex(many), q, limit);
        expect(got.total).toBe(want.total);
        expect(got.hits.map((h) => [h.label, h.marks])).toEqual(
          want.items.map((h) => [h.label, h.marks]),
        );
      });

  test("former places follow the highways, and the pins get the room left", () => {
    const pins = [{ label: "Lit pin", lon: -72.6, lat: 41.5 }];
    const withPins = buildSearchIndex({ cities: [], roads: [], pins });
    const answer = searchFormer(buildFormerIndex(many), "lit", 3);
    const r = search(withPins, "lit", 3, answer);
    expect(r.groups.map((g) => [g.kind, g.items.length])).toEqual([["former", 3]]);
    expect(r.total).toBe(answer.total + 1);
    const roomy = search(withPins, "lit", 1000, searchFormer(buildFormerIndex(many), "lit", 1000));
    expect(roomy.groups.map((g) => g.kind)).toEqual(["former", "pins"]);
  });
});

test("world coordinate Find keeps latitude first beyond the northern and southern settlements", () => {
  const index = buildSearchIndex({
    bbox: [-180, -90, 180, 90],
    cities: towns,
    roads: [],
    pins: [],
  });
  for (const lat of [80, -60])
    expect(search(index, String(lat) + ", 0").groups[0]?.items[0]).toMatchObject({ lon: 0, lat });
});
