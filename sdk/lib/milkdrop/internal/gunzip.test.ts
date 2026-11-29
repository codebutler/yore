import { expect, test } from "bun:test";
import { gunzip } from "./gunzip.ts";

const sample = new TextEncoder().encode("MilkDrop ".repeat(5000));

const buffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

test("gunzip restores the bytes into a buffer of exactly their size", async () => {
  const out = await gunzip(buffer(Bun.gzipSync(sample)));
  expect(out).toEqual(sample);
  expect(out.buffer.byteLength).toBe(sample.length);
});

test("a corrupt footer is an error, never a short read", async () => {
  const gz = Bun.gzipSync(sample);
  const lying = gz.slice();
  new DataView(lying.buffer).setUint32(lying.length - 4, 3, true);
  // DecompressionStream checks ISIZE itself.
  {
    expect(gunzip(buffer(lying))).rejects.toThrow();
    await Promise.resolve();
  }
});

test("an empty member gives no bytes", async () => {
  expect(await gunzip(buffer(Bun.gzipSync(new Uint8Array(0))))).toEqual(new Uint8Array(0));
});

test("gunzip reads a view into a larger buffer", async () => {
  const gz = Bun.gzipSync(sample);
  const roomy = new Uint8Array(gz.length + 100);
  roomy.set(gz, 10);
  expect(await gunzip(roomy.subarray(10, 10 + gz.length))).toEqual(sample);
});
