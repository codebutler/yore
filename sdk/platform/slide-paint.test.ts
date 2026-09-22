import { describe, expect, test } from "bun:test";
import { parseColor } from "./slide-paint.ts";

describe("Slide paint colors", () => {
  test("decodes RGB channels and always paints opaque pixels", () => {
    expect(parseColor("#12aBef")).toEqual([18, 171, 239, 255]);
    expect(parseColor("000000")).toEqual([0, 0, 0, 255]);
    expect(parseColor("#ffffff")).toEqual([255, 255, 255, 255]);
  });

  test("preserves the existing parseInt behavior for non-six-digit input", () => {
    expect(parseColor("#abc")).toEqual([0, 10, 188, 255]);
    expect(parseColor("invalid")).toEqual([0, 0, 0, 255]);
  });
});
