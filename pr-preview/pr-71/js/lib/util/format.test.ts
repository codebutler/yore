import { test, expect } from "bun:test";
import { formatBytes } from "./format.ts";

test("formatBytes zero", () => {
  expect(formatBytes(0)).toBe("0 B");
});

test("formatBytes bytes", () => {
  expect(formatBytes(1)).toBe("1 B");
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(1023)).toBe("1023 B");
});

test("formatBytes kilobytes", () => {
  expect(formatBytes(1024)).toBe("1.0 KB");
  expect(formatBytes(1536)).toBe("1.5 KB");
  expect(formatBytes(1024 * 1024 - 1)).toBe("1024.0 KB");
});

test("formatBytes megabytes", () => {
  expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
  expect(formatBytes(1024 * 1024 * 2.5)).toBe("2.5 MB");
});

test("formatBytes gigabytes", () => {
  expect(formatBytes(1024 * 1024 * 1024)).toBe("1.00 GB");
  expect(formatBytes(1024 * 1024 * 1024 * 3.5)).toBe("3.50 GB");
});
