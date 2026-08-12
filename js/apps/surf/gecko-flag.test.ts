import { describe, expect, test } from "bun:test";
import { aboutFlagsAction, isAboutFlags } from "./gecko-flag.ts";

describe("about:flags helpers", () => {
  test("isAboutFlags", () => {
    expect(isAboutFlags("about:flags")).toBe(true);
    expect(isAboutFlags("about:flags?gecko=1")).toBe(true);
    expect(isAboutFlags("yore://alice/")).toBe(false);
  });

  test("aboutFlagsAction", () => {
    expect(aboutFlagsAction("about:flags")).toBe("show");
    expect(aboutFlagsAction("about:flags?gecko=1")).toBe("enable");
    expect(aboutFlagsAction("about:flags?gecko=0")).toBe("disable");
  });
});
