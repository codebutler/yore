import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import {
  encodeGraph,
  encodeTiles,
  TILE_DEG,
  tileChains,
  type HighwayRow,
  type PlacesFile,
} from "../../../apps/atlas/tiger/format.ts";
import { layerChains } from "../../../apps/atlas/tiger/topology.ts";
import { atIndex } from "../../../apps/atlas/must.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { decodeGraph3, encodeGraph3 } from "../../../apps/atlas/tiger/graph3.ts";
import { LINE_LEVELS, openLines } from "../../../apps/atlas/tiger/lines.ts";
import { openStreetStore, type StreetClass } from "../../../apps/atlas/tiger/streets.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";
import { countyPass, memoryBuckets, mergeRecords, topoOf } from "./buckets.ts";
import { assembleCounty } from "./county.ts";
import {
  BUCKET_GC_GROWTH,
  collectGarbage,
  collectGarbageIfGrown,
  DISC_PATHS,
  CD_BYTES,
  cdVerdict,
  discMeta,
  forEachLine,
  gzip,
  TigerDiscBuild,
  type StreetResult,
} from "./disc.ts";
import { ctFiles } from "./fixture.ts";
import { sortLandmarks } from "./find.ts";
import { buildGraph } from "./graph-build.ts";
import { memoryStreetDisc } from "./street-fixture.ts";
import { STREET_DP_METERS } from "./quantize.ts";
import { deflateRaw9 } from "./street-pass.ts";

