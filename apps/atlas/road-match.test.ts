import { describe, expect, test } from "bun:test";
import { EDITIONS, editionById } from "./catalog.ts";
import {
  acrossSurveys,
  ChainIndex,
  lineMeters,
  MATCH_RULES,
  matchChain,
  nameKey,
  rulesFor,
  runStretches,
  sampleLine,
  sampleStatus,
  smooth,
  type NamedChain,
} from "./road-match.ts";
import type { TigerClass } from "./tiger/classes.ts";

// Near Middletown, CT: 1 m is about 9 µdeg of latitude and 12 of longitude.
const LAT = 41_560_000;
const LON = -72_650_000;
const M_LAT = 1 / 0.111_319_49;
const M_LON = M_LAT / Math.cos((41.56 * Math.PI) / 180);

/** A straight east–west road `len` metres long, `north` metres up, from `east` metres. */
function ew(len: number, north = 0, east = 0): [number, number][] {
  return [
    [Math.round(LON + east * M_LON), Math.round(LAT + north * M_LAT)],
    [Math.round(LON + (east + len) * M_LON), Math.round(LAT + north * M_LAT)],
  ];
}
/** A north–south road through `east` metres. */
function ns(len: number, east: number): [number, number][] {
  return [
    [Math.round(LON + east * M_LON), Math.round(LAT - (len / 2) * M_LAT)],
    [Math.round(LON + east * M_LON), Math.round(LAT + (len / 2) * M_LAT)],
  ];
}
function chain(
  pts: [number, number][],
  name: string,
  identities: string[],
  cls: TigerClass = "A4",
  alt?: string,
): NamedChain {
  return { pts, cls, identities, road: alt ? { name, alt } : { name } };
}

describe("sampleLine", () => {
  test("every 10 m along, the ends included", () => {
    const s = sampleLine(ew(95), 10);
    expect(s.length).toBe(11);
    expect(s[0]?.along).toBe(0);
    expect(s.at(-1)?.along).toBeCloseTo(95, 0);
    expect(lineMeters(ew(95))).toBeCloseTo(95, 0);
  });
});

describe("the matcher's known answers (design ruling 2, 3)", () => {
  const mainSt = chain(ew(800), "Main St", ["N:MAIN ST"]);
  test("a re-surveyed Main St 15 m off is the same road", () => {
    const later = new ChainIndex([chain(ew(800, 15), "Main St", ["N:MAIN ST"])]);
    const m = matchChain(mainSt, later, MATCH_RULES);
    expect(m.same).toBe(true);
    expect(m.share).toBe(1);
  });
  test("a new bypass is not", () => {
    const old = new ChainIndex([mainSt]);
    const bypass = chain(ew(800, 400), "Route 9 Bypass", ["S9BYP"], "A1");
    expect(matchChain(bypass, old, MATCH_RULES).same).toBe(false);
  });
  test("a parallel street 80 m away matches at neither tolerance", () => {
    const other = new ChainIndex([chain(ew(800, 80), "Elm St", ["N:ELM ST"])]);
    expect(matchChain(mainSt, other, MATCH_RULES).same).toBe(false);
    expect(matchChain(mainSt, other, rulesFor("original", "realigned")).same).toBe(false);
  });
  test("a crossing street covers almost none of it", () => {
    const cross = new ChainIndex([chain(ns(800, 400), "Cross St", ["N:CROSS ST"])]);
    expect(matchChain(mainSt, cross, MATCH_RULES).share).toBe(0);
  });
  test("a renamed street on the same line matches, as Renamed", () => {
    const later = chain(ew(800), "Martin Luther King Jr Blvd", ["N:MARTIN LUTHER KING JR BLVD"]);
    const index = new ChainIndex([later]);
    expect(matchChain(mainSt, index, MATCH_RULES).same).toBe(true);
    expect(sampleStatus({ ...mainSt, identity: "N:MAIN ST" }, later)).toEqual({
      kind: "renamed",
      to: "Martin Luther King Jr Blvd",
    });
  });
});

