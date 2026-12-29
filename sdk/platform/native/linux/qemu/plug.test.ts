import { expect, test } from "bun:test";
import { isFrom } from "./plug.ts";

test("an emulator sends as nobody but itself", () => {
  const own = [2, 0, 0, 0, 0, 1];
  const frame = (from: readonly number[], size = 60) => {
    const bytes = new Uint8Array(size);
    bytes.set(from, 6);
    return bytes;
  };
  expect(isFrom(frame(own), own)).toBe(true);
  expect(isFrom(frame([2, 0, 0, 0, 0, 2]), own)).toBe(false);
  expect(isFrom(new Uint8Array(13), own)).toBe(false);
  expect(isFrom(frame(own, 3000), own)).toBe(false);
});
