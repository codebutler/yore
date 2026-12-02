import { describe, expect, test } from "bun:test";
import { openTiledSource, TiledSource } from "./tiled-source.ts";

// A tile archive with no tiles: every tile loads, empty.
const pm = {
  getHeader: () => Promise.resolve({ minZoom: 0, maxZoom: 12 }),
  getZxy: () => Promise.resolve(undefined),
};
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A 512 × 512 view at `lon`, `lat`, one tile of zoom 8 per 256 px. */
function view(lon: number, lat: number) {
  const degPerPx = 360 / (256 * 256);
  return (x: number, y: number): [number, number] => [
    lon + (x - 256) * degPerPx,
    lat - (y - 256) * degPerPx,
  ];
}

describe("TiledSource", () => {
  test("keeps the tiles it shows while they cover the screen; a rebuild takes the rest", async () => {
    let loads = 0;
    const src = new TiledSource(pm, { minZoom: 0, maxZoom: 12 });
    src.onLoad = () => {
      loads++;
    };
    src.refresh(512, 512, view(-72.7, 41.7), 0.5);
    await settle();
    // Only the screen's tiles asked for a draw; the margin's waited.
    expect(loads).toBeGreaterThan(0);
    src.refresh(512, 512, view(-72.7, 41.7), 0.5);
    const shown = src.signature;
    expect(shown.split(" ").length).toBeGreaterThan(loads);
    // A pan of a third of a tile stays inside what is shown: nothing changes.
    src.refresh(512, 512, view(-72.6, 41.7), 0.5);
    expect(src.signature).toBe(shown);
    // A rebuild for another reason takes the newer set in.
    await settle();
    src.adoptHeld();
    src.refresh(512, 512, view(-72.6, 41.7), 0.5);
    expect(src.adoptHeld()).toBe(false);
    // A pan past what is shown shows the new tiles as soon as they land.
    src.refresh(512, 512, view(-70, 41.7), 0.5);
    await settle();
    src.refresh(512, 512, view(-70, 41.7), 0.5);
    expect(src.signature).not.toBe(shown);
    expect(src.signature).toContain("8/");
  });

  test("a jump shows nothing of the place it left while the new tiles load", () => {
    const slow = { ...pm, getZxy: () => new Promise<undefined>(() => {}) };
    const src = new TiledSource(slow, { minZoom: 0, maxZoom: 12 });
    // Tiles already loaded where the map was.
    src.refresh(512, 512, view(-72.7, 41.7), 0.5);
    for (const e of src.cache.values()) {
      e.state = "done";
      e.data = {
        land: [],
        water: [],
        rivers: [],
        roads: [],
        rail: [],
        boundaries: [
          {
            pts: [
              [-72.7, 41.7],
              [-72.69, 41.71],
            ],
          },
        ],
        cities: [],
        annotations: [{ name: "Map text", weight: 0, pop: 0, lon: -72.7, lat: 41.7 }],
      };
    }
    src.refresh(512, 512, view(-72.7, 41.7), 0.5);
    expect(src.signature).not.toBe("");
    expect(src.boundaries.length).toBeGreaterThan(0);
    expect(src.annotations[0]?.name).toBe("Map text");
    expect(src.cities).toEqual([]);
    // Across the country, nothing loaded yet: the old set is not kept.
    src.refresh(512, 512, view(-120, 38), 0.5);
    expect(src.signature).toBe("");
    expect(src.boundaries).toEqual([]);
    expect(src.annotations).toEqual([]);
  });
});

test("transport tiles keep road class, rail geometry and place names distinct", async () => {
  const blob = Bun.file(new URL("../../test-fixtures/atlas-vmap0-sample.pmtiles", import.meta.url));
  const source = await openTiledSource(blob);
  const project = (x: number, y: number): [number, number] => [
    30.15 + (x - 128) / 1000,
    59.92 - (y - 128) / 1000,
  ];
  let loaded = () => {};
  const ready = new Promise<void>((resolve) => {
    loaded = resolve;
  });
  source.onLoad = loaded;
  source.refresh(256, 256, project);
  await ready;
  source.adoptHeld();
  expect(source.roads.map((r) => r.cls)).toEqual(["P"]);
  expect(source.rail).toHaveLength(1);
  expect(source.cities.map((c) => c.name)).toEqual(["Sample"]);
  expect(source.rivers).toEqual([]);
});
