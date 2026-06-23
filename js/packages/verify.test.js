import { test, expect } from "bun:test";
import { sha256Hex, verifyBytes } from "./verify.js";

// echo -n "abc" | sha256sum
const ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

test("sha256Hex of 'abc' matches the known vector", async () => {
  expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(ABC);
});

test("verifyBytes is case-insensitive on the expected digest", async () => {
  const b = new TextEncoder().encode("abc");
  expect(await verifyBytes(b, ABC.toUpperCase())).toBe(true);
});

test("verifyBytes rejects a wrong digest", async () => {
  expect(await verifyBytes(new TextEncoder().encode("abc"), "deadbeef")).toBe(false);
});
