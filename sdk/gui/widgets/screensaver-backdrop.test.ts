import { expect, test } from "bun:test";
import { ScreensaverBackdrop } from "./screensaver-backdrop.ts";

test("ScreensaverBackdrop retains a semantic system surface", () => {
  expect(new ScreensaverBackdrop().snapshot()).toMatchObject({
    kind: "screensaver-backdrop",
  });
});
