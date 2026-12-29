import { expect, test } from "bun:test";
import { rebaseEventChange } from "./event-merge.ts";
import type { CalendarEventRecord } from "./store.ts";

const read: CalendarEventRecord = {
  id: "e",
  title: "Lunch",
  location: "Canteen",
  privateNote: "",
  dtStart: 1,
  dtEnd: 2,
  attendees: [{ pubkey: "a" }, { pubkey: "b" }, { pubkey: "c" }],
};

test("a change made for the event as it is stays as it is", () => {
  const partial = { title: "Lunch", location: "Roof" };
  expect(rebaseEventChange(read, partial, { ...read })).toBe(partial);
});

test("what this program did not change stays as the other left it", () => {
  const current = { ...read, location: "Garden", privateNote: "bring cake" };
  expect(
    rebaseEventChange(read, { title: "Late lunch", location: "Canteen", privateNote: "" }, current),
  ).toEqual({ title: "Late lunch" });
});

test("two answers, one added and one taken off all arrive", () => {
  const current = {
    ...read,
    attendees: [{ pubkey: "a", rsvp: "accepted" }, { pubkey: "b" }, { pubkey: "d" }],
  };
  const attendees = [{ pubkey: "a" }, { pubkey: "b", rsvp: "declined" }, { pubkey: "c" }];
  expect(rebaseEventChange(read, { attendees }, current)).toEqual({
    attendees: [
      { pubkey: "a", rsvp: "accepted" },
      { pubkey: "b", rsvp: "declined" },
      { pubkey: "d" },
    ],
  });
});

test("an event's times go together: it cannot end before it starts", () => {
  const moved = { ...read, dtStart: 5, dtEnd: 6 };
  const form = { title: "Lunch", dtStart: 1, dtEnd: 3 };
  expect({ ...moved, ...rebaseEventChange(read, form, moved) }).toMatchObject({
    dtStart: 1,
    dtEnd: 3,
  });
  // The end alone, as a script gives it.
  expect({ ...moved, ...rebaseEventChange(read, { dtEnd: 3 }, moved) }).toMatchObject({
    dtStart: 1,
    dtEnd: 3,
  });
  // One day left out here, the event moved there: both.
  expect({ ...moved, ...rebaseEventChange(read, { exdates: [9] }, moved) }).toMatchObject({
    dtStart: 5,
    dtEnd: 6,
    exdates: [9],
  });
});

test("an attendee taken off stays off when their answer arrives", () => {
  const current = { ...read, attendees: [{ pubkey: "a" }, { pubkey: "c" }] };
  const attendees = [{ pubkey: "a" }, { pubkey: "b", rsvp: "accepted" }, { pubkey: "c" }];
  expect(rebaseEventChange(read, { attendees }, current)).toEqual({
    attendees: [{ pubkey: "a" }, { pubkey: "c" }],
  });
});

test("a later revision is taken whole, but for what is the user's own", () => {
  const first = { ...read, sequence: 1 };
  const second = { ...first, sequence: 2, location: "Roof", privateNote: "bring cake" };
  const third = { ...first, sequence: 3 };
  expect(rebaseEventChange(first, third, second)).toMatchObject({
    sequence: 3,
    location: "Canteen",
    title: "Lunch",
  });
  expect(rebaseEventChange(first, third, second)).not.toHaveProperty("privateNote");
  // An answer to the revision that was read does not bring that one back.
  const answer = { ...first, attendees: [{ pubkey: "a", rsvp: "accepted" }] };
  expect(rebaseEventChange(first, answer, second)).toEqual({
    attendees: [{ pubkey: "a", rsvp: "accepted" }],
  });
});
