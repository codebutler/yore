import { expect, test } from "bun:test";
import { windowDisplay } from "./window-display.ts";

test("window display follows minimize, workspace parking, and a live preview hold", () => {
  const cases = [
    [false, false, false, "flex"],
    [false, false, true, "flex"],
    [false, true, false, "none"],
    [false, true, true, "none"],
    [true, false, false, "none"],
    [true, false, true, "flex"],
    [true, true, false, "none"],
    [true, true, true, "flex"],
  ] as const;
  for (const [minimized, offDesktop, hostLive, display] of cases)
    expect(windowDisplay(minimized, offDesktop, hostLive)).toBe(display);
});
