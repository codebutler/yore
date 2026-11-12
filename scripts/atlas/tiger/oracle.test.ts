// The oracle (oracle.ts) on the committed Middlesex County fixture: every
// leg, Quickest and Shortest, must fit the tile budget here and route
// identically to exact, so an approximate leg is a miss.

import { describe, expect, test } from "bun:test";
import { chainCm, NO_IDENTITY } from "../../../apps/atlas/tiger/format.ts";
import { reportLines, runOracle } from "./oracle.ts";
import { routingFixture } from "./routing-fixture.ts";

const PAIRS = 150;

describe("composite router oracle, Middlesex", () => {
  for (const v of [1992, 2006] as const)
    test(`oracle ${v}`, async () => {
      const t = await runOracle(await routingFixture(v), {
        pairs: PAIRS,
        approximateIsMiss: true,
      });
      for (const l of reportLines(String(v), t)) console.log(l);
      expect(t.near).toBeGreaterThanOrEqual(PAIRS);
      expect(t.far).toBeGreaterThanOrEqual(PAIRS);
      expect(t.mixed).toEqual([]);
      expect(t.misses).toEqual([]);
      expect(t.noRouteBudget).toEqual([]);
    }, 240_000);

  for (const v of [1992, 2006] as const)
    test(`tiles are lossless, ${v}`, async () => {
      // Every routable chain of the county comes back from local.bin once,
      // as written plus its cm (unnamed identity normalised to "").
      const fx = await routingFixture(v);
      expect(fx.all.length).toBe(fx.chains.length);
      const back = new Map(fx.all.map((c) => [c.tlid, c]));
      for (const c of fx.chains) {
        const d = back.get(c.tlid)!;
        expect(d).toBeDefined();
        expect(d).toEqual({
          ...c,
          cm: chainCm(c.pts),
          road: { ...c.road, identity: c.road.identity ?? NO_IDENTITY },
        });
      }
    }, 60_000);
});
