import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  eventFromText,
  serializeEvent,
  fileNameFor,
  filterByCalendars,
  parseCalendarInfo,
  ownCalendarEvents,
  reconcileHiddenCalendars,
  assertWritableCalendar,
} from "./calendars.ts";
import { collapseById, parseConflictName } from "./conflicts.ts";
import { buildShareLink, parseShareLink, parseSharePayload } from "./calendar-share.ts";
import { shouldAdvanceSequence } from "./invite-protocol.ts";

test("a sync-down byte file loads as a calendar event", () => {
  expect(eventFromText('{"id":"soccer","dtStart":1,"dtEnd":2,"title":"Soccer"}')?.id).toBe(
    "soccer",
  );
});

test("subscribed calendars reject writes", () => {
  expect(() => {
    assertWritableCalendar({
      subscription: { source: "/Neighbors/A/Shared/a.ics", host: "A", fetchedAt: 1 },
    });
  }).toThrow("read-only");
  expect(() => {
    assertWritableCalendar({});
  }).not.toThrow();
});

test("event bytes remain stable across parse and save, without derived fields", () => {
  const body = '{"title":"Soccer","dtStart":1,"dtEnd":2,"id":"soccer","createdAt":3}';
  const parsed = requiredFixtureValue(
    eventFromText(body),
    "event bytes remain stable across parse and save, without derived fields requires eventFromText(body)",
  );
  expect(serializeEvent(parsed)).toBe(body);
  expect(
    serializeEvent({
      ...parsed,
      calendarId: "family",
      calendarColor: "share",
      conflict: { versions: [] },
    }),
  ).toBe(body);
});

test("meeting credentials survive event file persistence", () => {
  const meeting = { kind: "buzz-room", room: "cal-123456789abc", password: "ab".repeat(16) };
  const bytes = serializeEvent({ id: "one", dtStart: 1, dtEnd: 2, meeting });
  expect(eventFromText(bytes)?.meeting).toEqual(meeting);
});

test("calendar metadata keeps theme colors", () => {
  expect(parseCalendarInfo('{"v":1,"id":"family","name":"Family","color":"share"}')?.color).toBe(
    "share",
  );
  expect(parseCalendarInfo('{"v":1,"id":"family","name":"Family","color":"invalid"}')).toBeNull();
});

test("a calendar's name is kept as it was written", () => {
  for (const name of ["👨‍👩‍👧 Family", "می‌خواهم", "Two\nlines"])
    expect(parseCalendarInfo(JSON.stringify({ v: 1, id: "a", name, color: "share" }))?.name).toBe(
      name,
    );
});

test("subscription metadata validates its source and host", () => {
  const base = {
    v: 1,
    id: "sub",
    name: "Friends",
    color: "share",
    subscription: {
      source: "/Neighbors/Ada/Shared/Calendars/Friends.ics",
      host: "Ada",
      fetchedAt: 123,
    },
  };
  expect(parseCalendarInfo(JSON.stringify(base))?.subscription).toEqual(base.subscription);
  expect(
    parseCalendarInfo(
      JSON.stringify({ ...base, subscription: { ...base.subscription, host: "Eve" } }),
    )?.subscription,
  ).toBeUndefined();
});

test("same title events have different shared file names", () => {
  expect(fileNameFor("Lunch", "aaaaaaaa-one", true)).not.toBe(
    fileNameFor("Lunch", "bbbbbbbb-two", true),
  );
  expect(fileNameFor("Lunch", "aaaaaaaa-one", false)).toBe("Lunch");
});

test("hidden calendar filters only its events", () => {
  expect(
    filterByCalendars(
      [
        { id: 1, calendarId: "mine" },
        { id: 2, calendarId: "family" },
      ],
      new Set(["family"]),
    ),
  ).toEqual([{ id: 1, calendarId: "mine" }]);
});

