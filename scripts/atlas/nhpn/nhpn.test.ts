// The NHPN editions' pure half: sources, the strict reader, classes,
// assembly, the topology measurement, and the street pass's noded junctions.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getPackage } from "../../../sdk/system/packages/internal/registry.ts";
import { writeDbf, writeShp } from "../shp/testing.ts";
import type { DbfField } from "../shp/dbf.ts";
import { countyPass, memoryBuckets } from "../tiger/buckets.ts";
import type { TigerChain } from "../tiger/county.ts";
import { runStreetBuckets, type StreetSink } from "../tiger/street-pass.ts";
import { assembleNhpn } from "./assemble.ts";
import { newClassStats, nhpnCode, nhpnFeatures, signRoute } from "./classify.ts";
import {
  PointIndex,
  connectivity,
  freewayJunctions,
  junctionCheck,
  measureNhpn,
  nodelessFreewayCrossings,
  type MeasureLink,
} from "./measure.ts";
import { readNhpnLinks, type NhpnLink } from "./read.ts";
import { NHPN_SOURCES, NHPN_YEARS, isNhpnYear, nhpnMirrorPath, nhpnSource } from "./sources.ts";

const PRJ = readFileSync("test-fixtures/atlas-history/ct/nhpn.prj", "utf8");
const fixture = (): NhpnLink[] =>
  readNhpnLinks(
    {
      shp: new Uint8Array(readFileSync("test-fixtures/atlas-history/ct/nhpn.shp")),
      dbf: new Uint8Array(readFileSync("test-fixtures/atlas-history/ct/nhpn.dbf")),
      prj: PRJ,
      table: new Uint8Array(readFileSync("test-fixtures/atlas-history/ct/nhpn-t01.dbf")),
    },
    "t01",
    "NHPN 1995 CT",
  );

const link = (o: Partial<NhpnLink>): NhpnLink => ({
  id: 1,
  state: "09",
  signs: [],
  name: "",
  fclass: 0,
  acontrol: 0,
  toll: false,
  ferry: false,
  open: true,
  line: [
    [-72, 41],
    [-72.01, 41],
  ],
  ...o,
});

describe("NHPN sources", () => {
  test("one pinned member per gap year, each with a catalog package", () => {
    expect(NHPN_SOURCES.map((s) => s.year)).toEqual([...NHPN_YEARS]);
    for (const s of NHPN_SOURCES) {
      expect(s.url).toStartWith("https://ntlrepository.blob.core.windows.net/");
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(s.member.name).toContain(`_${String(s.year)}.zip`);
      expect(nhpnMirrorPath(s)).toBe(`nhpn/${String(s.year)}/${s.member.name}`);
      expect(getPackage(`atlas-${String(s.year)}`)).toMatchObject({ channel: true, bytes: 0 });
    }
    expect(isNhpnYear(1996)).toBe(false);
    expect(nhpnSource(1998).layout).toBe("tl1-line");
  });
});

describe("readNhpnLinks", () => {
  test("1995's layout: every CT shape joined to its T01 row", () => {
    const links = fixture();
    expect(links).toHaveLength(852);
    expect(links.every((l) => l.state === "09" && l.acontrol !== null && l.ferry !== null)).toBe(
      true,
    );
    expect(links.filter((l) => !l.open)).toHaveLength(2);
    expect(links.filter((l) => l.signs.includes("I95"))).toHaveLength(45);
  });

  const C = (name: string, length = 10): DbfField => ({ name, type: "C", length, decimals: 0 });
  const N = (name: string, length = 10): DbfField => ({ name, type: "N", length, decimals: 0 });
  const shp = writeShp(3, [{ parts: [[-72, 41, -72.5, 41.2]] }]);

  test("2004's layout: attributes on the shapes; a one-digit state code is padded", () => {
    const fields = [
      N("RECID"),
      C("FIPS", 2),
      N("FCLASS"),
      N("STATUS"),
      C("SIGN1", 6),
      C("SIGN2", 6),
      C("SIGN3", 6),
      C("LNAME", 30),
    ];
    const dbf = writeDbf(fields, [[9000849, "9", 11, 1, "I95", "", "", "CONN TPKE"]], "latin1");
    const [l] = readNhpnLinks({ shp, dbf, prj: PRJ, table: null }, "lin", "NHPN 2004");
    expect(l).toMatchObject({
      id: 9000849,
      state: "09",
      fclass: 11,
      acontrol: null,
      toll: null,
      ferry: null,
      signs: ["I95"],
      name: "CONN TPKE",
    });
  });

  test("a layout's own field is required: 1998 spells it FLCASS", () => {
    const shapeDbf = writeDbf([N("ID")], [[1]], "latin1");
    const fields = [
      N("LINE_ID"),
      C("STFIPS", 2),
      N("FCLASS"),
      N("STATUS"),
      N("ACONTROL"),
      N("TOLL"),
      N("SURFACE"),
      C("SIGN1", 6),
      C("SIGN2", 6),
      C("SIGN3", 6),
    ];
    const table = writeDbf(fields, [[1, "09", 1, 1, 1, 0, 1, "I95", "", ""]], "latin1");
    expect(() =>
      readNhpnLinks({ shp, dbf: shapeDbf, prj: PRJ, table }, "tl1-line", "NHPN 1998"),
    ).toThrow(/missing field FLCASS/);
  });

  test("a shape with no link row throws", () => {
    const shapeDbf = writeDbf([N("ID")], [[7]], "latin1");
    const fields = [
      N("LINKID"),
      N("STFIPS", 2),
      N("FCLASS"),
      N("STATUS"),
      N("ACONTROL"),
      N("TOLL"),
      N("SURFACE"),
      C("SIGN1", 6),
      C("SIGN2", 6),
      C("SIGN3", 6),
    ];
    const table = writeDbf(fields, [[8, 9, 1, 1, 1, 0, 1, "I95", "", ""]], "latin1");
    expect(() =>
      readNhpnLinks({ shp, dbf: shapeDbf, prj: PRJ, table }, "tl1", "NHPN 1997"),
    ).toThrow(/shape 7 has no link row/);
  });
});

