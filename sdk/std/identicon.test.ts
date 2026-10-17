import { expect, test } from "bun:test";
import { hslHex, identiconSvg } from "./identicon.ts";

test("hslHex matches CSS hsl()", () => {
  expect(hslHex(0, 100, 50)).toBe("#ff0000");
  expect(hslHex(120, 100, 50)).toBe("#00ff00");
  expect(hslHex(240, 100, 50)).toBe("#0000ff");
  expect(hslHex(0, 0, 100)).toBe("#ffffff");
  expect(hslHex(286, 30, 94)).toBe("#f2ebf4");
});

test("identicons use plain SVG colours", async () => {
  const svg = await identiconSvg("ab".repeat(32));
  expect(svg).not.toContain("hsl(");
  expect(svg).toMatch(/fill="#[0-9a-f]{6}"/);
});
