import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPackage, listPackages } from "../../sdk/system/packages/internal/registry.ts";
import {
  BASE_MAPS,
  EDITIONS,
  editionById,
  MISSING_EDITIONS,
  NO_ROADS,
  ROAD_ROWS,
} from "./catalog.ts";
import { ROAD_EDITIONS, TIGER_EDITIONS, tigerEditionYear } from "./editions.ts";
import { manifest } from "./manifest.ts";
import { searchAddress } from "./address-search.ts";

describe("the edition catalog", () => {
  test("the catalog and the package registry agree, both ways", () => {
    for (const e of EDITIONS) {
      expect(getPackage(e.id)).toMatchObject({
        channel: true,
        isoName: `${e.id}.iso`,
        title: `Atlas USA ${String(e.year)}`,
        volumeName: `Atlas Data ${String(e.year)}`,
      });
    }
    const ids = listPackages()
      .map((p) => p.pkgId)
      .filter((id) => /^atlas-\d{4}$/.test(id));
    expect(ids.sort()).toEqual(EDITIONS.map((e) => e.id).sort());
  });

  test("the manifest offers every edition, optional", () => {
    for (const e of EDITIONS)
      expect(manifest.packages).toContainEqual({ id: e.id, optional: true });
  });

  test("every missing year's reason is in Help verbatim", () => {
    const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
    for (const m of MISSING_EDITIONS) {
      expect(help).toContain(m.reason);
      expect(help).toContain(`**${m.label}.** ${m.reason}`);
    }
  });

  test("ids are atlas-<year>, years ascend, one edition per year", () => {
    let last = -Infinity;
    for (const e of EDITIONS) {
      expect(e.id).toBe(`atlas-${String(e.year)}`);
      expect(e.label).toBe(`${String(e.year)} Edition`);
      expect(e.year).toBeGreaterThan(last);
      last = e.year;
    }
  });

  test("missing years ascend and never name a year that has an edition", () => {
    let last = -Infinity;
    const years = new Set(EDITIONS.map((e) => e.year));
    for (const m of MISSING_EDITIONS) {
      expect(m.year).toBeGreaterThan(last);
      expect(years.has(m.year)).toBe(false);
      last = m.year;
    }
  });

  test("the catalog is frozen", () => {
    expect(Object.isFrozen(EDITIONS)).toBe(true);
    expect(Object.isFrozen(EDITIONS[0])).toBe(true);
    expect(Object.isFrozen(MISSING_EDITIONS)).toBe(true);
    expect(Object.isFrozen(MISSING_EDITIONS[0])).toBe(true);
    expect(Object.isFrozen(ROAD_ROWS)).toBe(true);
  });

  test("the phase 0 rows", () => {
    for (const e of EDITIONS)
      expect(e).toMatchObject({
        kind: "tiger-rt",
        publisher: "Census",
        released: null,
        routable: true,
        addresses: true,
        detail: "streets",
        coverage: "Every county",
      });
    expect(editionById("atlas-1992")).toMatchObject({
      source: "TIGER/Line 1992",
      datum: "NAD27",
      note: "Hawaii is drawn as filed and may sit a little off.",
    });
    expect(editionById("atlas-2000")).toMatchObject({
      source: "TIGER/Line 2000",
      datum: "NAD83",
      note: null,
    });
    expect(editionById("atlas-2006")).toMatchObject({
      source: "TIGER/Line 2006 Second Edition",
      datum: "NAD83",
      note: null,
    });
    expect(editionById("atlas-1993")).toBeNull();
    expect(editionById("base")).toBeNull();
  });

  test("the base maps and the road-less map", () => {
    expect(NO_ROADS).toBe("none");
    expect(BASE_MAPS).toEqual([
      { id: "base", label: "Built-in highways", sub: "Natural Earth", builtin: true },
      { id: "atlas-data", label: "Detailed", sub: "Natural Earth" },
    ]);
  });

  test("the derived lists keep their old values", () => {
    expect(TIGER_EDITIONS).toEqual(["atlas-1992", "atlas-2000", "atlas-2006"]);
    expect(ROAD_EDITIONS).toEqual(["base", "atlas-data", "atlas-1992", "atlas-2000", "atlas-2006"]);
    expect(ROAD_ROWS.map((s) => s.id)).toEqual([
      "base",
      "atlas-data",
      "atlas-2006",
      "atlas-2000",
      "atlas-1992",
    ]);
    expect(ROAD_ROWS.slice(2).map((s) => [s.label, s.sub])).toEqual([
      ["2006 Edition", "TIGER/Line"],
      ["2000 Edition", "TIGER/Line"],
      ["1992 Edition", "TIGER/Line"],
    ]);
    expect(tigerEditionYear("atlas-2000")).toBe(2000);
  });
});

test("every atlas-<year> package the manifest lists is a catalog edition", () => {
  const years = manifest.packages.map((p) => p.id).filter((id) => /^atlas-\d{4}$/.test(id));
  expect(years.sort()).toEqual(EDITIONS.map((e) => e.id).sort());
});

test("address search accepts every catalog TIGER edition and nothing else", async () => {
  const noShard = (): Promise<never> => Promise.reject(new Error("no shard"));
  const query = "100 Main St, Hartford, CT";
  for (const id of TIGER_EDITIONS)
    expect(await searchAddress(null, noShard, id, query)).toEqual({
      kind: "noAddressData",
      year: editionById(id)?.year ?? -1,
    });
  for (const id of ["base", "atlas-data", "atlas-1993"])
    expect(await searchAddress(null, noShard, id, query)).toEqual({ kind: "needTiger" });
});
