import { expect, test } from "bun:test";
import { meetingAwayText, meetingText } from "./meeting-text.ts";

test("the viewer formats the end time while Away text never freezes a sender's clock", () => {
  const now = new Date(2026, 9, 29, 14).getTime();
  const end = new Date(2026, 9, 29, 15).getTime();
  expect(meetingText(end, null, now)).toBe("In a meeting until 3:00 PM");
  expect(meetingAwayText(null)).toBe("In a meeting");
  expect(meetingAwayText("  Planning  ")).toBe("In a meeting: Planning");
  expect(meetingAwayText(null)).not.toContain("3:00");
});
