import { describe, expect, test } from "bun:test";
import type { TreeNode } from "../../sdk/gui/lists.ts";
import { DEFAULT_LAYERS, type DiscStatus, type LayerValues } from "./layers.ts";
import {
  applyCheck,
  businessesLabel,
  layersTree,
  type DiscId,
  type LayersTreeInput,
  type OverlayState,
} from "./layers-tree.ts";

const current: DiscStatus = { state: "current", bytes: 1, published: true };
const missing: DiscStatus = { state: "missing", bytes: 41_000_000, published: true };

const allDiscs = (o: OverlayState): Record<DiscId, OverlayState> => ({
  "atlas-terrain": o,
  "atlas-topo": o,
  "atlas-hydro": o,
  "atlas-history": o,
  "atlas-japan-history": {
    ...o,
    status: o.status && { historyLayers: ["rail", "station", "interstate", "county"], ...o.status },
  },
  "atlas-places": o,
  "atlas-businesses": o,
});

function input(over: Partial<LayersTreeInput> = {}, values: Partial<LayerValues> = {}) {
  return {
    values: { ...DEFAULT_LAYERS, ...values },
    overlays: allDiscs({ on: true, status: current }),
    pins: 2,
    byYear: true,
    year: 1999,
    support: { interstates: true, ferries: true },
    ...over,
  } satisfies LayersTreeInput;
}

