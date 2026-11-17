import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { applyTiles, encodeTiles } from "../../../platform/desktop-tiles.ts";

function frame(width: number, height: number): CanvasPixels {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

test("tile patches preserve unchanged pixels and update edge tiles", () => {
  const before = frame(129, 130);
  const after = frame(129, 130);
  after.data[(129 * 129 + 128) * 4] = 55;
  after.data[(128 * 129 + 0) * 4 + 2] = 77;
  const patch = encodeTiles(before, after);
  expect(patch).not.toBeNull();
  const result = applyTiles(before, requireFixture(patch, "tiles.test.ts:16: expected patch"));
  expect(result?.data).toEqual(after.data);
  expect(before.data[(129 * 129 + 128) * 4]).toBe(0);
  expect(encodeTiles(after, after)?.length).toBe(0);
});

test("tile decoder rejects truncation, duplicates, and trailing bytes", () => {
  const before = frame(256, 128);
  const after = frame(256, 128);
  after.data[0] = 1;
  after.data[128 * 4] = 2;
  const patch = requireFixture(
    encodeTiles(before, after),
    "tiles.test.ts:27: expected encodeTiles(before, after)",
  );
  expect(applyTiles(before, patch)?.data).toEqual(after.data);
  expect(applyTiles(before, patch.subarray(0, patch.length - 1))).toBeNull();
  const trailing = new Uint8Array(patch.length + 1);
  trailing.set(patch);
  expect(applyTiles(before, trailing)).toBeNull();
  const duplicate = new Uint8Array(patch);
  duplicate[4 + 8 + 128 * 128 * 4 + 1] = 0;
  expect(applyTiles(before, duplicate)).toBeNull();
});
