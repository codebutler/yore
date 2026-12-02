import { expect, test } from "bun:test";
import { guestMemoryMiB } from "./guest-memory.ts";

test("desktops get 2 GiB, small devices less", () => {
  expect(guestMemoryMiB({ deviceMemoryGiB: null, touch: false })).toBe(2048);
  expect(guestMemoryMiB({ deviceMemoryGiB: 8, touch: false })).toBe(2048);
  expect(guestMemoryMiB({ deviceMemoryGiB: 4, touch: false })).toBe(1024);
  expect(guestMemoryMiB({ deviceMemoryGiB: null, touch: true })).toBe(1024);
  expect(guestMemoryMiB({ deviceMemoryGiB: 8, touch: true })).toBe(1024);
  expect(guestMemoryMiB({ deviceMemoryGiB: 2, touch: false })).toBe(512);
  expect(guestMemoryMiB({ deviceMemoryGiB: 0.5, touch: true })).toBe(512);
});
