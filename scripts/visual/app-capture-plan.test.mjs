import { describe, expect, test } from "bun:test";

import { appCapturePlan, isVisualAppKind } from "./app-capture-plan.mjs";

describe("visual app capture plans", () => {
  test("window apps retain visible-window capture and forceful cleanup", () => {
    expect(appCapturePlan("app")).toEqual({
      mode: "window",
      launch: "openApp",
      cleanup: "killApp",
    });
  });

  test("visual apps capture the whole desktop and stop cooperatively", () => {
    for (const kind of ["game", "wallpaper", "saver"]) {
      expect(isVisualAppKind(kind)).toBe(true);
      expect(appCapturePlan(kind)).toEqual({
        mode: "desktop",
        launch: "openApp",
        cleanup: "stopApp",
      });
    }
  });

  test("unknown registry kinds become explicit unsupported dispositions", () => {
    expect(appCapturePlan("service")).toEqual({
      mode: "unsupported",
      launch: null,
      cleanup: null,
    });
  });
});
