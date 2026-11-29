import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  MPOST_FIXES,
  STGP_FIXES,
  parsePr511,
  parseRouteLog,
  routeCode,
  type Pr511Segment,
} from "./pr511.ts";

const FIXTURE = "test-fixtures/atlas-history/ct";
/** Set ATLAS_HISTORY_MIRROR=<dir> (the mirror's `history` folder) to run the full-file tests; never probed otherwise. */
const MIRROR = process.env["ATLAS_HISTORY_MIRROR"] ?? "";

const fixtureText = readFileSync(`${FIXTURE}/pr511.csv`, "latin1");
const fixture = parsePr511([{ name: "pr511.csv", text: fixtureText }]);
const ct = fixture.segments.filter((s) => s.state === 9);

/** A row in the source's column order, with dates (nine, "" = blank) and a status group. */
function row(
  state: number,
  rte: string,
  mpost: number,
  seg: number,
  o: { stgp?: string; dates?: (string | number)[] } = {},
): string {
  const d = [...(o.dates ?? [])];
  while (d.length < 9) d.push(".");
  return [1, 1, rte, 1, state, mpost, seg, 1, "U", o.stgp ?? "1A1F", ...d].join(",");
}
function parse(...rows: string[]) {
  return parsePr511([{ name: "t.csv", text: rows.join("\r\n") + "\r\n" }]);
}
function find(segs: Pr511Segment[], route: string, start: number): Pr511Segment {
  const s = segs.find((x) => x.route === route && x.startHundredths === start);
  if (!s) throw new Error(`no ${route} at ${String(start)}`);
  return s;
}

describe("routeCode", () => {
  test("the last character is a suffix", () => {
    expect(routeCode("950")).toBe("95");
    expect(routeCode("035E")).toBe("35E");
    expect(routeCode("035W")).toBe("35W");
    expect(routeCode("2910")).toBe("291");
    expect(routeCode("3950")).toBe("395");
    expect(routeCode("03SW")).toBeNull();
    expect(routeCode("")).toBeNull();
    expect(routeCode("951")).toBeNull();
  });
});

describe("STGP_FIXES and MPOST_FIXES", () => {
  test("the do-file's stgp typo table", () => {
    expect(STGP_FIXES).toEqual({
      "2A1P": "2A1F",
      "1AIF": "1A1F",
      "6BI": "6B1",
      IA3F: "1A3F",
      IAIF: "1A1F",
      BA2: "3A2",
    });
  });
  test("29 lines, in the do-file's order", () => {
    expect(MPOST_FIXES.length).toBe(29);
    expect(MPOST_FIXES[0]).toEqual({ state: 27, route: "35E", when: null, shift: -8827 });
    expect(MPOST_FIXES[28]).toEqual({
      state: 42,
      route: "70",
      when: { above: 5864 },
      shift: 8722,
    });
  });
});

describe("the CT fixture", () => {
  test("194 CT segments, nothing malformed, nothing repeated", () => {
    expect(ct.length).toBe(194);
    expect(fixture.repeated).toBe(0);
    expect(fixture.malformed).toEqual([]);
    expect(fixture.unparsedRoute).toEqual([]);
    expect(fixture.badDates).toEqual([]);
  });
  test("CT I-95 opened in 1958 (date2 = 1058; d_6 = 858)", () => {
    expect(find(ct, "95", 0).open).toBe(1958);
    expect(find(ct, "95", 78).open).toBe(1958);
  });
  test("CT I-95 segment lengths add up to 11,157 hundredths", () => {
    const sum = ct.filter((s) => s.route === "95").reduce((a, s) => a + s.lengthHundredths, 0);
    expect(sum).toBe(11157);
  });
  test("PA I-76 at 10970 opened 1940 (d_6 = 1040): the Pennsylvania Turnpike, Irwin-Carlisle, 1 October 1940", () => {
    const pa = fixture.segments.find((s) => s.state === 42 && s.startHundredths === 10970);
    expect(pa).toMatchObject({ route: "76", open: 1940, building: null });
  });
  test("CT I-395's first segment stays at 0", () => {
    const r = ct.filter((s) => s.route === "395").map((s) => s.startHundredths);
    expect(Math.min(...r)).toBe(0);
  });
  test("a segment keeps its source row", () => {
    expect(find(ct, "95", 0).row).toBe("1,1,950,12,9,0,10,1,U,1B1F,186,1058,.,.,.,.,.,.,.");
  });
});

