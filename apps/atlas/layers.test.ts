import { describe, expect, test } from "bun:test";
import { root } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import {
  DEFAULT_LAYERS,
  historyLayersOn,
  poiKindsOn,
  createLayerVisibility,
  asksDirections,
  editionLine,
  formatBytes,
  hasDirectionsData,
  layerValues,
  loadLayers,
  persistLayers,
  townRankLimit,
  type LayerStore,
} from "./layers.ts";

function memoryStore(initial: JsonValue | null = null): LayerStore & { value: JsonValue | null } {
  const s = {
    value: initial,
    get: () => s.value,
    set: (v: JsonValue) => {
      s.value = v;
    },
  };
  return s;
}

describe("layer visibility", () => {
  test("defaults: everything shown, major city labels, terrain at 0.6", () => {
    const v = layerValues(createLayerVisibility(memoryStore()));
    expect(v).toEqual({
      interstates: true,
      highways: true,
      ferries: true,
      stateLines: true,
      water: true,
      cityLabels: "major",
      pins: true,
      route: true,
      scaleBar: true,
      terrainOpacity: 0.6,
      rail: true,
      canals: true,
      steamboats: true,
      historicCounties: true,
      formerPlaces: true,
      interstatesByYear: true,
      parks: true,
      restAreas: true,
      airports: true,
      campgrounds: true,
      historic: true,
      businesses: true,
    });
    expect(v).toEqual(DEFAULT_LAYERS);
    expect([...poiKindsOn({ ...v, airports: false })]).toEqual([
      "parks",
      "restAreas",
      "campgrounds",
      "historic",
    ]);
  });

  test("persistence round-trips through the store", () => {
    const store = memoryStore();
    const { layers, dispose } = root((dispose) => {
      const layers = createLayerVisibility(store);
      persistLayers(layers, store);
      return { layers, dispose };
    });
    // Loading saves nothing; changes are saved.
    expect(store.value).toBeNull();
    layers.highways.set(false);
    layers.cityLabels.set("all");
    layers.terrainOpacity.set(0.25);
    dispose();
    const again = layerValues(createLayerVisibility(store));
    expect(again.highways).toBe(false);
    expect(again.cityLabels).toBe("all");
    expect(again.terrainOpacity).toBe(0.25);
    expect(again.interstates).toBe(true);
  });

  test("a damaged stored value falls back per field", () => {
    const v = loadLayers(
      memoryStore({ water: "no", cityLabels: "some", terrainOpacity: 7, pins: false }),
    );
    expect(v.water).toBe(true);
    expect(v.cityLabels).toBe("major");
    expect(v.terrainOpacity).toBe(1);
    expect(v.pins).toBe(false);
    expect(loadLayers(memoryStore([1, 2]))).toEqual(DEFAULT_LAYERS);
  });
});

describe("history switches", () => {
  test("saved and loaded with the others", () => {
    const store = memoryStore();
    const { layers, dispose } = root((dispose) => {
      const layers = createLayerVisibility(store);
      persistLayers(layers, store);
      return { layers, dispose };
    });
    layers.canals.set(false);
    layers.historicCounties.set(false);
    dispose();
    const again = layerValues(createLayerVisibility(store));
    expect(again.canals).toBe(false);
    expect(again.historicCounties).toBe(false);
    expect(again.rail).toBe(true);
    expect(loadLayers(memoryStore({ formerPlaces: "x" })).formerPlaces).toBe(true);
  });

  test("historyLayersOn maps the switches to the disc's layers", () => {
    expect([...historyLayersOn(DEFAULT_LAYERS)].sort()).toEqual([
      "canal",
      "county",
      "interstate",
      "places",
      "rail",
      "steamboat",
    ]);
    const off = { ...DEFAULT_LAYERS, rail: false, formerPlaces: false, interstatesByYear: false };
    expect([...historyLayersOn(off)].sort()).toEqual(["canal", "county", "steamboat"]);
  });
});

describe("towns by zoom", () => {
  test("more of the ranks show as the map zooms in", () => {
    expect(townRankLimit(15)).toBeLessThan(townRankLimit(60));
    expect(townRankLimit(60)).toBeLessThan(townRankLimit(200));
    expect(townRankLimit(200)).toBe(8);
  });
});

describe("edition lines", () => {
  test("directions need a routing version from 1", () => {
    expect(hasDirectionsData({ routing: 1 })).toBe(true);
    expect(hasDirectionsData({ format: "street", routing: 3 })).toBe(true);
    expect(hasDirectionsData({ routing: 0 })).toBe(false);
    expect(hasDirectionsData({ routing: 1.5 })).toBe(false);
    expect(hasDirectionsData({ routing: "1" })).toBe(false);
    expect(hasDirectionsData({ format: 2 })).toBe(false);
    expect(hasDirectionsData({})).toBe(false);
    expect(hasDirectionsData(null)).toBe(false);
  });

  test("asks TIGER discs", () => {
    expect(asksDirections("atlas-data")).toBe(true);
    for (const id of ["atlas-1992", "atlas-2000", "atlas-2006"])
      expect(asksDirections(id)).toBe(true);
    expect(asksDirections("base")).toBe(false);
  });

  test("no line ever offers an update for directions", () => {
    for (const directions of [true, false, undefined])
      for (const state of ["missing", "current", "stale", "unavailable"])
        expect(
          editionLine({ sub: "Natural Earth" }, { state, bytes: 1, published: true, directions }),
        ).not.toContain("Update for directions");
  });

  test("bytes read as MB or GB", () => {
    expect(formatBytes(41 * 1024 * 1024)).toBe("41 MB");
    expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.5 GB");
    expect(formatBytes(0)).toBe("…");
  });

  test("the line under each edition says where it stands", () => {
    expect(editionLine({ sub: "Natural Earth", builtin: true }, null)).toBe(
      "Natural Earth · on disk",
    );
    // Not known yet: never a guess.
    expect(editionLine({ sub: "TIGER/Line" }, null)).toBe("TIGER/Line · …");
    expect(
      editionLine(
        { sub: "TIGER/Line" },
        { state: "missing", bytes: 212 * 1024 * 1024, published: true },
      ),
    ).toBe("TIGER/Line · 212 MB");
    expect(
      editionLine(
        { sub: "TIGER/Line" },
        { state: "current", bytes: 1, published: true, directions: true },
      ),
    ).toBe("TIGER/Line · installed");
    expect(
      editionLine(
        { sub: "TIGER/Line" },
        { state: "current", bytes: 1, published: true, directions: false },
      ),
    ).toBe("TIGER/Line · Directions use the built-in highways");
    expect(editionLine({ sub: "TIGER/Line" }, { state: "stale", bytes: 1, published: true })).toBe(
      "TIGER/Line · update available",
    );
    // Unpublished, or a host that cannot be reached: said, never a size.
    expect(
      editionLine({ sub: "TIGER/Line" }, { state: "missing", bytes: 0, published: false }),
    ).toBe("TIGER/Line · not published yet");
    expect(
      editionLine({ sub: "TIGER/Line" }, { state: "missing", bytes: 0, published: null }),
    ).toBe("TIGER/Line · can't reach the package host");
  });
});
