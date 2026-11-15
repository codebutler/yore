import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { parseCalendar, serializeCalendar } from "./ics.ts";

const horizon = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2028, 0, 1) };
const base = {
  id: "a",
  dtStart: Date.UTC(2026, 4, 1, 14),
  dtEnd: Date.UTC(2026, 4, 1, 15),
  title: "Café, tea; and\\talk\nNext",
  location: "Room; 1",
  notes: "secret notes",
};

test("calendar round trips timed, all-day and recurring fields", () => {
  const weekly = {
    ...base,
    recur: { freq: "WEEKLY", byday: ["MO", "FR"], until: Date.UTC(2026, 5, 1) },
    exdates: [Date.UTC(2026, 4, 8, 14)],
    overrides: {
      [Date.UTC(2026, 4, 22, 14)]: { title: "New title" },
      [Date.UTC(2026, 4, 15, 14)]: {
        dtStart: Date.UTC(2026, 4, 15, 16),
        dtEnd: Date.UTC(2026, 4, 15, 17),
        title: "Moved",
      },
    },
  };
  const allDay = {
    id: "b",
    dtStart: new Date(2026, 4, 2).getTime(),
    dtEnd: new Date(2026, 4, 3).getTime(),
    allDay: true,
    title: "Holiday",
    recur: { freq: "MONTHLY", bymonthday: 2 },
  };
  const text = serializeCalendar({ name: "Friends", color: "share" }, [weekly, allDay], {
    detail: "full",
    notes: true,
    horizon,
  });
  const parsed = requiredFixtureValue(
    parseCalendar(text),
    "calendar round trips timed, all-day and recurring fields requires parseCalendar(text)",
  );
  expect(parsed.events).toHaveLength(2);
  expect(parsed.events[0].title).toBe(base.title);
  expect(parsed.events[0].recur).toEqual(weekly.recur);
  expect(parsed.events[0].exdates).toEqual(weekly.exdates);
  expect(parsed.events[0].overrides?.[String(Date.UTC(2026, 4, 15, 14))]).toMatchObject({
    title: "Moved",
  });
  expect(parsed.events[0].overrides?.[String(Date.UTC(2026, 4, 22, 14))]).toMatchObject({
    title: "New title",
    dtStart: Date.UTC(2026, 4, 22, 14),
    dtEnd: Date.UTC(2026, 4, 22, 15),
  });
  expect(parsed.events[1].allDay).toBe(true);
  expect(parsed.events[1].recur).toEqual(allDay.recur);
});

test("privacy filter and busy mode exclude private fields and foreign invitations", () => {
  const text = serializeCalendar(
    { name: "Mine", color: "share" },
    [
      {
        ...base,
        privateNote: "private-token",
        attendees: [{ pubkey: "attendee-token" }],
        meeting: { password: "room-token" },
        organizer: "me",
      },
      { ...base, id: "foreign", title: "foreign-token", organizer: "someone-else" },
    ],
    { detail: "busy", notes: true, horizon, ownerPubkey: "me" },
  );
  expect(text).toContain("SUMMARY:Busy");
  for (const secret of [
    "private-token",
    "attendee-token",
    "room-token",
    "foreign-token",
    base.title,
    base.location,
    base.notes,
  ])
    expect(text).not.toContain(secret);
});

test("UTF-8 lines fold by octets and unfold", () => {
  const title = "é".repeat(200);
  const text = serializeCalendar({ name: "Friends", color: "share" }, [{ ...base, title }], {
    detail: "full",
    notes: false,
    horizon,
  });
  for (const line of text.split("\r\n"))
    expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  expect(parseCalendar(text)?.events[0].title).toBe(title.slice(0, 120));
});

test("a carriage return in a title cannot inject an iCalendar property", () => {
  const text = serializeCalendar(
    { name: "Mine", color: "share" },
    [{ ...base, title: "Hello\rATTENDEE:secret" }],
    { detail: "full", notes: false, horizon },
  );
  expect(text).not.toContain("\rATTENDEE:secret");
  expect(parseCalendar(text)?.events[0].title).toBe("Hello\nATTENDEE:secret");
});

test("hostile and unsupported input does not throw or create a recurrence", () => {
  expect(parseCalendar("garbage")).toBeNull();
  expect(parseCalendar("x".repeat(1024 * 1024 + 1))).toBeNull();
  expect(parseCalendar("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nEND:VCALENDAR\r\n")).toBeNull();
  const text =
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20261301T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  expect(parseCalendar(text)?.events).toEqual([]);
  const badRule =
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20260501T100000Z\r\nRRULE:FREQ=SECONDLY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  expect(parseCalendar(badRule)?.events[0].recur).toBeNull();
});

test("sparse VEVENT properties keep missing-start rejection and default fields", () => {
  const calendar = (body: string) =>
    `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n${body}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  expect(parseCalendar(calendar("UID:missing"))?.events).toEqual([]);
  const parsed = parseCalendar(calendar("UID:sparse\r\nDTSTART:20260501T140000Z"));
  expect(parsed?.events).toHaveLength(1);
  expect(parsed?.events[0]).toMatchObject({
    title: "",
    location: "",
    notes: "",
    recur: null,
    exdates: [],
    overrides: {},
  });
});

test("foreign override text keeps String coercion and busy-mode lazy access", () => {
  let reads = 0;
  const text = {
    toString() {
      reads++;
      return "legacy override";
    },
  };
  const events = [{ ...base, overrides: { [base.dtStart]: { title: text, location: 12 } } }];
  const full = serializeCalendar({ name: "test", color: "share" }, events, {
    detail: "full",
    notes: true,
    horizon,
  });
  expect(full).toContain("SUMMARY:legacy override");
  expect(full).toContain("LOCATION:12");
  expect(reads).toBe(1);
  const busy = serializeCalendar({ name: "test", color: "share" }, events, {
    detail: "busy",
    notes: true,
    horizon,
  });
  expect(busy).not.toContain("legacy override");
  expect(reads).toBe(1);
});
