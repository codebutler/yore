import { expect, test } from "bun:test";
import { DesktopTileDecoder } from "./desktop-tile-decoder.ts";
import { encodeTiles } from "./desktop-tiles.ts";
import { deflateTiles, inflateTiles } from "./desktop-tile-compression.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

test("tile decoder preserves exact pixels across a keyframe, deltas, and a reset", async () => {
  const width = 129;
  const height = 129;
  const frame = (corner: number, origin: number): CanvasPixels => {
    const data = new Uint8ClampedArray(width * height * 4);
    data[0] = origin;
    data[data.length - 1] = corner;
    return { width, height, data };
  };
  const first = frame(0, 0);
  const second = frame(255, 0);
  const third = frame(255, 123);
  const decoder = new DesktopTileDecoder();
  try {
    decoder.reset(first);
    expect((await decoder.apply(encodeTiles(first, second)!))?.data).toEqual(second.data);
    expect((await decoder.apply(encodeTiles(second, third)!))?.data).toEqual(third.data);
    expect(await decoder.apply(new Uint8Array([0, 0, 0, 1]))).toBeNull();
    decoder.reset(second);
    expect((await decoder.apply(encodeTiles(second, third)!))?.data).toEqual(third.data);
  } finally {
    decoder.close();
  }
});

test("closing a tile decoder settles in-flight work", async () => {
  const decoder = new DesktopTileDecoder();
  const first: CanvasPixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  decoder.reset(first);
  const next: CanvasPixels = { ...first, data: new Uint8ClampedArray([1, 2, 3, 4]) };
  const pending = decoder.apply(encodeTiles(first, next)!);
  decoder.close();
  expect(await pending).toBeNull();
});

test("compressed tile updates decode exactly and reject oversized output", async () => {
  const first: CanvasPixels = {
    width: 128,
    height: 128,
    data: new Uint8ClampedArray(128 * 128 * 4),
  };
  const second: CanvasPixels = {
    ...first,
    data: new Uint8ClampedArray(128 * 128 * 4).fill(77),
  };
  const raw = encodeTiles(first, second)!;
  const compressed = await deflateTiles(raw);
  expect(compressed).toBeInstanceOf(Uint8Array);
  const decoder = new DesktopTileDecoder();
  try {
    decoder.reset(first);
    expect((await decoder.apply(compressed!, "tiles-deflate"))?.data).toEqual(second.data);
    expect(await inflateTiles(compressed!, raw.length - 1)).toBeNull();
  } finally {
    decoder.close();
  }
});
