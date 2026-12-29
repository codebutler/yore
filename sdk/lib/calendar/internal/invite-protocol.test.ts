import { describe, expect, test } from "bun:test";
import {
  buildEventPayload,
  compareSequence,
  decide,
  describeEventChange,
  parseCalendarMessage,
  selectInboxReplay,
  sharedContentChanged,
  shouldAdvanceSequence,
  stampInvitationSequence,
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
const meeting = { kind: "buzz-room" as const, room: "cal-123456789abc", password: "ab".repeat(16) };

describe("calendar mail protocol", () => {
  test("the local meeting title preference never enters mail or changes sequence", () => {
    const local = { ...event, showTitleToBuddies: true };
    expect(buildEventPayload(local)).not.toHaveProperty("showTitleToBuddies");
    expect(
      parseCalendarMessage("calendar-invite", { ...payload, showTitleToBuddies: true })?.payload,
    ).not.toHaveProperty("showTitleToBuddies");
    expect(shouldAdvanceSequence(event, local)).toBe(false);
  });
  test("meeting room survives the invite and update parser", () => {
    const withMeeting = buildEventPayload({ ...event, meeting });
    expect(parseCalendarMessage("calendar-invite", withMeeting)).toEqual({
      kind: "calendar-invite",
      payload: withMeeting,
    });
    expect(parseCalendarMessage("calendar-update", withMeeting)?.payload).toMatchObject({
      meeting,
    });
    expect(
      parseCalendarMessage("calendar-invite", {
        ...withMeeting,
        meeting: { ...meeting, password: "bad" },
      }),
    ).toBeNull();
    expect(
      parseCalendarMessage("calendar-invite", { ...withMeeting, meeting: undefined }),
    ).not.toBeNull();
    // A room whose password this desktop does not have is none to invite to.
    const closed = { ...meeting, password: "", sealed: "00" };
    expect(buildEventPayload({ ...event, meeting: closed }).meeting).toBeNull();
    expect(shouldAdvanceSequence(event, { ...event, meeting })).toBe(true);
    expect(shouldAdvanceSequence({ ...event, meeting }, { ...event, meeting: null })).toBe(true);
  });
  test("old and duplicate updates cannot roll a held copy back", () => {
    expect(compareSequence(1, 2)).toBe(-1);
    expect(
      decide(
        event,
        { kind: "calendar-update", payload: { ...payload, sequence: 1 } },
        { from: "organizer", me: "eli" },
      ).action,
    ).toBe("ignore");
    expect(
      decide(event, { kind: "calendar-update", payload }, { from: "organizer", me: "eli" }).action,
    ).toBe("ignore");
  });
  test("an unknown update stays visible in Mail without creating an event", () => {
    expect(
      decide(null, { kind: "calendar-update", payload }, { from: "organizer", me: "eli" }).action,
    ).toBe("card-only");
  });
  test("a newer cancellation removes a held copy", () => {
    expect(
      decide(
        event,
        { kind: "calendar-cancel", payload: { eventId: event.id, sequence: 3 } },
        { from: "organizer", me: "eli" },
      ).action,
    ).toBe("apply");
  });
  test("an RSVP for a deleted event is visible", () => {
    expect(
      decide(
        null,
        {
          kind: "calendar-rsvp",
          payload: {
            eventId: event.id,
            sequence: 0,
            status: "accepted",
            respondent: { pubkey: "eli" },
          },
        },
        { from: "eli", me: "organizer" },
      ).action,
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
    expect(
      parseCalendarMessage("calendar-rsvp", {
        eventId: "x",
        sequence: -1,
        status: "accepted",
        respondent: { pubkey: "eli" },
      }),
    ).toBeNull();
    expect(
      parseCalendarMessage("calendar-rsvp", {
        eventId: "x",
        sequence: 3,
        status: "accepted",
        respondent: { pubkey: "eli" },
      })?.payload.sequence,
    ).toBe(3);
    expect(
      parseCalendarMessage("calendar-invite", { ...payload, recur: { freq: "HOURLY" } }),
    ).toBeNull();
    expect(
      parseCalendarMessage("calendar-update", {
        ...payload,
        recur: { freq: "WEEKLY", interval: 0 },
      }),
    ).toBeNull();
    expect(
      parseCalendarMessage("calendar-update", {
        ...payload,
        overrides: { "1000": { privateNote: "secret" } },
      }),
    ).toBeNull();
  });
  test("parsing keeps only the shared event fields", () => {
    const parsed = parseCalendarMessage("calendar-update", {
      ...payload,
      privateNote: "do not store",
      attendees: [{ pubkey: "mallory" }],
      recur: { freq: "WEEKLY", byday: ["MO"] },
    });
    expect(parsed?.kind).toBe("calendar-update");
    if (parsed?.kind !== "calendar-update") return;
    expect("privateNote" in parsed.payload).toBe(false);
    expect("attendees" in parsed.payload).toBe(false);
    expect(parsed.payload.recur).toEqual({ freq: "WEEKLY", byday: ["MO"] });
  });
  test("update labels name the actual changed field", () => {
    expect(describeEventChange(event, { ...event, location: "Library" })).toBe("location");
    expect(describeEventChange(event, { ...event, dtStart: 3000 })).toBe("time");
  });
});

describe("signed sender authorization (regression)", () => {
  const member = { pubkey: "eli", name: "Eli", rsvp: "accepted" };
  const rsvp = {
    kind: "calendar-rsvp" as const,
    payload: {
      eventId: event.id,
      sequence: 0,
      status: "accepted" as const,
      respondent: { pubkey: "eli" },
    },
  };
  const counter = {
    kind: "calendar-counter" as const,
    payload: {
      eventId: event.id,
      sequence: 2,
      dtStart: 3000,
      dtEnd: 4000,
      proposer: { pubkey: "eli" },
    },
  };

  test("replay cannot restore a removed attendee or rewrite an unchanged RSVP", () => {
    expect(decide({ ...event, attendees: [] }, rsvp, { from: "eli", me: "organizer" }).action).toBe(
      "ignore",
    );
    expect(
      decide({ ...event, attendees: [member] }, rsvp, { from: "eli", me: "organizer" }).action,
    ).toBe("ignore");
    expect(
      decide({ ...event, attendees: [member] }, rsvp, { from: "mallory", me: "organizer" }).action,
    ).toBe("ignore");
  });

  test("counter requires a current non-declined attendee", () => {
    expect(
      decide({ ...event, attendees: [] }, counter, { from: "eli", me: "organizer" }).action,
    ).toBe("ignore");
    expect(
      decide({ ...event, attendees: [{ ...member, rsvp: "declined" }] }, counter, {
        from: "eli",
        me: "organizer",
      }).action,
    ).toBe("ignore");
    expect(
      decide({ ...event, attendees: [member] }, counter, { from: "eli", me: "organizer" }).action,
    ).toBe("card-only");
  });

  test("forged invitation cannot overwrite an existing organizer or impersonate a new one", () => {
    const forged = { kind: "calendar-invite" as const, payload: { ...payload, sequence: 999 } };
    expect(decide(event, forged, { from: "mallory", me: "eli" }).action).toBe("ignore");
    expect(decide(null, forged, { from: "mallory", me: "eli" }).action).toBe("ignore");
  });
});

describe("invite revision and RSVP replay", () => {
  test("an RSVP from before a renewed invitation is ignored", () => {
    const renewed = stampInvitationSequence([], [{ pubkey: "eli", rsvp: "pending" }], 3);
    expect(renewed[0].invitedSequence).toBe(3);
    expect(
      stampInvitationSequence(renewed, [{ pubkey: "eli", rsvp: "accepted" }], 4)[0].invitedSequence,
    ).toBe(3);
    const held = { ...event, sequence: 3, attendees: renewed };
    const answer = {
      kind: "calendar-rsvp" as const,
      payload: {
        eventId: event.id,
        sequence: 2,
        status: "accepted" as const,
        respondent: { pubkey: "eli" },
      },
    };
    expect(decide(held, answer, { from: "eli", me: "organizer" }).action).toBe("ignore");
    expect(
      decide(
        held,
        { ...answer, payload: { ...answer.payload, sequence: 3 } },
        { from: "eli", me: "organizer" },
      ).action,
    ).toBe("apply");
  });

  test("startup replay keeps the newest answer at the highest invitation revision", () => {
    const letter = (status: "accepted" | "declined", sequence: number) => ({
      envelope: {
        kind: "calendar-rsvp",
        from: "eli",
        body: JSON.stringify({
          eventId: event.id,
          sequence,
          status,
          respondent: { pubkey: "eli" },
        }),
      },
    });
    const newest = letter("declined", 3);
    expect(selectInboxReplay([newest, letter("accepted", 3), letter("accepted", 2)])).toEqual([
      newest,
    ]);
    expect(selectInboxReplay([letter("accepted", 2), newest])).toEqual([newest]);
  });

  test("adding an attendee alone preserves revision and does not need an update card", () => {
    const before = { ...event, attendees: [{ pubkey: "eli" }] };
    const added = { ...before, attendees: [...before.attendees, { pubkey: "kai" }] };
    expect(shouldAdvanceSequence(before, added)).toBe(false);
    expect(sharedContentChanged(before, added)).toBe(false);
    expect(shouldAdvanceSequence(before, { ...before, attendees: [] })).toBe(true);
    expect(shouldAdvanceSequence(before, { ...added, location: "Library" })).toBe(true);
  });
});
