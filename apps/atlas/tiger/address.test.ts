import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { assembleCounty, type TigerChain } from "../../../scripts/atlas/tiger/county.ts";
import { ctFiles } from "../../../scripts/atlas/tiger/fixture.ts";
import type { Vintage } from "../../../scripts/atlas/tiger/reader.ts";
import { haversineMeters } from "../network.ts";
import {
  ADDRESS_OFFSET_M,
  interpolate,
  looksLikeAddress,
  matchEntries,
  parseAddress,
  routeAliases,
  type AddressQuery,
} from "./address.ts";
import type { AddressEntry } from "./format.ts";
import { streetParts } from "./names.ts";

/** Every one of `want` is in `got`. */
function expectContains(got: readonly string[], want: readonly string[]): void {
  for (const w of want) expect(got).toContain(w);
}

// Each vintage is assembled once; the shared runner's timeout is 15 s a test.
const memo = new Map<Vintage, TigerChain[]>();
function chain(vintage: Vintage, tlid: number): TigerChain {
  let chains = memo.get(vintage);
  if (!chains) {
    chains = assembleCounty(ctFiles(vintage), vintage, "09", "007").chains;
    memo.set(vintage, chains);
  }
  const c = chains.find((x) => x.tlid === tlid);
  if (!c) throw new Error(`no TLID ${String(tlid)} in ${String(vintage)}`);
  return c;
}

/** The entries a chain's sides index as (what the address build writes). */
function entries(c: TigerChain): AddressEntry[] {
  const p = streetParts(requiredFixtureValue(c.primary, "expected c.primary"));
  return c.ranges.map((r) => ({ ...p, ...r, tlid: c.tlid, tile: [0, 0] }));
}

function queries(text: string): AddressQuery[] {
  const p = parseAddress(text);
  if (p.kind !== "query") throw new Error(`${text}: ${p.kind}`);
  return p.queries;
}

/** The typed parse. */
function query(text: string): AddressQuery {
  return requiredFixtureValue(queries(text)[0], "expected queries(text)[0]");
}

const COW_HILL = 113891510;
const CLINTON = { places: new Set<string>(), cousubs: new Set(["15350"]) };

function entry(over: Partial<AddressEntry>): AddressEntry {
  return {
    core: "MAIN",
    dirp: "",
    type: "ST",
    dirs: "",
    side: "L",
    from: 1,
    to: 99,
    imputed: false,
    zip: "06457",
    place: "47500",
    cousub: "47360",
    tlid: 1,
    tile: [0, 0],
    ...over,
  };
}

/** Signed metres of p to the left (+) of the segment a → b, all µdeg / degrees. */
function leftOf(a: [number, number], b: [number, number], p: { lon: number; lat: number }): number {
  const k = Math.cos((a[1] / 1e6) * (Math.PI / 180));
  const ax = (a[0] / 1e6) * k;
  const bx = (b[0] / 1e6) * k;
  const px = p.lon * k;
  const ay = a[1] / 1e6;
  const by = b[1] / 1e6;
  const cross = (bx - ax) * (p.lat - ay) - (by - ay) * (px - ax);
  // Degrees of latitude to metres.
  return (cross / Math.hypot(bx - ax, by - ay)) * haversineMeters(0, 0, 0, 1);
}

