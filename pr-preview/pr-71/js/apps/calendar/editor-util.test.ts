import { test, expect } from "bun:test";
import { emptyFields, fieldsFromEvent, buildEventData, buildRecur } from "./editor-util.ts";
import type { CalendarEvent } from "./recurrence.ts";

const D = (y: number, m: number, d: number, h = 0, mn = 0): number => new Date(y, m, d, h, mn, 0, 0).getTime();

test("emptyFields: a new event defaults to 9–10am on the chosen day", () => {
  const f = emptyFields(new Date(2003, 5, 15), D(2003, 5, 1)); // Sun Jun 15 2003
  expect(f.startDate).toBe("2003-06-15");
  expect(f.startTime).toBe("09:00");
  expect(f.endTime).toBe("10:00");
  expect(f.category).toBe("personal");
  expect(f.allDay).toBe(false);
  expect(f.freq).toBe("none");
  expect(f.byday).toEqual(["SU"]); // Jun 15 2003 is a Sunday
});

test("emptyFields falls back to the pinned now when no defaultDate", () => {
  const f = emptyFields(null, D(2003, 5, 20, 14));
  expect(f.startDate).toBe("2003-06-20");
});

test("buildEventData (timed): start/end from the date + time fields", () => {
  const f = emptyFields(new Date(2003, 5, 15), D(2003, 5, 1));
  const data = buildEventData(f);
  expect(data.dtStart).toBe(D(2003, 5, 15, 9));
  expect(data.dtEnd).toBe(D(2003, 5, 15, 10));
  expect(data.recur).toBeNull();
  expect(data.allDay).toBe(false);
});

test("buildEventData (all-day): midnight start, exclusive next-day end", () => {
  const f = { ...emptyFields(new Date(2003, 5, 15), 0), allDay: true, endDate: "2003-06-15" };
  const data = buildEventData(f);
  expect(data.dtStart).toBe(D(2003, 5, 15));
  expect(data.dtEnd).toBe(D(2003, 5, 16)); // exclusive
});

test("buildEventData clamps an end at/before start to +30 minutes", () => {
  const f = { ...emptyFields(new Date(2003, 5, 15), 0), startTime: "10:00", endTime: "09:00" };
  const data = buildEventData(f);
  expect(data.dtEnd).toBe(data.dtStart + 30 * 60_000);
});

test("buildEventData trims title/location and defaults an empty category to other", () => {
  const f = { ...emptyFields(new Date(2003, 5, 15), 0), title: "  Lunch  ", location: " Cafe ", category: "" };
  const data = buildEventData(f);
  expect(data.title).toBe("Lunch");
  expect(data.location).toBe("Cafe");
  expect(data.category).toBe("other");
});

test("buildRecur: WEEKLY keeps byday, every N weeks", () => {
  const f = { ...emptyFields(new Date(2003, 5, 15), 0), freq: "WEEKLY" as const, interval: 2, byday: ["MO", "WE"] };
  expect(buildRecur(f, D(2003, 5, 15))).toEqual({ freq: "WEEKLY", interval: 2, byday: ["MO", "WE"] });
});

test("buildRecur: MONTHLY derives bymonthday from dtStart", () => {
  const f = { ...emptyFields(new Date(2003, 5, 15), 0), freq: "MONTHLY" as const };
  expect(buildRecur(f, D(2003, 5, 15))).toEqual({ freq: "MONTHLY", interval: 1, bymonthday: 15 });
});

test("buildRecur: 'on' end pushes until to end-of-day; 'after' sets count", () => {
  const onF = { ...emptyFields(new Date(2003, 5, 15), 0), freq: "WEEKLY" as const, byday: [], rend: "on" as const, until: "2003-12-31" };
  expect(buildRecur(onF, D(2003, 5, 15))?.until).toBe(new Date(2003, 11, 31, 23, 59, 59, 999).getTime());
  const afterF = { ...emptyFields(new Date(2003, 5, 15), 0), freq: "WEEKLY" as const, byday: [], rend: "after" as const, count: 5 };
  expect(buildRecur(afterF, D(2003, 5, 15))?.count).toBe(5);
});

test("buildRecur returns null for freq none", () => {
  expect(buildRecur(emptyFields(new Date(2003, 5, 15), 0), D(2003, 5, 15))).toBeNull();
});

test("buildEventData preserves exdates when recur is kept, clears them when dropped", () => {
  const prev: CalendarEvent = { id: "e", dtStart: D(2003, 5, 15, 9), dtEnd: D(2003, 5, 15, 10), exdates: [D(2003, 5, 22, 9)] };
  const kept = buildEventData({ ...emptyFields(new Date(2003, 5, 15), 0), freq: "WEEKLY", byday: ["SU"] }, prev);
  expect(kept.exdates).toEqual([D(2003, 5, 22, 9)]);
  const dropped = buildEventData(emptyFields(new Date(2003, 5, 15), 0), prev);
  expect(dropped.exdates).toEqual([]);
});

test("fieldsFromEvent (all-day): the picker shows the inclusive last day", () => {
  const ev: CalendarEvent = { id: "e", title: "Trip", allDay: true, dtStart: D(2003, 5, 15), dtEnd: D(2003, 5, 17) };
  const f = fieldsFromEvent(ev);
  expect(f.allDay).toBe(true);
  expect(f.startDate).toBe("2003-06-15");
  expect(f.endDate).toBe("2003-06-16"); // stored end is exclusive 06-17 → inclusive 06-16
});

test("round-trip: fieldsFromEvent → buildEventData preserves a timed event", () => {
  const ev: CalendarEvent = { id: "e", title: "Standup", category: "work", dtStart: D(2003, 5, 15, 9, 30), dtEnd: D(2003, 5, 15, 10) };
  const data = buildEventData(fieldsFromEvent(ev), ev);
  expect(data.dtStart).toBe(ev.dtStart);
  expect(data.dtEnd).toBe(ev.dtEnd);
  expect(data.title).toBe("Standup");
  expect(data.category).toBe("work");
});

test("fieldsFromEvent reflects a recurring rule's freq/byday/count", () => {
  const ev: CalendarEvent = {
    id: "e", dtStart: D(2003, 5, 15, 9), dtEnd: D(2003, 5, 15, 10),
    recur: { freq: "WEEKLY", interval: 3, byday: ["TU", "TH"], count: 8 },
  };
  const f = fieldsFromEvent(ev);
  expect(f.freq).toBe("WEEKLY");
  expect(f.interval).toBe(3);
  expect(f.byday).toEqual(["TU", "TH"]);
  expect(f.rend).toBe("after");
  expect(f.count).toBe(8);
});
