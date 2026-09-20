import { describe, expect, test } from "bun:test";

import { semanticMouseButton } from "./input-values.mjs";

describe("private AppKit input value translation", () => {
  test("maps left/right/middle without swapping semantic right and middle", () => {
    expect(semanticMouseButton(0)).toBe(0);
    expect(semanticMouseButton(1)).toBe(2);
    expect(semanticMouseButton(2)).toBe(1);
    expect(semanticMouseButton(3)).toBe(3);
  });

  test("rejects values that cannot be native button identities", () => {
    expect(() => semanticMouseButton(-1)).toThrow("Invalid AppKit mouse button number");
    expect(() => semanticMouseButton(1.5)).toThrow("Invalid AppKit mouse button number");
  });
});
