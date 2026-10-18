import { expect, test } from "bun:test";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import { DesktopTileEncoder } from "./desktop-tile-encoder.ts";
import { applyTiles } from "./desktop-tiles.ts";
import { inflateTiles } from "./desktop-tile-compression.ts";

test("tile worker preserves its base across frames and transfers an exact patch", async () => {
  const encoder = new DesktopTileEncoder();
  const before: CanvasPixels = {
    width: 129,
    height: 129,
    data: new Uint8ClampedArray(129 * 129 * 4),
  };
  const after: CanvasPixels = {
    width: 129,
    height: 129,
    data: new Uint8ClampedArray(129 * 129 * 4),
  };
  after.data[after.data.length - 1] = 255;
  const expected = new Uint8ClampedArray(after.data);
  try {
    expect(await encoder.encode(before)).toBeNull();
    const patch = await encoder.encode(after);
    expect(patch).toBeInstanceOf(Uint8Array);
    expect(
      applyTiles({ ...before, data: new Uint8ClampedArray(129 * 129 * 4) }, patch!)?.data,
    ).toEqual(expected);
    expect(
      (await encoder.encode({ ...after, data: new Uint8ClampedArray(expected) }))?.length,
    ).toBe(0);
  } finally {
    encoder.close();
  }
});

test("closing an encoder settles a frame waiting on its worker", async () => {
  const encoder = new DesktopTileEncoder();
  const pending = encoder.encode({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
  encoder.close();
  expect(await pending).toBeNull();
});

test("tile worker compresses repetitive deltas without changing their pixels", async () => {
  const encoder = new DesktopTileEncoder();
  const before: CanvasPixels = {
    width: 128,
    height: 128,
    data: new Uint8ClampedArray(128 * 128 * 4),
  };
  const after: CanvasPixels = {
    ...before,
    data: new Uint8ClampedArray(128 * 128 * 4).fill(255),
  };
  try {
    expect(await encoder.encode(before, true)).toBeNull();
    const patch = await encoder.encode(after, true);
    const compressed = encoder.compressed;
    expect(patch).toBeInstanceOf(Uint8Array);
    expect(compressed).toBeInstanceOf(Uint8Array);
    expect(compressed!.length).toBeLessThan(patch!.length);
    expect(await inflateTiles(compressed!, patch!.length)).toEqual(patch);
  } finally {
    encoder.close();
  }
});
