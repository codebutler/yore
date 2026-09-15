import { describe, expect, test, beforeEach } from "bun:test";

const memStore = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => void memStore.set(k, v),
  removeItem: (k: string) => void memStore.delete(k),
  clear: () => memStore.clear(),
  key: () => null,
  length: 0,
} as Storage;

const { fxEnabled, setFxEnabled, fxList, closeEffect, setCloseEffect, CLOSE_EFFECTS } =
  await import("./prefs.ts");


describe("window-effects/prefs", () => {
  beforeEach(() => memStore.clear());

  test("genie and cube default on, wobbly off", () => {
    const list = fxList();
    expect(list.genie).toBe(true);
    expect(list.cube).toBe(true);
    expect(list.wobbly).toBe(false);
  });

  test("setFxEnabled toggles one effect and persists it", () => {
    setFxEnabled("genie", false);
    expect(fxEnabled("genie")).toBe(false);
    expect(fxEnabled("cube")).toBe(true);
    expect(memStore.get("yore.fx.genie")).toBe("0");
    setFxEnabled("wobbly", true);
    expect(fxEnabled("wobbly")).toBe(true);
    expect(memStore.get("yore.fx.wobbly")).toBe("1");
  });

  test("a stored value wins over the default; garbage falls back to it", () => {
    memStore.set("yore.fx.wobbly", "1");
    expect(fxEnabled("wobbly")).toBe(true);
    memStore.set("yore.fx.wobbly", "maybe");
    expect(fxEnabled("wobbly")).toBe(false);
    memStore.set("yore.fx.cube", "0");
    expect(fxEnabled("cube")).toBe(false);
  });

  test("fxList includes genie, cube and the close choice", () => {
    const list = fxList();
    expect("genie" in list).toBe(true);
    expect("cube" in list).toBe(true);
    expect(list.close).toBe("fade");
  });
});

describe("window-effects/prefs close effect", () => {
  beforeEach(() => memStore.clear());

  test("defaults to fade", () => {
    expect(closeEffect()).toBe("fade");
  });

  test("offers every style", () => {
    expect([...CLOSE_EFFECTS].sort()).toEqual(["burn", "dust", "fade"]);
  });

  test("setCloseEffect persists the choice", () => {
    expect(setCloseEffect("dust")).toBe("dust");
    expect(closeEffect()).toBe("dust");
    expect(memStore.get("yore.fx.close")).toBe("dust");
    setCloseEffect("burn");
    expect(closeEffect()).toBe("burn");
  });

  test("an unknown value falls back to fade", () => {
    memStore.set("yore.fx.close", "explode");
    expect(closeEffect()).toBe("fade");
    expect(setCloseEffect("explode" as never)).toBe("fade");
  });

  test("migrates the legacy burn toggle: off becomes the plain fade", () => {
    memStore.set("yore.fx.burn", "0");
    expect(closeEffect()).toBe("fade");
  });

  test("migrates the legacy burn toggle: on stays burn", () => {
    memStore.set("yore.fx.burn", "1");
    expect(closeEffect()).toBe("burn");
  });

  test("an explicit choice wins over the legacy toggle", () => {
    memStore.set("yore.fx.burn", "1");
    memStore.set("yore.fx.close", "dust");
    expect(closeEffect()).toBe("dust");
  });
});
