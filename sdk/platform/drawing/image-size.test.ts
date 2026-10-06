import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { imageSize } from "./image-size.ts";

test("a PNG's and a GIF's size come from their headers", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47], 0);
  png.set([0, 0, 1, 0x2c, 0, 0, 0, 0xc8], 16);
  expect(imageSize(png)).toEqual({ width: 300, height: 200 });
  const gif = new TextEncoder().encode("GIF89a");
  const g = new Uint8Array(10);
  g.set(gif);
  g.set([0x40, 0x01, 0xf0, 0x00], 6);
  expect(imageSize(g)).toEqual({ width: 320, height: 240 });
});

test("real images read their size: PNG, WebP", () => {
  const read = (path: string) =>
    new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url)));
  for (const path of [
    "blog/assets/2026-07-08-resurrecting-macintalk/voice-picker.png",
    "img/level.webp",
    "img/comity.webp",
  ]) {
    const size = imageSize(read(path));
    expect(size?.width).toBeGreaterThan(0);
    expect(size?.height).toBeGreaterThan(0);
  }
});

test("bytes that are not an image have no size", () => {
  expect(imageSize(new TextEncoder().encode("hello, world"))).toBeNull();
});
