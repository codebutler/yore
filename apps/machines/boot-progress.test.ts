import { test, expect } from "bun:test";
import { formatBootProgress } from "./boot-progress.ts";

test("percentage when the total length is known", () => {
  expect(formatBootProgress({ loaded: 45, total: 100, fileName: "linux.iso" })).toBe(
    "downloading linux.iso — 45%",
  );
});

test("floors the percentage and clamps to 0..100", () => {
  expect(formatBootProgress({ loaded: 999, total: 1000 })).toBe("downloading OS image — 99%");
  expect(formatBootProgress({ loaded: 2000, total: 1000, fileName: "x" })).toBe(
    "downloading x — 100%",
  );
});

test("falls back to a running MB count when the length is unknown", () => {
  expect(formatBootProgress({ loaded: 5 * 1048576, fileName: "disk.img" })).toBe(
    "downloading disk.img — 5.0 MB",
  );
});

test("defaults the asset name and handles a zero total", () => {
  expect(formatBootProgress({ loaded: 0, total: 0 })).toBe("downloading OS image — 0.0 MB");
});
