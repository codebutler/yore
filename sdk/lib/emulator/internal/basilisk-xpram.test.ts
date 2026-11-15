import { expect, test } from "bun:test";
import {
  XPRAM_BYTES,
  XPRAM_PATH,
  applyPramReport,
  factoryXpram,
  isXpramImage,
  sameBytes,
} from "./basilisk-xpram.ts";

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

test("the factory image is the engine's defaults with AppleTalk on port B", () => {
  const x = factoryXpram();
  // Signed, so the engine keeps it instead of loading its own defaults.
  expect(isXpramImage(x)).toBe(true);
  // main.cpp's default table (macemu b8f4eb88), byte for byte.
  expect([x[0x01], x[0x08], x[0x09], x[0x0a], x[0x0b]]).toEqual([0x80, 0x13, 0x88, 0x00, 0xcc]);
  expect([x[0x10], x[0x11], x[0x14], x[0x15], x[0x16], x[0x17]]).toEqual([
    0xa8, 0x00, 0xcc, 0x0a, 0xcc, 0x0a,
  ]);
  expect([x[0x1c], x[0x1d], x[0x1e], x[0x1f], x[0x76], x[0x77]]).toEqual([
    0x00, 0x02, 0x63, 0x00, 0x00, 0x01,
  ]);
  // SPConfig as the Chooser writes it for Active (0x21) — not the engine's
  // `appletalk` pref's 0x20, which the guest turned into Inactive.
  expect(x[0x13]).toBe(0x21);
  expect(x[0x12]).toBe(0x01);
  expect([x[0xbd], x[0xbe], x[0xde]]).toEqual([0x01, 0x2a, 0xff]);
  // A fresh copy each time: a caller may keep and mutate it.
  x[0x13] = 0x22;
  expect(factoryXpram()[0x13]).toBe(0x21);
});

test("the factory image carries a node hint at 0x12, only in the user range", () => {
  expect(factoryXpram({ nodeHint: 42 })[0x12]).toBe(42);
  expect(factoryXpram({ nodeHint: 253 })[0x12]).toBe(253);
  for (const bad of [0, 254, 255, -1, 1.5, 300])
    expect(factoryXpram({ nodeHint: bad })[0x12]).toBe(1);
  // Nothing else moves.
  const a = factoryXpram();
  const b = factoryXpram({ nodeHint: 42 });
  for (let i = 0; i < a.length; i++) if (i !== 0x12) expect(b[i]).toBe(a[i]!);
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

test("the engine's PRAM report moves one byte per line", () => {
  const x = signed();
  x[0x13] = 0x22;
  expect(applyPramReport(x, "PRAM[13] changed from 22 to 21")).toBe(true);
  expect(x[0x13]).toBe(0x21);
  expect(applyPramReport(x, "PRAM[7d] changed from 00 to 09\n")).toBe(true);
  expect(x[0x7d]).toBe(0x09);
  expect(applyPramReport(x, "PRAM[0] changed from 00 to a8")).toBe(true);
  expect(x[0]).toBe(0xa8);
});

test("other engine output leaves the image alone", () => {
  const x = signed();
  const before = x.slice();
  expect(applyPramReport(x, "Basilisk II V1.0 by Christian Bauer et al.")).toBe(false);
  expect(applyPramReport(x, "PRAM[13] changed from 2 to 21")).toBe(false);
  expect(applyPramReport(x, "PRAM[113] changed from 22 to 21")).toBe(false);
  expect(sameBytes(x, before)).toBe(true);
});
