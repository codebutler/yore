import { test, expect } from "bun:test";
import { clampScale, nextZoom, parsePageInput, formatZoom, MIN_SCALE, MAX_SCALE } from "./store.ts";

test("clampScale bounds the scale and tolerates garbage", () => {
  expect(clampScale(1)).toBe(1);
  expect(clampScale(1000)).toBe(MAX_SCALE);
  expect(clampScale(0.0001)).toBe(MIN_SCALE);
  expect(clampScale(NaN)).toBe(1);
  expect(clampScale(Infinity)).toBe(MAX_SCALE);
});

test("nextZoom steps to neighbouring stops", () => {
  expect(nextZoom(1, 1)).toBe(1.1);
  expect(nextZoom(1, -1)).toBe(0.9);
  // Between stops (e.g. a fit scale) snaps to the next stop in direction.
  expect(nextZoom(1.05, 1)).toBe(1.1);
  expect(nextZoom(1.05, -1)).toBe(1);
  expect(nextZoom(0.8, 1)).toBe(0.9);
});

test("nextZoom past the ends keeps moving but stays clamped", () => {
  expect(nextZoom(6, 1)).toBeCloseTo(7.5, 5);
  expect(nextZoom(0.5, -1)).toBeCloseTo(0.4, 5);
  expect(nextZoom(MAX_SCALE, 1)).toBe(MAX_SCALE);
});

test("parsePageInput clamps to [1, numPages]", () => {
  expect(parsePageInput("5", 10)).toBe(5);
  expect(parsePageInput("0", 10)).toBe(1);
  expect(parsePageInput("99", 10)).toBe(10);
  expect(parsePageInput("  3  ", 10)).toBe(3);
  expect(parsePageInput("abc", 10)).toBeNull();
  expect(parsePageInput("", 10)).toBeNull();
});

test("formatZoom renders a percentage", () => {
  expect(formatZoom(1)).toBe("100%");
  expect(formatZoom(0.5)).toBe("50%");
  expect(formatZoom(1.5)).toBe("150%");
  expect(formatZoom(0.752)).toBe("75%");
});

test("page-input normalization preserves foreign scalar and string-conversion behavior", () => {
  expect(parsePageInput(4, 10)).toBe(4);
  expect(parsePageInput(null, 10)).toBeNull();
  expect(parsePageInput(undefined, 10)).toBeNull();
  const seen: unknown[] = [];
  const value = {
    [Symbol.toPrimitive](hint: string) {
      seen.push(this, hint);
      return " 7 ";
    },
  };
  expect(parsePageInput(value, 10)).toBe(7);
  expect(seen[0]).toBe(value);
  expect(seen[1]).toBe("string");
  const failure = new Error("page conversion failed");
  try {
    parsePageInput(
      {
        toString() {
          throw failure;
        },
      },
      10,
    );
  } catch (error) {
    expect(error).toBe(failure);
    return;
  }
  throw new Error("the original input conversion error must escape");
});
