import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { TigerDiscBuild } from "./disc.ts";
import { ctFiles } from "./fixture.ts";
import { buildGraph } from "./graph-build.ts";

const OPTS = { bucketDeg: 0.1, tileDeg: 0.05 };
const root = mkdtempSync(join(tmpdir(), "tiger-disc-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("disc build stages", () => {
  test("spooled local.bin and graph equal the in-memory encoders; Find files", () => {
    const work = join(root, "work");
    const disc = join(root, "disc");
    const b = new TigerDiscBuild({ year: 2006, work, ...OPTS });
    b.addCounty("09", "007", ctFiles(2006));
    b.endCounties();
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
    const i95 = rows.find((x) => x.label === "I-95")!;
    expect(i95.id).toBe("I95:CT");
    expect(i95.detail).toMatch(/^CT · \d+ mi$/);
    expect(rows.find((x) => x.label === "CT 9")).toBeDefined();
    // Interstates first, then US routes, then state routes, by number.
    const kinds = rows.map((x) =>
      x.label.startsWith("I-") ? 0 : x.label.startsWith("US") ? 1 : 2,
    );
    expect(kinds).toEqual([...kinds].sort());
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
});
