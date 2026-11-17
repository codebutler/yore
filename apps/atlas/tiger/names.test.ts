import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  chainRoute,
  displayName,
  type Feature,
  netRoadNaming,
  parseRoute,
  routeIdentities,
  routeKey,
  routeLabel,
  streetParts,
} from "./names.ts";
import { directionalKey, ordinalKey, streetTypeKey, TYPES_1992, TYPES_2006 } from "./vocab.ts";

const feat = (name: string, type = "", dirp = "", dirs = ""): Feature => ({
  dirp,
  name,
  type,
  dirs,
});

describe("parseRoute", () => {
  test("routes per spelling seen", () => {
    expect(parseRoute(feat("I- 95"))).toEqual({ kind: "I", number: "95" });
    expect(parseRoute(feat("I-95"))).toEqual({ kind: "I", number: "95" });
    expect(parseRoute(feat("State Hwy 9"))).toEqual({ kind: "S", number: "9" });
    expect(parseRoute(feat("State Highway 9"))).toEqual({ kind: "S", number: "9" });
    expect(parseRoute(feat("State Hwy 9A"))).toEqual({ kind: "S", number: "9A" });
    expect(parseRoute(feat("US Hwy 1"))).toEqual({ kind: "US", number: "1" });
    expect(parseRoute(feat("United States Highway 1"))).toEqual({ kind: "US", number: "1" });
  });

  test("other spellings the patterns allow", () => {
    expect(parseRoute(feat("Interstate 91"))).toEqual({ kind: "I", number: "91" });
    expect(parseRoute(feat("Interstate Highway 91"))).toEqual({ kind: "I", number: "91" });
    expect(parseRoute(feat("I 84"))).toEqual({ kind: "I", number: "84" });
    expect(parseRoute(feat("U S Rte 6"))).toEqual({ kind: "US", number: "6" });
    expect(parseRoute(feat("State Rd", "", "", ""))).toBeNull();
    expect(parseRoute(feat("state  route 9a"))).toEqual({ kind: "S", number: "9A" });
    // The type field takes part: name "State" + type "Hwy" is not a route without a number.
    expect(parseRoute(feat("State Highway 17", "Hwy"))).toBeNull();
  });

  test("real CT spellings", () => {
    expect(parseRoute(feat("St Rte 151"))).toEqual({ kind: "S", number: "151" });
    expect(parseRoute(feat("St Hwy 9"))).toEqual({ kind: "S", number: "9" });
    expect(parseRoute(feat("State Highway 17 (Alt)"))).toEqual({
      kind: "S",
      number: "17",
      variant: "Alt",
    });
    expect(parseRoute(feat("Route 80"))).toBeNull();
    expect(parseRoute(feat("St Rd 5"))).toBeNull();
    expect(displayName(feat("State Highway 17 (Alt)"))).toBe("State Hwy 17 Alt");
    expect(netRoadNaming(feat("State Highway 17 (Alt)"), [], "A3")).toEqual({
      name: "17 Alt",
      lvl: "S",
    });
    expect(netRoadNaming(feat("Main", "St"), [feat("State Highway 17 (Alt)")], "A3")).toEqual({
      name: "Main St",
      alt: "17 Alt",
      lvl: "S",
    });
  });

  test("national spellings (Task 18b)", () => {
    const r = (n: string) => parseRoute(feat(n));
    for (const n of ["Illinois Route 4", "IL Route 4", "Il Route 4", "Kansas State Highway 4"])
      expect(r(n)).toEqual({ kind: "S", number: "4" });
    expect(r("Vt Rte 9")).toEqual({ kind: "S", number: "9" });
    expect(r("New Jersey Route 17")).toEqual({ kind: "S", number: "17" });
    // South Carolina's secondary roads, only on a chain in South Carolina.
    const sc = (n: string) => parseRoute(feat(n), { sc: true });
    expect(sc("State Hwy S-10-123")).toEqual({ kind: "S", number: "S-10-123" });
    expect(sc("St Hwy S-4-21")).toEqual({ kind: "S", number: "S-4-21" });
    expect(r("State Hwy S-10-123")).toBeNull();
    expect(sc("State Hwy 9")).toEqual({ kind: "S", number: "9" });
    // Multi-word variants however they are spaced.
    for (const n of [
      "I- 35 Bus Rte",
      "I- 35 BusRte",
      "I- 35 (Business Route)",
      "I- 35 BusinessRoute",
    ])
      expect(r(n)).toEqual({ kind: "I", number: "35", variant: "Bus" });
    for (const n of [
      "US Hwy 1 Bus",
      "US Hwy 1 (Bus)",
      "United States Highway 1(Bus)",
      "US Hwy 1 Business",
      "US Hwy 1 (Business)",
    ])
      expect(r(n)).toEqual({ kind: "US", number: "1", variant: "Bus" });
    expect(r("United States Highway 30 Byp")).toEqual({ kind: "US", number: "30", variant: "Byp" });
    expect(r("US Hwy 30 (Bypass)")).toEqual({ kind: "US", number: "30", variant: "Byp" });
    expect(r("State Highway 9 (Scenic)")).toEqual({ kind: "S", number: "9", variant: "Scenic" });
    expect(r("I- 35 Business Route")).toEqual({ kind: "I", number: "35", variant: "Bus" });
    const bus = requiredFixtureValue(
      parseRoute(feat("US Hwy 1 (Bus)")),
      'expected parseRoute(feat("US Hwy 1 (Bus)"))',
    );
    expect(routeKey(bus)).toBe("US1BUS");
    expect(routeLabel(bus)).toBe("1 Bus");
    expect(displayName(feat("United States Highway 1 (Bus)"))).toBe("US Hwy 1 Bus");
    expect(
      routeKey(
        requiredFixtureValue(
          parseRoute(feat("State Hwy S-10-123"), { sc: true }),
          'expected parseRoute(feat("State Hwy S-10-123"), { sc: true })',
        ),
      ),
    ).toBe("SS-10-123");
    // Not state routes: "Co" is County, "Indian" is not Indiana.
    for (const n of ["Co Rte 12", "Co Hwy 5", "Indian Route 12", "County Route 9"])
      expect(r(n)).toBeNull();
  });

  test("not routes", () => {
    for (const n of ["Old Route 9", "Main St No 2", "Jobs Gate 3", "County Rd 12"])
      expect(parseRoute(feat(n))).toBeNull();
    expect(parseRoute(feat("2nd", "Ave"))).toBeNull();
    expect(parseRoute(feat("I-95 Connector"))).toBeNull();
  });
});

