import { expect, test } from "bun:test";
import { isBrowserTabDisplay } from "./browser-system-info.ts";

test("browser chrome is absent in every supported app or fullscreen display mode", () => {
  expect(isBrowserTabDisplay(() => false)).toBe(true);
  for (const mode of ["standalone", "minimal-ui", "window-controls-overlay", "fullscreen"])
    expect(isBrowserTabDisplay((query) => query === `(display-mode: ${mode})`)).toBe(false);
});
