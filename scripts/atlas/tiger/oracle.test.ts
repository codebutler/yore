// The oracle (oracle.ts) on the committed Middlesex County fixture: every
// leg, Quickest and Shortest, must fit the byte budget here and route
// identically to exact, so an approximate leg is a miss.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chainCm, NO_IDENTITY } from "../../../apps/atlas/tiger/format.ts";
import { oracleFailures, reportLines, runOracle, STATEWIDE } from "./oracle.ts";
import { parseOracleArgs } from "./oracle-iso.ts";
import { routingFixture, routingFixtureFromIso } from "./routing-fixture.ts";
import { streetRoutingFixture } from "./street-fixture.ts";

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

  // The same county through the street store: tiles from streets.bin, the
  // budget `streetTileCost` of its geometry blocks and chains, the bar unchanged.
  for (const v of [1992, 2006] as const)
    test(`oracle ${String(v)} street`, async () => {
      const t = await runOracle(await streetRoutingFixture(v), {
        pairs: PAIRS,
        approximateIsMiss: true,
        progress: (m) => {
          console.log(`oracle ${String(v)} street: ${m}`);
        },
      });
      for (const l of reportLines(`${String(v)} street`, t)) console.log(l);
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

// The committed statewide disc (test-fixtures/atlas-1992-ct-street.iso, all eight CT
// counties, built by scripts/atlas/build-tiger-edition.mjs): read as the
// worker reads it, the exhaustive network rebuilt from every street tile.
// Far pairs are more than 30 km apart, so they cross counties; a leg over
// the byte budget is approximate (labelled in the app), not a miss.
describe("composite router oracle, statewide CT 1992 disc", () => {
  test("oracle on the statewide fixture", async () => {
    const iso = new Uint8Array(
      readFileSync(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct-street.iso")),
    );
    const { meta, fixture: fx } = await routingFixtureFromIso(iso);
    expect(meta.routing).toBe(1);
    expect(meta.datum).toBe("NAD83");
    expect(meta.tiger.year).toBe(1992);
    expect(meta.tiger.states).toEqual(["09"]);
    expect(fx.all.length).toBeGreaterThan(180_000);
    const t = await runOracle(fx, {
      ...STATEWIDE,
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

// The summary line once said "max excess 0.0000%" while approximate legs
// cost up to several percent more: it reported only the legs that fit the
// budget. It now names both maxima and the over-budget leg counts.
describe("the oracle's summary", () => {
  test("reports the largest excess on approximate legs, apart from fitting ones", async () => {
    const fx = await routingFixture(1992);
    // A budget of two tiles forces most legs over it.
    const t = await runOracle(fx, { pairs: 12, approximateIsMiss: false, budget: 2 });
    const legs = [...t.approximate.quickest, ...t.approximate.shortest];
    expect(legs.length).toBeGreaterThan(0);
    const excessOf = (line: string): number =>
      Number(/\(([+-][\d.]+)%\)$/.exec(line)?.[1] ?? Number.NaN) / 100;
    for (const obj of ["quickest", "shortest"] as const) {
      const lines = t.approximate[obj];
      const worst = Math.max(0, ...lines.map(excessOf));
      expect(t.approximateMaxExcess[obj]).toBeCloseTo(worst, 6);
    }
    expect(
      Math.max(t.approximateMaxExcess.quickest, t.approximateMaxExcess.shortest),
    ).toBeGreaterThan(0);
    const [summary] = reportLines("Middlesex, 2-tile budget", t);
    const pct = (x: number): string => `${(100 * x).toFixed(4)}%`;
    expect(summary).toContain(
      `over budget (approximate) quickest ${String(t.approximate.quickest.length)} shortest ${String(t.approximate.shortest.length)}`,
    );
    expect(summary).toContain(
      `max excess over budget quickest ${pct(t.approximateMaxExcess.quickest)} shortest ${pct(t.approximateMaxExcess.shortest)}`,
    );
    expect(summary).toContain(
      `max excess within budget quickest ${pct(t.maxExcess.quickest)} shortest ${pct(t.maxExcess.shortest)}`,
    );
  }, 240_000);

  test("a run fails on mixed pairs, misses, no route within budget, or too few pairs", async () => {
    const t = await runOracle(await routingFixture(1992), {
      pairs: 4,
      approximateIsMiss: false,
    });
    expect(oracleFailures(t, 4)).toEqual([]);
    expect(oracleFailures({ ...t, mixed: ["m"], misses: ["a", "b"] }, 4)).toEqual([
      "1 mixed",
      "2 misses",
    ]);
    expect(oracleFailures({ ...t, noRouteBudget: ["x"] }, 4)).toEqual([
      "1 with no route within budget",
    ]);
    expect(oracleFailures(t, 400)).toEqual([
      `only ${String(t.near)} of 400 near pairs routed`,
      `only ${String(t.far)} of 400 far pairs routed`,
    ]);
  }, 120_000);
});

// The CT 2010 investigation needed the stops behind "unroutable" and
// "unreached", which the report only counted.
test("the report names each unroutable pair and unreached stop", async () => {
  const t = await runOracle(await routingFixture(1992), { pairs: 4, approximateIsMiss: false });
  expect(t.unreachedStops.length).toBe(t.unreached);
  expect(t.unroutable.length).toBe(t.nearUnroutable + t.farUnroutable);
  const lines = reportLines("Middlesex", {
    ...t,
    unroutable: ["pair 7 (far, TLIDs 1→2)"],
    unreachedStops: [42],
  });
  expect(lines).toContain("  unroutable pair 7 (far, TLIDs 1→2)");
  expect(lines).toContain("  unreached stop TLID 42");
}, 120_000);

test("oracle-iso's command line", () => {
  expect(parseOracleArgs(["x.iso"])).toEqual({ iso: "x.iso", pairs: 150, farMeters: 30_000 });
  expect(parseOracleArgs(["--pairs", "40", "x.iso", "--far", "20000"])).toEqual({
    iso: "x.iso",
    pairs: 40,
    farMeters: 20_000,
  });
  expect(() => parseOracleArgs([])).toThrow("no disc given");
  expect(() => parseOracleArgs(["x.iso", "--pairs", "0"])).toThrow("--pairs needs");
  expect(() => parseOracleArgs(["x.iso", "--fast"])).toThrow("unknown option --fast");
});
