import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ctRecords } from "./fixture.ts";
import { FAMILY, layoutFor, RELEASE_TYPES } from "./layouts.ts";
import { DICTIONARY_YEARS } from "./dictionaries.ts";
import {
  BLANK_EXCEPTIONS,
  lenientFields,
  readRecords,
  recordFileName,
  requiredFields,
  TigerFormatError,
  type EntityName,
  type RecordType,
  type RT1,
  type RT2,
  type RT4,
  type RT5,
  type RT7,
  rtcNameMayBeBlank,
  type Vintage,
} from "./reader.ts";

const VINTAGES: Vintage[] = [1992, 2000, 2006];
// Typed per record type like readRecords itself, so the tests typecheck.
function read(vintage: Vintage, type: "1"): RT1[];
function read(vintage: Vintage, type: "2"): RT2[];
function read(vintage: Vintage, type: "4"): RT4[];
function read(vintage: Vintage, type: "5"): RT5[];
function read(vintage: Vintage, type: "7"): RT7[];
function read(vintage: Vintage, type: "C" | "NAM"): EntityName[];
function read(vintage: Vintage, type: RecordType): unknown[];
function read(vintage: Vintage, type: RecordType): unknown[] {
  return readRecords(
    ctRecords(vintage, type),
    type,
    vintage,
    recordFileName(type, vintage, "09", "007"),
  );
}