describe("chainRoute", () => {
  test("a plain route beats a variant, Scenic last (Rhode Island's RI 1A filings)", () => {
    // Real 2006 filings, Washington County, RI (TGR44009): Boston Neck Rd and
    // Old Post Rd carry "State Hwy 1 Alt" and "US Hwy 1 (Scenic)" in either
    // order; Post Rd carries "US Hwy 1" and "US Hwy 1 (Scenic)".
    const alt = feat("State Hwy 1 Alt");
    const scenic = feat("US Hwy 1 (Scenic)");
    for (const alts of [
      [alt, scenic],
      [scenic, alt],
    ]) {
      expect(chainRoute(feat("Boston Neck", "Rd"), alts)).toEqual({
        kind: "S",
        number: "1",
        variant: "Alt",
      });
      expect(netRoadNaming(feat("Old Post", "Rd"), alts, "A3")).toEqual({
        name: "Old Post Rd",
        alt: "1 Alt",
        lvl: "S",
      });
    }
    expect(chainRoute(scenic, [alt, feat("Post", "Rd")])).toEqual({
      kind: "S",
      number: "1",
      variant: "Alt",
    });
    expect(chainRoute(feat("Post", "Rd"), [feat("US Hwy 1"), scenic])).toEqual({
      kind: "US",
      number: "1",
    });
    expect(chainRoute(feat("US Hwy 1 Bus"), [feat("State Hwy 9")])).toEqual({
      kind: "S",
      number: "9",
    });
    // Within a tier the primary still wins.
    expect(chainRoute(feat("State Hwy 9 Bus"), [feat("US Hwy 1 Byp")])).toEqual({
      kind: "S",
      number: "9",
      variant: "Bus",
    });
  });

  test("the primary's route wins", () => {
    expect(chainRoute(feat("I-95"), [feat("US Hwy 1")])).toEqual({ kind: "I", number: "95" });
    expect(chainRoute(feat("State Hwy 9"), [feat("I-95")])).toEqual({ kind: "S", number: "9" });
  });
  test("else the best alternate, ties to the first", () => {
    expect(
      chainRoute(feat("Main", "St"), [feat("State Hwy 9"), feat("US Hwy 1"), feat("US Hwy 6")]),
    ).toEqual({
      kind: "US",
      number: "1",
    });
    expect(
      chainRoute(null, [feat("Cow Hill", "Rd"), feat("State Hwy 9"), feat("State Hwy 81")]),
    ).toEqual({
      kind: "S",
      number: "9",
    });
    expect(chainRoute(feat("Main", "St"), [feat("Cow Hill", "Rd")])).toBeNull();
    expect(chainRoute(null, [])).toBeNull();
  });
});