describe("address", () => {
  test("regional address indexes keep the full label with its trailing direction", () => {
    const parsed = parseAddress("100 Queen St W, Toronto", true);
    expect(parsed.kind === "query" && parsed.queries).toContainEqual({
      number: 100,
      core: "QUEEN ST W",
      dirp: "",
      type: "",
      dirs: "",
      place: "TORONTO",
    });
  });

  test("parse", () => {
    expect(query("181 Cow Hill Rd, Clinton, CT")).toEqual({
      number: 181,
      dirp: "",
      core: "COW HILL",
      type: "RD",
      dirs: "",
      place: "CLINTON",
      state: "CT",
    });
    expect(query("199 Cow Hill Road 06413")).toMatchObject({
      number: 199,
      core: "COW HILL",
      type: "RD",
      zip: "06413",
    });
    expect(query("199 Cow Hill Road 06413").place).toBeUndefined();
    expect(parseAddress("123 Main St")).toEqual({ kind: "no-locality" });
    expect(parseAddress("Middletown")).toEqual({ kind: "not-address" });
  });

  test("parse locality forms", () => {
    expect(query("181 Cow Hill Rd, Clinton")).toMatchObject({ place: "CLINTON" });
    expect(query("181 Cow Hill Rd, Clinton, CT").zip).toBeUndefined();
    expect(query("181 Cow Hill Rd, CT 06413")).toMatchObject({ state: "CT", zip: "06413" });
    expect(query("181 Cow Hill Rd, CT 06413").place).toBeUndefined();
    expect(query("181 Cow Hill Rd, Clinton CT 06413-1234")).toMatchObject({
      place: "CLINTON",
      state: "CT",
      zip: "06413",
    });
    expect(query("181 Cow Hill Rd, Clinton, Connecticut")).toMatchObject({
      place: "CLINTON",
      state: "CT",
    });
    expect(query("12 north main st, Old Saybrook")).toMatchObject({
      dirp: "N",
      core: "MAIN",
      type: "ST",
      place: "OLD SAYBROOK",
    });
    expect(query("40 First Ave S, Clinton")).toMatchObject({ core: "1ST", type: "AVE", dirs: "S" });
    // A Court in the street is a street type, not Connecticut.
    expect(query("12 Elm Ct, Clinton")).toMatchObject({ core: "ELM", type: "CT" });
    // A town named like a state is a town when it stands alone.
    expect(query("12 Main St, Washington")).toMatchObject({ place: "WASHINGTON" });
    expect(query("12 Main St, Washington").state).toBeUndefined();
    expect(query("12 Main St, Washington, CT")).toMatchObject({ place: "WASHINGTON", state: "CT" });
    expect(parseAddress("12 Main St, CT")).toEqual({ kind: "no-locality" });
    expect(parseAddress("181, Clinton")).toEqual({ kind: "not-address" });
    expect(parseAddress("1st Ave, Clinton")).toEqual({ kind: "not-address" });
  });

  test("type omitted", () => {
    const c = chain(2006, COW_HILL);
    // "Hill" is a street type, so the typed parse is COW HILL-type; the
    // alternate keeps the whole name as the core and matches any type.
    expect(queries("181 Cow Hill, Clinton").map((q) => [q.core, q.type])).toEqual([
      ["COW", "HILL"],
      ["COW HILL", ""],
    ]);
    const bare = matchEntries(queries("181 Cow Hill, Clinton"), entries(c), CLINTON);
    expect(bare.map((e) => [e.core, e.type, e.side, e.from])).toEqual([
      ["COW HILL", "RD", "L", 175],
    ]);
    // Typed: still found, first.
    const typed = queries("181 Cow Hill Rd, Clinton");
    expect(typed.map((q) => [q.core, q.type])).toEqual([
      ["COW HILL", "RD"],
      ["COW HILL RD", ""],
    ]);
    expect(matchEntries(typed, entries(c), CLINTON).map((e) => e.side)).toEqual(["L"]);
    // A name with no type word: one parse.
    expect(queries("181 Cow, Clinton").map((q) => [q.core, q.type])).toEqual([["COW", ""]]);
    // Typed matches rank first, without repeats.
    const hill = entry({ core: "COW", type: "HILL", tlid: 2 });
    const road = entry({ core: "COW HILL", type: "RD", tlid: 3 });
    const both = queries("11 Cow Hill, 06457");
    expect(matchEntries(both, [road, hill, road], CLINTON).map((e) => e.tlid)).toEqual([2, 3]);
    // With a trailing directional the type word is the one before it.
    expect(queries("11 Cow Hill N, 06457").map((q) => [q.core, q.type, q.dirs])).toEqual([
      ["COW", "HILL", "N"],
      ["COW HILL", "", "N"],
    ]);
  });

  test("half numbers", () => {
    expect(query("12 1/2 Main St, Clinton")).toMatchObject({
      number: 12,
      core: "MAIN",
      type: "ST",
    });
    expect(looksLikeAddress("12 1/2 Main St")).toBe(true);
    const e = entry({ from: 2, to: 20 });
    const codes = { places: new Set(["47500"]), cousubs: new Set<string>() };
    expect(matchEntries(queries("12 1/2 Main St, Middletown"), [e], codes)).toEqual([e]);
  });

  test("postal state", () => {
    expect(query("1 Main St, Clinton CT")).toMatchObject({ place: "CLINTON", state: "CT" });
    expect(query("1 Main St, Clinton, CT")).toMatchObject({ place: "CLINTON", state: "CT" });
    // A one-word town is never read as a state's abbreviation plus nothing.
    expect(query("1 Main St, Ware")).toMatchObject({ place: "WARE" });
    expect(query("1 Main St, Ware").state).toBeUndefined();
    // A lone postal code is a state, and a state is not a town or ZIP.
    expect(parseAddress("1 Main St, CT")).toEqual({ kind: "no-locality" });
  });

  test("looksLikeAddress", () => {
    expect(looksLikeAddress("181 Cow Hill Rd")).toBe(true);
    expect(looksLikeAddress("10-01 Reynolds St, Queens, NY")).toBe(true);
    expect(looksLikeAddress("Middletown")).toBe(false);
    expect(looksLikeAddress("I-95")).toBe(false);
    expect(looksLikeAddress("06413")).toBe(false);
    expect(looksLikeAddress("1st Ave")).toBe(false);
  });

  test("Cow Hill 2006 left", () => {
    const c = chain(2006, COW_HILL);
    const q = query("181 Cow Hill Rd, Clinton, CT");
    const hits = matchEntries(q, entries(c), CLINTON);
    expect(hits.map((e) => [e.side, e.from, e.to])).toEqual([["L", 175, 187]]);
    const at = interpolate(requiredFixtureValue(hits[0], "expected hits[0]"), 181, c.pts);
    expect(at.approx).toBe(true);
    // t = 0.5: halfway along the line, 12 m to its left.
    const deg = c.pts.map(([x, y]) => [x / 1e6, y / 1e6] as const);
    const seg: number[] = [];
    let total = 0;
    for (let i = 1; i < deg.length; i++) {
      const d = haversineMeters(
        requiredFixtureValue(deg[i - 1], "expected deg[i - 1]")[0],
        requiredFixtureValue(deg[i - 1], "expected deg[i - 1]")[1],
        requiredFixtureValue(deg[i], "expected deg[i]")[0],
        requiredFixtureValue(deg[i], "expected deg[i]")[1],
      );
      seg.push(d);
      total += d;
    }
    let walked = 0;
    let i = 0;
    while (walked + requiredFixtureValue(seg[i], "expected seg[i]") < total / 2)
      walked += requiredFixtureValue(seg[i++], "expected seg[i++]");
    const f = (total / 2 - walked) / requiredFixtureValue(seg[i], "expected seg[i]");
    const mid = {
      lon:
        requiredFixtureValue(deg[i], "expected deg[i]")[0] +
        (requiredFixtureValue(deg[i + 1], "expected deg[i + 1]")[0] -
          requiredFixtureValue(deg[i], "expected deg[i]")[0]) *
          f,
      lat:
        requiredFixtureValue(deg[i], "expected deg[i]")[1] +
        (requiredFixtureValue(deg[i + 1], "expected deg[i + 1]")[1] -
          requiredFixtureValue(deg[i], "expected deg[i]")[1]) *
          f,
    };
    expect(haversineMeters(mid.lon, mid.lat, at.lon, at.lat)).toBeCloseTo(ADDRESS_OFFSET_M, 0);
    expect(
      leftOf(
        requiredFixtureValue(c.pts[i], "expected c.pts[i]"),
        requiredFixtureValue(c.pts[i + 1], "expected c.pts[i + 1]"),
        at,
      ),
    ).toBeCloseTo(ADDRESS_OFFSET_M, 0);
  });

  test("Cow Hill 2006 right side is offset right", () => {
    const c = chain(2006, COW_HILL);
    const hits = matchEntries(query("212 Cow Hill Rd, 06413"), entries(c), CLINTON);
    expect(hits.map((e) => [e.side, e.from, e.to])).toEqual([["R", 210, 212]]);
    const at = interpolate(requiredFixtureValue(hits[0], "expected hits[0]"), 212, c.pts);
    const a = requiredFixtureValue(c.pts[0], "expected c.pts[0]");
    const b = requiredFixtureValue(c.pts.at(-1), "expected c.pts.at(-1)");
    expect(leftOf(a, b, at)).toBeLessThan(0);
  });

  test("Cow Hill 1992", () => {
    const c = chain(1992, COW_HILL);
    const hits = matchEntries(query("199 Cow Hill Road 06413"), entries(c), CLINTON);
    expect(hits.map((e) => [e.side, e.from, e.to])).toEqual([["L", 195, 203]]);
    expect(interpolate(requiredFixtureValue(hits[0], "expected hits[0]"), 199, c.pts).approx).toBe(
      false,
    );
    // The other side: 226–240, even.
    const right = matchEntries(query("230 Cow Hill Rd, Clinton, CT"), entries(c), CLINTON);
    expect(right.map((e) => [e.side, e.from, e.to])).toEqual([["R", 226, 240]]);
    expect(
      interpolate(requiredFixtureValue(right[0], "expected right[0]"), 230, c.pts).approx,
    ).toBe(false);
  });

  test("parity", () => {
    const c = chain(2006, COW_HILL);
    const hits = matchEntries(query("180 Cow Hill Rd, Clinton"), entries(c), CLINTON);
    expect(hits).toEqual([]);
  });

  test("descending range", () => {
    const e = entry({ from: 240, to: 226 });
    const q = query("230 Main St, 06457");
    expect(matchEntries(q, [e], CLINTON)).toEqual([e]);
    expect(matchEntries(query("231 Main St, 06457"), [e], CLINTON)).toEqual([]);
    // t runs from the start node: 230 is (230 − 240) / (226 − 240) = 5/7 along.
    const line: [number, number][] = [
      [-72_000_000, 41_000_000],
      [-72_000_000, 41_007_000],
    ];
    const at = interpolate(e, 230, line);
    expect(at.lat).toBeCloseTo(41.005, 6);
    // Travelling north, left is west.
    expect(at.lon).toBeLessThan(-72);
  });

  test("range ends", () => {
    const c = chain(2006, COW_HILL);
    for (const n of [175, 187]) {
      const hits = matchEntries(query(`${String(n)} Cow Hill Rd, Clinton`), entries(c), CLINTON);
      expect(hits.map((e) => e.side)).toEqual(["L"]);
    }
    expect(matchEntries(query("173 Cow Hill Rd, Clinton"), entries(c), CLINTON)).toEqual([]);
    expect(matchEntries(query("189 Cow Hill Rd, Clinton"), entries(c), CLINTON)).toEqual([]);
    // from = to: halfway.
    const line: [number, number][] = [
      [-72_000_000, 41_000_000],
      [-72_000_000, 41_002_000],
    ];
    expect(interpolate(entry({ from: 7, to: 7 }), 7, line).lat).toBeCloseTo(41.001, 6);
  });

  test("hyphenated", () => {
    expect(parseAddress("10-01 Reynolds St, Queens, NY")).toEqual({ kind: "unsupported-number" });
    expect(parseAddress("12A Main St, Clinton")).toEqual({ kind: "unsupported-number" });
    expect(parseAddress("10-01 Reynolds St")).toEqual({ kind: "unsupported-number" });
    // A route-like token alone is not an address.
    expect(parseAddress("9A")).toEqual({ kind: "not-address" });
  });

  test("one side filed under two names is two entries", () => {
    // The disc indexes a side under its primary and each alternate name; a
    // query list that reaches both names keeps both rows.
    const a = entry({ core: "BOSTON POST", type: "RD" });
    const b = entry({ core: "UNITED STATES HIGHWAY 1", type: "" });
    const qa = { ...query("13 Boston Post Rd, Clinton") };
    const qb = { ...qa, core: "UNITED STATES HIGHWAY 1", type: "" };
    const codes = { places: new Set<string>(), cousubs: new Set(["47360"]) };
    expect(matchEntries([qa, qb], [a, b], codes)).toEqual([a, b]);
    expect(matchEntries([qa, qa], [a, b], codes)).toEqual([a]);
  });

  test("locality by cousub", () => {
    const c = chain(2006, COW_HILL);
    const q = query("181 Cow Hill Rd, Clinton");
    expect(matchEntries(q, entries(c), CLINTON)).toHaveLength(1);
    // A town the chain is not in: nothing.
    const other = { places: new Set(["47500"]), cousubs: new Set(["47360"]) };
    expect(matchEntries(q, entries(c), other)).toEqual([]);
  });

  test("parts", () => {
    const e = entry({ dirp: "N", from: 1, to: 99 });
    const codes = { places: new Set(["47500"]), cousubs: new Set<string>() };
    // A missing directional or type matches any; a present one must equal.
    expect(matchEntries(query("11 Main, Middletown"), [e], codes)).toHaveLength(1);
    expect(matchEntries(query("11 N Main St, Middletown"), [e], codes)).toHaveLength(1);
    expect(matchEntries(query("11 S Main St, Middletown"), [e], codes)).toEqual([]);
    expect(matchEntries(query("11 Main Ave, Middletown"), [e], codes)).toEqual([]);
    expect(matchEntries(query("11 Main St, 06457"), [e], codes)).toHaveLength(1);
    expect(matchEntries(query("11 Main St, 06413"), [e], codes)).toEqual([]);
    // ZIP and town both given: both filter.
    expect(matchEntries(query("11 Main St, Middletown CT 06413"), [e], codes)).toEqual([]);
  });

  test("route names are canonicalised", () => {
    // However it is typed, a numbered route is looked up under every spelling
    // a county files it as, after the typed one.
    const cores = (text: string) => queries(text).map((q) => q.core);
    for (const typed of ["US 1", "US Hwy 1", "United States Highway 1", "U.S. Route 1", "US-1"])
      expectContains(cores(`105 ${typed}, Clinton`), ["US HWY 1", "UNITED STATES HIGHWAY 1"]);
    for (const typed of ["CT 9", "Route 9", "State Highway 9", "St Rte 9", "Rte 9"])
      expectContains(cores(`5 ${typed}, Middletown`), [
        "STATE HWY 9",
        "STATE HIGHWAY 9",
        "ROUTE 9",
        "ST RTE 9",
      ]);
    expectContains(cores("5 I-95, Clinton"), ["I- 95", "INTERSTATE 95"]);
    // The typed spelling first, never twice.
    const q = cores("5 State Hwy 9, Middletown");
    expect(q[0]).toBe("STATE HWY 9");
    expect(new Set(q).size).toBe(q.length);
    // "Route 9" names no kind: US spellings too. "CT 9" is the state's.
    expect(cores("5 Route 9, Middletown")).toContain("US HWY 9");
    expect(cores("5 CT 9, Middletown")).not.toContain("US HWY 9");
    // An alternate route: only its "(ALT)" filings, never the route itself.
    expectContains(cores("5 CT 14 Alt, Clinton"), ["STATE HIGHWAY 14 (ALT)", "STATE HWY 14 (ALT)"]);
    expect(cores("5 Route 14 Alt, Clinton")).toContain("STATE HIGHWAY 14 (ALT)");
    expect(cores("5 State Highway 14 (Alt), Clinton")).toContain("STATE HWY 14 (ALT)");
    // The route's own spellings only with the ALT type kept (filed "State Hwy
    // 14" + type "Alt"), never as the route itself.
    const altQs = queries("5 Route 14 Alt, Clinton").filter((x) => x.core === "STATE HIGHWAY 14");
    expect(altQs.length).toBeGreaterThan(0);
    for (const x of altQs) expect(x.type).toBe("ALT");
    // Business, bypass and scenic routes: every filed form of the variant.
    expectContains(cores("5 US 1 Bus, Clinton"), [
      "US HWY 1 (BUS)",
      "UNITED STATES HIGHWAY 1 BUSINESS",
    ]);
    expectContains(cores("5 US 30 Bypass, Clinton"), ["US HWY 30 BYP", "US HWY 30 (BYPASS)"]);
    expect(cores("5 CT 9 Scenic, Clinton")).toContain("STATE HIGHWAY 9 (SCENIC)");
    expect(
      queries("5 US 30 Byp, Clinton").some((x) => x.core === "US HWY 30" && x.type === "BYP"),
    ).toBe(true);
    // A state route filed under its state's name or code ("Illinois Route 4").
    expectContains(cores("5 IL 4, Springfield"), ["ILLINOIS ROUTE 4", "IL ROUTE 4"]);
    expect(cores("5 Route 4, Springfield, IL")).toContain("ILLINOIS ROUTE 4");
    expect(cores("5 IL Route 4, Springfield")).toContain("STATE HWY 4");
    expect(cores("5 Vt Rte 9, Bennington")).toContain("VERMONT ROUTE 9");
    expect(cores("5 Co Hwy 5, Clinton")).not.toContain("STATE HWY 5");
    // South Carolina's secondary roads.
    expect(cores("5 SC S-10-123, Columbia")).toContain("STATE HWY S-10-123");
    expect(cores("5 State Hwy S-10-123, Columbia")).toContain("ST HWY S-10-123");
    // Filed (or typed) without the space before the number.
    expectContains(cores("5 St Hwy106, Clinton"), ["STATE HWY 106", "ST HWY106"]);
    expect(cores("5 Route 106, Clinton")).toContain("ST HWY106");
    // Other streets are left alone.
    expect(routeAliases("MAIN")).toEqual([]);
    expect(routeAliases("OLD ROUTE 2")).toEqual([]);
    expect(routeAliases("ELM CT")).toEqual([]);
    expect(cores("12 Elm Ct, Clinton")).toEqual(["ELM", "ELM CT"]);
  });
});
