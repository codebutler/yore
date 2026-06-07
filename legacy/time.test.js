import { test, expect, afterEach } from "bun:test";
import { now, yyyymmdd, setMockNow, clearMockNow, isClockMocked } from "./time.js";

afterEach(() => clearMockNow());

test("live clock pins the year to 2003 and is not mocked by default", () => {
  expect(isClockMocked()).toBe(false);
  expect(now().getFullYear()).toBe(2003);
});

test("setMockNow freezes now() to the exact instant", () => {
  const t = Date.parse("2003-06-15T10:10:30Z");
  setMockNow(t);
  expect(isClockMocked()).toBe(true);
  expect(now().getTime()).toBe(t);
  // frozen → repeated reads are identical (deterministic for tests/visual gate)
  expect(now().getTime()).toBe(now().getTime());
});

test("yyyymmdd follows the frozen instant", () => {
  setMockNow(Date.parse("2003-06-15T10:10:30Z"));
  expect(yyyymmdd()).toBe("20030615");
});

test("clearMockNow (and setMockNow(null)) resume the live pinned clock", () => {
  setMockNow(Date.parse("2003-06-15T10:10:30Z"));
  clearMockNow();
  expect(isClockMocked()).toBe(false);
  expect(now().getFullYear()).toBe(2003);

  setMockNow(123456789);
  expect(isClockMocked()).toBe(true);
  setMockNow(null);
  expect(isClockMocked()).toBe(false);
});
