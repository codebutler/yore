import { required as requiredFixtureValue } from "../../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { PNG } from "pngjs";
import { rgbaToDataUrl } from "./icon-encode.ts";
import { buildResourceFork } from "./classic-mac/resource-fork.ts";
import { decodeIconFamily } from "./classic-mac/mac-icons.ts";
import { decodeIconImage } from "./pe-icons/pe-resources.ts";

async function roundTrip(rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) {
  const original = rgba.slice();
  const url = await rgbaToDataUrl(rgba, width, height);
  expect(url).toStartWith("data:image/png;base64,");
  const decoded = PNG.sync.read(
    Buffer.from(
      requiredFixtureValue(
        requiredFixtureValue(url, "Expected fixture value in icon-encode.test.ts").split(",")[1],
        "Expected fixture value in icon-encode.test.ts",
      ),
      "base64",
    ),
  );
  expect([decoded.width, decoded.height]).toEqual([width, height]);
  expect(decoded.data).toEqual(Buffer.from(original));
  expect(rgba).toEqual(original);
}

test("real classic Mac icon decoder output retains its color and split transparency", async () => {
  const mask = new Uint8Array(256);
  mask.fill(255, 0, 192);
  const icon = requiredFixtureValue(
    decodeIconFamily(
      buildResourceFork([
        { type: "ICN#", id: 128, bytes: mask },
        { type: "icl8", id: 128, bytes: new Uint8Array(1024).fill(5) },
      ]),
      128,
    ),
    "Expected fixture value in icon-encode.test.ts",
  );
  expect(icon.rgba[3]).toBe(255);
  expect(icon.rgba[31 * 32 * 4 + 3]).toBe(0);
  await roundTrip(icon.rgba, icon.size, icon.size);
});

test("real ICO decoder output retains partial alpha and exact straight RGBA", async () => {
  const width = 16,
    height = 16,
    dib = new Uint8Array(40 + width * height * 4 + 4 * height);
  const view = new DataView(dib.buffer);
  view.setUint32(0, 40, true);
  view.setInt32(4, width, true);
  view.setInt32(8, height * 2, true);
  view.setUint16(12, 1, true);
  view.setUint16(14, 32, true);
  for (let i = 0; i < width * height; i++)
    dib.set(
      [
        i % 256,
        67,
        219,
        requiredFixtureValue(
          [0, 1, 63, 127, 128, 192, 254, 255][i % 8],
          "Expected fixture value in icon-encode.test.ts",
        ),
      ],
      40 + i * 4,
    );
  const decoded = decodeIconImage(dib);
  if (!decoded || !("image" in decoded)) throw new Error("Expected decoded ICO pixels");
  expect(
    [...new Set(decoded.image.rgba.filter((_, i) => i % 4 === 3))].sort((a, b) => a - b),
  ).toEqual([0, 1, 63, 127, 128, 192, 254, 255]);
  await roundTrip(decoded.image.rgba, width, height);
});

test("the maximum accepted icon preserves every gradient pixel", async () => {
  const rgba = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) rgba.set([i % 256, (i >>> 8) % 256, 97, i % 256], i * 4);
  await roundTrip(rgba, 256, 256);
});

test("malformed or out-of-decoder-bound icons return null", async () => {
  const invalid: readonly (readonly [number, number, number])[] = [
    [0, 0, 0],
    [-1, 1, 4],
    [1.5, 1, 4],
    [NaN, 1, 4],
    [Infinity, 1, 4],
    [1, 1, 3],
    [257, 1, 1028],
    [1, 257, 1028],
  ];
  for (const [width, height, length] of invalid)
    expect(await rgbaToDataUrl(new Uint8ClampedArray(length), width, height)).toBeNull();
});

test("a valid image without a bound compression host rejects explicitly", async () => {
  const entry = new URL("./icon-encode.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    const {rgbaToDataUrl}=await import(${JSON.stringify(entry)});
    const assert=(await import("node:assert/strict")).default;
    assert.equal(await rgbaToDataUrl(new Uint8ClampedArray(0),0,0),null);
    await assert.rejects(rgbaToDataUrl(new Uint8ClampedArray([1,2,3,255]),1,1),/unavailable: compression host/);
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(status).toBe(0);
});