describe("TIGER/Line reader over Middlesex County, CT", () => {
  test("record counts per vintage", () => {
    const counts: Record<string, (number | null)[]> = {
      "1": [16544, 19435, 18888],
      "2": [11570, 13410, 13234],
      "4": [2283, 2429, 2423],
      "5": [2834, 3336, 3367],
      "6": [24, 1595, 1481],
      "7": [228, 254, 266],
      C: [null, 156, 151],
    };
    for (const [type, want] of Object.entries(counts)) {
      VINTAGES.forEach((vintage, i) => {
        if (want[i] === null) return;
        expect({ type, vintage, n: read(vintage, type as RecordType).length }).toEqual({
          type,
          vintage,
          n: want[i] as number,
        });
      });
    }
    expect(read(1992, "NAM").length).toBe(1090);
  });

  test("Cow Hill Rd TLID 113891510 per vintage", () => {
    const r92 = readRecords(ctRecords(1992, "1"), "1", 1992, "F51").find(
      (r) => r.tlid === 113891510,
    );
    expect(r92).toMatchObject({
      name: "Cow Hill",
      cfcc: "A40",
      type: "Road",
      left: { from: "195", to: "203", impFrom: "1", impTo: "1" },
      right: { from: "226", to: "240", impFrom: "1", impTo: "1" },
      zipL: "06413",
      cousubL: "15350",
      from: [-72553934, 41317214],
      to: [-72556144, 41319122],
    });
    const r06 = readRecords(ctRecords(2006, "1"), "1", 2006, "RT1").find(
      (r) => r.tlid === 113891510,
    );
    expect(r06).toMatchObject({
      name: "Cow Hill",
      cfcc: "A41",
      type: "Rd",
      left: { from: "175", to: "187", impFrom: "1", impTo: "1" },
      right: { from: "210", to: "212", impFrom: "0", impTo: "1" },
      from: [-72553469, 41317313],
      to: [-72555679, 41319220],
    });
  });

  test("Middlesex 1999 record counts per type", () => {
    const want: Record<string, number> = {
      "1": 20043,
      "2": 13388,
      "4": 2490,
      "5": 3335,
      "6": 1399,
      "7": 254,
      C: 215,
    };
    const got: Record<string, number> = {};
    for (const t of Object.keys(want)) got[t] = read(1999, t as RecordType).length;
    expect(got).toEqual(want);
  });

  test("Cow Hill Rd TLID 113891510 in 1999, field by field against the raw lines", () => {
    // TGR09007.RT1, as filed (columns per dictionaries/1999.json):
    const line =
      "10800 113891510 A  Cow Hill                      Rd    A41        175        187        192        19411100641306413            1009090070071535015350                    6104  6104  202 201  -72553469+41317313 -72555679+41319220";
    expect(ctRecords(1999, "1").split("\r\n")).toContain(line);
    const [r] = readRecords(line, "1", 1999, "X.RT1");
    expect(r).toEqual({
      tlid: 113891510,
      side1: false,
      dirp: "",
      name: "Cow Hill",
      type: "Rd",
      dirs: "",
      cfcc: "A41",
      left: { from: "175", to: "187", impFrom: "1", impTo: "1" },
      right: { from: "192", to: "194", impFrom: "1", impTo: "0" },
      zipL: "06413",
      zipR: "06413",
      stateL: "09",
      stateR: "09",
      countyL: "007",
      countyR: "007",
      cousubL: "15350",
      cousubR: "15350",
      placeL: "",
      placeR: "",
      from: [-72553469, 41317313],
      to: [-72555679, 41319220],
    });
    expect(read(1999, "2").find((x) => x.tlid === 113891510 && x.seq === 1)?.pts).toEqual([
      [-72553635, 41317699],
      [-72555235, 41318999],
    ]);
    // RT6 adds the right side's second range: 210–212, flags "01".
    const rt6 = readRecords(ctRecords(1999, "6"), "6", 1999, "RT6").find(
      (x) => x.tlid === 113891510,
    );
    expect(rt6).toMatchObject({
      seq: 1,
      left: { from: "", to: "" },
      right: { from: "210", to: "212", impFrom: "0", impTo: "1" },
      zipR: "06413",
    });
    // RT5: FILE then FEAT at 7–14 (no VERSION), 52 characters.
    expect(read(1999, "5").find((x) => x.feat === 1)).toMatchObject({ name: "Deep River" });
    expect(
      read(1999, "C").find(
        (x) => x.kind === "place" && x.code === "47290" && x.dataYear === "2000",
      ),
    ).toMatchObject({ name: "Middletown", state: "09" });
  });

  test("strict reader failures, 1999", () => {
    const line = ctRecords(1999, "1").split("\r\n")[0] as string;
    expect(line.length).toBe(228);
    expect(() => readRecords(`${line}\r\n${line.slice(0, 227)}\r\n`, "1", 1999, "X.RT1")).toThrow(
      /X\.RT1:2: record is 227 characters, expected 228/,
    );
    const badTlid = `${line.slice(0, 5)}  A4X12345${line.slice(15)}`;
    expect(() => readRecords(badTlid, "1", 1999, "X.RT1")).toThrow(/TLID is not numeric/);
    const rtc = ctRecords(1999, "C").split("\r\n")[0] as string;
    expect(rtc.length).toBe(112);
    expect(() => readRecords(`${rtc.slice(0, 111)}\r\n`, "C", 1999, "X.RTC")).toThrow(
      /expected 112/,
    );
  });

  test("1999's unread RTC rows that break the dictionary are marked, not refused", () => {
    // CT 1999 TGR09001.RTC lines 1 and 83 (and 09005, 09011): DATAYR 1999
    // rows with a blank NAME, the second with 0xFF in FIPS and FIPSCC.
    const blank = "C0800     1999          I         9100".padEnd(112);
    const ff = "C080009   1999\xff\xff\xff\xff\xff\xff\xff   I         9100".padEnd(112);
    const rows = readRecords(`${blank}\r\n${ff}\r\n`, "C", 1999, "X.RTC");
    expect(rows).toEqual([
      {
        kind: null,
        entity: "I",
        state: "",
        code: "",
        name: "",
        dataYear: "1999",
        quirk: "RTC 1999 row read for its year only: blank NAME",
      },
      {
        kind: null,
        entity: "I",
        state: "",
        code: "",
        name: "",
        dataYear: "1999",
        quirk: "RTC 1999 row read for its year only: blank NAME, codes not digits",
      },
    ]);
    // A 2000 row (one Atlas names from) whose FIPS is all 0xFF names nothing
    // and is counted (1999 SD TGR46095.RTC lines 20–21).
    expect(readRecords(`${ff.replace("1999", "2000")}\r\n`, "C", 1999, "X.RTC")).toMatchObject([
      { kind: null, code: "", name: "", dataYear: "2000", quirk: "rtc-fips-0xff" },
    ]);
    // Middlesex's own rows have none.
    expect(read(1999, "C").filter((r) => r.quirk !== undefined)).toEqual([]);
  });

  // Middlesex counts per type, as Task 12 counted them from the same files.
  const L02_COUNTS: Record<number, Record<string, number>> = {
    2002: { "1": 18919, "2": 13219, "4": 2420, "5": 3360, "6": 1362, "7": 36, C: 124 },
    2003: { "1": 18920, "2": 13225, "4": 2422, "5": 3367, "6": 1362, "7": 261, C: 136 },
    2005: { "1": 18886, "2": 13233, "4": 2423, "5": 3367, "6": 1367, "7": 266, C: 136 },
  };
  // TGR09007.RT1's Cow Hill line in each year: the VERSION (2–5) differs, every
  // other byte is the same.
  const COW_HILL = (version: string): string =>
    `1${version} 113891510 A  Cow Hill                      Rd    A41        175        187        210        21211010641306413              09090070071535015350                    61040061040020052001 -72553469+41317313 -72555679+41319220`;
  for (const [y, version] of [
    [2002, "1102"],
    [2003, "1003"],
    [2005, "1105"],
  ] as const) {
    test(`Middlesex ${String(y)} record counts per type`, () => {
      const want = L02_COUNTS[y] ?? {};
      const got: Record<string, number> = {};
      for (const t of Object.keys(want)) got[t] = read(y, t as RecordType).length;
      expect(got).toEqual(want);
    });

    test(`Cow Hill Rd TLID 113891510 in ${String(y)}, field by field against the raw lines`, () => {
      const line = COW_HILL(version);
      expect(line.length).toBe(228);
      expect(ctRecords(y, "1").split("\r\n")).toContain(line);
      const [r] = readRecords(line, "1", y, "X.RT1");
      expect(r).toEqual({
        tlid: 113891510,
        side1: false,
        dirp: "",
        name: "Cow Hill",
        type: "Rd",
        dirs: "",
        cfcc: "A41",
        // Flags at 103–106: "1101".
        left: { from: "175", to: "187", impFrom: "1", impTo: "1" },
        right: { from: "210", to: "212", impFrom: "0", impTo: "1" },
        zipL: "06413",
        zipR: "06413",
        stateL: "09",
        stateR: "09",
        countyL: "007",
        countyR: "007",
        cousubL: "15350",
        cousubR: "15350",
        placeL: "",
        placeR: "",
        from: [-72553469, 41317313],
        to: [-72555679, 41319220],
      });
      expect(read(y, "2").find((x) => x.tlid === 113891510 && x.seq === 1)?.pts).toEqual([
        [-72553635, 41317699],
        [-72555235, 41318999],
      ]);
      // RT6 adds the right side's other range: 192–194, flags "10".
      const rt6 = readRecords(ctRecords(y, "6"), "6", y, "RT6").find((x) => x.tlid === 113891510);
      expect(rt6).toMatchObject({
        seq: 1,
        left: { from: "", to: "", impFrom: "", impTo: "" },
        right: { from: "192", to: "194", impFrom: "1", impTo: "0" },
        zipL: "",
        zipR: "06413",
      });
      // RT5: FILE, then FEAT at 11–18 (L02), 56 characters.
      expect(read(y, "5").find((x) => x.feat === 1)).toMatchObject({ name: "Deep River" });
      // RTC NAME at 63–122 in every L02 year (2002's reserved RS-C1/RS-C2 and
      // 2003/2005's CSACNECTA/CBSANECTA/COMMREG fill 53–62 alike).
      expect(
        read(y, "C").find((x) => x.kind === "place" && x.code === "47290" && x.dataYear === ""),
      ).toEqual({
        kind: "place",
        entity: "P",
        state: "09",
        code: "47290",
        name: "Middletown",
        dataYear: "",
      });
    });

    test(`strict reader failures, ${String(y)}`, () => {
      const line = ctRecords(y, "1").split("\r\n")[0] as string;
      expect(line.length).toBe(228);
      expect(() => readRecords(`${line}\r\n${line.slice(0, 227)}\r\n`, "1", y, "X.RT1")).toThrow(
        /X\.RT1:2: record is 227 characters, expected 228/,
      );
      const badTlid = `${line.slice(0, 5)}  A4X12345${line.slice(15)}`;
      expect(() => readRecords(badTlid, "1", y, "X.RT1")).toThrow(/TLID is not numeric/);
      const rtc = ctRecords(y, "C").split("\r\n")[0] as string;
      expect(rtc.length).toBe(122);
      expect(() => readRecords(`${rtc.slice(0, 121)}\r\n`, "C", y, "X.RTC")).toThrow(
        /expected 122/,
      );
      // Middlesex files no record its dictionary refuses.
      expect(read(y, "7").filter((r) => r.quirk !== undefined)).toEqual([]);
      expect(read(y, "C").filter((r) => r.quirk !== undefined)).toEqual([]);
    });

    test(`${String(y)} record file names`, () => {
      expect(recordFileName("1", y, "09", "007")).toBe("TGR09007.RT1");
      expect(recordFileName("C", y, "09", "007")).toBe("TGR09007.RTC");
      expect(() => recordFileName("NAM", y, "09", "007")).toThrow(/no transcribed layout/);
    });
  }

  // CT 2002 TGR09001.RT7 line 74, verbatim: FILE (BV "No") blank, no name,
  // coordinates +0/+0.
  const RT7_BLANK_FILE =
    "71102             74ND21                                      +0       +0 ";

  test("an RT7 row with a blank FILE is marked, read without its +0/+0 point", () => {
    expect(RT7_BLANK_FILE.length).toBe(74);
    const [r] = readRecords(`${RT7_BLANK_FILE}\r\n`, "7", 2002, "X.RT7");
    expect(r).toEqual({
      land: 74,
      cfcc: "D21",
      name: "",
      quirk: "RT7 row with a blank FILE (+0/+0 point dropped)",
    });
    // Every other year's RT7 is the same 74 columns: the rule is not 2002's.
    for (const v of [1992, 1999, 2000, 2003, 2005, 2006] as const) {
      const [x] = readRecords(`${RT7_BLANK_FILE}\r\n`, "7", v, "X");
      expect(x?.quirk).toBe("RT7 row with a blank FILE (+0/+0 point dropped)");
    }
    // A blank FILE with a real point keeps the point.
    const placed = `${RT7_BLANK_FILE.slice(0, 54)} -73595886+41033899 `;
    const [p] = readRecords(`${placed}\r\n`, "7", 2002, "X.RT7");
    expect(p).toMatchObject({ lon: -73595886, lat: 41033899, quirk: "RT7 row with a blank FILE" });
  });

  test("RTC NAME may be blank from 2002 (dictionaries/2002–2005.json BV Yes), not in 1999", () => {
    expect([1999, 2002, 2003, 2005].map((v) => rtcNameMayBeBlank(v as Vintage))).toEqual([
      false,
      true,
      true,
      true,
    ]);
    // An unread 2003 row (DATAYR EC02) with a blank NAME breaks nothing.
    const ec02 = "C100309   EC0201150C1058E".padEnd(122);
    expect(readRecords(`${ec02}\r\n`, "C", 2003, "X.RTC")[0]?.quirk).toBeUndefined();
    const y99 = "C0800     1999          I         9100".padEnd(112);
    expect(readRecords(`${y99}\r\n`, "C", 1999, "X.RTC")[0]?.quirk).toBe(
      "RTC 1999 row read for its year only: blank NAME",
    );
  });

  test("RT2 first shape point", () => {
    for (const [vintage, first] of [
      [1992, [-72554100, 41317600]],
      [2006, [-72553635, 41317699]],
    ] as const) {
      const rec = read(vintage, "2").find((r) => r.tlid === 113891510 && r.seq === 1);
      expect(rec?.pts[0]).toEqual([...first]);
      expect(rec?.pts.length).toBe(2);
    }
  });

  test("RT5 layout differs in 2006", () => {
    expect(read(1992, "5").find((r) => r.feat === 1)).toMatchObject({
      name: "Cow Hill",
      type: "Road",
    });
    for (const vintage of [2000, 2006] as const) {
      expect(read(vintage, "5").find((r) => r.feat === 1)).toMatchObject({
        name: "Deep River",
        type: "",
      });
    }
  });

  test("RT4 links", () => {
    expect(read(1992, "4").find((r) => r.tlid === 113875860 && r.seq === 1)?.feats).toEqual([12]);
  });

  test("names", () => {
    const c06 = read(2006, "C");
    expect(c06.find((r) => r.kind === "cousub" && r.code === "15350")).toMatchObject({
      name: "Clinton",
    });
    expect(c06.find((r) => r.kind === "place" && r.code === "47290")).toMatchObject({
      name: "Middletown",
    });
    expect(
      read(2000, "C").find(
        (r) => r.kind === "place" && r.code === "47290" && r.dataYear === "2000",
      ),
    ).toMatchObject({ name: "Middletown" });
    const nam = read(1992, "NAM");
    expect(nam.find((r) => r.kind === "place" && r.code === "47290")).toMatchObject({
      name: "Middletown city",
    });
    expect(nam.find((r) => r.kind === "cousub" && r.code === "47360")).toMatchObject({
      county: "007",
      name: "Middletown town",
    });
  });

  test("records the national surveys met", () => {
    // An RTC row of another census year is read for its year only (NE 2000
    // TGR31161.RTC line 47 is a 1990 row with 0xFF bytes in its codes).
    const rtc = ctRecords(2000, "C").split("\r\n")[0] as string;
    const bad = rtc.slice(0, 10) + "1990" + "\xff".repeat(5) + rtc.slice(19);
    const [row] = readRecords(`${bad}\r\n`, "C", 2000, "X.RTC");
    expect(row).toMatchObject({ kind: null, dataYear: "1990", code: "" });
    // A 2000 row whose FIPS is all 0xFF names nothing and is counted; one
    // only partly 0xFF still refuses the county.
    expect(
      readRecords(
        `${rtc.slice(0, 10)}2000${"\xff".repeat(5)}${rtc.slice(19)}\r\n`,
        "C",
        2000,
        "X.RTC",
      ),
    ).toMatchObject([{ kind: null, code: "", quirk: "rtc-fips-0xff" }]);
    expect(() =>
      readRecords(
        `${rtc.slice(0, 10)}2000${"\xff".repeat(4)}1${rtc.slice(19)}\r\n`,
        "C",
        2000,
        "X.RTC",
      ),
    ).toThrow(/FIPS/);
    // An RT1 side whose COUSUB is all 0xFF has no county subdivision and is
    // counted (1999 AK TGR02185.RT1 lines 4796, 5258, 6495); partly 0xFF fails.
    const rt1 = ctRecords(1999, "1").split("\r\n")[0] as string;
    const cousubR = (v: string): string => rt1.slice(0, 145) + v + rt1.slice(150);
    const [chain] = readRecords(`${cousubR("\xff".repeat(5))}\r\n`, "1", 1999, "X.RT1");
    expect(chain).toMatchObject({ cousubR: "", quirk: "cousub-0xff" });
    expect(chain?.cousubL).toBe(readRecords(`${rt1}\r\n`, "1", 1999, "X.RT1")[0]?.cousubL);
    expect(readRecords(`${rt1}\r\n`, "1", 1999, "X.RT1")[0]?.quirk).toBeUndefined();
    expect(() => readRecords(`${cousubR("\xff\xff\xff\xff1")}\r\n`, "1", 1999, "X.RT1")).toThrow(
      /COUSUBR is not numeric/,
    );
    // A one-character line holds no record (WI 1992's NAM opens with "c").
    const nam = ctRecords(1992, "NAM");
    expect(readRecords(`c\r\n${nam}`, "NAM", 1992, "X.NAM")).toEqual(
      readRecords(nam, "NAM", 1992, "X.NAM"),
    );
    // A blank RTSQ on an RT4 is read as NaN (FL 1992 TGR12039.F54).
    const rt4 = ctRecords(1992, "4").split("\r\n")[0] as string;
    const [r4] = readRecords(`${rt4.slice(0, 15)}   ${rt4.slice(18)}\r\n`, "4", 1992, "X.F54");
    expect(Number.isNaN((r4 as RT4).seq)).toBe(true);
  });

  test("strict", () => {
    const line = ctRecords(2006, "1").split("\r\n")[0] as string;
    expect(line.length).toBe(228);
    const ok = `${line}\r\n${line}\r\n`;
    expect(readRecords(ok, "1", 2006, "X.RT1").length).toBe(2);

    const short = `${line}\r\n${line.slice(0, 227)}\r\n`;
    expect(() => readRecords(short, "1", 2006, "X.RT1")).toThrow(TigerFormatError);
    try {
      readRecords(short, "1", 2006, "X.RT1");
    } catch (e) {
      expect(e).toBeInstanceOf(TigerFormatError);
      const err = e as TigerFormatError;
      expect(err.file).toBe("X.RT1");
      expect(err.line).toBe(2);
      expect(err.message).toContain("X.RT1:2");
    }

    // "A4X" over the start of FRLONG (191–200).
    const badCoord = `${line.slice(0, 190)}   A4X${line.slice(196)}`;
    expect(badCoord.length).toBe(228);
    expect(() => readRecords(badCoord, "1", 2006, "X.RT1")).toThrow(TigerFormatError);

    const badTlid = `${line.slice(0, 5)}  A4X12345${line.slice(15)}`;
    expect(badTlid.length).toBe(228);
    expect(() => readRecords(badTlid, "1", 2006, "X.RT1")).toThrow(/TLID/);

    // An RT2 line handed to the RT1 reader, length aside: the tag is checked.
    const wrongTag = `2${line.slice(1)}`;
    expect(() => readRecords(wrongTag, "1", 2006, "X.RT1")).toThrow(/record type is "2"/);
    const rt5 = ctRecords(2006, "5").split("\r\n")[0] as string;
    expect(() => readRecords(`4${rt5.slice(1)}`, "5", 2006, "X.RT5")).toThrow(/expected "5"/);

    // Files are decoded as latin-1, which never yields U+FFFD; a UTF-8 decode
    // of a latin-1 byte does, and must not slip a mangled name through.
    const mangled = `${line.slice(0, 20)}\uFFFD${line.slice(21)}`;
    expect(mangled.length).toBe(228);
    expect(() => readRecords(mangled, "1", 2006, "X.RT1")).toThrow(/U\+FFFD/);
  });

  test("record file names", () => {
    expect(recordFileName("1", 1990, "09", "007")).toBe("TGR09007.RT1");
    expect(recordFileName("NAM", 1990, "09", "007")).toBe("TGR90S09.NAM");
    expect(recordFileName("5", 1992, "09", "007")).toBe("TGR09007.F55");
    expect(recordFileName("NAM", 1992, "09", "007")).toBe("TGR92S09.NAM");
    expect(recordFileName("C", 2006, "09", "007")).toBe("TGR09007.RTC");
    expect(() => recordFileName("C", 1992, "09", "007")).toThrow();
    expect(recordFileName("1", 1999, "09", "007")).toBe("TGR09007.RT1");
    expect(recordFileName("C", 1999, "09", "007")).toBe("TGR09007.RTC");
    expect(() => recordFileName("NAM", 1999, "09", "007")).toThrow(/no transcribed layout/);
  });

  test("1990 right-justified integer ZIP codes zero-pad and drop 0", () => {
    const rt6 = "60003 113879064  1         10         12          8          80000 6413    0";
    const rows = readRecords(rt6, "6", 1990, "tgr09007.rt6");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.zipL).toBe("06413");
    expect(rows[0]?.zipR).toBe("");
  });
});

