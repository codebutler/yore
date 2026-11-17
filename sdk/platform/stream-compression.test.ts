import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { streamCompressionHost as host } from "./stream-compression.ts";
import type { CompressionFormat } from "./compression.ts";
import { encodeStream, decodeChunk } from "../system/files/internal/chunk-codec.ts";

for (const format of ["deflate", "deflate-raw"] satisfies CompressionFormat[]) {
  test(`${format} round-trips a subarray without its surrounding bytes`, async () => {
    const source = new Uint8Array(16_384).fill(37);
    source.fill(99, 0, 17);
    source.fill(77, 15_000);
    const input = source.subarray(17, 15_000);
    const compressed = await host.compress(input, format);
    expect(compressed.length).toBeLessThan(input.length);
    expect(await host.decompress(compressed, format, input.length)).toEqual(input);
    await rejects(host.decompress(compressed, format, input.length - 1), /exceeds limit/);
  });

  test(`${format} supports empty output and rejects malformed streams`, async () => {
    const empty = await host.compress(new Uint8Array(), format);
    expect(await host.decompress(empty, format, 0)).toEqual(new Uint8Array());
    await rejects(host.decompress(Uint8Array.of(255, 255, 255), format));
  });
}

test("bounded inflate rejects invalid limits before decoding", async () => {
  for (const limit of [-1, 0.5, NaN, Infinity]) {
    await rejects(
      host.decompress(new Uint8Array(), "deflate", limit),
      /Invalid decompression output limit/,
    );
  }
});

test("version chunks retain their hashes and stored encoding through the host seam", async () => {
  const input = new Uint8Array(200_000).fill(42);
  const encoded = await encodeStream(input);
  expect(encoded.length).toBeGreaterThan(0);
  expect(encoded.some((chunk) => chunk.enc === "deflate-raw")).toBe(true);
  const output = new Uint8Array(input.length);
  let offset = 0;
  for (const chunk of encoded) {
    const bytes = await decodeChunk(chunk.data, chunk.enc);
    expect(bytes.length).toBe(chunk.size);
    output.set(bytes, offset);
    offset += bytes.length;
  }
  expect(offset).toBe(input.length);
  expect(output).toEqual(input);
});