describe("displayName", () => {
  test("as filed, spaces collapsed", () => {
    expect(displayName(feat("Chester Bowles", "Hwy"))).toBe("Chester Bowles Hwy");
    expect(displayName(feat("Cow Hill", "Rd"))).toBe("Cow Hill Rd");
    expect(displayName(feat("Main", "St", "N"))).toBe("N Main St");
    expect(displayName(feat("Main", "St", "", "E"))).toBe("Main St E");
    expect(displayName(feat("Cow  Hill", "Road"))).toBe("Cow Hill Road");
    expect(displayName(feat(""))).toBe("");
  });
  test("route designations become canonical", () => {
    expect(displayName(feat("I- 95"))).toBe("I-95");
    expect(displayName(feat("I-95"))).toBe("I-95");
    expect(displayName(feat("Interstate Highway 91"))).toBe("I-91");
    expect(displayName(feat("State Highway 9"))).toBe("State Hwy 9");
    expect(displayName(feat("State Hwy 9A"))).toBe("State Hwy 9A");
    expect(displayName(feat("United States Highway 1"))).toBe("US Hwy 1");
  });
});

describe("streetParts", () => {
  test("street parts", () => {
    const road = streetParts({ dirp: "", name: "Cow Hill", type: "Road", dirs: "" });
    const rd = streetParts({ dirp: "", name: "Cow Hill", type: "Rd", dirs: "" });
    expect(road).toEqual({ dirp: "", core: "COW HILL", type: "RD", dirs: "" });
    expect(rd).toEqual(road);
    expect(streetParts(feat("North Main Street"))).toEqual({
      dirp: "N",
      core: "MAIN",
      type: "ST",
      dirs: "",
    });
    expect(streetParts(feat("First Ave")).core).toBe("1ST");
  });
  test("filed fields and spelled-out forms agree", () => {
    expect(streetParts(feat("Main", "St", "N"))).toEqual(streetParts(feat("North Main Street")));
    expect(streetParts(feat("Main St N"))).toEqual({
      dirp: "",
      core: "MAIN",
      type: "ST",
      dirs: "N",
    });
    expect(streetParts(feat("Main", "Pky"))).toEqual(streetParts(feat("Main", "Pkwy")));
    expect(streetParts(feat("Main", "Pky")).type).toBe("PKY");
  });
  test("a word that is all there is stays the core", () => {
    expect(streetParts(feat("North", "St"))).toEqual({
      dirp: "",
      core: "NORTH",
      type: "ST",
      dirs: "",
    });
    expect(streetParts(feat("Park"))).toEqual({ dirp: "", core: "PARK", type: "", dirs: "" });
    expect(streetParts(feat("North Street"))).toEqual({
      dirp: "",
      core: "NORTH",
      type: "ST",
      dirs: "",
    });
  });
  test("unknown type spellings pass through upper-cased", () => {
    expect(streetParts(feat("Old Saybrook", "Brdg")).type).toBe("BRDG");
  });
});