test("free/busy source excludes events from shared calendars", () => {
  expect(
    ownCalendarEvents([
      { id: "mine", calendarId: "mine" },
      { id: "family", calendarId: "family" },
      { id: "sub:sub:mine", uid: "mine", calendarId: "sub" },
    ]),
  ).toEqual([{ id: "mine", calendarId: "mine" }]);
});

test("a hidden pending calendar stays hidden when metadata arrives", () => {
  const path = "/Home/Library/Calendar/Family";
  expect(reconcileHiddenCalendars(new Set([`pending:${path}`]), [{ id: "family", path }])).toEqual(
    new Set(["family"]),
  );
});

test("conflicting copies collapse to one newest event and keep both versions", () => {
  const slots = [
    { path: "/Family/Soccer", event: { id: "x", createdAt: 1, updatedAt: 2 } },
    {
      path: "/Family/Soccer (conflicted copy from Eli 2003-10-29)",
      event: { id: "x", createdAt: 1, updatedAt: 3 },
    },
  ];
  const result = collapseById(slots);
  expect(result.shown?.path).toBe(slots[1].path);
  expect(result.conflict?.versions).toHaveLength(2);
  expect(
    parseConflictName(
      requiredFixtureValue(
        slots[1].path.split("/").pop(),
        'conflicting copies collapse to one newest event and keep both versions requires slots[1].path.split("/").pop()',
      ),
    ),
  ).toEqual({
    base: "Soccer",
    host: "Eli",
    date: "2003-10-29",
  });
});

test("calendar links round trip into sync invites and valid mail payloads", () => {
  const syncUrl = "sync:join?s=secret&k=host";
  const link = buildShareLink(syncUrl, "Family", "share");
  expect(parseShareLink(link)).toEqual({ syncUrl, name: "Family", color: "share" });
  expect(
    parseSharePayload(JSON.stringify({ v: 1, name: "Family", color: "share", link }))?.link,
  ).toBe(link);
  expect(parseShareLink("calendar:join?s=secret&k=host&name=../Home&color=share")).toBeNull();
});

test("updatedAt alone does not advance invite sequence", () => {
  const before = { id: "x", title: "Soccer", dtStart: 1, dtEnd: 2, updatedAt: 3 };
  expect(shouldAdvanceSequence(before, { ...before, updatedAt: 4 })).toBe(false);
});

test("imported event titles retain String coercion receiver, hint and failure identity", () => {
  const title = {
    [Symbol.toPrimitive](hint: string): string {
      expect(this).toBe(title);
      expect(hint).toBe("string");
      return "Imported/Title";
    },
  };
  expect(fileNameFor(title, "one", false)).toBe("Imported Title");
  const failure = new Error("original imported-title failure");
  const rejectedTitle = {
    [Symbol.toPrimitive](): never {
      throw failure;
    },
  };
  let rejected: unknown;
  try {
    fileNameFor(rejectedTitle, "one", false);
  } catch (error) {
    rejected = error;
  }
  expect(rejected).toBe(failure);
});

test("a file's name is one a disk takes, whatever the title", () => {
  const bytes = (name: string) => new TextEncoder().encode(name).length;
  for (const title of ["é".repeat(400), "🎉".repeat(400), "x".repeat(400)]) {
    const name = fileNameFor(title, "11111111-2222-3333-4444-555555555555", true);
    expect(bytes(name)).toBeLessThan(250);
    expect(name).not.toContain("\ufffd");
    // No character was cut in two.
    expect(new TextDecoder().decode(new TextEncoder().encode(name))).toBe(name);
  }
  // oxlint-disable-next-line no-control-regex -- the characters it must take out
  expect(fileNameFor("a\u0000b\u001bc/d", "id", false)).not.toMatch(/[\u0000-\u001f/]/);
  expect(fileNameFor("\u0000", "id", false)).toContain("event");
  expect(fileNameFor("..", "id", false)).not.toMatch(/^\.+$/);
});
