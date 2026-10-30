import { expect, test } from "bun:test";
import { countsAsMeeting, currentMeeting, nextMeetingBoundary } from "./busy.ts";
import type { CalendarEventRecord } from "./store.ts";

const base = {
  id: "one",
  title: "Secret",
  calendarId: "mine",
  dtStart: 100,
  dtEnd: 200,
  attendees: [{ pubkey: "other" }],
} as CalendarEventRecord;

test("only own timed meetings with another person or room count", () => {
  expect(countsAsMeeting(base, "me")).toBe(true);
  expect(countsAsMeeting({ ...base, attendees: [] }, "me")).toBe(false);
  expect(
    countsAsMeeting(
      { ...base, organizer: "other", attendees: [{ pubkey: "me", rsvp: "accepted" }] },
      "me",
    ),
  ).toBe(true);
  expect(countsAsMeeting({ ...base, allDay: true }, "me")).toBe(false);
  expect(countsAsMeeting({ ...base, calendarId: "shared" }, "me")).toBe(false);
  expect(countsAsMeeting({ ...base, calendarId: "sub-neighbor", readOnly: true }, "me")).toBe(
    false,
  );
  expect(
    countsAsMeeting(
      { ...base, attendees: [{ pubkey: "me", rsvp: "declined" }, { pubkey: "other" }] },
      "me",
    ),
  ).toBe(false);
  expect(
    countsAsMeeting(
      { ...base, attendees: [], meeting: { kind: "buzz-room", room: "cal-one", password: "x" } },
      "me",
    ),
  ).toBe(true);
});

test("subscribed read-only events never enter meeting activity", () => {
  const subscribed = { ...base, calendarId: "sub-neighbor", readOnly: true };
  expect(currentMeeting([subscribed], 150, "me")).toBeNull();
  expect(nextMeetingBoundary([subscribed], 100, "me")).toBeNull();
  expect(countsAsMeeting({ ...subscribed, calendarId: "mine" }, "me")).toBe(false);
});

test("most recently started meeting wins and title is private by default", () => {
  const later = { ...base, dtStart: 150, dtEnd: 250 };
  expect(currentMeeting([base, later], 175, "me")).toEqual({ until: 250, label: null });
  expect(currentMeeting([base, { ...later, showTitleToBuddies: true }], 175, "me")).toEqual({
    until: 250,
    label: "Secret",
  });
  expect(nextMeetingBoundary([base, later], 175, "me")).toBe(200);
  expect(nextMeetingBoundary([base, later], 200, "me")).toBe(250);
});
