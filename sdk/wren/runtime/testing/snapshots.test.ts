import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { afterAll, expect, test } from "bun:test";
import { createRasterizer, type RasterImage } from "../../../platform/drawing/raster.ts";
import {
  checkSnapshotName,
  matchSnapshot,
  snapshotResourceName,
  type SnapshotStore,
} from "./snapshots.ts";

const raster = createRasterizer();
afterAll(() => {
  raster.dispose();
});

/** A store over a Map, as bun tests keep snapshots. */
function mapStore(map = new Map<string, Uint8Array>()): SnapshotStore & {
  map: Map<string, Uint8Array>;
} {
  return {
    map,
    read: (name) => fixturePromise(() => map.get(name) ?? null),
    write: (name, png) => fixturePromise(() => void map.set(name, png)),
  };
}

/** A width × height image of one opaque colour. */
function solid(width: number, height: number, rgb = [10, 20, 30]): RasterImage {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...rgb, 255], i);
  return { width, height, rgba };
}

test("comparing asks the rasterizer for the difference (its worker walks the pixels)", async () => {
  const store = mapStore();
  await matchSnapshot(store, raster, "board", solid(4, 3));
  let asked = 0;
  const counting = {
    ...raster,
    diff: (a: RasterImage, b: RasterImage) => {
      asked++;
      return raster.diff(a, b);
    },
  };
  await matchSnapshot(store, counting, "board", solid(4, 3));
  expect(asked).toBe(1);
});

test("a first snapshot is written and new; the same image again matches", async () => {
  const store = mapStore();
  const first = await matchSnapshot(store, raster, "board", solid(4, 3));
  expect(first.status).toBe("new");
  expect(first.differing).toBe(0);
  expect(first.expected).toBeNull();
  expect(first.diff).toBeNull();
  expect(first.actual).toMatchObject({ width: 4, height: 3 });
  expect(store.map.get("board")).toEqual(first.actual.png);
  const again = await matchSnapshot(store, raster, "board", solid(4, 3));
  expect(again.status).toBe("match");
  expect(again.differing).toBe(0);
});

test("a changed pixel is different: three images, nothing written", async () => {
  const store = mapStore();
  await matchSnapshot(store, raster, "board", solid(4, 3));
  const stored = store.map.get("board");
  const changed = solid(4, 3);
  changed.rgba[0] = 200;
  const out = await matchSnapshot(store, raster, "board", changed);
  expect(out.status).toBe("different");
  expect(out.differing).toBe(1);
  expect(out.expected).toMatchObject({ width: 4, height: 3 });
  expect(requireFixture(out.expected, "snapshots.test.ts:67: expected out.expected").rgba[0]).toBe(
    10,
  );
  expect(out.actual.rgba[0]).toBe(200);
  expect(out.diff).toMatchObject({ width: 4, height: 3 });
  expect([
    ...requireFixture(out.diff, "snapshots.test.ts:70: expected out.diff").rgba.subarray(0, 4),
  ]).toEqual([255, 0, 0, 255]);
  // The changed areas come with the difference (the raster worker found them).
  expect(out.regions).toEqual([{ x: 0, y: 0, width: 4, height: 3 }]);
  // Each image carries its PNG too (what Accept stores, the review shows).
  for (const image of [
    requireFixture(out.expected, "snapshots.test.ts:74: expected out.expected"),
    out.actual,
    requireFixture(out.diff, "snapshots.test.ts:74: expected out.diff"),
  ])
    expect([...image.png.subarray(0, 4)]).toEqual([137, 80, 78, 71]);
  expect(store.map.get("board")).toBe(stored);
  expect(store.map.size).toBe(1);
});

test("a different size is different with no diff and nothing written", async () => {
  const store = mapStore();
  await matchSnapshot(store, raster, "board", solid(4, 3));
  const out = await matchSnapshot(store, raster, "board", solid(5, 3));
  expect(out.status).toBe("different");
  expect(out.differing).toBe(0);
  expect(out.diff).toBeNull();
  expect(out.regions).toEqual([]);
  expect(out.expected).toMatchObject({ width: 4, height: 3 });
  expect(out.actual).toMatchObject({ width: 5, height: 3 });
});

test("a snapshot's resource is snapshots/<name>.png; names are file names", () => {
  expect(snapshotResourceName("empty board")).toBe("snapshots/empty board.png");
  expect(checkSnapshotName("empty board")).toBe("empty board");
  for (const bad of ["../x", "a/b", "a\\b", "", ".", "..", "tab\there"])
    expect(() => checkSnapshotName(bad)).toThrow(
      `Snapshot names are file names: ${JSON.stringify(bad)} is not one.`,
    );
  expect(() => snapshotResourceName("a/b")).toThrow("Snapshot names are file names");
});