/** Every row, by id, at any depth. */
function rows(nodes: readonly TreeNode[]): Map<string, TreeNode> {
  const out = new Map<string, TreeNode>();
  const walk = (list: readonly TreeNode[]): void => {
    for (const n of list) {
      out.set(n.id, n);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

const row = (i: LayersTreeInput, id: string): TreeNode => {
  const r = rows(layersTree(i)).get(id);
  if (!r) throw new Error(`no row ${id}`);
  return r;
};

describe("the tree's rows", () => {
  test("the groups, in the mockup's order", () => {
    expect(layersTree(input()).map((n) => n.label)).toEqual([
      "Roads & Borders",
      "Water",
      "Places of Interest",
      "Businesses (1999)",
      "History",
      "Terrain (60%)",
      "Historical topo (70%)",
      "City names",
      "Pushpins (2)",
      "Route",
      "Scale bar",
    ]);
  });

  test("every switch the panel had is a row", () => {
    const ids = rows(
      layersTree(
        input({ region: "world", support: { interstates: true, ferries: true, rail: true } }),
      ),
    );
    for (const key of Object.keys(DEFAULT_LAYERS))
      if (key === "cityLabels") expect(ids.has("cities") && ids.has("towns")).toBe(true);
      else if (key === "terrainOpacity") expect(ids.get("atlas-terrain")?.label).toContain("60%");
      else if (key === "topoOpacity") expect(ids.get("atlas-topo")?.label).toContain("70%");
      else expect(ids.has(key)).toBe(true);
    // And each overlay disc.
    for (const id of [
      "atlas-hydro",
      "atlas-terrain",
      "atlas-topo",
      "atlas-places",
      "atlas-history",
    ])
      expect(ids.has(id)).toBe(true);
  });

  test("a group is partly checked when only some rows are on", () => {
    const i = input({}, { ferries: false });
    expect(row(i, "g:roads").check).toBe("mixed");
    expect(row(input(), "g:roads").check).toBe("on");
    expect(
      row(
        input({}, { interstates: false, highways: false, ferries: false, stateLines: false }),
        "g:roads",
      ).check,
    ).toBe("off");
  });

  test("a disc's rows show checked only while the overlay is on", () => {
    const off = input({
      overlays: {
        ...allDiscs({ on: true, status: current }),
        "atlas-places": { on: false, status: current },
      },
    });
    expect(row(off, "parks").check).toBe("off");
    expect(row(off, "atlas-places").check).toBe("off");
    expect(row(input(), "parks").check).toBe("on");
  });

  test("a disc not installed is one grey row that says so", () => {
    const i = input({ overlays: allDiscs({ on: false, status: missing }) });
    const t = rows(layersTree(i));
    expect(t.get("atlas-places")).toMatchObject({
      label: "Places of Interest — not installed",
      check: "off",
      muted: true,
    });
    expect(t.get("atlas-places")?.children).toBeUndefined();
    expect(t.get("atlas-places")?.checkDisabled).toBeUndefined();
    expect(t.get("atlas-places")?.tooltip).toContain("41 MB");
    expect(t.get("atlas-terrain")?.label).toBe("Terrain — not installed");
    expect(t.get("atlas-hydro")?.label).toBe("US hydrography — not installed");
    expect(t.has("parks")).toBe(false);
  });

  test("a disc not known yet, unpublished or unreachable is disabled and never installs", () => {
    for (const status of [
      null,
      { state: "missing", bytes: 0, published: false },
      { state: "missing", bytes: 0, published: null },
      { state: "unavailable", bytes: 0, published: true, unavailableReason: "No room." },
    ] satisfies (DiscStatus | null)[]) {
      const i = input({ overlays: allDiscs({ on: false, status }) });
      const r = row(i, "atlas-history");
      expect(r.checkDisabled).toBe(true);
      expect(r.tooltip).toBeTruthy();
      expect(applyCheck(i, ["atlas-history"], true).install).toEqual([]);
    }
  });

  test("rows that don't apply to the map are disabled and say why", () => {
    const i = input({ support: { interstates: false, ferries: false }, year: 1999 });
    expect(row(i, "interstates")).toMatchObject({ checkDisabled: true });
    expect(row(i, "interstates").tooltip).toContain("Interstates");
    expect(row(i, "ferries").tooltip).toBe("This edition carries no ferry routes.");
    // Modern points of interest before 2021; historic sites stay.
    expect(row(i, "parks").checkDisabled).toBe(true);
    expect(row(i, "parks").tooltip).toContain("2021");
    expect(row(i, "historic").checkDisabled).toBeUndefined();
    expect(row(input({ year: 2024 }), "parks").checkDisabled).toBeUndefined();
  });

  test("history and businesses need a year's map; every row disabled disables the group", () => {
    const i = input({ byYear: false, year: null });
    expect(row(i, "atlas-history")).toMatchObject({ checkDisabled: true });
    expect(row(i, "atlas-history").tooltip).toBe("History layers show on a year's map.");
    expect(row(i, "rail").checkDisabled).toBe(true);
    expect(row(i, "businesses")).toMatchObject({ label: "Businesses", checkDisabled: true });
    expect(businessesLabel(1999)).toBe("Businesses (1999)");
  });

  test("the railroad note follows the year", () => {
    expect(row(input({ year: 1900 }), "rail").tooltip).toBe("Railroads 1830–1916.");
    expect(row(input({ year: 1950 }), "rail").tooltip).toContain("1916");
    expect(row(input({ year: 1950 }), "rail").tooltip).toContain("as of");
  });

  test("city names: Cities and Towns, Towns only with Cities", () => {
    expect(row(input({}, { cityLabels: "major" }), "g:cities").check).toBe("mixed");
    expect(row(input({}, { cityLabels: "all" }), "g:cities").check).toBe("on");
    const off = input({}, { cityLabels: "off" });
    expect(row(off, "g:cities").check).toBe("off");
    expect(row(off, "towns").checkDisabled).toBe(true);
  });

  test("legends come from the panel, by row id", () => {
    const pic = [{ op: "x" }] as unknown as TreeNode["legend"];
    const r = row(input({ legend: (id) => (id === "parks" ? pic : undefined) }), "parks");
    expect(r.legend).toBe(pic);
    expect(row(input(), "parks").legend).toBeUndefined();
  });
});

describe("what a check does", () => {
  test("a plain switch is written", () => {
    expect(applyCheck(input(), ["ferries"], false).set).toEqual({ ferries: false });
  });

  test("a group checks all its rows", () => {
    const e = applyCheck(
      input({}, { ferries: false, highways: false }),
      ["interstates", "highways", "ferries", "stateLines"],
      true,
    );
    expect(e.set).toEqual({ interstates: true, highways: true, ferries: true, stateLines: true });
  });

  test("a row of an overlay that is off turns it on with only that row", () => {
    const i = input({
      overlays: {
        ...allDiscs({ on: true, status: current }),
        "atlas-places": { on: false, status: current },
      },
      year: 2024,
    });
    const e = applyCheck(i, ["airports"], true);
    expect(e.overlays.get("atlas-places")).toBe(true);
    expect(e.set).toEqual({
      parks: false,
      restAreas: false,
      airports: true,
      campgrounds: false,
      historic: false,
    });
  });

  test("turning on a disc keeps the switches of rows that can't be checked now", () => {
    const i = input({
      overlays: {
        ...allDiscs({ on: true, status: current }),
        "atlas-places": { on: false, status: current },
      },
      year: 1999,
    });
    // The group's enabled leaves only: historic sites before 2021.
    const e = applyCheck(i, ["historic"], true);
    expect(e.set).toEqual({ historic: true });
    expect(e.overlays.get("atlas-places")).toBe(true);
  });

  test("unchecking every row of a disc hides its marks but keeps it attached for Find", () => {
    const i = input(
      {},
      { parks: true, restAreas: false, airports: false, campgrounds: false, historic: false },
    );
    const e = applyCheck(i, ["parks"], false);
    expect(e.set).toEqual({ parks: false });
    expect(e.overlays.size).toBe(0);
    expect(applyCheck(input(), ["parks"], false).overlays.size).toBe(0);
  });

  test("an overlay that is its own row toggles", () => {
    expect(applyCheck(input(), ["atlas-terrain"], false).overlays.get("atlas-terrain")).toBe(false);
    const off = input({ overlays: allDiscs({ on: false, status: current }) });
    expect(applyCheck(off, ["atlas-hydro"], true).overlays.get("atlas-hydro")).toBe(true);
  });

  test("checking a grey row installs its disc", () => {
    const i = input({ overlays: allDiscs({ on: false, status: missing }) });
    expect(applyCheck(i, ["atlas-terrain"], true)).toEqual({
      set: {},
      overlays: new Map(),
      install: ["atlas-terrain"],
    });
    expect(applyCheck(i, ["atlas-terrain"], false).install).toEqual([]);
  });

  test("a grey row counts for nothing in its group, and only its own press installs", () => {
    const i = input({
      overlays: {
        ...allDiscs({ on: true, status: current }),
        "atlas-hydro": { on: false, status: missing },
      },
    });
    expect(row(i, "g:water").check).toBe("on");
    const group = applyCheck(i, ["water", "atlas-hydro"], true, "g:water");
    expect(group.install).toEqual([]);
    expect(applyCheck(i, ["atlas-hydro"], true, "atlas-hydro").install).toEqual(["atlas-hydro"]);
  });

  test("a disc that can't be installed says why in its label", () => {
    const label = (status: DiscStatus | null) =>
      row(input({ overlays: allDiscs({ on: false, status }) }), "atlas-terrain").label;
    expect(label(null)).toBe("Terrain");
    expect(label({ state: "missing", bytes: 0, published: false })).toBe(
      "Terrain — not published yet",
    );
    expect(label({ state: "missing", bytes: 0, published: null })).toBe("Terrain — offline");
    expect(label({ state: "unavailable", bytes: 0, published: true })).toBe(
      "Terrain — unavailable",
    );
  });

  test("city names", () => {
    const major = input({}, { cityLabels: "major" });
    expect(applyCheck(major, ["towns"], true).set).toEqual({ cityLabels: "all" });
    expect(applyCheck(major, ["cities"], false).set).toEqual({ cityLabels: "off" });
    // The group, partly on, turns both on.
    expect(applyCheck(major, ["cities", "towns"], true).set).toEqual({ cityLabels: "all" });
    const all = input({}, { cityLabels: "all" });
    expect(applyCheck(all, ["towns"], false).set).toEqual({ cityLabels: "major" });
    expect(applyCheck(all, ["cities", "towns"], false).set).toEqual({ cityLabels: "off" });
    const off = input({}, { cityLabels: "off" });
    expect(applyCheck(off, ["cities"], true).set).toEqual({ cityLabels: "major" });
  });
});

test("edition railway visibility is independent of the installed History disc", () => {
  const both = input({ support: { interstates: true, ferries: false, rail: true } });
  const editionOff = applyCheck(both, ["editionRail"], false);
  expect(editionOff.set).toEqual({ editionRail: false });
  expect(editionOff.overlays.size).toBe(0);
  const next = { ...both, values: { ...both.values, ...editionOff.set } };
  expect(row(next, "editionRail").check).toBe("off");
  expect(row(next, "rail").check).toBe("on");
  const historyOff = applyCheck(both, ["rail"], false);
  expect(historyOff.set).toMatchObject({ rail: false });
  expect(historyOff.set.editionRail).toBeUndefined();
});

test("a checked Japan layer can be restored while its disc is already enabled", () => {
  const world = input(
    {
      region: "world",
      overlays: allDiscs({
        on: true,
        status: { ...current, historyLayers: ["station", "rail", "interstate"] },
      }),
    },
    { japanStations: false },
  );
  expect(rows(layersTree(world)).has("japanMunicipalities")).toBe(false);
  expect(row(world, "japanStations").check).toBe("off");
  expect(applyCheck(world, ["japanStations"], true).set).toEqual({ japanStations: true });
  expect(rows(layersTree(input())).has("atlas-japan-history")).toBe(false);
});
