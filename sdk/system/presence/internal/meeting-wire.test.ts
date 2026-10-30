import { expect, test } from "bun:test";
import { decodeMeeting, encodeMeeting } from "./meeting-wire.ts";

const real = new Date("2026-10-29T12:00:00Z").getTime();
const desk = new Date("2003-10-29T12:00:00Z").getTime();

test("meeting wire converts pinned clock and round trips", () => {
  const encoded = encodeMeeting({ until: desk + 30 * 60_000, label: "Review" }, real, desk);
  expect(encoded).toEqual({ meetingUntil: real + 30 * 60_000, meetingLabel: "Review" });
  expect(decodeMeeting(encoded, real)).toEqual({
    meetingUntil: real + 30 * 60_000,
    meetingLabel: "Review",
  });
});

test("meeting wire rejects ended, distant, and hostile values", () => {
  expect(encodeMeeting({ until: desk, label: null }, real, desk)).toEqual({});
  expect(encodeMeeting({ until: desk + 25 * 60 * 60_000, label: null }, real, desk)).toEqual({});
  for (const meetingUntil of ["tomorrow", NaN, 1e300, real]) {
    expect(decodeMeeting({ meetingUntil }, real)).toEqual({ meetingUntil: 0, meetingLabel: "" });
  }
  expect(decodeMeeting({ meetingLabel: "Secret" }, real)).toEqual({
    meetingUntil: 0,
    meetingLabel: "",
  });
  expect(
    decodeMeeting({ meetingUntil: real + 1000, meetingLabel: " x ".repeat(100) }, real).meetingLabel
      .length,
  ).toBe(80);
});
