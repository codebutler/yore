import { expect, test } from "bun:test";
import {
  connectedTabMinWidth,
  hiddenTabs,
  shouldScrollTabStrip,
  tabOverflow,
  type TabOverflowInput,
} from "./tab-overflow.ts";

// Ten 50px tabs with a 2px gap: tabs i..j span 52·(j−i+1) − 2.
const ten = Array.from({ length: 10 }, () => 50);
const input = (over: Partial<TabOverflowInput>): TabOverflowInput => ({
  widths: ten,
  gap: 2,
  available: 1000,
  more: 26,
  selected: 0,
  first: 0,
  ...over,
});

test("a strip with room shows every tab and no » button", () => {
  expect(tabOverflow(input({}))).toEqual({ first: 0, last: 9, overflowing: false });
  // Exactly the room: 518px.
  expect(tabOverflow(input({ available: 518 })).overflowing).toBe(false);
});

test("an empty strip shows nothing and does not overflow", () => {
  expect(tabOverflow(input({ widths: [] }))).toEqual({ first: 0, last: -1, overflowing: false });
});

test("a narrow strip shows the leading run that fits beside the » button", () => {
  // 300 − 26 leaves 274: five tabs (258) fit, six (310) do not.
  const result = tabOverflow(input({ available: 300 }));
  expect(result).toEqual({ first: 0, last: 4, overflowing: true });
  expect(hiddenTabs(result, 10)).toEqual([5, 6, 7, 8, 9]);
});

test("selecting a tab past the run scrolls it in at the right edge", () => {
  const result = tabOverflow(input({ available: 300, selected: 8 }));
  expect(result).toEqual({ first: 4, last: 8, overflowing: true });
  expect(hiddenTabs(result, 10)).toEqual([0, 1, 2, 3, 9]);
});

test("the run stays put while the selected tab is inside it", () => {
  const result = tabOverflow(input({ available: 300, selected: 5, first: 4 }));
  expect(result).toEqual({ first: 4, last: 8, overflowing: true });
});

test("stepping right past the edge slides the run by one tab", () => {
  expect(tabOverflow(input({ available: 300, selected: 5, first: 0 }))).toEqual({
    first: 1,
    last: 5,
    overflowing: true,
  });
});

test("selecting a tab before the run scrolls back to it", () => {
  expect(tabOverflow(input({ available: 300, selected: 2, first: 4 }))).toEqual({
    first: 2,
    last: 6,
    overflowing: true,
  });
});

test("a run at the end pulls back to fill the room when the strip grows", () => {
  // Scrolled to the end at 300 (first 5), then the strip grows to 400:
  // 374 holds seven tabs, so the run starts at 3.
  expect(tabOverflow(input({ available: 400, selected: 9, first: 5 }))).toEqual({
    first: 3,
    last: 9,
    overflowing: true,
  });
});

test("a tab wider than the whole strip shows alone when selected", () => {
  const widths = [50, 50, 400, 50];
  expect(tabOverflow(input({ widths, available: 200, selected: 2 }))).toEqual({
    first: 2,
    last: 2,
    overflowing: true,
  });
});

test("no selection keeps the run where it was", () => {
  expect(tabOverflow(input({ available: 300, selected: -1, first: 3 }))).toEqual({
    first: 3,
    last: 7,
    overflowing: true,
  });
  // A stale first past the end is clamped.
  expect(tabOverflow(input({ available: 300, selected: -1, first: 40 }))).toEqual({
    first: 5,
    last: 9,
    overflowing: true,
  });
});

test("a renderer that measures nothing overflows nothing", () => {
  const zeros = ten.map(() => 0);
  expect(tabOverflow(input({ widths: zeros, gap: 0, available: 0, more: 0 }))).toEqual({
    first: 0,
    last: 9,
    overflowing: false,
  });
});

test("the same measurements give the same run (a reflow is idempotent)", () => {
  const once = tabOverflow(input({ available: 300, selected: 7, first: 0 }));
  const twice = tabOverflow(input({ available: 300, selected: 7, first: once.first }));
  expect(twice).toEqual(once);
});

test("connectedTabMinWidth keeps labels readable and shouldScrollTabStrip triggers on narrow/mobile", () => {
  expect(connectedTabMinWidth(1)).toBe(44);
  expect(connectedTabMinWidth(6)).toBeGreaterThanOrEqual(68);
  expect(connectedTabMinWidth(14, false, true)).toBe(116);
  expect(shouldScrollTabStrip(390, false, true)).toBe(true);
  expect(shouldScrollTabStrip(640, false, true)).toBe(false);
  expect(shouldScrollTabStrip(390, false, false)).toBe(false);
  expect(shouldScrollTabStrip(800, true, false)).toBe(true);
});
