import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./show-desktop-instance.ts", import.meta.url), "utf8");

test("Show Desktop is built on semantic windows and typed motion", () => {
  for (const forbidden of [
    /\bdocument\b/,
    /\bHTMLElement\b/,
    /\bPointerEvent\b/,
    /\bWINDOW_SEL\b/,
    /\bwindowHandle\b/,
    /\bsetFrameTransition\b/,
    /\bsetFrameTransform\b/,
    /\bsettleFrameLayout\b/,
  ]) {
    expect(source).not.toMatch(forbidden);
  }
  expect(source).toContain("listSemanticWindows");
  expect(source).toContain("win.moveTo(left, top, FLOAT_MS)");
  expect(source).toContain("windowSystem(win).onFramePointerEvent(");
});
