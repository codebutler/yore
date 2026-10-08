import { test, expect } from "bun:test";
import { sha256Hex, verifyBytes, sha256HexOfBlob, verifyBlob } from "./verify.ts";
import { bindWorkerHost } from "../../../platform/worker-host.ts";
import { nativeWorkerHost } from "../../../platform/native/worker-host.ts";

// echo -n "abc" | sha256sum
const ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
// echo -n "" | sha256sum
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

test("sha256Hex of 'abc' matches the known vector", async () => {
  expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(ABC);
});

test("streaming sha256HexOfBlob matches the known 'abc' vector", async () => {
  expect(await sha256HexOfBlob(new Blob([new TextEncoder().encode("abc")]))).toBe(ABC);
});

test("streaming sha256HexOfBlob of an empty blob matches the known vector", async () => {
  expect(await sha256HexOfBlob(new Blob([]))).toBe(EMPTY);
});

test("streaming sha256 agrees with crypto.subtle across many slice boundaries", async () => {
  // A payload several times the slice size, so update() spans many blocks AND
  // many slices — exercises the partial-block carry + final padding paths.
  const data = new Uint8Array(8 * 1024 * 1024 + 12345);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 0xff;
  const expected = await sha256Hex(data);
  const viaBlob = await sha256HexOfBlob(new Blob([data]), { sliceBytes: 1024 * 1024 });
  expect(viaBlob).toBe(expected);
  const release = bindWorkerHost(nativeWorkerHost);
  try {
    expect(await verifyBlob(new Blob([data]), expected.toUpperCase())).toBe(true);
    expect(await verifyBlob(new Blob([data]), "deadbeef")).toBe(false);
  } finally {
    await release();
  }
});

test("verifyBytes is case-insensitive on the expected digest", async () => {
  const b = new TextEncoder().encode("abc");
  expect(await verifyBytes(b, ABC.toUpperCase())).toBe(true);
});

test("verifyBytes rejects a wrong digest", async () => {
  expect(await verifyBytes(new TextEncoder().encode("abc"), "deadbeef")).toBe(false);
});
