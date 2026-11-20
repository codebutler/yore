import { describe, expect, test } from "bun:test";
import { must } from "../../../apps/atlas/must.ts";
import { UnknownMtfccError } from "../../../apps/atlas/tiger/classes.ts";
import type { DbfEncoding, DbfField, DbfValue } from "../shp/dbf.ts";
import { writeDbf, writeShp } from "../shp/testing.ts";
import {
  assembleShpCounty,
  readShpNames,
  type DbfInput,
  type ShpCountyFiles,
  type ShpNames,
} from "./county-shp.ts";
import { mergeDuplicate } from "./county.ts";
import { ctShpFiles, ctShpNames } from "./shp-fixture.ts";
import { shpYear, TIGER_PRJ } from "./shp-years.ts";

const BY_CFCC = {
  2010: { S1100: 46, S1200: 128, S1400: 915, S1500: 29, S1630: 21, S1740: 29, S1750: 5 },
  2020: { S1100: 47, S1200: 131, S1400: 858, S1500: 23, S1630: 19, S1740: 26, S1750: 5 },
} as const;

function haddam(year: 2010 | 2020) {
  const spec = shpYear(year);
  const names = readShpNames(spec, "09", ctShpNames(year));
  return assembleShpCounty(ctShpFiles(year), spec, "09", "007", names);
}

describe("assembleShpCounty on the Haddam clip", () => {
  const a2010 = haddam(2010);
  const a2020 = haddam(2020);

  test("2010 road counts, classes and quirks", () => {
    const s = a2010.stats;
    expect(s.chains).toBe(1805);
    expect(s.roads).toBe(1173);
    for (const [code, n] of Object.entries(BY_CFCC[2010])) expect(s.byCfcc[code]).toBe(n);
    expect(s.routable).toBe(1173 - (29 + 29 + 5));
    expect(s.routable).toBe(1110);
    expect(s.quirks["tnid-coordinate"]).toBeUndefined();
    expect(s.quirks["road-without-s-code"]).toBeUndefined();
    expect(s.quirks["addr-off-road"]).toBeUndefined();
    expect(a2010.chains.length).toBe(1173);
    expect(a2010.landmarks).toEqual([]);
    expect(a2010.counties).toEqual({ "007": "Middlesex" });
  });

  test("2020 road counts", () => {
    const s = a2020.stats;
    expect(s.roads).toBe(1109);
    for (const [code, n] of Object.entries(BY_CFCC[2020])) expect(s.byCfcc[code]).toBe(n);
    expect(s.routable).toBe(1109 - (23 + 26 + 5));
    expect(s.quirks["tnid-coordinate"]).toBeUndefined();
  });

  test("TLID 113902940, West Shore Drive", () => {
    const c = a2010.chains.find((x) => x.tlid === 113902940);
    expect(c).toBeDefined();
    if (!c) return;
    expect(c.cfcc).toBe("S1400");
    expect(c.cls).toBe("A4");
    expect(c.primary).toEqual({ dirp: "W", name: "Shore", type: "Dr", dirs: "" });
    expect(c.pts.length).toBe(9);
    expect(c.pts[0]).toEqual([-72572542, 41421500]);
    expect(c.stateL).toBe("09");
    expect(c.stateR).toBe("09");
    const r = (side: "L" | "R", from: number, to: number, imputed: boolean) => ({
      side,
      from,
      to,
      imputed,
      zip: "06441",
    });
    expect(
      c.ranges.map(({ side, from, to, imputed, zip }) => ({ side, from, to, imputed, zip })),
    ).toEqual([
      r("L", 12, 2, true),
      r("L", 28, 18, true),
      r("L", 40, 32, true),
      r("R", 29, 23, false),
      r("R", 39, 37, false),
      r("R", 19, 11, false),
      r("R", 7, 1, false),
    ]);
    expect(c.skippedRanges).toBe(0);

    const d = a2020.chains.find((x) => x.tlid === 113902940);
    expect(d?.primary).toEqual(c.primary);
    expect(d?.cls).toBe("A4");
    expect(d?.pts.length).toBe(9);
  });

  test("Haddam is a locality in both years", () => {
    for (const a of [a2010, a2020]) {
      const l = a.localities.find((x) => x.kind === "cousub" && x.code === "35230");
      expect(l?.name).toBe("Haddam");
    }
  });
});

