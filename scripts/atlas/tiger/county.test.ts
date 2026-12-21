import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { chainRoute, type Feature } from "../../../apps/atlas/tiger/names.ts";
import {
  assembleCounty,
  mergeDuplicate,
  majorClassCode,
  placeLocalities,
  RELEASE_RULES,
  rulesFor,
  sameClassCode,
  stripLsad,
  type CountyStats,
  type SideGeo,
  type TigerChain,
} from "./county.ts";
import { addressEntries } from "./buckets.ts";
import { nad27ToNad83 } from "./datum.ts";
import { dictionary } from "./dictionaries.ts";
import { ctFiles, ctRecords } from "./fixture.ts";
import { readRecords, type RT1, type Vintage } from "./reader.ts";

// Each vintage is assembled once; the shared runner's timeout is 15 s a test.
const memo = new Map<Vintage, ReturnType<typeof assembleCounty>>();
function county(vintage: Vintage): ReturnType<typeof assembleCounty> {
  let c = memo.get(vintage);
  if (!c) {
    c = assembleCounty(ctFiles(vintage), vintage, "09", "007");
    memo.set(vintage, c);
  }
  return c;
}
const rt1Memo = new Map<Vintage, Map<number, RT1>>();
function rt1(vintage: Vintage): Map<number, RT1> {
  let m = rt1Memo.get(vintage);
  if (!m) {
    m = new Map(readRecords(ctRecords(vintage, "1"), "1", vintage, "RT1").map((r) => [r.tlid, r]));
    rt1Memo.set(vintage, m);
  }
  return m;
}
function chain(vintage: Vintage, tlid: number): TigerChain {
  const c = county(vintage).chains.find((x) => x.tlid === tlid);
  if (!c) throw new Error(`no chain ${String(tlid)}`);
  return c;
}

