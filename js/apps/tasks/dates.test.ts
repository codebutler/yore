import { test, expect } from "bun:test";
import { toDateStr, parseDateStr, addDays, dayDiff, formatDue, dueClass } from "./dates.ts";

test("toDateStr / parseDateStr round-trip at local midnight", () => {
  const d = new Date(2003, 5, 5); // Jun 5 2003 (pinned year)
  expect(toDateStr(d)).toBe("2003-06-05");
  const p = parseDateStr("2003-06-05");
  expect(p?.getFullYear()).toBe(2003);
  expect(p?.getMonth()).toBe(5);
  expect(p?.getDate()).toBe(5);
  expect(parseDateStr("nope")).toBeNull();
  expect(parseDateStr(null)).toBeNull();
});

test("addDays + dayDiff", () => {
  const base = new Date(2003, 5, 5);
  expect(toDateStr(addDays(base, 1))).toBe("2003-06-06");
  expect(toDateStr(addDays(base, 7))).toBe("2003-06-12");
  expect(dayDiff("2003-06-06", "2003-06-05")).toBe(1);
  expect(dayDiff("2003-06-04", "2003-06-05")).toBe(-1);
  expect(Number.isNaN(dayDiff("bad", "2003-06-05"))).toBe(true);
});

test("formatDue relative labels", () => {
  const today = "2003-06-05"; // a Thursday
  expect(formatDue("2003-06-05", today)).toBe("Today");
  expect(formatDue("2003-06-06", today)).toBe("Tomorrow");
  expect(formatDue("2003-06-04", today)).toBe("Yesterday");
  expect(formatDue("2003-06-08", today)).toBe("Sun"); // 3 days out → weekday
  expect(formatDue("2003-07-20", today)).toBe("Jul 20"); // far → month/day
  expect(formatDue("2004-01-02", today)).toBe("Jan 2, 2004"); // other year
  expect(formatDue("", today)).toBe("");
});

test("dueClass tints overdue / today only", () => {
  const today = "2003-06-05";
  expect(dueClass("2003-06-04", today)).toBe("is-overdue");
  expect(dueClass("2003-06-05", today)).toBe("is-today");
  expect(dueClass("2003-06-06", today)).toBe(""); // future → no tint
  expect(dueClass("bad", today)).toBe("");
});