// Hand-built single-county inputs (2010 field names) for the strict paths.
const C = (name: string, length = 10): DbfField => ({ name, type: "C", length, decimals: 0 });
const N = (name: string): DbfField => ({ name, type: "N", length: 10, decimals: 0 });
const EDGE_FIELDS = [
  N("TLID"),
  N("TFIDL"),
  N("TFIDR"),
  C("MTFCC", 5),
  C("ROADFLG", 1),
  N("TNIDF"),
  N("TNIDT"),
];
const FEAT_FIELDS = [
  N("TLID"),
  C("NAME", 30),
  C("PREDIRABRV"),
  C("PRETYPABRV"),
  C("PREQUALABR"),
  C("SUFDIRABRV"),
  C("SUFTYPABRV"),
  C("SUFQUALABR"),
  C("MTFCC", 5),
  C("PAFLAG", 1),
];
const ADDR_FIELDS = [
  N("TLID"),
  C("FROMHN", 12),
  C("TOHN", 12),
  C("SIDE", 1),
  C("ZIP", 5),
  C("FROMTYP", 1),
  C("TOTYP", 1),
];
const FACE_FIELDS = [
  N("TFID"),
  C("STATEFP10", 2),
  C("COUNTYFP10", 3),
  C("PLACEFP10", 5),
  C("COUSUBFP10", 5),
];

interface Edge {
  tlid: number;
  mtfcc?: string;
  roadflg?: string;
  parts?: number[][];
  /** TFIDL/TFIDR (default 1, the one face); null writes a blank field. */
  tfidl?: number | null;
  tfidr?: number | null;
}
const LINE = [-72.5, 41.4, -72.499, 41.401];

function build(
  edges: Edge[],
  o: {
    feats?: DbfValue[][];
    addr?: DbfValue[][];
    faceFields?: DbfField[];
    prj?: string;
    featEncoding?: DbfEncoding;
    featCpg?: string | null;
    dropShape?: boolean;
  } = {},
): ShpCountyFiles {
  const shapes = edges.map((e, i) => ({
    parts: (e.parts ?? [LINE.map((v, k) => v + (k % 2 === 0 ? i * 0.001 : 0))]).map(
      (p) => new Float64Array(p),
    ),
  }));
  if (o.dropShape) shapes.pop();
  const faceFields = o.faceFields ?? FACE_FIELDS;
  const faceRow = faceFields.map((f) =>
    f.name === "TFID"
      ? 1
      : f.name.startsWith("STATE")
        ? "09"
        : f.name.startsWith("COUNTY")
          ? "007"
          : f.name.startsWith("COUSUB")
            ? "35230"
            : "",
  );
  const feat = (rows: DbfValue[][]): DbfInput => ({
    dbf: writeDbf(FEAT_FIELDS, rows, o.featEncoding ?? "latin1"),
    cpg: o.featCpg ?? null,
  });
  return {
    edges: {
      shp: writeShp(3, shapes),
      dbf: writeDbf(
        EDGE_FIELDS,
        edges.map((e, i) => [
          e.tlid,
          e.tfidl === undefined ? 1 : e.tfidl,
          e.tfidr === undefined ? 1 : e.tfidr,
          e.mtfcc ?? "S1400",
          e.roadflg ?? "Y",
          i * 2 + 1,
          i * 2 + 2,
        ]),
        "latin1",
      ),
      prj: o.prj ?? TIGER_PRJ,
      cpg: null,
    },
    faces: { dbf: writeDbf(faceFields, [faceRow], "latin1"), cpg: null },
    featnames: feat(o.feats ?? []),
    addr: { dbf: writeDbf(ADDR_FIELDS, o.addr ?? [], "latin1"), cpg: null },
  };
}

const NAMES: ShpNames = {
  places: new Map(),
  cousubs: new Map([["00735230", "Haddam"]]),
  counties: { "007": "Middlesex" },
};
const S2010 = shpYear(2010);
const run = (files: ShpCountyFiles, unknownCfcc?: Record<string, number>) =>
  assembleShpCounty(files, S2010, "09", "007", NAMES, unknownCfcc ? { unknownCfcc } : {});
const featRow = (tlid: number, name: string, flag = "P", mtfcc = "S1400"): DbfValue[] => [
  tlid,
  name,
  "",
  "",
  "",
  "",
  "",
  "",
  mtfcc,
  flag,
];
const addrRow = (tlid: number, from = "1", fromtyp = ""): DbfValue[] => [
  tlid,
  from,
  "9",
  "L",
  "06441",
  fromtyp,
  "",
];