describe("assembleCounty over Middlesex County, CT", () => {
  test("road chains per vintage", () => {
    const counts = ([1992, 2000, 2006] as const).map((v) => {
      const byLetter: Record<string, number> = {};
      for (const c of county(v).chains)
        byLetter[requiredFixtureValue(c.cfcc[0], "expected c.cfcc[0]")] =
          (byLetter[requiredFixtureValue(c.cfcc[0], "expected c.cfcc[0]")] ?? 0) + 1;
      return byLetter;
    });
    expect(counts).toEqual([{ A: 12209 }, { A: 14783 }, { A: 14633, P: 32 }]);
    expect(county(2006).chains.filter((c) => c.cfcc === "P41").length).toBe(32);
    expect(county(1992).stats).toMatchObject({ chains: 16544, roads: 12209 });
    expect(county(2006).stats).toMatchObject({ chains: 18888, roads: 14665 });
  });

  test("routable", () => {
    for (const [v, n] of [
      [1992, 12157],
      [2000, 13133],
      [2006, 13027],
    ] as const) {
      const c = county(v);
      const routable = c.chains.filter((x) => x.cls !== null);
      expect({ v, n: routable.length }).toEqual({ v, n });
      expect(c.stats.routable).toBe(n);
      // Exactly the road chains less A5x and A7x.
      const minus = c.chains.filter((x) => !/^[AP][57]/.test(x.cfcc)).length;
      expect(minus).toBe(n);
    }
  });

  test("A0x routed by name", () => {
    const c = county(1992);
    const a0x = c.chains.filter((x) => /^[AP]0/.test(x.cfcc));
    const routed = a0x.filter((x) => chainRoute(x.primary, x.alts) !== null);
    expect(c.stats.a0xRouted).toBe(routed.length);
    expect(c.stats.a0xRouted).toBe(A0X_ROUTED);
    // A routed A0x is classed by its route kind, never A1.
    for (const x of routed) expect(["A2", "A3"]).toContain(x.cls);
  });

  test("Chester Bowles Hwy has CT 9", () => {
    const hits = county(2006).chains.filter(
      (c) => c.primary?.name === "Chester Bowles" && c.primary.type === "Hwy",
    );
    expect(hits.length).toBeGreaterThan(0);
    const s9 = hits.find((c) => {
      const r = chainRoute(c.primary, c.alts);
      return r?.kind === "S" && r.number === "9";
    });
    expect(s9).toBeDefined();
  });

  test("Cow Hill ranges", () => {
    const c06 = chain(2006, 113891510);
    // RT1's sides first; RT6 adds a right side 192–194 after them.
    expect(c06.ranges.find((r) => r.side === "L")).toEqual({
      side: "L",
      from: 175,
      to: 187,
      imputed: true,
      zip: "06413",
      place: "",
      cousub: "15350",
    });
    expect(c06.ranges.filter((r) => r.side === "R").map((r) => [r.from, r.to, r.imputed])).toEqual([
      [210, 212, true],
      [192, 194, true],
    ]);
    const c92 = chain(1992, 113891510);
    expect(c92.ranges.find((r) => r.side === "L")).toMatchObject({
      from: 195,
      to: 203,
      imputed: false,
    });
    // 1992 flags are source codes (ruling 2): never approx.
    expect(county(1992).chains.some((x) => x.ranges.some((r) => r.imputed))).toBe(false);
  });

  test("1992 shifted", () => {
    const c = chain(1992, 113891510);
    expect(c.pts[0]).toEqual(nad27ToNad83(-72553934, 41317214));
    expect(c.pts.at(-1)).toEqual(nad27ToNad83(-72556144, 41319122));
    // 2000 and 2006 are already NAD83.
    const raw = requiredFixtureValue(rt1(2006).get(113891510), "expected rt1(2006).get(113891510)");
    expect(chain(2006, 113891510).pts[0]).toEqual(raw.from);
  });

  test("shape points sit between the nodes in RTSQ order", () => {
    const shapes = readRecords(ctRecords(2006, "2"), "2", 2006, "RT2");
    // A chain with more than one RT2 record exercises the RTSQ order.
    const bySeq = new Map<number, typeof shapes>();
    for (const s of shapes) bySeq.set(s.tlid, [...(bySeq.get(s.tlid) ?? []), s]);
    const roads = new Set(county(2006).chains.map((x) => x.tlid));
    const [tlid, recs] = requiredFixtureValue(
      [...bySeq].find(([t, r]) => r.length > 1 && roads.has(t)),
      "expected [...bySeq].find(([t, r]) => r.length > 1 && roads.has(t))",
    );
    const raw = requiredFixtureValue(rt1(2006).get(tlid), "expected rt1(2006).get(tlid)");
    const c = chain(2006, tlid);
    const want = [
      raw.from,
      ...[...recs].sort((a, b) => a.seq - b.seq).flatMap((r) => r.pts),
      raw.to,
    ];
    expect(c.pts).toEqual(want);
  });

  test("RT6 ranges follow RT1's", () => {
    const rt6 = readRecords(ctRecords(2006, "6"), "6", 2006, "RT6");
    const r = requiredFixtureValue(
      rt6.find((x) => /^\d+$/.test(x.left.from) && /^\d+$/.test(x.left.to)),
      "expected rt6.find((x) => /^\\d+$/.test(x.left.from) && /^\\d+$/.test(x.left.to))",
    );
    const c = chain(2006, r.tlid);
    const lefts = c.ranges.filter((x) => x.side === "L");
    expect(lefts.at(-1)).toMatchObject({ from: Number(r.left.from), to: Number(r.left.to) });
    expect(lefts.length).toBeGreaterThan(1);
  });

  test("ranges that are not plain numbers are counted, not kept", () => {
    // Hyphenated sides ("75-7".."76-3") in RT1 and RT6 of road chains:
    // 2000 has 86, 2006 213 (Middlesex); 1992 none.
    expect(county(2000).stats.skippedRanges).toBe(86);
    expect(county(2006).stats.skippedRanges).toBe(213);
    const skipped = county(2006).chains.filter((c) => c.skippedRanges > 0);
    expect(skipped.reduce((n, c) => n + c.skippedRanges, 0)).toBe(213);
    expect(county(1992).stats.skippedRanges).toBe(0);
  });

  test("2006 flag 2 excludes a side; 2000/2006 flag 1 imputes", () => {
    const lines = ctRecords(2006, "1").split("\r\n");
    const base = requiredFixtureValue(
      lines.find((l) => {
        const r = readRecords(l, "1", 2006, "X")[0];
        return (
          r !== undefined &&
          r.cfcc.startsWith("A4") &&
          /^\d+$/.test(r.left.from) &&
          /^\d+$/.test(r.right.from)
        );
      }),
      'expected lines.find((l) => { const r = readRecords(l, "1", 2006, "X")[0]; retur',
    );
    // FRIADDL is column 103.
    const flagged = `${base.slice(0, 102)}2${base.slice(103)}`;
    const f = ctFiles(2006);
    f["1"] = `${flagged}\r\n`;
    f["2"] = "";
    f["4"] = "";
    f["6"] = "";
    const out = assembleCounty(f, 2006, "09", "007");
    expect(out.stats.excludedSides).toBe(1);
    expect(
      requiredFixtureValue(out.chains[0], "expected out.chains[0]").ranges.map((x) => x.side),
    ).toEqual(["R"]);
    // The same flag in 1992 is a source code: the side is kept.
    const g = ctFiles(1992);
    const l92 = requiredFixtureValue(
      ctRecords(1992, "1")
        .split("\r\n")
        .find((l) => {
          const r = readRecords(l, "1", 1992, "X")[0];
          return (
            r !== undefined &&
            r.left.impFrom === "2" &&
            /^\d+$/.test(r.left.from) &&
            r.cfcc.startsWith("A")
          );
        }),
      'expected ctRecords(1992, "1") .split("\\r\\n") .find((l) => { const r = readRecor',
    );
    g["1"] = `${l92}\r\n`;
    g["2"] = "";
    g["4"] = "";
    g["6"] = "";
    const out92 = assembleCounty(g, 1992, "09", "007");
    expect(out92.stats.excludedSides).toBe(0);
    expect(
      requiredFixtureValue(out92.chains[0], "expected out92.chains[0]").ranges.some(
        (x) => x.side === "L" && !x.imputed,
      ),
    ).toBe(true);
  });

  test("2000 defines no flag 2: such a side is kept and counted", () => {
    const base = requiredFixtureValue(
      ctRecords(2000, "1")
        .split("\r\n")
        .find((l) => {
          const r = readRecords(l, "1", 2000, "X")[0];
          return r !== undefined && r.cfcc.startsWith("A4") && /^\d+$/.test(r.left.from);
        }),
      'expected ctRecords(2000, "1") .split("\\r\\n") .find((l) => { const r = readRecor',
    );
    const f = ctFiles(2000);
    f["2"] = "";
    f["4"] = "";
    f["6"] = "";
    // FRIADDL is column 103 in 2000 too.
    f["1"] = `${base.slice(0, 102)}2${base.slice(103)}\r\n`;
    const two = assembleCounty(f, 2000, "09", "007");
    expect(two.stats.excludedSides).toBe(0);
    expect(two.stats.undocumentedFlags).toEqual({ [`2${String(base[103])}`]: 1 });
    expect(
      requiredFixtureValue(two.chains[0], "expected two.chains[0]").ranges.some(
        (x) => x.side === "L",
      ),
    ).toBe(true);
    f["1"] = `${base.slice(0, 102)}1${base.slice(103)}\r\n`;
    const out = assembleCounty(f, 2000, "09", "007");
    expect(out.stats.excludedSides).toBe(0);
    expect(
      requiredFixtureValue(out.chains[0], "expected out.chains[0]").ranges.find(
        (x) => x.side === "L",
      )?.imputed,
    ).toBe(true);
  });

  test("unnamed codes are counted, and only on this county's sides", () => {
    const base = requiredFixtureValue(
      ctRecords(2006, "1")
        .split("\r\n")
        .find((l) => {
          const r = readRecords(l, "1", 2006, "X")[0];
          return r !== undefined && r.cfcc.startsWith("A4") && r.countyL === "007";
        }),
      'expected ctRecords(2006, "1") .split("\\r\\n") .find((l) => { const r = readRecor',
    );
    // COUNTYL is columns 135–137, COUSUBL 141–145, PLACEL 161–165.
    const edit = (countyL: string): string =>
      `${base.slice(0, 134)}${countyL}${base.slice(137, 140)}99999${base.slice(145, 160)}99999${base.slice(165)}\r\n`;
    const f = ctFiles(2006);
    f["2"] = "";
    f["4"] = "";
    f["6"] = "";
    f["1"] = edit("001");
    expect(assembleCounty(f, 2006, "09", "007").stats.unnamedCodes).toEqual({});
    f["1"] = edit("007");
    const own = assembleCounty(f, 2006, "09", "007");
    expect(own.stats.unnamedCodes).toEqual({ "place 09:99999": 1, "cousub 09:99999": 1 });
    expect(own.localities).toEqual([]);
  });

  test("localities", () => {
    const c = county(2006);
    const clinton = c.localities.find((l) => l.kind === "cousub" && l.name === "Clinton");
    const middletown = c.localities.find((l) => l.kind === "place" && l.name === "Middletown");
    expect(clinton).toMatchObject({ state: "09", county: "007", code: "15350" });
    expect(middletown).toMatchObject({ state: "09", county: "007", code: "47290" });
    for (const v of [1992, 2000, 2006] as const) {
      const raw = rt1(v);
      for (const l of county(v).localities) {
        // The point is the midpoint of a fully inside routable chain.
        const on = county(v).chains.filter((ch) => {
          if (ch.cls === null) return false;
          const r = requiredFixtureValue(raw.get(ch.tlid), "expected raw.get(ch.tlid)");
          const [left, right] = l.kind === "place" ? [r.placeL, r.placeR] : [r.cousubL, r.cousubR];
          return left === l.code && right === l.code && onPolyline(ch.pts, l.lon, l.lat);
        });
        expect({ v, name: l.name, on: on.length > 0 }).toEqual({ v, name: l.name, on: true });
        // `roads` counts the routable chains wholly inside it (Find's town size).
        const inside = county(v).chains.filter((ch) => {
          if (ch.cls === null) return false;
          const r = requiredFixtureValue(raw.get(ch.tlid), "expected raw.get(ch.tlid)");
          const [left, right] = l.kind === "place" ? [r.placeL, r.placeR] : [r.cousubL, r.cousubR];
          return left === l.code && right === l.code;
        });
        expect({ v, name: l.name, roads: l.roads }).toEqual({
          v,
          name: l.name,
          roads: inside.length,
        });
      }
    }
    // A city has more roads than a village.
    const roadsOf = (name: string) =>
      requiredFixtureValue(
        requiredFixtureValue(
          county(2006).localities.find((l) => l.name === name),
          "expected county(2006).localities.find((l) => l.name === name)",
        ).roads,
        "expected requiredFixtureValue(county(2006).localities.find((l) => l.name === na",
      );
    expect(roadsOf("Middletown")).toBeGreaterThan(roadsOf("Chester"));
    // 1992 names lose their legal suffix.
    expect(county(1992).localities.find((l) => l.code === "47290")?.name).toBe("Middletown");
    expect(county(1992).localities.find((l) => l.code === "15350")?.name).toBe("Clinton");
    expect(county(2006).counties["007"]).toBe("Middlesex");
    for (const v of [1992, 2000, 2006] as const) {
      expect(county(v).stats.unnamedCodes).toEqual({});
      expect(county(v).stats.undocumentedFlags).toEqual({});
    }
  });

  test("duplicate TLID", () => {
    const a = chain(2006, 113891510);
    expect(mergeDuplicate(a, structuredClone(a))).toEqual(a);
    expect(() => mergeDuplicate(a, { ...structuredClone(a), cfcc: "A31" })).toThrow(
      /113891510.*cfcc/,
    );
    // A provisional and a confirmed copy of one class merge, keeping the
    // confirmed code whichever came first (NY 2006 TLID 120785321 is P41 in
    // Cattaraugus and A41 in Chautauqua); a different numeric part still throws.
    const p = { ...structuredClone(a), cfcc: `P${a.cfcc.slice(1)}` };
    expect(mergeDuplicate(a, p)).toEqual(a);
    expect(mergeDuplicate(p, structuredClone(a))).toEqual(a);
    expect(sameClassCode("P41", "A41")).toBe(true);
    expect(sameClassCode("P41", "A31")).toBe(false);
    expect(sameClassCode("P41", "B41")).toBe(false);
    expect(() => mergeDuplicate(a, { ...structuredClone(a), cfcc: "P31" })).toThrow(
      /113891510.*cfcc/,
    );
    // Different major classes of one letter: the more major class is kept
    // (2002 DE/MD A21 vs A41), a known class beats A00 (2003 OH), each
    // counted by its codes; without counties to count with, it throws.
    expect(majorClassCode("A21", "A41")).toBe("A21");
    expect(majorClassCode("A41", "A21")).toBe("A21");
    expect(majorClassCode("A00", "A41")).toBe("A41");
    expect(majorClassCode("A41", "A00")).toBe("A41");
    expect(majorClassCode("A41", "A45")).toBeNull();
    expect(majorClassCode("P21", "A41")).toBeNull();
    expect(majorClassCode("A21", "B41")).toBeNull();
    const counted: string[] = [];
    const ctx = {
      counties: ["10005", "24019"] as [string, string],
      resolved: () => {},
      classDisagree: (kept: string, dropped: string) => counted.push(`${kept}>${dropped}`),
    };
    const minor = { ...structuredClone(a), cfcc: "A41" };
    const major = { ...structuredClone(a), cfcc: "A21" };
    expect(mergeDuplicate(minor, major, ctx).cfcc).toBe("A21");
    expect(mergeDuplicate(major, minor, ctx).cfcc).toBe("A21");
    expect(counted).toEqual(["A21>A41", "A21>A41"]);
    expect(() => mergeDuplicate(minor, major)).toThrow(/cfcc: "A41" vs "A21"/);
    expect(() => mergeDuplicate(minor, { ...major, pts: [[0, 0]] }, ctx)).toThrow(/pts/);
    expect(counted).toHaveLength(2);
    // Each county files its own alternate names: the copies' alts are unioned
    // and the class follows the merged names (a route name can raise an A0x).
    const extra = { dirp: "", name: "Other", type: "Rd", dirs: "" };
    const merged = mergeDuplicate(a, { ...structuredClone(a), alts: [extra] });
    expect(merged.alts).toEqual([...a.alts, extra]);
    expect(merged.cls).toBe(a.cls);
    // A copy filed end → start merges in the first copy's direction.
    const back = structuredClone(a);
    back.pts.reverse();
    [back.stateL, back.stateR] = [a.stateR, a.stateL];
    back.ranges = a.ranges.map((r) => ({
      ...r,
      side: r.side === "L" ? "R" : "L",
      from: r.to,
      to: r.from,
    }));
    expect(mergeDuplicate(a, back)).toEqual(a);
    const a0x = requiredFixtureValue(
      county(1992).chains.find((x) => x.cfcc.startsWith("A0") && x.cls === "A4"),
      'expected county(1992).chains.find((x) => x.cfcc.startsWith("A0") && x.cls === "',
    );
    const route = { dirp: "", name: "State Hwy 154", type: "", dirs: "" };
    expect(mergeDuplicate(a0x, { ...structuredClone(a0x), alts: [route] }).cls).toBe("A3");
  });

  test("one-sided boundary chain", () => {
    for (const [v, n] of [
      [1992, 22],
      [2000, 24],
      [2006, 24],
    ] as const) {
      const sided = [...rt1(v).values()].filter((r) => r.side1 && /^[AP]/.test(r.cfcc));
      expect({ v, n: sided.length }).toEqual({ v, n });
    }
    const raw = requiredFixtureValue(rt1(2000).get(113880137), "expected rt1(2000).get(113880137)");
    expect(raw).toMatchObject({ side1: true, cousubL: "61800", cousubR: "" });
    const a = chain(2000, 113880137);
    expect(a.ranges).toEqual([
      {
        side: "L",
        from: 272,
        to: 398,
        imputed: expect.any(Boolean) as unknown,
        zip: expect.any(String) as unknown,
        place: expect.any(String) as unknown,
        cousub: "61800",
      },
    ]);
    // The neighbouring county's copy files the other side.
    const right = {
      side: "R" as const,
      from: 271,
      to: 399,
      imputed: false,
      zip: "06416",
      place: "",
      cousub: "18080",
    };
    const b: TigerChain = { ...structuredClone(a), stateL: "", stateR: "09", ranges: [right] };
    const m = mergeDuplicate(a, b);
    expect(m.ranges).toEqual([requiredFixtureValue(a.ranges[0], "expected a.ranges[0]"), right]);
    expect(m.stateL).toBe("09");
    expect(m.stateR).toBe("09");
    expect(mergeDuplicate(b, a).ranges).toEqual(m.ranges);

    const differs: TigerChain = {
      ...structuredClone(a),
      ranges: [{ ...requiredFixtureValue(a.ranges[0], "expected a.ranges[0]"), from: 270 }, right],
    };
    expect(() => mergeDuplicate(a, differs)).toThrow(/113880137.*L/);
  });

  test("1992 records the national build met: stray line, blank RTSQ, a code named twice", () => {
    const base = ctFiles(1992);
    const pad = (l: string, n: number): string => l.padEnd(n, " ") + "\r";
    // TGR92S55.NAM opens with a one-character line; it holds no record.
    const stray = assembleCounty({ ...base, NAM: "c\r\n" + (base.NAM ?? "") }, 1992, "09", "007");
    expect(stray.chains).toEqual(county(1992).chains);
    // A continuation RT4 with a blank RTSQ (FL TGR12039.F54) comes after the TLID's others.
    const line4 = (seq: string, feat: number): string =>
      pad(`40005 113875860${seq}${String(feat).padStart(8)}`, 58);
    const rt4 =
      requiredFixtureValue(base["4"], 'expected base["4"]').replace(/\n$/, "") +
      "\n" +
      line4("   ", 14) +
      "\n";
    const blank = assembleCounty({ ...base, "4": rt4 }, 1992, "09", "007");
    expect(
      requiredFixtureValue(
        blank.chains.find((c) => c.tlid === 113875860),
        "expected blank.chains.find((c) => c.tlid === 113875860)",
      ).alts,
    ).toEqual([
      { dirp: "", name: "State Hwy 9", type: "", dirs: "" },
      { dirp: "", name: "Boulder", type: "Dr", dirs: "" },
    ]);
    // A place code filed under a second name (PA 1992 place 69336): the first
    // filed name stays and the conflict is counted.
    const twice =
      requiredFixtureValue(base.NAM, "expected base.NAM").replace(/\n$/, "") +
      "\n" +
      pad("0509   01150Other Name city", 80) +
      "\n";
    const named = assembleCounty({ ...base, NAM: twice }, 1992, "09", "007");
    expect(named.stats.nameConflicts).toEqual({ 'place 09:01150 "Ansonia" / "Other Name"': 1 });
    expect(named.localities).toEqual(county(1992).localities);
  });

  test("disagreeing boundary copies resolve by kind when the counties are known", () => {
    const a = chain(2000, 113880137);
    const seen: string[] = [];
    const ctx = (counties: [string, string]) => ({
      counties,
      resolved: (k: string) => seen.push(k),
    });
    const up = (f: Feature): Feature => ({ ...f, name: f.name.toUpperCase() });

    // A name differing only in case is one name; any other becomes an alternate.
    const caseOnly = {
      ...structuredClone(a),
      primary: up(requiredFixtureValue(a.primary, "expected a.primary")),
    };
    expect(mergeDuplicate(a, caseOnly, ctx(["09007", "09009"]))).toEqual(a);
    const other: Feature = { dirp: "", name: "Township Highway 4", type: "", dirs: "" };
    const renamed = mergeDuplicate(
      a,
      { ...structuredClone(a), primary: other },
      ctx(["09007", "09009"]),
    );
    expect(renamed.primary).toEqual(a.primary);
    expect(renamed.alts).toEqual([...a.alts, other]);
    expect(seen).toEqual(["nameCase", "name"]);
    // Without the counties it still throws.
    expect(() => mergeDuplicate(a, caseOnly)).toThrow(/113880137.*primary/);

    // A side's ranges: the copy carrying the side's place/cousub codes owns it,
    // whichever county comes first (MI 2006 TLID 80167385's two numberings).
    const blank = {
      ...requiredFixtureValue(a.ranges[0], "expected a.ranges[0]"),
      from: 13998,
      to: 13858,
      cousub: "",
      place: "",
    };
    const foreign = { ...structuredClone(a), ranges: [blank] };
    seen.length = 0;
    expect(mergeDuplicate(a, foreign, ctx(["09007", "09009"])).ranges).toEqual(a.ranges);
    expect(mergeDuplicate(foreign, a, ctx(["09007", "09009"])).ranges).toEqual(a.ranges);
    expect(seen).toEqual(["ranges", "ranges"]);

    // Side states: the copy that names its own county's state wins. NM 35015
    // files TLID 131254846 as NM | TX; TX 48109 files it as NM | NM.
    const nm = { ...structuredClone(a), stateL: "35", stateR: "48" };
    const tx = { ...structuredClone(a), stateL: "35", stateR: "35" };
    for (const m of [
      mergeDuplicate(tx, nm, ctx(["48109", "35015"])),
      mergeDuplicate(nm, tx, ctx(["35015", "48109"])),
    ])
      expect([m.stateL, m.stateR]).toEqual(["35", "48"]);

    // Points and a different class still throw.
    expect(() =>
      mergeDuplicate(a, { ...structuredClone(a), cfcc: "A31" }, ctx(["09007", "09009"])),
    ).toThrow(/cfcc/);
  });

  test("stripLsad", () => {
    expect(stripLsad("Middletown city")).toBe("Middletown");
    expect(stripLsad("Clinton town")).toBe("Clinton");
    expect(stripLsad("Clinton CDP")).toBe("Clinton");
    expect(stripLsad("Naugatuck borough")).toBe("Naugatuck");
    expect(stripLsad("Bayamón zona urbana")).toBe("Bayamón");
    expect(stripLsad("Ponce comunidad")).toBe("Ponce");
    expect(stripLsad("Park City")).toBe("Park City");
    expect(stripLsad("Middlesex County")).toBe("Middlesex County");
    expect(stripLsad("town")).toBe("town");
    expect(stripLsad("Middletown")).toBe("Middletown");
  });

  test("release rules: the existing releases as before, 1999–2005 from their dictionaries", () => {
    expect(RELEASE_RULES).toEqual({
      1990: { names: "NAM", imputeFlags: null, excludeFlag: null },
      1992: { names: "NAM", imputeFlags: null, excludeFlag: null },
      1999: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
      2000: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
      2001: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
      2002: { names: "C", imputeFlags: ["", "0", "1"], excludeFlag: null },
      2003: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
      2004: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
      2005: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
      2006: { names: "C", imputeFlags: ["", "0", "1", "2"], excludeFlag: "2" },
    });
    // Each transcribed release's flags are its dictionary's; the exclude flag
    // is the one it defines as "Exclude from geocoding".
    for (const v of [1999, 2002, 2003, 2005] as const) {
      const flags = dictionary(v).imputeFlags;
      expect(
        Object.keys(flags)
          .map((k) => k.trim())
          .sort(),
      ).toEqual([...(rulesFor(v).imputeFlags ?? [])].sort());
      const exclude = Object.entries(flags).find(([, m]) => m === "Exclude from geocoding");
      expect({ v, exclude: exclude?.[0] ?? null }).toEqual({ v, exclude: rulesFor(v).excludeFlag });
    }
    expect(() => rulesFor(1995 as Vintage)).toThrow("TIGER/Line 1995 has no release rules");
  });

  test("missing required files throw", () => {
    const f = ctFiles(2006);
    delete f.C;
    expect(() => assembleCounty(f, 2006, "09", "007")).toThrow(/RTC/);
    const g = ctFiles(1992);
    delete g.NAM;
    expect(() => assembleCounty(g, 1992, "09", "007")).toThrow(/NAM/);
    const h = ctFiles(2000);
    delete h["1"];
    expect(() => assembleCounty(h, 2000, "09", "007")).toThrow(/RT1/);
  });

  test("unknown CFCCs throw, or are all collected when asked", () => {
    // CFCC is RT1 columns 56–58; give two records codes no edition documents.
    const f = ctFiles(2006);
    const lines = requiredFixtureValue(f["1"], 'expected f["1"]').split("\n");
    const recode = (i: number, code: string): void => {
      lines[i] =
        requiredFixtureValue(lines[i], "expected lines[i]").slice(0, 55) +
        code +
        requiredFixtureValue(lines[i], "expected lines[i]").slice(58);
    };
    const roads = lines.flatMap((l, i) => (l.slice(55, 56) === "A" ? [i] : [])).slice(0, 3);
    recode(requiredFixtureValue(roads[0], "expected roads[0]"), "A99");
    recode(requiredFixtureValue(roads[1], "expected roads[1]"), "A99");
    recode(requiredFixtureValue(roads[2], "expected roads[2]"), "A98");
    f["1"] = lines.join("\n");
    expect(() => assembleCounty(f, 2006, "09", "007")).toThrow(/unknown CFCC/);
    const unknownCfcc: Record<string, number> = {};
    const out = assembleCounty(f, 2006, "09", "007", { unknownCfcc });
    expect(unknownCfcc).toEqual({ A99: 2, A98: 1 });
    expect(out.chains.length).toBe(county(2006).chains.length - 3);
  });

  test("1999: chains, names and codes", () => {
    const c = county(1999);
    const byLetter: Record<string, number> = {};
    for (const x of c.chains) {
      const l = requiredFixtureValue(x.cfcc[0], "expected x.cfcc[0]");
      byLetter[l] = (byLetter[l] ?? 0) + 1;
    }
    expect(byLetter).toEqual({ A: 15287, P: 3 });
    expect(
      c.chains
        .filter((x) => x.cfcc.startsWith("P"))
        .map((x) => x.cfcc)
        .sort(),
    ).toEqual(["P41", "P41", "P74"]);
    expect(c.stats).toMatchObject({
      chains: 20043,
      roads: 15290,
      routable: 13566,
      skippedRanges: 67,
      excludedSides: 0,
      unnamedCodes: {},
      nameConflicts: {},
      undocumentedFlags: {},
      quirks: {},
    });
    // RT1 files 2000's codes (Clinton CDP is 15420 under DATAYR 2000, 15595
    // under 1990), so `rtcYearUsed` names every one of them.
    expect(c.localities.find((l) => l.kind === "place" && l.code === "15420")?.name).toBe(
      "Clinton",
    );
    expect(c.localities.length).toBe(30);
    expect(c.counties["007"]).toBe("Middlesex");
    expect(c.landmarks.length).toBe(254);
    // Cow Hill: RT1's two sides, then RT6's second right range.
    expect(chain(1999, 113891510).ranges).toEqual([
      { side: "L", from: 175, to: 187, imputed: true, zip: "06413", place: "", cousub: "15350" },
      { side: "R", from: 192, to: 194, imputed: true, zip: "06413", place: "", cousub: "15350" },
      { side: "R", from: 210, to: 212, imputed: true, zip: "06413", place: "", cousub: "15350" },
    ]);
  });

  test("1999: an RTC row that breaks the dictionary is counted, with its reason", () => {
    // CT 1999 TGR09011.RTC line 84 (a DATAYR 1999 row, blank NAME, 0xFF codes).
    const f = ctFiles(1999);
    const ff = "C080009   1999\xff\xff\xff\xff\xff\xff\xff   I         9100".padEnd(112);
    f.C = `${requiredFixtureValue(f.C, "expected f.C")}${ff}\r\n${ff}\r\n`;
    const out = assembleCounty(f, 1999, "09", "007");
    expect(out.stats.quirks).toEqual({
      "RTC 1999 row read for its year only: blank NAME, codes not digits": 2,
    });
    expect(out.localities).toEqual(county(1999).localities);
    expect(out.chains.length).toBe(county(1999).chains.length);
  });

  test("1999: an unknown CFCC throws, or is collected", () => {
    const f = ctFiles(1999);
    const lines = requiredFixtureValue(f["1"], 'expected f["1"]').split("\n");
    const i = lines.findIndex((l) => l.slice(55, 56) === "A");
    const l = requiredFixtureValue(lines[i], "expected lines[i]");
    lines[i] = `${l.slice(0, 55)}A99${l.slice(58)}`;
    f["1"] = lines.join("\n");
    expect(() => assembleCounty(f, 1999, "09", "007")).toThrow(/unknown CFCC/);
    const unknownCfcc: Record<string, number> = {};
    assembleCounty(f, 1999, "09", "007", { unknownCfcc });
    expect(unknownCfcc).toEqual({ A99: 1 });
  });

  // Middlesex per L02 year, pinned from the fixtures. Every year files 2000's
  // codes in RT1 (a statewide scan of CT 2002/2003/2005: every RT1 place and
  // cousub code is named by an RTC row of DATAYR 2000 or blank), so
  // `rtcYearUsed` names every one.
  const L02_COUNTY: Record<
    number,
    {
      letters: Record<string, number>;
      stats: Record<string, number>;
      landmarks: number;
    }
  > = {
    2002: {
      letters: { A: 14641, P: 20 },
      stats: { chains: 18919, roads: 14661, routable: 13023, skippedRanges: 83 },
      // TGR09007.RT7 has 36 lines in 2002 (261 in 2003): every one is read.
      landmarks: 36,
    },
    2003: {
      letters: { A: 14632, P: 32 },
      stats: { chains: 18920, roads: 14664, routable: 13027, skippedRanges: 83 },
      landmarks: 261,
    },
    2005: {
      letters: { A: 14632, P: 32 },
      stats: { chains: 18886, roads: 14664, routable: 13027, skippedRanges: 80 },
      landmarks: 266,
    },
  };
  for (const y of [2002, 2003, 2005] as const) {
    test(`${String(y)}: chains, names and codes`, () => {
      const c = county(y);
      const want = L02_COUNTY[y];
      const byLetter: Record<string, number> = {};
      for (const x of c.chains) {
        const l = requiredFixtureValue(x.cfcc[0], "expected x.cfcc[0]");
        byLetter[l] = (byLetter[l] ?? 0) + 1;
      }
      expect(byLetter).toEqual(want?.letters ?? {});
      // Every P chain is a P41 (provisional local road).
      expect(new Set(c.chains.filter((x) => x.cfcc.startsWith("P")).map((x) => x.cfcc))).toEqual(
        new Set(["P41"]),
      );
      expect(c.stats).toMatchObject({
        ...want?.stats,
        excludedSides: 0,
        unnamedCodes: {},
        nameConflicts: {},
        undocumentedFlags: {},
        quirks: {},
      });
      expect(c.localities.find((l) => l.kind === "place" && l.code === "47290")?.name).toBe(
        "Middletown",
      );
      expect(c.localities.length).toBe(30);
      expect(c.counties["007"]).toBe("Middlesex");
      expect(c.landmarks.length).toBe(want?.landmarks);
      // Cow Hill: RT1's two sides (flags 1101), then RT6's right range (10).
      expect(chain(y, 113891510).ranges).toEqual([
        { side: "L", from: 175, to: 187, imputed: true, zip: "06413", place: "", cousub: "15350" },
        { side: "R", from: 210, to: 212, imputed: true, zip: "06413", place: "", cousub: "15350" },
        { side: "R", from: 192, to: 194, imputed: true, zip: "06413", place: "", cousub: "15350" },
      ]);
    });

    test(`${String(y)}: an unknown CFCC throws, or is collected`, () => {
      const f = ctFiles(y);
      const lines = requiredFixtureValue(f["1"], 'expected f["1"]').split("\n");
      const i = lines.findIndex((l) => l.slice(55, 56) === "A");
      const l = requiredFixtureValue(lines[i], "expected lines[i]");
      lines[i] = `${l.slice(0, 55)}A99${l.slice(58)}`;
      f["1"] = lines.join("\n");
      expect(() => assembleCounty(f, y, "09", "007")).toThrow(/unknown CFCC/);
      const unknownCfcc: Record<string, number> = {};
      assembleCounty(f, y, "09", "007", { unknownCfcc });
      expect(unknownCfcc).toEqual({ A99: 1 });
    });
  }

  test("2003/2005 flag 2 (exclude from geocoding) drops a side from the address index; 2002 has no flag 2", () => {
    const flagged = (y: Vintage, flag: string): ReturnType<typeof assembleCounty> => {
      const base = requiredFixtureValue(
        ctRecords(y, "1")
          .split("\r\n")
          .find((l) => {
            const r = readRecords(l, "1", y, "X")[0];
            return (
              r !== undefined &&
              r.cfcc.startsWith("A4") &&
              /^\d+$/.test(r.left.from) &&
              /^\d+$/.test(r.right.from)
            );
          }),
        "expected an A4 line with both ranges",
      );
      const f = ctFiles(y);
      // FRIADDL is column 103 (dictionaries/<y>.json RT1).
      f["1"] = `${base.slice(0, 102)}${flag}${base.slice(103)}\r\n`;
      f["2"] = "";
      f["4"] = "";
      f["6"] = "";
      return assembleCounty(f, y, "09", "007");
    };
    for (const y of [2003, 2005] as const) {
      const out = flagged(y, "2");
      expect(out.stats.excludedSides).toBe(1);
      expect(out.stats.undocumentedFlags).toEqual({});
      const c = requiredFixtureValue(out.chains[0], "expected out.chains[0]");
      expect(c.ranges.map((x) => x.side)).toEqual(["R"]);
      // The excluded side never reaches the address index.
      const entries = addressEntries(c, "09", 0.05);
      expect(entries.length).toBeGreaterThan(0);
      expect(new Set(entries.map((e) => e.entry.side))).toEqual(new Set(["R"]));
    }
    // 2002's dictionary defines blank, 0 and 1: a 2 is kept and counted.
    const two = flagged(2002, "2");
    expect(two.stats.excludedSides).toBe(0);
    expect(Object.keys(two.stats.undocumentedFlags)).toHaveLength(1);
    expect(
      requiredFixtureValue(two.chains[0], "expected two.chains[0]").ranges.some(
        (x) => x.side === "L",
      ),
    ).toBe(true);
  });

  test("2002: the RT7 row with a blank FILE is counted, and never drawn", () => {
    // CT 2002 TGR09001.RT7 line 74, verbatim.
    const f = ctFiles(2002);
    const row = "71102             74ND21                                      +0       +0 ";
    f["7"] = `${requiredFixtureValue(f["7"], "expected f[7]")}${row}\r\n`;
    const out = assembleCounty(f, 2002, "09", "007");
    expect(out.stats.quirks).toEqual({ "RT7 row with a blank FILE (+0/+0 point dropped)": 1 });
    expect(out.landmarks.length).toBe(county(2002).landmarks.length + 1);
    // places.json.gz takes only landmarks with a point (disc.ts `addAssembled`).
    const placed = (ls: typeof out.landmarks) =>
      ls.filter((l) => l.name && l.lon !== undefined && l.lat !== undefined);
    expect(placed(out.landmarks)).toEqual(placed(county(2002).landmarks));
  });

  test("dangling links throw", () => {
    const f = ctFiles(2006);
    f["5"] = "";
    expect(() => assembleCounty(f, 2006, "09", "007")).toThrow(/FEAT/);
  });

  test("landmarks", () => {
    expect(county(2006).landmarks.length).toBe(266);
    const raw = requiredFixtureValue(
      readRecords(ctRecords(1992, "7"), "7", 1992, "F57").find((r) => r.lon !== undefined),
      'expected readRecords(ctRecords(1992, "7"), "7", 1992, "F57").find( (r) => r.lon',
    );
    const shifted = requiredFixtureValue(
      county(1992).landmarks.find((l) => l.land === raw.land),
      "expected county(1992).landmarks.find((l) => l.land === raw.land)",
    );
    expect([shifted.lon, shifted.lat]).toEqual(
      nad27ToNad83(
        requiredFixtureValue(raw.lon, "expected raw.lon"),
        requiredFixtureValue(raw.lat, "expected raw.lat"),
      ),
    );
  });
});

