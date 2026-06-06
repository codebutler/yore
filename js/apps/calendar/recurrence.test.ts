import { test, expect } from "bun:test";
import { expandEvents, type CalendarEvent } from "./recurrence.ts";

// Local-time constructor (month 0-indexed) — the engine iterates with local
// Date setters, so tests stay TZ-agnostic by building expectations the same way.
const ms = (y: number, m: number, d: number, h = 0, mn = 0): number => new Date(y, m, d, h, mn, 0, 0).getTime();
const starts = (insts: { dtStart: number }[]): number[] => insts.map((i) => i.dtStart);

test("non-recurring: included only when it overlaps the window", () => {
  const ev: CalendarEvent = { id: "a", dtStart: ms(2025, 5, 10, 9), dtEnd: ms(2025, 5, 10, 10) };
  const inside = expandEvents([ev], { start: ms(2025, 5, 1), end: ms(2025, 6, 1) });
  expect(inside).toHaveLength(1);
  expect(inside[0].parentId).toBe("a");
  expect(inside[0].originalStart).toBe(ev.dtStart);
  expect(inside[0].isException).toBe(false);
  expect(expandEvents([ev], { start: ms(2025, 6, 1), end: ms(2025, 7, 1) })).toHaveLength(0);
});

test("WEEKLY without byday: every week on the seed weekday, count-limited", () => {
  const ev: CalendarEvent = { id: "w", dtStart: ms(2025, 5, 4, 9), dtEnd: ms(2025, 5, 4, 10), recur: { freq: "WEEKLY", count: 3 } };
  const out = expandEvents([ev], { start: ms(2025, 5, 1), end: ms(2025, 6, 15) });
  expect(starts(out)).toEqual([ms(2025, 5, 4, 9), ms(2025, 5, 11, 9), ms(2025, 5, 18, 9)]);
});

test("WEEKLY with byday MO/WE/FR: emits each listed weekday within the window", () => {
  const ev: CalendarEvent = { id: "w", dtStart: ms(2025, 5, 2, 8), dtEnd: ms(2025, 5, 2, 9), recur: { freq: "WEEKLY", byday: ["MO", "WE", "FR"] } };
  const out = expandEvents([ev], { start: ms(2025, 5, 2), end: ms(2025, 5, 7) }); // Mon 06-02 .. Sat 06-07
  expect(starts(out)).toEqual([ms(2025, 5, 2, 8), ms(2025, 5, 4, 8), ms(2025, 5, 6, 8)]);
});

test("WEEKLY interval=2: biweekly", () => {
  const ev: CalendarEvent = { id: "w", dtStart: ms(2025, 5, 4, 9), dtEnd: ms(2025, 5, 4, 10), recur: { freq: "WEEKLY", interval: 2, count: 3 } };
  const out = expandEvents([ev], { start: ms(2025, 5, 1), end: ms(2025, 7, 15) });
  expect(starts(out)).toEqual([ms(2025, 5, 4, 9), ms(2025, 5, 18, 9), ms(2025, 6, 2, 9)]);
});

test("MONTHLY default day, count-limited", () => {
  const ev: CalendarEvent = { id: "m", dtStart: ms(2025, 0, 15, 10), dtEnd: ms(2025, 0, 15, 11), recur: { freq: "MONTHLY", count: 3 } };
  const out = expandEvents([ev], { start: ms(2025, 0, 1), end: ms(2025, 5, 1) });
  expect(starts(out)).toEqual([ms(2025, 0, 15, 10), ms(2025, 1, 15, 10), ms(2025, 2, 15, 10)]);
});

test("MONTHLY bymonthday=31 silently skips months without a 31st", () => {
  const ev: CalendarEvent = { id: "m", dtStart: ms(2025, 0, 31, 9), dtEnd: ms(2025, 0, 31, 10), recur: { freq: "MONTHLY", bymonthday: 31, count: 4 } };
  const out = expandEvents([ev], { start: ms(2025, 0, 1), end: ms(2026, 0, 1) });
  // Jan, Mar, May, Jul are the first four 31-day months (Feb/Apr/Jun skipped).
  expect(starts(out)).toEqual([ms(2025, 0, 31, 9), ms(2025, 2, 31, 9), ms(2025, 4, 31, 9), ms(2025, 6, 31, 9)]);
});

