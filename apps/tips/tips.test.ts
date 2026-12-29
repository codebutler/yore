import { expect, test } from "bun:test";
import { tipIndexForDate, tipsHere } from "./tips.ts";

test("same calendar day yields the same index regardless of time-of-day", () => {
  const morning = new Date(2003, 5, 14, 8, 30);
  const evening = new Date(2003, 5, 14, 23, 59);
  expect(tipIndexForDate(morning, 14)).toBe(tipIndexForDate(evening, 14));
});

test("consecutive days advance by exactly one (mod count)", () => {
  const count = 14;
  for (let day = 1; day <= 40; day++) {
    const a = tipIndexForDate(new Date(2003, 0, day), count);
    const b = tipIndexForDate(new Date(2003, 0, day + 1), count);
    expect(b).toBe((a + 1) % count);
  }
});

test("index always in range", () => {
  for (let day = 1; day <= 366; day++) {
    const idx = tipIndexForDate(new Date(2003, 0, day), 14);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(14);
  }
});

test("guards against an empty tip list", () => {
  expect(tipIndexForDate(new Date(2003, 0, 1), 0)).toBe(0);
});

test("a tip is told only where it is true", () => {
  const all = tipsHere({ hasApp: () => true, yoreHome: true });
  const bare = tipsHere({ hasApp: () => false, yoreHome: false });
  expect(all.some((tip) => tip.includes("/mnt/yore"))).toBe(true);
  expect(bare.length).toBeGreaterThan(10);
  expect(bare.filter((tip) => /\/mnt\/yore|Library →|\/Home\//.test(tip))).toEqual([]);
});
