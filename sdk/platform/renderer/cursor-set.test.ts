import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CURSOR_SET, cursorImageUrl } from "./cursor-set.js";
import { cursorSheetCss } from "./dom/cursor-sheet.js";

test("every cursor's image exists, in both schemes", () => {
  for (const name of Object.keys(CURSOR_SET)) {
    for (const scheme of ["light", "dark"] as const) {
      const path = fileURLToPath(cursorImageUrl(name as keyof typeof CURSOR_SET, scheme));
      expect([name, scheme, existsSync(path)]).toEqual([name, scheme, true]);
    }
  }
});

test("a hotspot lies inside the 24px cursor box", () => {
  for (const [name, { hotspot }] of Object.entries(CURSOR_SET)) {
    expect([name, hotspot.every((v) => v >= 0 && v < 24)]).toEqual([name, true]);
  }
});

test("the sheet defines every cursor, and a dark override for each dark variant", () => {
  const css = cursorSheetCss();
  const [light, dark] = css.split("@media (prefers-color-scheme: dark)");
  for (const [name, entry] of Object.entries(CURSOR_SET)) {
    expect(light).toContain(`--cursor-${name}:url(`);
    expect(dark!.includes(`--cursor-${name}:url(`)).toBe(Boolean(entry.dark));
    expect(light).toMatch(
      new RegExp(`--cursor-${name}:url\\("[^"]+"\\) ${entry.hotspot.join(" ")}, ${name};`),
    );
  }
  expect(dark).toContain("default-dark.svg");
  // Controls take their cursor from their recipe, not from element rules.
  expect(css).not.toContain("button");
});
