import { expect, test } from "bun:test";
import { guestCpuCount, guestMemoryMiB } from "./guest-memory.ts";

test("desktops get 2 GiB, small devices less", () => {
  expect(guestMemoryMiB({ deviceMemoryGiB: null, touch: false })).toBe(2048);
  expect(guestMemoryMiB({ deviceMemoryGiB: 8, touch: false })).toBe(2048);
  expect(guestMemoryMiB({ deviceMemoryGiB: 4, touch: false })).toBe(1024);
  expect(guestMemoryMiB({ deviceMemoryGiB: null, touch: true })).toBe(1024);
  expect(guestMemoryMiB({ deviceMemoryGiB: 8, touch: true })).toBe(1024);
  expect(guestMemoryMiB({ deviceMemoryGiB: 2, touch: false })).toBe(512);
  expect(guestMemoryMiB({ deviceMemoryGiB: 0.5, touch: true })).toBe(512);
});

test("desktops get up to 4 vCPUs, small and touch devices up to 2", () => {
  expect(guestCpuCount({ hardwareConcurrency: 10, deviceMemoryGiB: 8, touch: false })).toBe(4);
  expect(guestCpuCount({ hardwareConcurrency: null, deviceMemoryGiB: null, touch: false })).toBe(4);
  expect(guestCpuCount({ hardwareConcurrency: 2, deviceMemoryGiB: 8, touch: false })).toBe(2);
  expect(guestCpuCount({ hardwareConcurrency: 1, deviceMemoryGiB: 8, touch: false })).toBe(1);
  expect(guestCpuCount({ hardwareConcurrency: 8, deviceMemoryGiB: 8, touch: true })).toBe(2);
  expect(guestCpuCount({ hardwareConcurrency: 8, deviceMemoryGiB: 2, touch: false })).toBe(2);
  expect(guestCpuCount({ hardwareConcurrency: 1, deviceMemoryGiB: 2, touch: true })).toBe(1);
});
