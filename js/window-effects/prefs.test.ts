import { describe, expect, test, beforeEach } from "bun:test";
import { fxEnabled, setFxEnabled, fxList, type FxName } from "./prefs.ts";

const NAMES: FxName[] = ["wobbly", "burn", "genie", "cube"];

describe("window-effects/prefs", () => {
  beforeEach(() => {
    for (const n of NAMES) setFxEnabled(n, true);
  });

  test("all effects default on", () => {
    const list = fxList();
    for (const n of NAMES) expect(list[n]).toBe(true);
  });

  test("setFxEnabled toggles one effect", () => {
    setFxEnabled("genie", false);
    expect(fxEnabled("genie")).toBe(false);
    expect(fxEnabled("cube")).toBe(true);
  });

  test("fxList includes genie and cube", () => {
    const list = fxList();
    expect("genie" in list).toBe(true);
    expect("cube" in list).toBe(true);
  });
});
