import { describe, expect, test } from "bun:test";
import { formatZIndex } from "./window-frame.ts";

describe("formatZIndex (window-frame writeFrame contract)", () => {
  test("numbers stay unitless (not Npx — browsers reject px on z-index)", () => {
    expect(formatZIndex(101)).toBe("101");
    expect(formatZIndex(0)).toBe("0");
  });

  test("string values pass through", () => {
    expect(formatZIndex("456")).toBe("456");
  });

  test("nullish clears", () => {
    expect(formatZIndex(null)).toBeNull();
    expect(formatZIndex(undefined)).toBeNull();
    expect(formatZIndex("")).toBeNull();
  });
});
