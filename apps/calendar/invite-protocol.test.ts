import { describe, expect, test } from "bun:test";
import {
  buildEventPayload,
  compareSequence,
  decide,
  parseCalendarMessage,
} from "./invite-protocol.ts";

const event = {
  id: "meeting-1",
  title: "Design review",
  dtStart: 1000,
  dtEnd: 2000,
  organizer: "organizer",
  organizerName: "Dana",
  sequence: 2,
};
const payload = buildEventPayload(event);

describe("calendar mail protocol", () => {
  test("old and duplicate updates cannot roll a held copy back", () => {
    expect(compareSequence(1, 2)).toBe(-1);
    expect(
      decide(event, { kind: "calendar-update", payload: { ...payload, sequence: 1 } }).action,
    ).toBe("ignore");
    expect(decide(event, { kind: "calendar-update", payload }).action).toBe("ignore");
  });
  test("an unknown update stays visible in Mail without creating an event", () => {
    expect(decide(null, { kind: "calendar-update", payload }).action).toBe("card-only");
  });
  test("a newer cancellation removes a held copy", () => {
    expect(
      decide(event, { kind: "calendar-cancel", payload: { eventId: event.id, sequence: 3 } })
        .action,
    ).toBe("apply");
  });
  test("an RSVP for a deleted event is visible", () => {
    expect(
      decide(null, {
        kind: "calendar-rsvp",
        payload: { eventId: event.id, status: "accepted", respondent: { pubkey: "eli" } },
      }).action,
    ).toBe("card-only");
  });
  test("rejects malformed wire payloads", () => {
    expect(
      parseCalendarMessage("calendar-update", {
        eventId: "x",
        sequence: "2",
        dtStart: 1,
        dtEnd: 2,
      }),
    ).toBeNull();
    expect(parseCalendarMessage("calendar-cancel", { eventId: "x", sequence: -1 })).toBeNull();
    expect(parseCalendarMessage("calendar-rsvp", { eventId: "x", status: "maybe" })).toBeNull();
  });
});