/** Whether a point (degrees) lies on a polyline (µdeg) to within a microdegree. */
function onPolyline(pts: [number, number][], lon: number, lat: number): boolean {
  const x = lon * 1e6;
  const y = lat * 1e6;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = requiredFixtureValue(pts[i - 1], "expected pts[i - 1]");
    const [bx, by] = requiredFixtureValue(pts[i], "expected pts[i]");
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= 1) return true;
  }
  return false;
}

// Pinned from the first green run; a sample of 10 checked by hand (State Hwy
// 145/154/81/148/17/159/99/155 and US Hwy 1 alternates on A01 chains), all
// real Connecticut routes. The unrouted rest carry no route name (1992's bare
// "Route 80" is ruled kind-unknown).
const A0X_ROUTED = 430;

describe("shared seams for the shapefile years", () => {
  const road = (tlid: number, cfcc: string, x: number): TigerChain => ({
    tlid,
    cfcc,
    cls: "A4",
    primary: null,
    alts: [],
    pts: [
      [-72_500_000 + x, 41_450_000],
      [-72_499_000 + x, 41_450_000],
    ],
    stateL: "09",
    stateR: "09",
    ranges: [],
    skippedRanges: 0,
  });
  const stats = (): CountyStats => ({
    chains: 0,
    roads: 0,
    routable: 0,
    byCfcc: {},
    a0xRouted: 0,
    unparsedRouteLike: {},
    skippedRanges: 0,
    excludedSides: 0,
    unnamedCodes: {},
    nameConflicts: {},
    undocumentedFlags: {},
    quirks: {},
  });
  const side = (placeL: string, placeR: string): SideGeo => ({
    stateL: "09",
    stateR: "09",
    countyL: "007",
    countyR: "007",
    placeL,
    placeR,
    cousubL: "",
    cousubR: "",
  });

  test("placeLocalities takes its side geography as a value", () => {
    const chains = [road(1, "S1400", 0), road(2, "S1400", 2_000), road(3, "S1400", 4_000)];
    const geo = new Map<number, SideGeo>([
      [1, side("47500", "47500")],
      [2, side("47500", "47500")],
      [3, side("47500", "")],
    ]);
    const out = placeLocalities(
      chains,
      geo,
      new Map([["47500", "Middletown"]]),
      new Map(),
      "09",
      "007",
      stats(),
    );
    expect(out.length).toBe(1);
    expect(requiredFixtureValue(out[0])).toMatchObject({
      kind: "place",
      code: "47500",
      name: "Middletown",
      roads: 2,
    });
  });

  test("mergeDuplicate classes MTFCC copies with codeClass, and MTFCC disagreements throw", () => {
    const a = road(7, "S1400", 0);
    expect(mergeDuplicate(a, structuredClone(a)).cls).toBe("A4");
    expect(() => mergeDuplicate(a, { ...structuredClone(a), cfcc: "S1200" })).toThrow(
      /duplicate copies differ in cfcc/,
    );
    expect(sameClassCode("S1400", "S1400")).toBe(true);
    expect(sameClassCode("S1400", "S1200")).toBe(false);
    expect(majorClassCode("S1400", "S1200")).toBeNull();
  });
});
