// Pure-helper tests for the StuffIt client. isStuffit + macTimeToMillis are
// headless (Blob is available under bun); openStuffit needs a Worker and is
// exercised via Playwright / the wasm-abi test, not here.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isStuffit, macTimeToMillis } from "./index.ts";

function fixtureBlob(name: string) {
  const bytes = readFileSync(new URL(`../../../../test-fixtures/stuffit/${name}`, import.meta.url));
  return new Blob([bytes]);
}

test("isStuffit recognizes classic SIT! and StuffIt 5 banners", async () => {
  expect(await isStuffit(fixtureBlob("classic.sit"))).toBe(true);
  expect(await isStuffit(fixtureBlob("sit5.sit"))).toBe(true);
});

test("isStuffit rejects other containers", async () => {
  expect(await isStuffit(new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])]))).toBe(false); // zip
  expect(await isStuffit(new Blob([new TextEncoder().encode("Rar!\x1a\x07")]))).toBe(false); // rar
  expect(await isStuffit(new Blob([]))).toBe(false);
});

test("macTimeToMillis converts the Mac epoch to the Unix epoch", () => {
  expect(macTimeToMillis(0)).toBe(0); // unset
  // 1904-01-01 in Mac seconds is the offset itself → Unix epoch (0 ms).
  expect(macTimeToMillis(2082844800)).toBe(0);
  // One day later.
  expect(macTimeToMillis(2082844800 + 86400)).toBe(86400 * 1000);
});
