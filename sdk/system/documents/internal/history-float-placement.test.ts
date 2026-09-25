import { expect, test } from "bun:test";
import { historyFloatRect } from "./history-float-placement.ts";

const area = { left: 0, top: 0, right: 1280, bottom: 548 };

test("opens to the owner's right, as tall as the owner", () => {
  expect(historyFloatRect({ left: 120, top: 80, width: 480, height: 460 }, area)).toEqual({
    x: 608,
    y: 80,
    width: 250,
    height: 460,
  });
});

test("never shorter than the minimum, never past the working area", () => {
  expect(historyFloatRect({ left: 120, top: 80, width: 480, height: 300 }, area).height).toBe(440);
  // 540 tall at top 80 would run past 548: it moves up to fit.
  const r = historyFloatRect({ left: 120, top: 80, width: 800, height: 540 }, area);
  expect(r.y + r.height).toBeLessThanOrEqual(548);
  expect(r.y).toBe(8);
  const tall = historyFloatRect({ left: 0, top: 0, width: 400, height: 900 }, area);
  expect(tall.height).toBe(548);
});

test("falls back to the owner's left, then the right edge", () => {
  expect(historyFloatRect({ left: 700, top: 50, width: 500, height: 460 }, area).x).toBe(442);
  expect(historyFloatRect({ left: 100, top: 50, width: 1100, height: 460 }, area).x).toBe(1030);
});
