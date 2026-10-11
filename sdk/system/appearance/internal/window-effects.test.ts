import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { beforeEach as beforeStorageTest, afterEach as afterStorageTest } from "bun:test";
import { describe, expect, test, beforeEach } from "bun:test";

const memStore = new Map<string, string>();
let releaseStorage = () => {};
beforeStorageTest(() => {
  releaseStorage = bindTestStorage(memStore);
});
afterStorageTest(() => {
  releaseStorage();
});

const {
  fxEnabled,
  setFxEnabled,
  fxList,
  closeEffect,
  setCloseEffect,
  CLOSE_EFFECTS,
  openEffect,
  setOpenEffect,
  OPEN_EFFECTS,
} = await import("./window-effects.ts");

describe("window-effects/prefs", () => {
  beforeEach(() => memStore.clear());

  test("genie defaults on, wobbly off", () => {
    const list = fxList();
    expect(list.genie).toBe(true);
    expect(list.wobbly).toBe(false);
  });

  test("setFxEnabled toggles one effect and persists it", () => {
    setFxEnabled("genie", false);
    expect(fxEnabled("genie")).toBe(false);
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
  });

  test("fxList includes genie and the close choice", () => {
    const list = fxList();
    expect("genie" in list).toBe(true);
    expect(list.close).toBe("fade");
  });
});

describe("window-effects/prefs close effect", () => {
  beforeEach(() => memStore.clear());

  test("defaults to fade", () => {
    expect(closeEffect()).toBe("fade");
  });

  test("offers every style", () => {
    expect([...CLOSE_EFFECTS].sort()).toEqual(["burn", "dust", "fade", "wipe"]);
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

  test("default close is wipe under cyber", () => {
    memStore.set("yore.fx.cyber", "1");
    expect(closeEffect()).toBe("wipe");
    memStore.set("yore.fx.close", "fade");
    expect(closeEffect()).toBe("fade");
  });

  test("the legacy burn toggle still beats the cyber default", () => {
    memStore.set("yore.fx.cyber", "1");
    memStore.set("yore.fx.burn", "1");
    expect(closeEffect()).toBe("burn");
  });

  test("an explicit choice wins over the legacy toggle", () => {
    memStore.set("yore.fx.burn", "1");
    memStore.set("yore.fx.close", "dust");
    expect(closeEffect()).toBe("dust");
  });
});

describe("window-effects/prefs independent effects", () => {
  beforeEach(() => memStore.clear());

  test("ambient effects default off and can be set independently", () => {
    expect(fxEnabled("scanlines")).toBe(false);
    expect(fxEnabled("sweep")).toBe(false);
    expect(fxEnabled("uiSounds")).toBe(false);
    setFxEnabled("scanlines", true);
    expect(fxEnabled("scanlines")).toBe(true);
    expect(fxEnabled("sweep")).toBe(false);
  });

  test("open effect has its own picker and persists", () => {
    expect(OPEN_EFFECTS).toEqual(["fade", "interlace"]);
    expect(openEffect()).toBe("fade");
    setOpenEffect("interlace");
    expect(openEffect()).toBe("interlace");
    expect(closeEffect()).toBe("fade");
  });

  test("an old Cyber FX choice seeds each preference without coupling them", () => {
    memStore.set("yore.fx.cyber", "1");
    expect(openEffect()).toBe("interlace");
    expect(fxEnabled("scanlines")).toBe(true);
    expect(fxEnabled("bootReadout")).toBe(true);
    expect(fxEnabled("uiSounds")).toBe(true);
    setFxEnabled("scanlines", false);
    setOpenEffect("fade");
    expect(fxEnabled("scanlines")).toBe(false);
    expect(fxEnabled("sweep")).toBe(true);
    expect(openEffect()).toBe("fade");
    expect(closeEffect()).toBe("wipe");
  });

  test("old sound choice survives migration", () => {
    memStore.set("yore.fx.cyber", "1");
    memStore.set("yore.fx.cyberSounds", "0");
    expect(fxEnabled("uiSounds")).toBe(false);
    setFxEnabled("uiSounds", true);
    expect(fxEnabled("uiSounds")).toBe(true);
  });

  test("fxList reports independent effects", () => {
    const list = fxList();
    expect(list.scanlines).toBe(false);
    expect(list.uiSounds).toBe(false);
    expect(list.open).toBe("fade");
  });
});
