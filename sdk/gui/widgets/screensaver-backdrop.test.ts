import { expect, test } from "bun:test";
import { RScreensaverBackdrop } from "./screensaver-backdrop.ts";

test("ScreensaverBackdrop retains a semantic system surface", () => {
  expect(new RScreensaverBackdrop().snapshot()).toMatchObject({
    kind: "screensaver-backdrop",
  });
});