describe("assembleShpCounty strict paths", () => {
  test("the hand-built county reads", () => {
    const a = run(build([{ tlid: 10 }], { feats: [featRow(10, "Main")], addr: [addrRow(10)] }));
    expect(a.stats.roads).toBe(1);
    expect(a.chains[0]?.primary?.name).toBe("Main");
    expect(a.chains[0]?.ranges).toEqual([
      { side: "L", from: 1, to: 9, imputed: false, zip: "06441", place: "", cousub: "35230" },
    ]);
  });

  test("a .prj one character off TIGER_PRJ", () => {
    const prj = TIGER_PRJ.replace("GRS_1980", "GRS_1981");
    expect(() => run(build([{ tlid: 10 }], { prj }))).toThrow(/tl_2010_09007_edges\.prj/);
  });

  test("a .prj that writes TIGER_PRJ's numbers another way reads, counted", () => {
    // Maricopa and Pinal, AZ (04013's neighbours 04012 and 04015) in 2010.
    const prj =
      'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
    const a = run(build([{ tlid: 10 }], { prj }));
    expect(a.stats.roads).toBe(1);
    expect(a.stats.quirks["prj-number-format"]).toBe(1);
    const off = prj.replace("298.257222101", "298.257223563");
    expect(() => run(build([{ tlid: 10 }], { prj: off }))).toThrow(/tl_2010_09007_edges\.prj/);
  });

  test("a two-part road edge", () => {
    const parts = [LINE, LINE.map((v) => v + 0.01)];
    expect(() => run(build([{ tlid: 10 }, { tlid: 11, parts }]))).toThrow(
      /tl_2010_09007_edges\.shp: record 2 .*2 parts/,
    );
  });

  test("a road edge off the microdegree grid is rounded to it, counted once", () => {
    // 2010 files 846 road edges in 85 counties at full double precision
    // (US 431 in Marshall, AL: -86.2618576276886).
    const parts = [[-86.2618576276886, 41.4, -72.5725425, 41.4000001, -72.5, 41.4]];
    const a = run(build([{ tlid: 10, parts }]));
    expect(a.chains[0]?.pts).toEqual([
      [-86261858, 41400000],
      [-72572542, 41400000],
      [-72500000, 41400000],
    ]);
    expect(a.stats.quirks["off-grid-edge"]).toBe(1);
  });

  test("a coordinate that is not a number", () => {
    const parts = [[Number.NaN, 41.4, -72.5, 41.4]];
    expect(() => run(build([{ tlid: 10, parts }]))).toThrow(
      /tl_2010_09007_edges\.shp: record 1 .*not a finite coordinate/,
    );
  });

  test("a road edge with a blank TFIDL has no face on that side, counted", () => {
    // Columbia Rd on the Louisiana line (22027) in 2010.
    const a = run(build([{ tlid: 10, tfidl: null }], { addr: [addrRow(10)] }));
    expect(a.chains[0]?.stateL).toBe("");
    expect(a.chains[0]?.stateR).toBe("09");
    expect(a.chains[0]?.ranges[0]?.cousub).toBe("");
    expect(a.stats.quirks["side-without-face"]).toBe(1);
  });

  test("a TLID filed twice in EDGES drops both rows, counted", () => {
    // TLID 624850928 in Williamson, IL (17199) in 2010: one row's shape is in Idaho.
    const a = run(
      build([{ tlid: 10 }, { tlid: 11 }, { tlid: 10 }], {
        feats: [featRow(10, "Main")],
        addr: [addrRow(10)],
      }),
    );
    expect(a.chains.map((c) => c.tlid)).toEqual([11]);
    expect(a.stats.quirks["duplicate-tlid"]).toBe(2);
    expect(a.stats.quirks["addr-off-road"]).toBe(1);
  });

  test("a .shp and .dbf that disagree name the county's EDGES", () => {
    expect(() => run(build([{ tlid: 10 }, { tlid: 11 }], { dropShape: true }))).toThrow(
      /tl_2010_09007_edges: 1 shapes, 2 rows/,
    );
  });

  test("an ADDR row on a TLID not in EDGES", () => {
    expect(() => run(build([{ tlid: 10 }], { addr: [addrRow(10), addrRow(99)] }))).toThrow(
      /tl_2010_09007_addr\.dbf: record 2 .*TLID 99/,
    );
  });

  test("ADDR rows on edges not read as roads are counted and dropped", () => {
    const a = run(
      build(
        [{ tlid: 10 }, { tlid: 11, roadflg: "N", mtfcc: "H3010" }, { tlid: 12, mtfcc: "R1011" }],
        {
          feats: [featRow(12, "Rail Trail", "P", "R1011")],
          addr: [addrRow(10), addrRow(11), addrRow(12), addrRow(12)],
        },
      ),
    );
    expect(a.chains.map((c) => c.tlid)).toEqual([10]);
    expect(a.stats.quirks["addr-off-road"]).toBe(3);
    expect(a.stats.quirks["road-without-s-code"]).toBe(1);
  });

  test("FROMTYP X", () => {
    expect(() => run(build([{ tlid: 10 }], { addr: [addrRow(10, "1", "X")] }))).toThrow(
      /tl_2010_09007_addr\.dbf: record 1 .*"X"/,
    );
  });

  test("a non-digit house number is skipped, I marks it imputed", () => {
    const a = run(build([{ tlid: 10 }], { addr: [addrRow(10, "GA00"), addrRow(10, "3", "I")] }));
    expect(a.chains[0]?.skippedRanges).toBe(1);
    expect(a.stats.skippedRanges).toBe(1);
    expect(a.chains[0]?.ranges.map((r) => [r.from, r.imputed])).toEqual([[3, true]]);
  });

  test("a FACES file missing PLACEFP10", () => {
    const faceFields = FACE_FIELDS.filter((f) => f.name !== "PLACEFP10");
    expect(() => run(build([{ tlid: 10 }], { faceFields }))).toThrow(
      /tl_2010_09007_faces\.dbf: missing field PLACEFP10/,
    );
  });

  test("an S1810 road edge", () => {
    const files = build([{ tlid: 10 }, { tlid: 11, mtfcc: "S1810" }]);
    expect(() => run(files)).toThrow(UnknownMtfccError);
    expect(() => run(files)).toThrow(/tl_2010_09007_edges\.dbf: record 2 .*unknown MTFCC "S1810"/);
    const unknown: Record<string, number> = {};
    const a = run(files, unknown);
    expect(unknown).toEqual({ S1810: 1 });
    expect(a.chains.map((c) => c.tlid)).toEqual([10]);
  });

  test("a malformed S code is an unknown MTFCC", () => {
    const files = build([{ tlid: 10, mtfcc: "S14X0" }]);
    expect(() => run(files)).toThrow(UnknownMtfccError);
    expect(() => run(files)).toThrow(/tl_2010_09007_edges\.dbf: record 1 .*"S14X0"/);
    const unknown: Record<string, number> = {};
    run(files, unknown);
    expect(unknown).toEqual({ S14X0: 1 });
  });

  test("a ROADFLG Y edge coded R1011 with no S-coded primary", () => {
    const a = run(build([{ tlid: 10, mtfcc: "R1011" }]));
    expect(a.stats.quirks["road-without-s-code"]).toBe(1);
    expect(a.chains).toEqual([]);
  });

  test("a ROADFLG Y edge with a non-S code takes its primary name's S code", () => {
    const a = run(
      build([{ tlid: 10, mtfcc: "P0001" }], { feats: [featRow(10, "Main", "P", "S1400")] }),
    );
    expect(a.chains[0]?.cfcc).toBe("S1400");
    expect(a.stats.byCfcc).toEqual({ P0001: 1 });
  });

  test("a TNID at two coordinates counts tnid-coordinate", () => {
    const files = build([{ tlid: 10 }, { tlid: 11 }]);
    // Edge 2's TNIDF is edge 1's TNIDF, at a different point.
    files.edges.dbf = writeDbf(
      EDGE_FIELDS,
      [
        [10, 1, 1, "S1400", "Y", 1, 2],
        [11, 1, 1, "S1400", "Y", 1, 4],
      ],
      "latin1",
    );
    expect(run(files).stats.quirks["tnid-coordinate"]).toBe(1);
  });

  test("Peñasco reads back from Latin-1 with no .cpg and from UTF-8", () => {
    for (const [featEncoding, featCpg] of [
      ["latin1", null],
      ["utf-8", "UTF-8"],
    ] as const) {
      const a = run(
        build([{ tlid: 10 }], { feats: [featRow(10, "Peñasco")], featEncoding, featCpg }),
      );
      expect(a.chains[0]?.primary?.name).toBe("Peñasco");
    }
  });

  // CT 2010's unattributed edges (TLID 601764980 on US 1 in Greenwich: S1400,
  // a blank P row) cut numbered routes; 2020 files the same TLIDs as the route.
  describe("an unnamed S1400 edge between two pieces of one numbered route", () => {
    const at = (x0: number, x1: number) => [[-72.5 + x0 * 0.001, 41.4, -72.5 + x1 * 0.001, 41.4]];
    const gap = (o: { mid?: Edge; feats?: DbfValue[][]; right?: string } = {}) =>
      run(
        build(
          [
            { tlid: 10, mtfcc: "S1200", parts: at(0, 1) },
            o.mid ?? { tlid: 11, parts: at(1, 2) },
            { tlid: 12, mtfcc: "S1200", parts: at(2, 3) },
          ],
          {
            feats: [
              featRow(10, "Putnam Ave", "P", "S1200"),
              featRow(10, "US Hwy 1", "A", "S1200"),
              featRow(11, ""),
              featRow(12, "Putnam Ave", "P", "S1200"),
              featRow(12, o.right ?? "US Hwy 1", "A", "S1200"),
              ...(o.feats ?? []),
            ],
          },
        ),
      );
    const mid = (a: ReturnType<typeof run>) => a.chains.find((c) => c.tlid === 11);

    test("takes the route's name as an alternate, stays S1400, and is counted", () => {
      const a = gap();
      expect(mid(a)?.primary).toBeNull();
      expect(mid(a)?.alts.map((f) => f.name)).toEqual(["US Hwy 1"]);
      expect(mid(a)?.cfcc).toBe("S1400");
      expect(mid(a)?.cls).toBe("A4");
      expect(a.stats.quirks["unnamed-route-gap"]).toBe(1);
    });

    test("a stub meeting the route at one end only keeps no name", () => {
      const a = gap({ mid: { tlid: 11, parts: at(1, 1.5) } });
      expect(mid(a)?.alts).toEqual([]);
      expect(a.stats.quirks["unnamed-route-gap"]).toBeUndefined();
    });

    test("an edge between two different routes keeps no name", () => {
      const a = gap({ right: "State Hwy 9" });
      expect(mid(a)?.alts).toEqual([]);
    });

    test("a named S1400 keeps its own name", () => {
      const a = gap({ feats: [featRow(11, "Brookside", "A")] });
      expect(mid(a)?.alts.map((f) => f.name)).toEqual(["Brookside"]);
      expect(a.stats.quirks["unnamed-route-gap"]).toBeUndefined();
    });

    test("a county-line copy named in one county only merges to the named one", () => {
      const named = must(mid(gap()), "the named copy");
      const other = { ...named, alts: [] };
      const merged = mergeDuplicate(other, named);
      expect(merged.alts.map((f) => f.name)).toEqual(["US Hwy 1"]);
      expect(merged.cls).toBe("A4");
    });

    test("a slip road beside a route that goes on at both its ends keeps no name", () => {
      const a = run(
        build(
          [
            { tlid: 10, mtfcc: "S1200", parts: at(0, 1) },
            { tlid: 11, parts: [[-72.499, 41.4, -72.4985, 41.401, -72.498, 41.4]] },
            { tlid: 12, mtfcc: "S1200", parts: at(1, 2) },
            { tlid: 13, mtfcc: "S1200", parts: at(2, 3) },
          ],
          {
            feats: [10, 12, 13].map((t) => featRow(t, "US Hwy 1", "P", "S1200")),
          },
        ),
      );
      expect(mid(a)?.alts).toEqual([]);
    });

    test("a loop touching the route at one point keeps no name", () => {
      const a = gap({
        mid: { tlid: 11, parts: [[-72.499, 41.4, -72.4985, 41.401, -72.499, 41.4]] },
      });
      expect(mid(a)?.alts).toEqual([]);
    });
  });

  test("a blank-name P row is no primary; blank-name A rows are dropped", () => {
    const a = run(
      build([{ tlid: 10 }], {
        feats: [featRow(10, ""), featRow(10, "", "A"), featRow(10, "Old Rd", "A")],
      }),
    );
    expect(a.chains[0]?.primary).toBeNull();
    expect(a.chains[0]?.alts.map((f) => f.name)).toEqual(["Old Rd"]);
  });
});