describe("classes and names", () => {
  test("access control first, the Interstate classes where it is unknown, never a guess", () => {
    const s = newClassStats();
    expect(nhpnCode(link({ acontrol: 1, fclass: 14 }), s)).toBe("A10");
    expect(nhpnCode(link({ acontrol: 0, fclass: 11 }), s)).toBe("A10");
    expect(nhpnCode(link({ acontrol: 0, fclass: 12 }), s)).toBe("A20"); // control unknown: not promoted
    expect(nhpnCode(link({ acontrol: null, fclass: 12 }), s)).toBe("A10"); // 2004: freeways & expressways
    expect(nhpnCode(link({ acontrol: 3, fclass: 1 }), s)).toBe("A20"); // filed without control
    expect(nhpnCode(link({ acontrol: 0, fclass: 0, signs: ["U1"] }), s)).toBe("A20");
    expect(nhpnCode(link({ acontrol: 0, fclass: 0, signs: ["S15"] }), s)).toBe("A30");
    expect(nhpnCode(link({ acontrol: 3, fclass: 16 }), s)).toBe("A30");
    expect(nhpnCode(link({ acontrol: null, fclass: 5 }), s)).toBe("A40");
    expect(nhpnCode(link({ ferry: true, acontrol: 1 }), s)).toBe("A65");
    expect(s.a1By).toEqual({ acontrol: 1, fclass: 2 });
    expect(s.undocumentedFclass).toEqual({ "5": 1 });
  });

  test("signs become TIGER's route names", () => {
    expect(signRoute("IPR2")).toEqual({ kind: "I", number: "PR2" });
    expect(signRoute("C12")).toBeNull();
    const s = newClassStats();
    expect(
      nhpnFeatures(link({ signs: ["I95", "U1", "S15", "C12"], name: "BOSTON POST RD" }), s).map(
        (f) => f.name,
      ),
    ).toEqual(["I-95", "US Hwy 1", "State Hwy 15", "BOSTON POST RD"]);
    expect(s.otherSigns).toEqual({ C: 1 });
  });
});

describe("assembleNhpn", () => {
  test("one unit per state; closed links and Puerto Rico left out; classes and routes", () => {
    const a = assembleNhpn(
      [
        link({ id: 1, acontrol: 1, signs: ["I95"] }),
        link({ id: 2, open: false }),
        link({ id: 3, state: "72" }),
        link({ id: 4, state: "56", fclass: 6 }),
      ],
      null,
    );
    expect([...a.units.keys()]).toEqual(["09", "56"]);
    expect(a.leftOut).toEqual({ notOpen: 1, byState: { "72": 1 } });
    const c = a.units.get("09")?.chains[0];
    expect(c).toMatchObject({
      tlid: 1,
      cfcc: "A10",
      cls: "A1",
      stateL: "09",
      stateR: "09",
      ranges: [],
    });
    expect(c?.primary?.name).toBe("I-95");
    expect(c?.pts[0]).toEqual([-72000000, 41000000]);
    expect(a.units.get("56")?.chains[0]?.cls).toBe("A3");
  });

  test("a state slice keeps only its links; an id used twice throws", () => {
    expect([
      ...assembleNhpn(
        [link({ id: 1 }), link({ id: 2, state: "56" })],
        new Set(["56"]),
      ).units.keys(),
    ]).toEqual(["56"]);
    expect(() => assembleNhpn([link({ id: 1 }), link({ id: 1 })], null)).toThrow(/appears twice/);
  });
});