describe("layout families", () => {
  test("each release belongs to its family", () => {
    expect(FAMILY).toEqual({
      1990: "F92",
      1992: "F92",
      1999: "L99",
      2000: "L99",
      2001: "L99",
      2002: "L02",
      2003: "L02",
      2004: "L02",
      2005: "L02",
      2006: "L02",
    });
  });

  test("a release with no transcribed layout throws on lookup", () => {
    const v = 1995 as Vintage;
    expect(RELEASE_TYPES[v]).toBeUndefined();
    expect(() => layoutFor("1", v)).toThrow("TIGER/Line 1995 has no transcribed layout for RT1");
  });

  test("2006's layouts are unchanged (snapshot taken before 2002/2003/2005 joined L02)", () => {
    const snapshot = JSON.parse(
      readFileSync(join(import.meta.dir, "testdata/layouts-2006.json"), "utf8"),
    ) as unknown;
    const now = Object.fromEntries((RELEASE_TYPES[2006] ?? []).map((t) => [t, layoutFor(t, 2006)]));
    expect(now).toEqual(snapshot as typeof now);
  });

  test("a record type a release does not file throws on lookup", () => {
    expect(() => layoutFor("C", 1992)).toThrow(/no transcribed layout for RTC/);
    expect(() => layoutFor("NAM", 2000)).toThrow(/no transcribed layout for NAM/);
    expect(() => layoutFor("NAM", 2006)).toThrow(/no transcribed layout for NAM/);
  });

  test("the existing releases read the record types they read before", () => {
    expect(RELEASE_TYPES[1992]).toEqual(["1", "2", "4", "5", "6", "7", "NAM"]);
    expect(RELEASE_TYPES[2000]).toEqual(["1", "2", "4", "5", "6", "7", "C"]);
    expect(RELEASE_TYPES[2006]).toEqual(["1", "2", "4", "5", "6", "7", "C"]);
    expect(RELEASE_TYPES[1999]).toEqual(["1", "2", "4", "5", "6", "7", "C"]);
    for (const v of [2002, 2003, 2005] as const) {
      expect(RELEASE_TYPES[v]).toEqual(["1", "2", "4", "5", "6", "7", "C"]);
      expect(layoutFor("5", v).length).toBe(56);
      expect(layoutFor("C", v).length).toBe(122);
      // No override: each is L02's (2006's) table.
      for (const t of RELEASE_TYPES[v] ?? []) expect(layoutFor(t, v)).toBe(layoutFor(t, 2006));
    }
    expect(layoutFor("5", 1999).length).toBe(52);
    expect(layoutFor("C", 1999).length).toBe(112);
    expect(layoutFor("5", 1992).length).toBe(52);
    expect(layoutFor("5", 2000).length).toBe(52);
    expect(layoutFor("5", 2006).length).toBe(56);
    expect(layoutFor("C", 2000).length).toBe(112);
    expect(layoutFor("C", 2006).length).toBe(122);
    expect(layoutFor("NAM", 1992).length).toBe(80);
  });
});

