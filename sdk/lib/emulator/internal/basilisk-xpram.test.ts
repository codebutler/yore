import { expect, test } from "bun:test";
import { XPRAM_BYTES, XPRAM_PATH, isXpramImage, sameBytes } from "./basilisk-xpram.ts";

function signed(): Uint8Array {
  const b = new Uint8Array(XPRAM_BYTES);
  b.set([0x4e, 0x75, 0x4d, 0x63], 0x0c); // "NuMc"
  return b;
}

test("the engine's file is $HOME/.basilisk_ii_xpram under Emscripten's HOME", () => {
  expect(XPRAM_PATH).toBe("/home/web_user/.basilisk_ii_xpram");
});

test("only a whole image with the NuMc signature is kept", () => {
  expect(isXpramImage(signed())).toBe(true);
  // The engine would replace an unsigned image with its defaults anyway.
  expect(isXpramImage(new Uint8Array(XPRAM_BYTES))).toBe(false);
  expect(isXpramImage(signed().subarray(0, 128))).toBe(false);
  expect(isXpramImage(null)).toBe(false);
  expect(isXpramImage(undefined)).toBe(false);
});

test("sameBytes tells a rewrite with new contents from the same bytes", () => {
  const a = signed();
  const b = signed();
  expect(sameBytes(a, b)).toBe(true);
  b[0x13] = 0x21;
  expect(sameBytes(a, b)).toBe(false);
  expect(sameBytes(a, null)).toBe(false);
  expect(sameBytes(null, null)).toBe(true);
});