describe("the topology measurement", () => {
  const ml = (l: NhpnLink): MeasureLink => ({ link: l, code: nhpnCode(l) });
  // A freeway through node (0,0) with a state route ending there, and a
  // crossing road with no node (an overpass).
  const cross: MeasureLink[] = [
    ml(
      link({
        id: 1,
        acontrol: 1,
        line: [
          [-1, 0],
          [0, 0],
        ],
      }),
    ),
    ml(
      link({
        id: 2,
        acontrol: 1,
        line: [
          [0, 0],
          [1, 0],
        ],
      }),
    ),
    ml(
      link({
        id: 3,
        acontrol: 3,
        fclass: 6,
        line: [
          [0, 0],
          [0, 1],
        ],
      }),
    ),
    ml(
      link({
        id: 4,
        acontrol: 3,
        fclass: 6,
        line: [
          [0.5, -0.5],
          [0.5, 0.5],
        ],
      }),
    ),
  ];

  test("junctions, nodeless crossings and components", () => {
    expect(freewayJunctions(cross)).toEqual([
      { lon: 0, lat: 0, links: ["unsigned A10", "unsigned A10", "unsigned A30"] },
    ]);
    expect(nodelessFreewayCrossings(cross)).toBe(1);
    const c = connectivity(cross);
    expect(c.components).toBe(2);
    expect(c.links).toBe(4);
  });

  test("a junction near a ramp passes; one with none is a miss", () => {
    expect(junctionCheck(cross, new PointIndex([[0.001, 0.001]])).share).toBe(1);
    const none = junctionCheck(cross, new PointIndex([]));
    expect(none).toMatchObject({ junctions: 1, withRamp: 0, share: 0 });
    expect(none.misses).toHaveLength(1);
  });

  test("CT 1995 is connected; the verdict names every failed check", () => {
    const ct = fixture()
      .filter((l) => l.open)
      .map(ml);
    expect(connectivity(ct).largestShare).toBeGreaterThan(0.98);
    const pass = measureNhpn(
      ct,
      new Map([
        ["09", new PointIndex(freewayJunctions(ct).map((j) => [j.lon, j.lat] as [number, number]))],
      ]),
      "ACONTROL",
    );
    expect(pass.routable).toBe(true);
    const fail = measureNhpn(ct, new Map([["09", new PointIndex([])]]), "ACONTROL");
    expect(fail.routable).toBe(false);
    expect(fail.reasons[0]).toMatch(/^state 09: 0 of freeway junctions near a TIGER ramp/);
  });
});

describe("street pass junctions", () => {
  const chain = (
    tlid: number,
    cfcc: string,
    cls: TigerChain["cls"],
    pts: [number, number][],
  ): TigerChain => ({
    tlid,
    cfcc,
    cls,
    primary: { dirp: "", name: tlid < 3 ? "I-95" : "State Hwy 9", type: "", dirs: "" },
    alts: [],
    pts,
    stateL: "09",
    stateR: "09",
    ranges: [],
    skippedRanges: 0,
  });
  const chains = [
    chain(1, "A10", "A1", [
      [-72_500_000, 41_500_000],
      [-72_400_000, 41_500_000],
    ]),
    chain(2, "A10", "A1", [
      [-72_400_000, 41_500_000],
      [-72_300_000, 41_500_000],
    ]),
    chain(3, "A30", "A3", [
      [-72_400_000, 41_500_000],
      [-72_400_000, 41_600_000],
    ]),
  ];
  const ends = (junctions: "layered" | "noded"): Record<string, [number, number]> => {
    const p = countyPass({ chains, landmarks: [], localities: [], counties: {} }, "09", "000", {
      bucketDeg: 0.5,
      tileDeg: 0.05,
    });
    const out: Record<string, [number, number]> = {};
    const sink: StreetSink = {
      tile: () => {},
      names: () => {},
      visitor: () => {},
      posting: () => {},
      graphChain: (c) => {
        out[c.cls] = out[c.cls] ?? c.ends;
      },
    };
    runStreetBuckets(
      memoryBuckets([p]),
      { bucketDeg: 0.5, tileDeg: 0.05, classes: new Map(), junctions },
      sink,
    );
    return out;
  };

  test("layered: the state route never meets the freeway; noded: every shared end is a junction", () => {
    expect(ends("layered")).toEqual({ A1: [1, 1], A3: [0, 0] });
    expect(ends("noded")).toEqual({ A1: [0, 0], A3: [0, 0] });
  });
});
