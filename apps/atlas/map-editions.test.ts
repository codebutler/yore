import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { NO_ROADS } from "./catalog.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { loadBase, loadEdition, loadInstalledEdition } from "./data-source.ts";
import { choiceStep, loadChoice, loadShownEdition } from "./map-editions.ts";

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
      year(2001),
      year(2025),
      { map: "detailed" as const, year: 2006 },
    ])
      for (const current of [only(), only("atlas-1992"), only("atlas-1992", "atlas-2006")])
        expect(choiceStep(c, current, ALL, false).kind).toBe("show");
    expect(choiceStep(year(2001), only("atlas-1992"), ALL, false)).toEqual({
      kind: "show",
      edition: "atlas-1992",
    });
    expect(choiceStep(year(1992), only("atlas-2006"), ALL, false)).toEqual({
      kind: "show",
      edition: "none",
    });
  });

  test("with install, only the edition in effect that is not here", () => {
    expect(choiceStep(year(2001), only("atlas-1992"), ALL, true)).toEqual({
      kind: "install",
      edition: "atlas-2001",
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

describe("loading a choice (map-canvas showChoice)", () => {
  const seams = (unreadable: string) => {
    const loads: string[] = [];
    return {
      loads,
      install: (id: string) => {
        loads.push(`install ${id}`);
        return Promise.reject(new CancelError(id));
      },
      load: (id: string) => {
        loads.push(id);
        return id === unreadable
          ? Promise.reject(new Error("unreadable"))
          : Promise.resolve({ edition: id });
      },
    };
  };

  test("from the Guadalajara pilot, grouped Setup can install Mexico 2004 instead of the latest year", async () => {
    const requested = { map: "year", region: "mexico-national", year: 2007 } as const;
    const step = { kind: "install", edition: "atlas-mexico-national-2007" } as const;
    const pilot = "atlas-mexico-2004";
    const setup = (installed: string[]) => ({
      ...seams(""),
      install: () => Promise.reject(new CancelError(step.edition, installed)),
    });
    const selected = await loadChoice(
      requested,
      step,
      pilot,
      setup(["atlas-mexico-national-2004"]),
    );
    expect(selected).toEqual({
      kind: "shown",
      data: { edition: "atlas-mexico-national-2004" },
      choice: { map: "year", region: "mexico-national", year: 2004 },
    });
    // Cancelling the wizard, or installing only another region, leaves the pilot on screen.
    for (const installed of [[], [pilot]]) {
      expect(await loadChoice(requested, step, pilot, setup(installed))).toEqual({
        kind: "cancelled",
      });
    }
  });

  test("a year whose disc cannot be read puts up the road-less map, never the map before it", async () => {
    const s = seams("atlas-1992");
    const r = await loadChoice(
      { map: "year", year: 1993 },
      { kind: "show", edition: "atlas-1992" },
      "atlas-2006",
      s,
    );
    expect(r.kind).toBe("failed");
    expect(r.kind === "failed" && r.fallback).toEqual({ edition: NO_ROADS });
    expect(s.loads).toEqual(["atlas-1992", NO_ROADS]);
  });

  test("already road-less, or not a year: nothing else is loaded", async () => {
    const s = seams("atlas-1992");
    const roadless = await loadChoice(
      { map: "year", year: 1993 },
      { kind: "show", edition: "atlas-1992" },
      NO_ROADS,
      s,
    );
    expect(roadless.kind === "failed" && roadless.fallback).toBeNull();
    const detailed = seams("atlas-data");
    const r = await loadChoice(
      { map: "detailed", year: 2006 },
      { kind: "show", edition: "atlas-data" },
      "base",
      detailed,
    );
    expect(r.kind === "failed" && r.fallback).toBeNull();
    expect(detailed.loads).toEqual(["atlas-data"]);
  });

  test("a cancelled Setup keeps the map as it is", async () => {
    const s = seams("");
    const r = await loadChoice(
      { map: "year", year: 2000 },
      { kind: "install", edition: "atlas-2000" },
      "atlas-1992",
      s,
    );
    expect(r).toEqual({ kind: "cancelled" });
    expect(s.loads).toEqual(["install atlas-2000"]);
  });

  test("a readable edition is shown", async () => {
    const r = await loadChoice(
      { map: "year", year: 1992 },
      { kind: "show", edition: "atlas-1992" },
      NO_ROADS,
      seams(""),
    );
    expect(r).toEqual({ kind: "shown", data: { edition: "atlas-1992" } });
  });
});
