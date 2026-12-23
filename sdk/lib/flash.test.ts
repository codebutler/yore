import { expect, test } from "bun:test";
import { isSharedObjectValue } from "./flash/internal/kept.ts";

test("only a .sol file's base64 counts as a SharedObject to import", () => {
  const sol = btoa(String.fromCharCode(0x00, 0xbf, 0x00, 0x00, 0x00, 0x20, 0x54, 0x43));
  expect(isSharedObjectValue(sol)).toBe(true);
  expect(isSharedObjectValue("dark")).toBe(false);
  expect(isSharedObjectValue(JSON.stringify({ a: 1 }))).toBe(false);
});