describe("blank fields the dictionaries forbid", () => {
  test("no layout is more lenient than its dictionary unless listed with a reason", () => {
    const unlisted: string[] = [];
    for (const v of DICTIONARY_YEARS) {
      for (const t of RELEASE_TYPES[v] ?? []) {
        const required = requiredFields(t, v);
        for (const field of lenientFields(t, v)) {
          const listed = BLANK_EXCEPTIONS.some(
            (e) => e.type === t && e.field === field && e.vintages.includes(v),
          );
          // Either enforced (a blank refuses the county) or listed.
          if (!listed && !required.includes(field)) unlisted.push(`${String(v)} ${t} ${field}`);
        }
      }
    }
    expect(unlisted).toEqual([]);
    // Every exception names a field its dictionary forbids blank, and says why.
    for (const e of BLANK_EXCEPTIONS) {
      expect(e.reason.length).toBeGreaterThan(20);
      for (const v of e.vintages) expect(lenientFields(e.type, v)).toContain(e.field);
    }
    // What is enforced today: RT4's RTSQ and FEAT1 in every transcribed year;
    // RT1 and RT7 CFCC from 2002.
    expect(requiredFields("4", 1999)).toEqual(["RTSQ", "FEAT1"]);
    expect(requiredFields("1", 1999)).toEqual([]);
    for (const v of [2002, 2003, 2005] as const) {
      expect(requiredFields("1", v)).toEqual(["CFCC"]);
      expect(requiredFields("7", v)).toEqual(["CFCC"]);
      expect(requiredFields("C", v)).toEqual([]);
    }
    // Releases with no transcribed dictionary keep their layout kinds' rules.
    for (const v of [1992, 2000, 2006] as const) expect(requiredFields("4", v)).toEqual([]);
  });

  test("a blank in an enforced field refuses the county with its file and line", () => {
    for (const v of DICTIONARY_YEARS) {
      for (const t of RELEASE_TYPES[v] ?? []) {
        const fields = requiredFields(t, v);
        if (!fields.length) continue;
        const line = ctRecords(v, t).split("\r\n")[0] as string;
        const layout = layoutFor(t, v);
        for (const key of fields) {
          const fd = layout.fields[key];
          if (!fd) throw new Error(key);
          const blanked =
            line.slice(0, fd.begin - 1) + " ".repeat(fd.end - fd.begin + 1) + line.slice(fd.end);
          expect(() => readRecords(`${line}\r\n${blanked}\r\n`, t, v, "X")).toThrow(
            `X:2: ${key} is blank, which the ${String(v)} dictionary does not allow`,
          );
        }
      }
    }
  });

  test("an RTC row Atlas would name from with a blank ENTITY or NAME is counted, never named", () => {
    // A 2000 place row of Middlesex, its ENTITY then its NAME blanked.
    const row = ctRecords(1999, "C")
      .split("\r\n")
      .find((l) => l[24] === "P" && l.slice(10, 14) === "2000");
    if (!row) throw new Error("no 2000 place row");
    const noEntity = `${row.slice(0, 24)} ${row.slice(25)}`;
    const noName = row.slice(0, 52) + " ".repeat(60);
    const [a, b] = readRecords(`${noEntity}\r\n${noName}\r\n`, "C", 1999, "X.RTC");
    expect(a).toMatchObject({ kind: null, quirk: "RTC 2000 row not named from: blank ENTITY" });
    expect(b).toMatchObject({
      kind: null,
      name: "",
      quirk: "RTC 2000 row not named from: blank NAME",
    });
    // 2002 allows a blank NAME (BV Yes): never named from, but no quirk.
    const r02 = ctRecords(2002, "C")
      .split("\r\n")
      .find((l) => l[24] === "P" && l.slice(10, 14) === "2000");
    if (!r02) throw new Error("no 2002 place row");
    const [c] = readRecords(`${r02.slice(0, 62)}${" ".repeat(60)}\r\n`, "C", 2002, "X.RTC");
    expect(c).toMatchObject({ kind: null, name: "" });
    expect(c?.quirk).toBeUndefined();
    // A release with no transcribed dictionary reads such a row as before.
    const r00 = ctRecords(2000, "C")
      .split("\r\n")
      .find((l) => l[24] === "P" && l.slice(10, 14) === "2000");
    if (!r00) throw new Error("no 2000 place row");
    const [d] = readRecords(`${r00.slice(0, 24)} ${r00.slice(25)}\r\n`, "C", 2000, "X.RTC");
    expect(d).toMatchObject({ kind: null, entity: "" });
    expect(d?.quirk).toBeUndefined();
    // An unread row's blank ENTITY is counted too.
    const y99 = "C0800     1999                    9100".padEnd(112);
    expect(readRecords(`${y99}\r\n`, "C", 1999, "X.RTC")[0]?.quirk).toBe(
      "RTC 1999 row read for its year only: blank ENTITY, blank NAME",
    );
  });
});
