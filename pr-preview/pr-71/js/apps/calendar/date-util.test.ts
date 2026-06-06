import { test, expect } from "bun:test";
import {
  startOfDay, endOfDay, startOfMonth, endOfMonth, addDays, addMonths, addWeeks,
  sameDay, startOfWeek, monthGridDays, formatMonthYear, formatDateLong,
  formatDateShort, formatTime, formatTimeRange, parseDateInput, toDateInput,
  toTimeInput, parseTimeInput,
} from "./date-util.ts";

// Local-time constructor (month 0-indexed) — helpers use local Date setters, so
// expectations are built the same way and stay TZ-agnostic.
const D = (y: number, m: number, d: number, h = 0, mn = 0, s = 0, ms = 0): Date => new Date(y, m, d, h, mn, s, ms);

test("startOfDay / endOfDay clamp the time", () => {
  expect(startOfDay(D(2025, 4, 17, 14, 30)).getTime()).toBe(D(2025, 4, 17, 0, 0, 0, 0).getTime());
  expect(endOfDay(D(2025, 4, 17, 14, 30)).getTime()).toBe(D(2025, 4, 17, 23, 59, 59, 999).getTime());
});

test("startOfMonth / endOfMonth bracket the month", () => {
  expect(startOfMonth(D(2025, 1, 14, 9)).getTime()).toBe(D(2025, 1, 1, 0, 0, 0, 0).getTime()); // Feb 1
  expect(endOfMonth(D(2025, 1, 14)).getTime()).toBe(D(2025, 1, 28, 23, 59, 59, 999).getTime()); // Feb 28 2025 (non-leap)
  expect(endOfMonth(D(2024, 1, 10)).getTime()).toBe(D(2024, 1, 29, 23, 59, 59, 999).getTime()); // Feb 29 2024 (leap)
});

test("addDays handles month/year rollover (negative too)", () => {
  expect(addDays(D(2025, 0, 31), 1).getTime()).toBe(D(2025, 1, 1).getTime());
  expect(addDays(D(2025, 0, 1), -1).getTime()).toBe(D(2024, 11, 31).getTime());
});

test("addMonths returns the 1st of the target month (navigation helper — drops the day)", () => {
  expect(addMonths(D(2025, 0, 31), 1).getTime()).toBe(D(2025, 1, 1).getTime()); // Jan 31 + 1 → Feb 1 (no Mar-3 overflow)
  expect(addMonths(D(2025, 11, 15), 1).getTime()).toBe(D(2026, 0, 1).getTime()); // Dec 15 + 1 → Jan 1 next year (day dropped)
  expect(addMonths(D(2025, 2, 10), -1).getTime()).toBe(D(2025, 1, 1).getTime()); // Mar 10 − 1 → Feb 1
});

test("addWeeks = 7-day steps", () => {
  expect(addWeeks(D(2025, 4, 1), 2).getTime()).toBe(D(2025, 4, 15).getTime());
});

test("sameDay ignores the time component", () => {
  expect(sameDay(D(2025, 4, 17, 1), D(2025, 4, 17, 23))).toBe(true);
  expect(sameDay(D(2025, 4, 17), D(2025, 4, 18))).toBe(false);
  expect(sameDay(D(2025, 4, 17), D(2024, 4, 17))).toBe(false);
});

test("startOfWeek snaps back to Sunday midnight", () => {
  // 2025-05-14 is a Wednesday → Sunday is 2025-05-11.
  const sow = startOfWeek(D(2025, 4, 14, 16));
  expect(sow.getDay()).toBe(0);
  expect(sow.getTime()).toBe(D(2025, 4, 11, 0, 0, 0, 0).getTime());
});

test("monthGridDays is 42 days starting on a Sunday on/before the 1st", () => {
  const grid = monthGridDays(D(2025, 4, 20)); // May 2025; May 1 is a Thursday → grid starts Sun Apr 27
  expect(grid).toHaveLength(42);
  expect(grid[0].getDay()).toBe(0);
  expect(grid[0].getTime()).toBe(D(2025, 3, 27, 0, 0, 0, 0).getTime());
  expect(grid[41].getTime()).toBe(addDays(grid[0], 41).getTime());
});

test("format helpers (locale-agnostic)", () => {
  expect(formatMonthYear(D(2025, 4, 1))).toBe("May 2025");
  expect(formatDateLong(D(2025, 4, 17))).toBe("Sat, May 17, 2025");
  expect(formatDateShort(D(2025, 4, 7))).toBe("5/7");
});

test("formatTime is 12-hour with AM/PM (midnight and noon edges)", () => {
  expect(formatTime(D(2025, 0, 1, 9, 5))).toBe("9:05 AM");
  expect(formatTime(D(2025, 0, 1, 0, 0))).toBe("12:00 AM");
  expect(formatTime(D(2025, 0, 1, 12, 0))).toBe("12:00 PM");
  expect(formatTime(D(2025, 0, 1, 13, 30))).toBe("1:30 PM");
});

test("formatTimeRange: All day vs en-dash range", () => {
  expect(formatTimeRange(D(2025, 0, 1, 9), D(2025, 0, 1, 10), true)).toBe("All day");
  expect(formatTimeRange(D(2025, 0, 1, 9), D(2025, 0, 1, 10), false)).toBe("9:00 AM – 10:00 AM");
});

test("date <input> round-trips: parseDateInput / toDateInput", () => {
  expect(parseDateInput("2025-05-17")?.getTime()).toBe(D(2025, 4, 17, 0, 0, 0, 0).getTime());
  expect(parseDateInput("")).toBeNull();
  expect(parseDateInput("garbage")).toBeNull();
  expect(toDateInput(D(2025, 4, 7))).toBe("2025-05-07");
});

test("time <input> round-trips: toTimeInput / parseTimeInput", () => {
  expect(toTimeInput(D(2025, 0, 1, 9, 5))).toBe("09:05");
  expect(toTimeInput(D(2025, 0, 1, 13, 0))).toBe("13:00");
  expect(parseTimeInput("09:05")).toEqual([9, 5]);
  expect(parseTimeInput("")).toEqual([0, 0]);
});
