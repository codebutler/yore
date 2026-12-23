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
