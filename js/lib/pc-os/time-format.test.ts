import { describe, test, expect } from "bun:test";
import { formatTime, formatDate, formatMonthYear } from "./time-format.ts";

// Deterministic epoch-ms values built from local-time Date constructors so the
// tests don't depend on a pinned TZ env var — Intl resolves them the same way
// the host would in production.
const ms = (y: number, mo: number, d: number, h: number, mi: number, s = 0): number =>
  new Date(y, mo, d, h, mi, s).getTime();

describe("formatTime", () => {
  test("formats 3:05 PM", () => {
    expect(formatTime(ms(2003, 0, 2, 15, 5))).toBe("3:05 PM");
  });

  test("formats 9:30 AM", () => {
    expect(formatTime(ms(2003, 0, 2, 9, 30))).toBe("9:30 AM");
  });

  test("formats midnight as 12:00 AM", () => {
    expect(formatTime(ms(2003, 0, 2, 0, 0))).toBe("12:00 AM");
  });

  test("formats noon as 12:00 PM", () => {
    expect(formatTime(ms(2003, 0, 2, 12, 0))).toBe("12:00 PM");
  });

  test("includes seconds when opts.seconds is true", () => {
    expect(formatTime(ms(2003, 0, 2, 15, 5, 9), { seconds: true })).toBe("3:05:09 PM");
  });
});

describe("formatDate", () => {
  test("formats without comma by default", () => {
    // January is month index 0; day 2; year 2003.
    expect(formatDate(ms(2003, 0, 2, 12, 0))).toBe("Jan 2 2003");
  });

  test("formats with comma when opts.comma is true", () => {
    expect(formatDate(ms(2003, 0, 2, 12, 0), { comma: true })).toBe("Jan 2, 2003");
  });
});

describe("formatMonthYear", () => {
  test("formats January 2003", () => {
    expect(formatMonthYear(ms(2003, 0, 15, 12, 0))).toBe("January 2003");
  });
});