test("YEARLY Feb-29 skips non-leap years", () => {
  const ev: CalendarEvent = { id: "y", dtStart: ms(2024, 1, 29, 12), dtEnd: ms(2024, 1, 29, 13), recur: { freq: "YEARLY", count: 3 } };
  const out = expandEvents([ev], { start: ms(2024, 0, 1), end: ms(2040, 0, 1) });
  expect(starts(out)).toEqual([ms(2024, 1, 29, 12), ms(2028, 1, 29, 12), ms(2032, 1, 29, 12)]);
});

test("until cuts the series off (inclusive of an instance at/under until)", () => {
  const ev: CalendarEvent = { id: "w", dtStart: ms(2025, 5, 4, 9), dtEnd: ms(2025, 5, 4, 10), recur: { freq: "WEEKLY", until: ms(2025, 5, 18, 23, 59) } };
  const out = expandEvents([ev], { start: ms(2025, 5, 1), end: ms(2025, 8, 1) });
  expect(starts(out)).toEqual([ms(2025, 5, 4, 9), ms(2025, 5, 11, 9), ms(2025, 5, 18, 9)]);
});

test("exdates drop a specific instance (keyed by originalStart)", () => {
  const ev: CalendarEvent = {
    id: "w", dtStart: ms(2025, 5, 4, 9), dtEnd: ms(2025, 5, 4, 10),
    recur: { freq: "WEEKLY", count: 3 }, exdates: [ms(2025, 5, 11, 9)],
  };
  const out = expandEvents([ev], { start: ms(2025, 5, 1), end: ms(2025, 6, 15) });
  expect(starts(out)).toEqual([ms(2025, 5, 4, 9), ms(2025, 5, 18, 9)]);
});

test("overrides move + retitle a single instance, keeping originalStart", () => {
  const ev: CalendarEvent = {
    id: "w", title: "Standup", dtStart: ms(2025, 5, 4, 9), dtEnd: ms(2025, 5, 4, 10),
    recur: { freq: "WEEKLY", count: 2 },
    overrides: { [String(ms(2025, 5, 11, 9))]: { dtStart: ms(2025, 5, 12, 14), dtEnd: ms(2025, 5, 12, 15), title: "Moved" } },
  };
  const out = expandEvents([ev], { start: ms(2025, 5, 1), end: ms(2025, 6, 15) });
  expect(out).toHaveLength(2);
  const moved = out.find((i) => i.isException);
  expect(moved?.originalStart).toBe(ms(2025, 5, 11, 9));
  expect(moved?.dtStart).toBe(ms(2025, 5, 12, 14));
  expect(moved?.title).toBe("Moved");
  expect(out.find((i) => !i.isException)?.title).toBe("Standup");
});

test("output is sorted by start across multiple events", () => {
  const a: CalendarEvent = { id: "a", dtStart: ms(2025, 5, 20, 9), dtEnd: ms(2025, 5, 20, 10) };
  const b: CalendarEvent = { id: "b", dtStart: ms(2025, 5, 3, 9), dtEnd: ms(2025, 5, 3, 10) };
  const out = expandEvents([a, b], { start: ms(2025, 5, 1), end: ms(2025, 6, 1) });
  expect(out.map((i) => i.parentId)).toEqual(["b", "a"]);
});

test("an open-ended rule is capped at 500 instances per event", () => {
  const ev: CalendarEvent = { id: "w", dtStart: ms(2025, 0, 1, 9), dtEnd: ms(2025, 0, 1, 10), recur: { freq: "WEEKLY" } };
  const out = expandEvents([ev], { start: ms(2025, 0, 1), end: ms(2050, 0, 1) }); // 25y window > 500 weeks
  expect(out).toHaveLength(500);
});
