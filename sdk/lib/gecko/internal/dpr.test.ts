import { describe, expect, test } from "bun:test";
import {
  clampGeckoDpr,
  computeGeckoBackingSize,
  GECKO_DPR_DEFAULT,
  GECKO_DPR_MAX,
  GECKO_DPR_MIN,
} from "./dpr.ts";

describe("Gecko DPR clamping and backing-buffer sizing", () => {
  test("clamps devicePixelRatio to [0.5, 4.0] and defaults invalid/non-positive values to 1", () => {
    expect(clampGeckoDpr(undefined)).toBe(GECKO_DPR_DEFAULT);
    expect(clampGeckoDpr(null)).toBe(GECKO_DPR_DEFAULT);
    expect(clampGeckoDpr(Number.NaN)).toBe(GECKO_DPR_DEFAULT);
    expect(clampGeckoDpr(Number.POSITIVE_INFINITY)).toBe(GECKO_DPR_DEFAULT);
    expect(clampGeckoDpr(0)).toBe(GECKO_DPR_DEFAULT);
    expect(clampGeckoDpr(-2)).toBe(GECKO_DPR_DEFAULT);

    expect(clampGeckoDpr(0.25)).toBe(GECKO_DPR_MIN);
    expect(clampGeckoDpr(0.5)).toBe(0.5);
    expect(clampGeckoDpr(1)).toBe(1);
    expect(clampGeckoDpr(1.5)).toBe(1.5);
    expect(clampGeckoDpr(2)).toBe(2);
    expect(clampGeckoDpr(4)).toBe(4);
    expect(clampGeckoDpr(6)).toBe(GECKO_DPR_MAX);
  });

  test("computes rounded physical backing dimensions while preserving CSS logical size", () => {
    expect(computeGeckoBackingSize(800, 600, 2)).toEqual({
      logicalWidth: 800,
      logicalHeight: 600,
      dpr: 2,
      physicalWidth: 1600,
      physicalHeight: 1200,
    });

    expect(computeGeckoBackingSize(801, 601, 1.5)).toEqual({
      logicalWidth: 801,
      logicalHeight: 601,
      dpr: 1.5,
      physicalWidth: 1202,
      physicalHeight: 902,
    });

    expect(computeGeckoBackingSize(0, -10, 0.25)).toEqual({
      logicalWidth: 1,
      logicalHeight: 1,
      dpr: 0.5,
      physicalWidth: 1,
      physicalHeight: 1,
    });
  });
});
