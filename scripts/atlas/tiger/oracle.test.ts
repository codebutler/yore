// The oracle (oracle.ts) on the committed Middlesex County fixture: every
// leg, Quickest and Shortest, must fit the byte budget here and route
// identically to exact, so an approximate leg is a miss.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";
import { chainCm, NO_IDENTITY } from "../../../apps/atlas/tiger/format.ts";
import { reportLines, runOracle } from "./oracle.ts";
import { decodeRouting, routingFixture } from "./routing-fixture.ts";

const PAIRS = 150;

describe("composite router oracle, Middlesex", () => {
  for (const v of [1992, 2006] as const)
    test(`oracle ${String(v)}`, async () => {
      const t = await runOracle(await routingFixture(v), {
        pairs: PAIRS,
        approximateIsMiss: true,
        progress: (m) => {
          console.log(`oracle ${String(v)}: ${m}`);
        },
      });
      for (const l of reportLines(String(v), t)) console.log(l);
      expect(t.near).toBeGreaterThanOrEqual(PAIRS);
      expect(t.far).toBeGreaterThanOrEqual(PAIRS);
      expect(t.mixed).toEqual([]);
      expect(t.misses).toEqual([]);
      expect(t.noRouteBudget).toEqual([]);
    }, 240_000);

  for (const v of [1992, 2006] as const)
    test(`tiles are lossless, ${String(v)}`, async () => {
      // Every routable chain of the county comes back from local.bin once,
      // as written plus its cm (unnamed identity normalised to "").
      const fx = await routingFixture(v);
      expect(fx.all.length).toBe(fx.chains.length);
      const back = new Map(fx.all.map((c) => [c.tlid, c]));
      for (const c of fx.chains) {
        const d = requiredFixtureValue(back.get(c.tlid), "expected back.get(c.tlid)");
        expect(d).toBeDefined();
        expect(d).toEqual({
          ...c,
          cm: chainCm(c.pts),
          road: { ...c.road, identity: c.road.identity ?? NO_IDENTITY },
        });
      }
    }, 60_000);
});

// The committed statewide disc (test-fixtures/atlas-1992-ct.iso, all eight CT
// counties, built by scripts/atlas/build-tiger-edition.mjs): read as the
// worker reads it, the exhaustive network rebuilt from every local tile.
// Far pairs are more than 30 km apart, so they cross counties; a leg over
// the byte budget is approximate (labelled in the app), not a miss.
describe("composite router oracle, statewide CT 1992 disc", () => {
  test("oracle on the statewide fixture", async () => {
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
    const meta = JSON.parse(gunzipSync(file("/meta.json")).toString()) as {
      routing: number;
      datum: string;
      tiger: {
        year: number;
        tileDeg: number;
        graph: string;
        graphGeom: string;
        local: string;
        states: string[];
      };
    };
    expect(meta.routing).toBe(1);
    expect(meta.datum).toBe("NAD83");
    expect(meta.tiger.year).toBe(1992);
    expect(meta.tiger.states).toEqual(["09"]);
    const fx = await decodeRouting(
      file(meta.tiger.graph),
      file(meta.tiger.graphGeom),
      file(meta.tiger.local),
      meta.tiger.tileDeg,
    );
    expect(fx.all.length).toBeGreaterThan(180_000);
    const t = await runOracle(fx, {
      pairs: 150,
      farMeters: 30_000,
      approximateIsMiss: false,
      progress: (m) => {
        console.log(`statewide oracle: ${m}`);
      },
    });
    for (const l of reportLines("CT 1992 statewide", t)) console.log(l);
    expect(t.near).toBeGreaterThanOrEqual(150);
    expect(t.far).toBeGreaterThanOrEqual(150);
    expect(t.mixed).toEqual([]);
    expect(t.misses).toEqual([]);
    expect(t.noRouteBudget).toEqual([]);
  }, 900_000);
});