describe("the opening year", () => {
  test("min of 3to1, 2to1, 3to2 wins over everything else", () => {
    const r = parse(row(9, "950", 0, 100, { dates: [186, 1263, 664, 160, 1055, 0, 0, 0, 1040] }));
    expect(r.segments[0]).toMatchObject({ open: 1960, building: 1955 });
  });
  test("else the latest of 4to3, 5to43, 5to41; else d_6; else d_stgp", () => {
    const a = parse(row(9, "950", 0, 100, { dates: [186, ".", ".", ".", 460, ".", 761, 659] }));
    expect(a.segments[0]?.open).toBe(1961);
    const b = parse(
      row(9, "950", 0, 100, { dates: [186, ".", ".", ".", ".", ".", ".", ".", 858] }),
    );
    expect(b.segments[0]?.open).toBe(1958);
    const c = parse(row(9, "950", 0, 100, { dates: [186] }));
    expect(c.segments[0]?.open).toBe(1986);
  });
  test("a status group starting 3, 4 or 5 is not open; 4to3 or 5to43 is its building year", () => {
    const r = parse(
      row(9, "950", 0, 100, { stgp: "3A2", dates: [186, 1263, ".", ".", 1065, ".", 464] }),
      row(9, "950", 100, 100, { stgp: "BA2", dates: [186] }),
    );
    expect(r.segments[0]).toMatchObject({ open: null, building: 1964 });
    // BA2 is a typo for 3A2
    expect(r.segments[1]).toMatchObject({ open: null, building: null });
  });
  test("a start that is not earlier than the opening is not a building year", () => {
    const r = parse(row(9, "950", 0, 100, { dates: [186, 1060, ".", ".", 1062] }));
    expect(r.segments[0]).toMatchObject({ open: 1960, building: null });
  });
});

describe("bad input", () => {
  test("a year outside 1936-1993 is blank and listed", () => {
    const r = parse(row(9, "950", 0, 100, { dates: [127, 1058, ".", ".", 117] }));
    expect(r.badDates.map((b) => [b.field, b.value])).toEqual([
      [1, "127"],
      [5, "117"],
    ]);
    expect(r.segments[0]?.open).toBe(1958);
  });
  test("a wrong field count is listed with its file and line; blank lines are silent", () => {
    const r = parsePr511([
      {
        name: "a.csv",
        text: `${row(9, "950", 0, 100)}\r\n\r\n.\r\n\r\n${row(9, "950", 100, 100)}\r\n`,
      },
    ]);
    expect(r.segments.length).toBe(2);
    expect(r.malformed).toEqual([{ file: "a.csv", line: 3, fields: 1 }]);
  });
  test("a quoted field may hold a comma", () => {
    const line = `1,1,950,12,9,0,10,1,"a,",1A1F,186,1058,.,.,.,.,.,.,.`;
    const r = parsePr511([{ name: "q.csv", text: `${line}\r\n` }]);
    expect(r.malformed).toEqual([]);
    expect(r.segments[0]?.open).toBe(1958);
  });
  test("an unplaced route is kept as read and listed", () => {
    const r = parse(row(48, "03SW", 0, 100));
    expect(r.unparsedRoute.map((s) => s.route)).toEqual(["03SW"]);
    expect(r.segments.length).toBe(1);
  });
  test("a state that is not a number fails", () => {
    expect(() => parse("1,1,950,12,x,0,10,1,U,1A1F,.,.,.,.,.,.,.,.,.")).toThrow(/state/);
  });
});

