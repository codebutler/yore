import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import { DesktopTileEncoder } from "./desktop-tile-encoder.ts";
import { applyTiles } from "./desktop-tiles.ts";
import { inflateTiles } from "./desktop-tile-compression.ts";
import { PNG } from "pngjs";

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
      applyTiles(
        { ...before, data: new Uint8ClampedArray(129 * 129 * 4) },
        requireFixture(patch, "desktop-tile-encoder.test.ts:27: expected patch"),
      )?.data,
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
    expect(
      requireFixture(compressed, "desktop-tile-encoder.test.ts:61: expected compressed").length,
    ).toBeLessThan(requireFixture(patch, "desktop-tile-encoder.test.ts:61: expected patch").length);
    expect(
      await inflateTiles(
        requireFixture(compressed, "desktop-tile-encoder.test.ts:62: expected compressed"),
        requireFixture(patch, "desktop-tile-encoder.test.ts:62: expected patch").length,
      ),
    ).toEqual(patch);
  } finally {
    encoder.close();
  }
});

test("tile worker encodes the compared frame as a lossless PNG keyframe", async () => {
  const encoder = new DesktopTileEncoder();
  const width = 129;
  const height = 130;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = (offset / 4) % 251;
    data[offset + 1] = (offset / 8) % 239;
    data[offset + 2] = 173;
    data[offset + 3] = 255;
  }
  const expected = new Uint8ClampedArray(data);
  try {
    expect(await encoder.encode({ width, height, data })).toBeNull();
    const first = await encoder.encodePng();
    expect(first).toBeInstanceOf(Uint8Array);
    const decoded = PNG.sync.read(
      Buffer.from(requireFixture(first, "desktop-tile-encoder.test.ts:84: expected first")),
    );
    expect([decoded.width, decoded.height]).toEqual([width, height]);
    expect(decoded.data).toEqual(Buffer.from(expected));

    const changed = new Uint8ClampedArray(expected);
    changed.fill(57, 0, 4);
    const changedExpected = new Uint8ClampedArray(changed);
    await encoder.encode({ width, height, data: changed });
    const second = await encoder.encodePng();
    expect(
      PNG.sync.read(
        Buffer.from(requireFixture(second, "desktop-tile-encoder.test.ts:93: expected second")),
      ).data,
    ).toEqual(Buffer.from(changedExpected));
  } finally {
    encoder.close();
  }
});
