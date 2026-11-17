import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  encodeGraph,
  encodeTiles,
  tileChains,
  type HighwayRow,
  type PlacesFile,
} from "../../../apps/atlas/tiger/format.ts";
import { layerChains } from "../../../apps/atlas/tiger/topology.ts";
import { countyPass, memoryBuckets, mergeRecords, topoOf } from "./buckets.ts";
import { assembleCounty } from "./county.ts";
import {
  BUCKET_GC_GROWTH,
  collectGarbage,
  collectGarbageIfGrown,
  forEachLine,
  TigerDiscBuild,
} from "./disc.ts";
import { ctFiles } from "./fixture.ts";
import { buildGraph } from "./graph-build.ts";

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