describe("the do-file's cleaning", () => {
  test("a three-digit route is rebased to start at 0", () => {
    const r = parse(row(9, "3950", 500, 100), row(9, "3950", 600, 100));
    expect(r.segments.map((s) => s.startHundredths)).toEqual([0, 100]);
  });
  test("a two-digit route is not rebased", () => {
    const r = parse(row(9, "950", 500, 100));
    expect(r.segments[0]?.startHundredths).toBe(500);
  });
  test("the fix table shifts mileposts in order (MN I-35E, then a conditional one)", () => {
    const r = parse(
      row(27, "035E", 8827, 100),
      row(18, "4650", 400, 100),
      row(18, "4650", 20000, 100),
    );
    expect(find(r.segments, "35E", 0).state).toBe(27);
    // 465 rebases to 0 first; 19600 then is > 503 (-10139) and, shifted, < 14482
    expect(r.segments.filter((s) => s.route === "465").map((s) => s.startHundredths)).toEqual([
      0, 9461,
    ]);
  });
  test("a repeated segment (a later improvement of the same miles) is dropped", () => {
    const r = parse(
      row(9, "950", 0, 1000, { dates: [186, 1058] }),
      row(9, "950", 0, 1000, { dates: [186, 1070] }),
      row(9, "950", 1000, 500),
    );
    expect(r.repeated).toBe(1);
    expect(r.segments.map((s) => [s.startHundredths, s.open])).toEqual([
      [0, 1958],
      [1000, null],
    ]);
  });
  test("contiguous segments are never dropped", () => {
    const r = parse(row(9, "950", 0, 1000), row(9, "950", 1000, 500), row(9, "950", 1500, 80));
    expect(r.repeated).toBe(0);
    expect(r.segments.length).toBe(3);
  });
});

describe("routelog", () => {
  const log = parseRouteLog(readFileSync(`${FIXTURE}/routelog.csv`, "latin1"));
  test("CT has 8 routes; I-95 is 111.57 miles", () => {
    const c = log.filter((l) => l.state === 9);
    expect(c.length).toBe(8);
    expect(c.find((l) => l.route === "95")?.miles).toBe(111.57);
    expect(log.length).toBe(8);
  });
  test("a changed header fails", () => {
    expect(() => parseRouteLog("a,b,c\r\n")).toThrow(/header/);
  });
});

const haveMirror =
  MIRROR !== "" && [1, 2, 3].every((n) => existsSync(`${MIRROR}/nber-roads${String(n)}`));
describe("the full NBER files", () => {
  if (!haveMirror) {
    test.skip("set ATLAS_HISTORY_MIRROR to run the full NBER files", () => {});
    return;
  }
  const files = [1, 2, 3].map((n) => ({
    name: `roads${String(n)}_final.csv`,
    text: readFileSync(`${MIRROR}/nber-roads${String(n)}/roads${String(n)}_final.csv`, "latin1"),
  }));
  const r = parsePr511(files);
  test("16,234 segments read: 16,198 kept and 36 repeated", () => {
    expect(r.segments.length + r.repeated).toBe(16234);
    expect(r.repeated).toBe(36);
    expect(r.segments.length).toBe(16198);
  });
  test("two malformed rows; blank lines are silent", () => {
    expect(r.malformed).toEqual([
      { file: "roads2_final.csv", line: 8062, fields: 1 },
      { file: "roads3_final.csv", line: 616, fields: 14 },
    ]);
  });
  test("three dates outside 1936-1993", () => {
    expect(r.badDates.length).toBe(3);
  });
  test("unplaced routes: 03SW twice and three empty rows", () => {
    expect(r.unparsedRoute.map((s) => s.route).sort()).toEqual(["", "", "", "03SW", "03SW"]);
  });
  test("AL I-10 adds up to 6,630 hundredths (routelog 66.31)", () => {
    const sum = r.segments
      .filter((s) => s.state === 1 && s.route === "10")
      .reduce((a, s) => a + s.lengthHundredths, 0);
    expect(sum).toBe(6630);
  });
  test("the full routelog has 484 routes", () => {
    const log = parseRouteLog(readFileSync(`${MIRROR}/nber-routelog/routelog.csv`, "latin1"));
    expect(log.length).toBe(484);
  });
});