describe("sampleStatus (rulings 6, 7)", () => {
  const run = (identity: string | undefined, cls: TigerClass = "A4") => ({
    pts: ew(100),
    cls,
    ...(identity !== undefined ? { identity } : {}),
  });
  test("spellings of one name are no rename", () => {
    expect(nameKey("N:SCHOOLHOUSE RD")).toBe(nameKey("N:SCHOOL HOUSE RD"));
    expect(nameKey("N:INGHAM HILL RD NO 1")).toBe(nameKey("N:INGHAM HILL RD"));
    const later = chain(ew(100), "School House Rd", ["N:SCHOOL HOUSE RD"]);
    expect(sampleStatus(run("N:SCHOOLHOUSE RD"), later).kind).toBe("same");
  });
  test("a route change is Renumbered, named with its route", () => {
    const later: NamedChain = {
      pts: ew(100),
      cls: "A3",
      identities: ["S372"],
      road: { name: "West St", alt: "372", lvl: "S" },
    };
    expect(sampleStatus(run("N:WEST ST"), later)).toEqual({
      kind: "renumbered",
      to: "West St (SR 372)",
    });
  });
  test("a route kept under a concurrency is not renumbered", () => {
    const later = chain(ew(100), "Washington St", ["S66"], "A3");
    expect(sampleStatus(run("S17", "A3"), later, ["S17", "S66"]).kind).toBe("same");
    expect(sampleStatus(run("S17", "A3"), later, ["S17"]).kind).toBe("renumbered");
  });
  test("an unnamed stretch is never renamed", () => {
    expect(sampleStatus(run(undefined), chain(ew(100), "Elm St", ["N:ELM ST"])).kind).toBe("same");
    expect(sampleStatus(run(""), chain(ew(100), "Elm St", ["N:ELM ST"])).kind).toBe("same");
  });
  test("only the limited-access boundary is Reclassified", () => {
    const a4 = chain(ew(100), "Main St", ["N:MAIN ST"], "A4");
    expect(sampleStatus(run("N:MAIN ST", "A3"), a4).kind).toBe("same");
    const a1 = chain(ew(100), "Main St", ["N:MAIN ST"], "A1");
    expect(sampleStatus(run("N:MAIN ST", "A2"), a1)).toEqual({ kind: "reclassified", to: "A1" });
    expect(sampleStatus(run("N:MAIN ST", "ramp"), a1).kind).toBe("same");
  });
  test("no covering chain is missing", () => {
    expect(sampleStatus(run("N:MAIN ST"), null).kind).toBe("missing");
  });
});

describe("runStretches", () => {
  test("a road half of which is new splits into same and missing", () => {
    const old = [chain(ew(500), "Main St", ["N:MAIN ST"])];
    const out = runStretches(
      { pts: ew(1000), cls: "A4", identity: "N:MAIN ST" },
      new ChainIndex(old),
      MATCH_RULES,
      old,
    );
    expect(out.map((s) => s.status.kind)).toEqual(["same", "missing"]);
    // Covered up to the tolerance past the old road's end.
    expect(out[0]?.to).toBeGreaterThan(495);
    expect(out[0]?.to).toBeLessThan(500 + MATCH_RULES.meters + 10);
  });
  test("a short gap is folded into its neighbours", () => {
    const old = [
      chain(ew(450), "Main St", ["N:MAIN ST"]),
      chain(ew(500, 0, 500), "Main St", ["N:MAIN ST"]),
    ];
    const out = runStretches(
      { pts: ew(1000), cls: "A4", identity: "N:MAIN ST" },
      new ChainIndex(old),
      MATCH_RULES,
      old,
    );
    expect(out.map((s) => s.status.kind)).toEqual(["same"]);
  });
  test("smooth joins neighbours that come to agree", () => {
    const s = (from: number, to: number, kind: "same" | "missing") => ({
      from,
      to,
      status: { kind } as const,
    });
    expect(smooth([s(0, 300, "same"), s(300, 350, "missing"), s(350, 700, "same")], 120)).toEqual([
      s(0, 700, "same"),
    ]);
  });
});

describe("surveys (ruling 4)", () => {
  test("every edition has one, and 2007 → 2009 crosses", () => {
    for (const e of EDITIONS) expect(["original", "resurveyed", "realigned"]).toContain(e.survey);
    const s = (id: string) => editionById(id)?.survey ?? "original";
    expect(s("atlas-1992")).toBe("original");
    expect(s("atlas-2007")).toBe("resurveyed");
    expect(s("atlas-2009")).toBe("realigned");
    expect(acrossSurveys(s("atlas-1992"), s("atlas-2000"))).toBe(false);
    expect(acrossSurveys(s("atlas-2007"), s("atlas-2009"))).toBe(true);
    expect(acrossSurveys(s("atlas-2010"), s("atlas-2025"))).toBe(false);
    expect(rulesFor("resurveyed", "resurveyed").meters).toBe(60);
  });
});
