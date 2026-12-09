import { describe, expect, test } from "bun:test";
import { root } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { byteSize } from "../../sdk/std/number-format.ts";
import {
  DEFAULT_LAYERS,
  historyLayersOn,
  poiKindsOn,
  createLayerVisibility,
  asksDirections,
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
      topoOpacity: 0.7,
      editionRail: true,
      rail: true,
      japanRail: true,
      japanStations: true,
      japanExpressways: true,
      japanMunicipalities: true,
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
    layers.topoOpacity.set(0.4);
    dispose();
    const again = layerValues(createLayerVisibility(store));
    expect(again.highways).toBe(false);
    expect(again.cityLabels).toBe("all");
    expect(again.terrainOpacity).toBe(0.25);
    expect(again.topoOpacity).toBe(0.4);
    expect(again.interstates).toBe(true);
  });

  test("a damaged stored value falls back per field", () => {
    const v = loadLayers(
      memoryStore({
        water: "no",
        cityLabels: "some",
        terrainOpacity: 7,
        topoOpacity: -1,
        pins: false,
      }),
    );
    expect(v.water).toBe(true);
    expect(v.cityLabels).toBe("major");
    expect(v.terrainOpacity).toBe(1);
    expect(v.topoOpacity).toBe(0);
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

  test("bytes read in the decimal units the Setup wizard and Packages use", () => {
    expect(formatBytes(41_000_000)).toBe("41 MB");
    expect(formatBytes(2_500_000_000)).toBe("2.5 GB");
    // The 1992 national disc: the card once said 468 MB (2^20) beside the
    // wizard's and Packages' 491 MB for the same bytes.
    expect(formatBytes(491_192_320)).toBe("491 MB");
    expect(formatBytes(491_192_320)).toBe(byteSize(491_192_320));
    expect(formatBytes(0)).toBe("…");
  });
});
