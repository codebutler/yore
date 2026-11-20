import { expect, test } from "bun:test";
import { roadChains, sanityLines, sanityRows, type DiscRecord } from "./sanity-report.ts";

const rec = (year: number, a: number, graph: number, addr: Record<string, number>): DiscRecord => ({
  year,
  parts: { graph },
  counts: { byCfcc: { A41: a, P41: 10, B11: 999, H11: 5 }, addressEntries: addr },
});

test("road chains are the A and P codes only", () => {
  expect(roadChains({ A11: 3, A41: 4, P41: 2, B11: 100, F10: 7 }, "cfcc")).toBe(9);
});

test("on an MTFCC disc road chains are the S1 codes", () => {
  expect(roadChains({ S1400: 3, S1100: 2, S2000: 9, R1011: 5 }, "mtfcc")).toBe(5);
});

test("a shapefile year reads byMtfcc and is compared with the record year before it", () => {
  const rows = sanityRows([
    { year: 2006, parts: { graph: 1000 }, counts: { byCfcc: { A41: 100 }, addressEntries: {} } },
    {
      year: 2010,
      parts: { graph: 1000 },
      counts: { byMtfcc: { S1400: 125, R1011: 5 }, addressEntries: {} },
    },
  ]);
  expect(rows.map((r) => r.roadChains)).toEqual([100, 125]);
  expect(rows[1]?.checks).toEqual(["road chains 100 → 125 (+25.0%)"]);
});

test("each row is compared with the year before it; past 20% is a CHECK", () => {
  const rows = sanityRows([
    rec(2002, 1190, 1000, { "09": 100 }),
    rec(1992, 990, 1000, { "09": 100 }),
    rec(2000, 1000, 1300, { "09": 79, "25": 5 }),
  ]);
  expect(rows.map((r) => r.year)).toEqual([1992, 2000, 2002]);
  expect(rows[0]?.checks).toEqual([]);
  expect(rows[1]?.roadChains).toBe(1010);
  expect(rows[1]?.checks).toEqual([
    "graph bytes 1000 → 1300 (+30.0%)",
    "address entries 09 100 → 79 (-21.0%)",
    "address entries 25 0 → 5 (new)",
  ]);
  // 1010 → 1200 is +18.8%; 1300 → 1000 is −23.1%; 79 → 100 is +26.6%; 25 gone.
  expect(rows[2]?.checks).toEqual([
    "graph bytes 1300 → 1000 (-23.1%)",
    "address entries 09 79 → 100 (+26.6%)",
    "address entries 25 5 → 0 (-100.0%)",
  ]);
  expect(sanityLines(rows).slice(0, 2)).toEqual([
    "1992  road chains 1000  graph 1000 bytes  address entries 09 100",
    "2000  road chains 1010  graph 1300 bytes  address entries 09 79, 25 5",
  ]);
  expect(sanityLines(rows)).toContain("  CHECK graph bytes 1000 → 1300 (+30.0%)");
});
