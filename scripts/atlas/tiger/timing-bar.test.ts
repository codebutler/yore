import { expect, test } from "bun:test";
import { timingVerdict } from "./timing-bar.ts";

test("the bar: within ×1.1 or within +10 ms, on unrounded values", () => {
  expect(timingVerdict(66, 60)).toMatchObject({ pass: true, by: "both" });
  // Over ×1.1 but within +10 ms: Wyoming's round-2 seed 1 (60 → 70).
  expect(timingVerdict(70, 60)).toMatchObject({ pass: true, by: "+10 ms" });
  // Rounding must not pass +10.4 ms.
  expect(timingVerdict(70.4, 60)).toMatchObject({ pass: false, by: "neither" });
  // Over +10 ms but within ×1.1 on a slow trip.
  expect(timingVerdict(170, 156)).toMatchObject({ pass: true, by: "ratio" });
  expect(timingVerdict(200, 160)).toMatchObject({ pass: false });
  expect(timingVerdict(50, 60).delta).toBe(-10);
});
