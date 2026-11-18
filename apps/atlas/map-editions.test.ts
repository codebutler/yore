import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { NO_ROADS } from "./catalog.ts";
import { loadBase, loadEdition, loadInstalledEdition } from "./data-source.ts";
import { choiceStep, loadShownEdition } from "./map-editions.ts";

/** Every catalog edition counts as published. */
const ALL = (): boolean => true;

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

describe("showing a map choice", () => {
  const only =
    (...ids: string[]) =>
    (id: string) =>
      ids.includes(id);
  const year = (y: number) => ({ map: "year" as const, year: y });

  test("without install it never installs, whatever is missing", () => {
    for (const c of [
      year(1850),
      year(1992),
      year(2003),
      year(2025),
      { map: "detailed" as const, year: 2006 },
    ])
      for (const current of [only(), only("atlas-1992"), only("atlas-1992", "atlas-2006")])
        expect(choiceStep(c, current, ALL, false).kind).toBe("show");
    expect(choiceStep(year(2003), only("atlas-1992"), ALL, false)).toEqual({
      kind: "show",
      edition: "atlas-1992",
    });
    expect(choiceStep(year(1992), only("atlas-2006"), ALL, false)).toEqual({
      kind: "show",
      edition: "none",
    });
  });

  test("with install, only the edition in effect that is not here", () => {
    expect(choiceStep(year(2003), only("atlas-1992"), ALL, true)).toEqual({
      kind: "install",
      edition: "atlas-2000",
    });
    expect(choiceStep(year(2000), only("atlas-2000"), ALL, true)).toEqual({
      kind: "show",
      edition: "atlas-2000",
    });
    // Nothing to install before the first edition, or for the built-in map.
    expect(choiceStep(year(1850), only(), ALL, true)).toEqual({ kind: "show", edition: "none" });
    expect(choiceStep({ map: "base", year: 2006 }, only(), ALL, true)).toEqual({
      kind: "show",
      edition: "base",
    });
    expect(choiceStep({ map: "detailed", year: 2006 }, only(), ALL, true)).toEqual({
      kind: "install",
      edition: "atlas-data",
    });
  });
});