const OPTS = { bucketDeg: 0.1, tileDeg: 0.05 };
const root = mkdtempSync(join(tmpdir(), "tiger-disc-test-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("disc build stages", () => {
  test("spooled local.bin and graph equal the in-memory encoders; Find files", () => {
    const work = join(root, "work");
    const disc = join(root, "disc");
    const b = new TigerDiscBuild({ year: 2006, work, ...OPTS });
    b.addCounty("09", "007", ctFiles(2006));
    expect(b.endCounties()).toEqual({});
    const r = b.buildRouting(disc, ["09"]);

    const p = countyPass(assembleCounty(ctFiles(2006), 2006, "09", "007"), "09", "007", OPTS);
    const whole = layerChains(mergeRecords(memoryBuckets([p]).all()).map(topoOf)).sort(
      (a, c) => a.tlid - c.tlid,
    );
    const gz = (x: Uint8Array): Uint8Array => gzipSync(x, { level: 9 });
    const local = readFileSync(join(disc, "routing", "local.bin"));
    expect(new Uint8Array(local)).toEqual(encodeTiles(tileChains(whole, 0.05), gz));
    const g = buildGraph(whole);
    expect(new Uint8Array(readFileSync(join(disc, "routing", "graph.bin")))).toEqual(
      encodeGraph(g.graph),
    );
    expect(new Uint8Array(readFileSync(join(disc, "routing", "graph-geom.bin")))).toEqual(g.geom);
    expect(r.parts.local).toBe(local.length);
    expect(r.addressStates).toEqual(["09"]);

    const places = JSON.parse(
      gunzipSync(readFileSync(join(disc, "places.json.gz"))).toString(),
    ) as PlacesFile;
    expect(places.counties["09007"]).toBe("Middlesex");
    expect(
      places.localities.find((l) => l.kind === "cousub" && l.name === "Clinton"),
    ).toBeDefined();
    expect(places.zips["06413"]).toBe("09");

    const rows = JSON.parse(
      gunzipSync(readFileSync(join(disc, "find", "highways.json.gz"))).toString(),
    ) as HighwayRow[];
    const i95 = requiredFixtureValue(
      rows.find((x) => x.label === "I-95"),
      'expected rows.find((x) => x.label === "I-95")',
    );
    expect(i95.id).toBe("I95:CT");
    expect(i95.detail).toMatch(/^CT · \d+ mi$/);
    expect(rows.find((x) => x.label === "CT 9")).toBeDefined();
    // Interstates first, then US routes, then state routes, by number.
    const kinds = rows.map((x) =>
      x.label.startsWith("I-") ? 0 : x.label.startsWith("US") ? 1 : 2,
    );
    expect(kinds).toEqual([...kinds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    for (const x of rows) {
      expect(x.lon).toBeGreaterThanOrEqual(x.extent[0]);
      expect(x.lon).toBeLessThanOrEqual(x.extent[2]);
    }
  }, 60_000);

  test("1992 county names lose their 'County'", () => {
    const b = new TigerDiscBuild({ year: 1992, work: join(root, "w92"), ...OPTS });
    b.addCounty("09", "007", ctFiles(1992));
    const disc = join(root, "d92");
    b.buildRouting(disc, ["09"]);
    const places = JSON.parse(
      gunzipSync(readFileSync(join(disc, "places.json.gz"))).toString(),
    ) as PlacesFile;
    expect(places.counties["09007"]).toBe("Middlesex");
    expect(places.counties["09001"]).toBe("Fairfield");
  }, 60_000);

  test("the counties' order does not change a byte", () => {
    // Middlesex filed twice, as two counties (every chain a duplicate across
    // them): added in either order, every disc file is the same.
    const build = (order: string[], tag: string): Map<string, Uint8Array> => {
      const b = new TigerDiscBuild({ year: 2006, work: join(root, `w${tag}`), ...OPTS });
      for (const c of order) b.addCounty("09", c, ctFiles(2006));
      b.endCounties();
      const disc = join(root, `d${tag}`);
      b.buildRouting(disc, ["09", "44"]);
      const out = new Map<string, Uint8Array>();
      for (const f of [
        "routing/local.bin",
        "routing/graph.bin",
        "routing/graph-geom.bin",
        "address/09.bin",
        "address/44.bin",
        "places.json.gz",
        "find/highways.json.gz",
      ])
        out.set(f, new Uint8Array(readFileSync(join(disc, f))));
      const d = b.drawingInputs();
      out.set("roads", new Uint8Array(readFileSync(d.roads)));
      out.set("places", new Uint8Array(readFileSync(d.places)));
      return out;
    };
    const a = build(["007", "009"], "a");
    const b = build(["009", "007"], "b");
    expect([...b.keys()]).toEqual([...a.keys()]);
    for (const [f, bytes] of a)
      expect(requiredFixtureValue(b.get(f), "expected b.get(f)")).toEqual(bytes);
    // A state with no entries still gets a (valid, empty) shard.
    expect(
      requiredFixtureValue(a.get("address/44.bin"), 'expected a.get("address/44.bin")').length,
    ).toBe(16);
  }, 120_000);
});

/** Every file under `dir`, relative path → bytes. */
function filesUnder(dir: string, at = ""): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) for (const [k, v] of filesUnder(dir, rel)) out.set(k, v);
    else out.set(rel, new Uint8Array(readFileSync(join(dir, rel))));
  }
  return new Map([...out].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** Middlesex 2006 (as `counties`, each filed as its own county) built in the street format. */
function streetBuild(
  tag: string,
  o: { counties?: string[]; states?: string[]; bucketDeg?: number; year?: 1992 | 2006 } = {},
): { disc: string; r: StreetResult; files: Map<string, Uint8Array> } {
  const year = o.year ?? 2006;
  const b = new TigerDiscBuild({
    year,
    work: join(root, `sw${tag}`),
    bucketDeg: o.bucketDeg ?? OPTS.bucketDeg,
    tileDeg: 0.05,
    drawing: false,
  });
  for (const c of o.counties ?? ["007"]) b.addCounty("09", c, ctFiles(year));
  expect(b.endCounties()).toEqual({});
  const disc = join(root, `sd${tag}`);
  const r = b.buildStreets(disc, o.states ?? ["09"]);
  return { disc, r, files: filesUnder(disc) };
}

describe("street disc build", () => {
  test("buildStreets on Middlesex 2006 writes the seven files and meta says format street with `classes`", async () => {
    const { disc, r, files } = streetBuild("one");
    const meta = discMeta({
      format: "street",
      year: 2006,
      volumeLabel: "ATLAS 2006",
      bbox: [-72.8, 41.2, -72.3, 41.7],
      builtFrom: "test",
      states: ["09"],
      classes: r.classes,
    });
    writeFileSync(join(disc, "meta.json"), gzip(new TextEncoder().encode(JSON.stringify(meta))));
    expect([...filesUnder(disc).keys()]).toEqual([
      "address/09.bin",
      "find/highways.json.gz",
      "meta.json",
      "places.json.gz",
      "routing/graph.bin",
      "routing/lines.bin",
      "streets.bin",
    ]);
    expect(meta).toEqual({
      version: 1,
      volumeLabel: "ATLAS 2006",
      format: "street",
      bbox: [-72.8, 41.2, -72.3, 41.7],
      builtFrom: "test",
      routing: 1,
      datum: "NAD83",
      tiger: {
        year: 2006,
        tileDeg: 0.05,
        bucketDeg: 0.5,
        q: 20,
        streets: "/streets.bin",
        graph: "/routing/graph.bin",
        lines: "/routing/lines.bin",
        places: "/places.json.gz",
        highways: "/find/highways.json.gz",
        address: "/address/{ss}.bin",
        states: ["09"],
        classes: r.classes,
      },
    });
    expect(r.classes.some((c) => c[1] === null)).toBe(true);

    // The on-disk files equal the in-memory street disc (at 0.5° buckets;
    // this build ran at 0.1°).
    const mem = memoryStreetDisc(2006);
    const get = (f: string): Uint8Array => requiredFixtureValue(files.get(f), f);
    expect(get("streets.bin")).toEqual(mem.streets);
    expect(get("routing/graph.bin")).toEqual(encodeGraph3(mem.graph, deflateRaw9));
    expect(r.classes).toEqual(mem.classes);
    expect(r.parts.streets).toBe(get("streets.bin").length);
    expect(r.parts.streetsNames).toBeGreaterThan(0);
    expect(r.parts.streetsNames).toBeLessThan(r.parts.streets);
    expect(r.pass.chains).toBe(mem.stats.chains);
    expect(r.pass.interiorNodePoints).toBe(0);

    // Every edge's line ends at its graph nodes (lines.bin and graph.bin
    // share edge order), at each level's q.
    const blob = (f: string): Blob => new Blob([get(f) as BlobPart]);
    const g = await decodeGraph3(get("routing/graph.bin"));
    const lines = await openLines(blob("routing/lines.bin"));
    const atQ = (v: number, q: number): number => Math.floor(v / q) * q + q / 2;
    for (let e = 0; e < g.edgeA.length; e++)
      for (const level of [0, 1] as const) {
        const { q } = LINE_LEVELS[level];
        const l = await lines.edgeLine(e, level);
        const a = atIndex(g.edgeA, e);
        const b = atIndex(g.edgeB, e);
        expect(l[0]).toEqual([atQ(atIndex(g.nodeLon, a), q), atQ(atIndex(g.nodeLat, a), q)]);
        expect(l[l.length - 1]).toEqual([
          atQ(atIndex(g.nodeLon, b), q),
          atQ(atIndex(g.nodeLat, b), q),
        ]);
      }

    // The address shard opens and finds a Middlesex street.
    const store = await openStreetStore(blob("streets.bin"), r.classes);
    const shard = await openAddressShard(blob("address/09.bin"), (id) => store.homeTile(id));
    expect(shard.cores().length).toBeGreaterThan(100);
    expect((await shard.lookup("MAIN")).length).toBeGreaterThan(0);
    expect(r.addressEntries["09"]).toBeGreaterThan(1000);
    expect(r.addressDropped).toEqual({});

    // Find.
    const rows = JSON.parse(gunzipSync(get("find/highways.json.gz")).toString()) as HighwayRow[];
    expect(rows.find((x) => x.label === "I-95")?.id).toBe("I95:CT");
    expect(r.highways).toBe(rows.length);
    // No pmtiles-format part.
    for (const f of ["roads.pmtiles", "routing/local.bin", "routing/graph-geom.bin"])
      expect(existsSync(join(disc, f))).toBe(false);
  }, 120_000);

  test("the counties' order does not change a byte (street)", () => {
    const a = streetBuild("ord-a", { counties: ["007", "009"], states: ["09", "44"] });
    const b = streetBuild("ord-b", { counties: ["009", "007"], states: ["09", "44"] });
    expect([...b.files.keys()]).toEqual([...a.files.keys()]);
    for (const [f, bytes] of a.files)
      expect(requiredFixtureValue(b.files.get(f), f)).toEqual(bytes);
    // A covered state with no postings gets an empty, valid shard.
    expect(a.r.addressEntries["44"]).toBe(0);
    return openAddressShard(
      new Blob([requiredFixtureValue(a.files.get("address/44.bin"), "44") as BlobPart]),
      () => [0, 0],
    ).then((s) => {
      expect(s.cores()).toEqual([]);
    });
  }, 240_000);

  test("the processing bucket size does not change a byte (street)", () => {
    // Postings and graph chains arrive in another order at 0.5° than at
    // 0.1°; the address and graph writers order them themselves.
    const a = streetBuild("b01", { bucketDeg: 0.1 });
    const b = streetBuild("b05", { bucketDeg: 0.5 });
    expect([...b.files.keys()]).toEqual([...a.files.keys()]);
    for (const [f, bytes] of a.files)
      expect(requiredFixtureValue(b.files.get(f), f)).toEqual(bytes);
  }, 240_000);

  test("an uncovered state's sides are counted in addressDropped", () => {
    const covered = streetBuild("cov");
    const { r, files } = streetBuild("unc", { states: ["44"] });
    expect(files.has("address/09.bin")).toBe(false);
    expect(r.addressStates).toEqual(["44"]);
    expect(r.addressEntries).toEqual({ "44": 0 });
    expect(r.addressDropped).toEqual({
      "09": requiredFixtureValue(covered.r.addressEntries["09"], "09"),
    });
  }, 240_000);

  test("places.json.gz carries Middlesex's RT7 landmarks", () => {
    const { files } = streetBuild("lm");
    const places = JSON.parse(
      gunzipSync(requiredFixtureValue(files.get("places.json.gz"), "places")).toString(),
    ) as PlacesFile;
    const rt7 = assembleCounty(ctFiles(2006), 2006, "09", "007").landmarks.filter(
      (l) => l.name && l.lon !== undefined && l.lat !== undefined,
    );
    const lm = requiredFixtureValue(places.landmarks, "landmarks");
    expect(rt7.length).toBeGreaterThan(10);
    // Every point once, in degrees (µdeg / 10^6, 6 decimals), sorted by lon, lat, name.
    const want = new Set(
      rt7.map((l) => JSON.stringify([l.name, Number(l.lon) / 1e6, Number(l.lat) / 1e6])),
    );
    expect(new Set(lm.map((l) => JSON.stringify([l.name, l.lon, l.lat])))).toEqual(want);
    expect(lm.length).toBe(want.size);
    for (let i = 1; i < lm.length; i++) {
      const p = atIndex(lm, i - 1);
      const q = atIndex(lm, i);
      expect(
        p.lon < q.lon ||
          (p.lon === q.lon && (p.lat < q.lat || (p.lat === q.lat && p.name < q.name))),
      ).toBe(true);
    }
  }, 120_000);

  test("sortLandmarks rounds to 6 decimals, sorts by lon, lat, name and keeps a point filed twice once", () => {
    expect(
      sortLandmarks([
        { name: "B", lon: -72.1234567, lat: 41.5 },
        { name: "A", lon: -72.1234567, lat: 41.5 },
        { name: "A", lon: -72.12345671, lat: 41.5000001 }, // the same point at 6 decimals
        { name: "C", lon: -72.2, lat: 41.4 },
        { name: "C", lon: -72.2, lat: 41.3 },
      ]),
    ).toEqual([
      { name: "C", lon: -72.2, lat: 41.3 },
      { name: "C", lon: -72.2, lat: 41.4 },
      { name: "A", lon: -72.123457, lat: 41.5 },
      { name: "B", lon: -72.123457, lat: 41.5 },
    ]);
  });

  test("the pmtiles build's places.json.gz has no landmarks; both formats count the same address ranges", () => {
    const b = new TigerDiscBuild({ year: 2006, work: join(root, "wpm"), ...OPTS });
    b.addCounty("09", "007", ctFiles(2006));
    b.endCounties();
    const disc = join(root, "dpm");
    const legacy = b.buildRouting(disc, ["09"]);
    const street = streetBuild("pm");
    expect(street.r.addressEntries).toEqual(legacy.addressEntries);
    expect(street.r.pass.chains - street.r.pass.drawnOnly).toBe(legacy.buckets.chains);
    const places = JSON.parse(
      gunzipSync(readFileSync(join(disc, "places.json.gz"))).toString(),
    ) as PlacesFile;
    expect("landmarks" in places).toBe(false);
  }, 60_000);
});

test("a bucket the disk lost a write in fails the street pass naming it (run 44864338132)", () => {
  const work = join(root, "swlost");
  const b = new TigerDiscBuild({ year: 2006, work, ...OPTS, drawing: false });
  b.addCounty("09", "007", ctFiles(2006));
  expect(b.endCounties()).toEqual({});
  const name = requiredFixtureValue(readdirSync(join(work, "buckets"))[0], "a bucket file");
  const path = join(work, "buckets", name);
  const text = readFileSync(path, "utf8");
  // NULs from inside one record's string onward, the length unchanged: what
  // ext4 reads back after a failed writeback of an unwritten extent.
  const at = text.indexOf('"county"') + 3;
  writeFileSync(path, text.slice(0, at) + "\0".repeat(64) + text.slice(at + 64));
  expect(() => b.buildStreets(join(root, "sdlost"), ["09"])).toThrow(
    new RegExp(`buckets/${name.replace(/[.-]/g, "\\$&")}: not what this build wrote`),
  );
});

test("the bucket pass collects only once the heap has grown (Task 18b)", () => {
  expect(BUCKET_GC_GROWTH).toBe(512 * 1048576);
  collectGarbage();
  const base = process.memoryUsage().heapUsed;
  // Under the budget past the last collection: nothing; past it: a collection.
  expect(collectGarbageIfGrown(1048576, () => base + 512 * 1024)).toBe(false);
  expect(collectGarbageIfGrown(1048576, () => base + 2 * 1048576)).toBe(true);
  // The collection reset the baseline to the heap after it.
  const after = process.memoryUsage().heapUsed;
  expect(collectGarbageIfGrown(1048576, () => after)).toBe(false);
});

test("forEachLine reads every line across chunk edges, multi-byte text included", () => {
  const dir = mkdtempSync(join(tmpdir(), "tiger-lines-"));
  try {
    const lines = Array.from(
      { length: 200 },
      (_, i) => `{"core":"CAÑADA ${String(i)}","n":${String(i)}}`,
    );
    const path = join(dir, "a.ndjson");
    writeFileSync(path, lines.join("\n") + "\n\n");
    for (const chunk of [1, 3, 7, 64, 1 << 20]) {
      const got: string[] = [];
      forEachLine(path, (l) => got.push(l), chunk);
      expect(got).toEqual(lines);
    }
    // No trailing newline: the last line still arrives.
    writeFileSync(path, "a\nb");
    const got: string[] = [];
    forEachLine(path, (l) => got.push(l), 2);
    expect(got).toEqual(["a", "b"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The builder's meta.json and the app's reader of it, joined without a
// fixture rebuild: a key renamed on one side fails here, not on a disc.
describe("discMeta → tigerMeta", () => {
  const base = {
    year: 1992 as const,
    volumeLabel: "ATLAS 1992",
    bbox: [-73.7, 40.9, -71.8, 42.1] as [number, number, number, number],
    builtFrom: "test",
    states: ["44", "09"],
  };
  const roundTrip = (meta: Record<string, unknown>) =>
    tigerMeta(JSON.parse(JSON.stringify(meta)) as JsonValue);

  test("a street disc's meta reads back as a street TigerMeta with its classes", () => {
    const classes: StreetClass[] = [
      ["A11", "A1"],
      ["A41", "A4"],
      ["F10", null],
    ];
    expect(roundTrip(discMeta({ ...base, format: "street", classes }))).toEqual({
      format: "street",
      year: 1992,
      streets: DISC_PATHS.streets,
      graph: DISC_PATHS.graph,
      lines: DISC_PATHS.lines,
      places: DISC_PATHS.places,
      highways: DISC_PATHS.highways,
      address: DISC_PATHS.address,
      states: ["09", "44"],
      classes,
    });
  });

  test("tiger.codes is written only when given", () => {
    const tigerOf = (m: Record<string, unknown>) => m.tiger as Record<string, unknown>;
    const classes: StreetClass[] = [["S1400", "A4"]];
    expect(tigerOf(discMeta({ ...base, format: "street", classes, codes: "mtfcc" })).codes).toBe(
      "mtfcc",
    );
    expect("codes" in tigerOf(discMeta({ ...base, format: "street", classes }))).toBe(false);
    expect(CD_BYTES).toBe(681_574_400);
  });

  test("a disc over the 650 MiB CD fails unless --allow-oversize measures it", () => {
    expect(cdVerdict(681_574_400, false)).toEqual({ ok: true, line: null });
    const over = cdVerdict(681_574_401, false);
    expect(over.ok).toBe(false);
    expect(over.line).toBe("is 681574401 bytes, over the 650 MiB CD (681,574,400)");
    expect(cdVerdict(681_574_401, true).ok).toBe(true);
  });

  test("a pmtiles disc's meta reads back as a pmtiles TigerMeta", () => {
    expect(roundTrip(discMeta({ ...base, format: "pmtiles", tileDeg: TILE_DEG }))).toEqual({
      format: "pmtiles",
      year: 1992,
      graph: DISC_PATHS.graph,
      graphGeom: DISC_PATHS.graphGeom,
      local: DISC_PATHS.local,
      places: DISC_PATHS.places,
      highways: DISC_PATHS.highways,
      address: DISC_PATHS.address,
      states: ["09", "44"],
    });
  });
});

describe("the DP lever", () => {
  const points = (lines: Map<number, [number, number][]>): number => {
    let n = 0;
    for (const p of lines.values()) n += p.length;
    return n;
  };

  test("the default DP keeps the street store's bytes; 8 m keeps fewer points", () => {
    const def = memoryStreetDisc(2006);
    // The graph lines' points before dpMeters existed (Task 4's base): no
    // compression in the count, so it holds on every platform. The CT pins
    // carry "same bytes as before" for whole discs.
    expect(points(def.lines)).toBe(6512);
    const same = memoryStreetDisc(2006, undefined, STREET_DP_METERS);
    expect(Buffer.from(same.streets).equals(Buffer.from(def.streets))).toBe(true);
    const coarse = memoryStreetDisc(2006, undefined, 8);
    expect(points(coarse.lines)).toBeLessThan(points(def.lines));
    expect(coarse.streets.length).toBeLessThan(def.streets.length);
  });
});
