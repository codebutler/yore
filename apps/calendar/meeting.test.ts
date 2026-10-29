import { expect, test } from "bun:test";
import {
  insideText,
  meetingPhase,
  newPassword,
  nextReminder,
  parseMeeting,
  peopleInside,
  reminderTiming,
  roomNameFor,
} from "./meeting.ts";

const meeting = { kind: "buzz-room" as const, room: "cal-123456789abc", password: "ab".repeat(16) };
const instance = { id: "event-1", dtStart: 600_000, dtEnd: 900_000, meeting };

test("meeting credentials have stable, valid shapes", () => {
  expect(roomNameFor("12345678-9abc-def0-1234-56789abcdef0")).toBe("cal-123456789abc");
  expect(newPassword(Uint8Array.from({ length: 16 }, (_, i) => i))).toBe(
    "000102030405060708090a0b0c0d0e0f",
  );
  expect(parseMeeting(meeting)).toEqual(meeting);
  expect(parseMeeting({ ...meeting, room: "../wrong" })).toBeNull();
  expect(parseMeeting({ ...meeting, password: "short" })).toBeNull();
});

test("reminders fire once per occurrence, including late launch", () => {
  expect(meetingPhase(instance, 299_999)).toBe("later");
  expect(meetingPhase(instance, 300_000)).toBe("soon");
  expect(meetingPhase(instance, 600_000)).toBe("live");
  expect(meetingPhase(instance, 900_000)).toBe("over");
  expect(nextReminder([instance], 100_000, new Set())).toEqual({
    at: 300_000,
    key: "event-1:600000",
    instance,
  });
  expect(nextReminder([instance], 650_000, new Set())?.at).toBe(650_000);
  expect(nextReminder([instance], 650_000, new Set(["event-1:600000"]))).toBeNull();
  expect(nextReminder([instance], 900_000, new Set())).toBeNull();
});

test("reminder wording follows the meeting phase when Calendar starts late", () => {
  expect(reminderTiming(instance, 300_000)).toBe("starts in 5 minutes");
  expect(reminderTiming(instance, 480_000)).toBe("starts in 2 minutes");
  expect(reminderTiming(instance, 600_000)).toBe("starts now");
  expect(reminderTiming(instance, 660_000)).toBe("started 1 minute ago");
  expect(reminderTiming(instance, 780_000)).toBe("started 3 minutes ago");
  expect(reminderTiming(instance, 900_000)).toBeNull();
});

test("room presence names only other people inside", () => {
  const roster = [
    { pubkey: "me", screenName: "Me", rooms: [meeting.room] },
    { pubkey: "dana", screenName: "Dana", rooms: [meeting.room] },
    { pubkey: "eli", screenName: "Eli", rooms: [meeting.room] },
    { pubkey: "other", screenName: "Elsewhere", rooms: ["other"] },
  ];
  expect(peopleInside(roster, meeting.room, "me")).toEqual(["Dana", "Eli"]);
  expect(insideText([])).toBe("Nobody's there yet");
  expect(insideText(["Dana"])).toBe("Dana is already inside");
  expect(insideText(["Dana", "Eli"])).toBe("Dana and Eli are already inside");
  expect(insideText(["Dana", "Eli", "Mo", "Jo"])).toBe("Dana, Eli and 2 others are already inside");
});
