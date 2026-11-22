import { describe, expect, test } from "bun:test";
import { rulesFor } from "../../../apps/atlas/road-match.ts";
import { clipTo, measurePair, rtYear, shpYearChains } from "./measure-matcher.ts";

// The real CT pair the Atlas design names (§ Comparing years), through the
// street pass as the route worker reads it, scored by TLID (design
// 2026-11-22-atlas-time § Measured).
describe("the road matcher on Middlesex County, CT", () => {
  test(
    "1992 → 2006: shared TLIDs are found, and found as themselves",
    async () => {
      const r = measurePair(await rtYear(1992), await rtYear(2006));
      expect(r.shared).toBeGreaterThan(7000);
      expect(r.sharedMatched / r.shared).toBeGreaterThan(0.99);
      expect(r.sharedPaired / r.sharedMatched).toBeGreaterThan(0.99);
    },
    180_000,
  );
  test("2007 → 2009 (Haddam): the re-survey needs the wider tolerance", () => {
    const a = shpYearChains(2007);
    const b = shpYearChains(2009);
    const narrow = measurePair(a, b, rulesFor("realigned", "realigned"));
    const wide = measurePair(a, b, rulesFor("resurveyed", "realigned"));
    expect(narrow.sharedMatched / narrow.shared).toBeLessThan(0.9);
    expect(wide.sharedMatched / wide.shared).toBeGreaterThan(0.92);
  });
  test(
    "2006 → 2007 (Haddam): the record years and the shapefiles agree",
    async () => {
      const s = shpYearChains(2007);
      const r = measurePair(clipTo(await rtYear(2006), s, 2000), s);
      expect(r.sharedMatched / r.shared).toBeGreaterThan(0.99);
    },
    180_000,
  );
});