describe("vocab", () => {
  test("documented pairs", () => {
    // 2006 Appendix B and 1992 Appendix D rows.
    expect(streetTypeKey("Road")).toBe("RD");
    expect(streetTypeKey("Rd")).toBe("RD");
    expect(streetTypeKey("Street")).toBe("ST");
    expect(streetTypeKey("Avenue")).toBe(streetTypeKey("Ave"));
    expect(streetTypeKey("Lane")).toBe(streetTypeKey("Ln"));
    expect(streetTypeKey("Boulevard")).toBe(streetTypeKey("Blvd"));
    expect(streetTypeKey("Parkway")).toBe(streetTypeKey("Pkwy"));
    expect(streetTypeKey("Turnpike")).toBe(streetTypeKey("Tpke"));
    expect(streetTypeKey("Terrace")).toBe(streetTypeKey("Ter"));
    expect(streetTypeKey("Court")).toBe(streetTypeKey("Ct"));
    expect(streetTypeKey("Expressway")).toBe(streetTypeKey("Expy"));
    expect(streetTypeKey("Expressway")).toBe(streetTypeKey("Exwy"));
    expect(streetTypeKey("Route")).toBe(streetTypeKey("Rt")); // 1992 short
    expect(streetTypeKey("Unknownway")).toBeNull();
    expect(directionalKey("North")).toBe("N");
    expect(directionalKey("Northeast")).toBe("NE");
    expect(directionalKey("Noroeste")).toBe("NW");
    expect(directionalKey("NO")).toBe("NW");
    expect(directionalKey("O")).toBe("W");
    expect(ordinalKey("First")).toBe("1ST");
    expect(ordinalKey("Twentieth")).toBe("20TH");
  });
  test("every type key folds to itself", () => {
    for (const r of [...TYPES_2006, ...TYPES_1992]) {
      for (const w of r.slice(0, 3).filter(Boolean)) {
        const k = requiredFixtureValue(streetTypeKey(w), "expected streetTypeKey(w)");
        expect(k).not.toBeNull();
        expect(streetTypeKey(k)).toBe(k);
      }
    }
  });
});

describe("netRoadNaming", () => {
  test("a primary that is a route", () => {
    expect(netRoadNaming(feat("I- 95"), [], "A1")).toEqual({ name: "95", lvl: "I" });
    expect(netRoadNaming(feat("US Hwy 1"), [feat("Boston Post", "Rd")], "A2")).toEqual({
      name: "1",
      lvl: "US",
    });
  });
  test("alt supplies the route", () => {
    expect(netRoadNaming(feat("Chester Bowles", "Hwy"), [feat("State Highway 9")], "A1")).toEqual({
      name: "Chester Bowles Hwy",
      alt: "9",
      lvl: "S",
    });
    expect(netRoadNaming(feat("Chester Bowles Hwy"), [feat("State Highway 9")], "A1")).toEqual({
      name: "Chester Bowles Hwy",
      alt: "9",
      lvl: "S",
    });
  });
  test("no primary name, an alternate route", () => {
    expect(netRoadNaming(null, [feat("State Hwy 9")], "A3")).toEqual({ name: "9", lvl: "S" });
  });
  test("a plain road", () => {
    expect(netRoadNaming(feat("Cow Hill", "Rd"), [], "A4")).toEqual({
      name: "Cow Hill Rd",
      lvl: "O",
    });
    expect(netRoadNaming(null, [], "A4")).toEqual({ name: "", lvl: "O" });
  });
  test("ferry", () => {
    expect(netRoadNaming(feat("Chester-Hadlyme Ferry"), [], "ferry")).toEqual({
      name: "Chester-Hadlyme Ferry",
      lvl: "F",
    });
    expect(netRoadNaming(feat("State Hwy 148"), [], "ferry")).toEqual({ name: "148", lvl: "F" });
  });
});

describe("routeIdentities", () => {
  test("concurrency: every route the chain carries", () => {
    expect(
      routeIdentities(feat("Chester Bowles", "Hwy"), [
        feat("State Highway 9"),
        feat("State Highway 17"),
      ]),
    ).toEqual(["S9", "S17"]);
    expect(routeIdentities(feat("I-95"), [feat("US Hwy 1"), feat("I- 95")])).toEqual([
      "I95",
      "US1",
    ]);
    expect(routeIdentities(null, [feat("US Hwy 1")])).toEqual(["US1"]);
  });
  test("a named road that is no route", () => {
    expect(routeIdentities(feat("Cow Hill", "Rd"), [])).toEqual(["N:COW HILL RD"]);
    expect(routeIdentities(feat("Cow Hill", "Road"), [feat("Old Route 9")])).toEqual([
      "N:COW HILL RD",
    ]);
    expect(routeIdentities(feat("Main", "St", "N"), [])).toEqual(["N:N MAIN ST"]);
  });
  test("unnamed", () => {
    expect(routeIdentities(null, [])).toEqual([]);
    expect(routeIdentities(feat(""), [])).toEqual([]);
  });
  test("an alternate route is its own identity", () => {
    expect(routeIdentities(feat("State Highway 17 (Alt)"), [])).toEqual(["S17ALT"]);
  });
});
