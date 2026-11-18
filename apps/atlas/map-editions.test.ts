import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { NO_ROADS } from "./catalog.ts";
import { loadBase, loadEdition, loadInstalledEdition } from "./data-source.ts";
import { loadShownEdition } from "./map-editions.ts";

describe("showing an edition", () => {
  test("showEdition never installs", async () => {
    let ensureDisc = 0;
    const seams = {
      installed: (id: string) => Promise.resolve(id === "atlas-2006"),
      load: (id: string) => {
        ensureDisc++;
        return Promise.resolve({ edition: id });
      },
    };
    expect(await loadShownEdition("atlas-1992", seams)).toBeNull();
    expect(ensureDisc).toBe(0);
    expect(await loadShownEdition("atlas-2006", seams)).toEqual({ edition: "atlas-2006" });
    expect(ensureDisc).toBe(1);
    // The built-in map needs no disc.
    expect(
      await loadShownEdition("base", { ...seams, installed: () => Promise.resolve(false) }),
    ).toEqual({
      edition: "base",
    });
  });
});

describe("the road-less map", () => {
  let unbind = () => {};
  beforeAll(() => {
    unbind = bindTestStorage(new Map());
  });
  afterAll(() => {
    unbind();
  });

  test("needs no disc to be shown", async () => {
    const seams = {
      installed: () => Promise.resolve(false),
      load: (id: string) => Promise.resolve({ edition: id }),
    };
    expect(await loadShownEdition(NO_ROADS, seams)).toEqual({ edition: "none" });
  });

  test("is the built-in land and water with no roads, cities or towns", async () => {
    const base = await loadBase();
    for (const ds of [await loadEdition(NO_ROADS), await loadInstalledEdition(NO_ROADS)]) {
      expect(ds.edition).toBe("none");
      expect(ds.roads).toEqual([]);
      expect(ds.cities).toEqual([]);
      expect(ds.towns).toEqual([]);
      expect("secondaryRoads" in ds).toBe(false);
      expect(ds.states.length).toBe(base.states.length);
      expect(ds.lakes.length).toBe(base.lakes.length);
      expect(ds.bbox).toEqual(base.bbox);
    }
  });
});
