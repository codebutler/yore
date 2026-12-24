// The book's save and delete over the memory engine: which invitations,
// updates, cancellations and counter-proposals each change sends, and the
// sequence an organizer's change advances (the rules store.ts applies on
// the desktop, which testing.ts mirrors).
import { expect, test } from "bun:test";
import { bookFor } from "./book.ts";
import { memoryCalendar } from "./testing.ts";
import { Color } from "../../../std/color.ts";
import { clockText } from "../../../system/time-format/internal/clock-text.ts";
import type { EventForm } from "../../calendar.ts";

const me = { pubkey: "a".repeat(64), name: "Ada" };
const bob = { pubkey: "b".repeat(64), name: "Bob", rsvp: "pending" };
const cy = { pubkey: "c".repeat(64), name: "Cy", rsvp: "pending" };
const organizer = "d".repeat(64);
const now = new Date(2003, 5, 9, 10).getTime();
const day = new Date(2003, 5, 10).getTime();

function setup() {
  const memory = memoryCalendar(() => now, me);
  const book = bookFor(memory.core);
  return { memory, book };
}

/** A new event's form on `day`, 09:00 to 10:00, with `people` invited. */
async function draft(
  book: ReturnType<typeof setup>["book"],
  people: EventForm["people"],
): Promise<EventForm> {
  const form = (await book.draft(day)).form;
  return { ...form, title: "Review", startTime: "09:00", endTime: "10:00", people };
}

test("a calendar is shown by one line, and stored by the name it was given", async () => {
  const { memory, book } = setup();
  await memory.core.createCalendar("👨‍👩‍👧 Family\nand more", "share");
  const stored = () => memory.core.folders().at(-1);
  const id = stored()?.id ?? "";
  const shown = book.calendars().at(-1)?.name ?? "";
  expect(shown).toBe("👨👩👧 Family and more");
  await book.recolorCalendar(id, Color.accent);
  await book.renameCalendar(id, shown);
  expect(stored()).toMatchObject({ name: "👨‍👩‍👧 Family\nand more", color: "accent" });
  await book.renameCalendar(id, "Home");
  expect(stored()?.name).toBe("Home");
  book.close();
});

test("the times it writes are in its reader's hours", async () => {
  const chosen = async (hours: "12" | "24") => {
    const text = clockText({ hours: () => hours, locale: () => "en-US" });
    const book = bookFor(memoryCalendar(() => now, me, text).core);
    const { message } = await book.pick(day, 0.5, await draft(book, []));
    book.close();
    return message;
  };
  expect(await chosen("12")).toBe("Selected 2:00 PM");
  expect(await chosen("24")).toBe("Selected 14:00");
});

test("a new event with invitees sends each of them an invitation", async () => {
  const { memory, book } = setup();
  const id = await book.save(await draft(book, [bob, cy]));
  expect(memory.sent()).toEqual([{ kind: "invite", eventId: id, to: [bob.pubkey, cy.pubkey] }]);
  book.close();
});

test("changing what invitees see sends an update and advances the sequence", async () => {
  const { memory, book } = setup();
  const id = await book.save(await draft(book, [bob, cy]));
  const before = memory.core.event(id)?.sequence ?? 0;
  const editor = await book.edit(id, 0);
  if (!editor) throw new Error("the event was not saved");
  await book.save({ ...editor.form, title: "Design review" });
  const updates = memory.sent().filter((letter) => letter.kind === "update");
  expect(updates).toEqual([{ kind: "update", eventId: id, to: [bob.pubkey, cy.pubkey] }]);
  expect(memory.core.event(id)?.sequence).toBe(before + 1);
  book.close();
});

test("a private note changes nothing invitees see: no letter, no new sequence", async () => {
  const { memory, book } = setup();
  const id = await book.save(await draft(book, [bob]));
  const editor = await book.edit(id, 0);
  if (!editor) throw new Error("the event was not saved");
  const sent = memory.sent().length;
  await book.save({ ...editor.form, privateNote: "bring slides" });
  expect(memory.sent().length).toBe(sent);
  expect(memory.core.event(id)?.sequence).toBe(0);
  book.close();
});

test("a removed invitee gets a cancellation", async () => {
  const { memory, book } = setup();
  const id = await book.save(await draft(book, [bob, cy]));
  const editor = await book.edit(id, 0);
  if (!editor) throw new Error("the event was not saved");
  await book.save({
    ...editor.form,
    people: editor.form.people.filter((p) => p.pubkey !== cy.pubkey),
  });
  expect(memory.sent()).toContainEqual({ kind: "cancel", eventId: id, to: [cy.pubkey] });
  book.close();
});

test("deleting an event cancels it for everyone invited", async () => {
  const { memory, book } = setup();
  const id = await book.save(await draft(book, [bob, cy]));
  await book.remove(id, 0, true);
  expect(memory.sent()).toContainEqual({
    kind: "cancel",
    eventId: id,
    to: [bob.pubkey, cy.pubkey],
  });
  expect(memory.core.event(id)).toBe(null);
  book.close();
});

test("an attendee who moves the time proposes it to the organizer instead", async () => {
  const { memory, book } = setup();
  const start = new Date(2003, 5, 10, 9).getTime();
  const held = await memory.core.create(
    {
      title: "Their meeting",
      location: "",
      notes: "",
      category: "work",
      allDay: false,
      dtStart: start,
      dtEnd: start + 3_600_000,
      recur: null,
      exdates: [],
      overrides: {},
      organizer,
      attendees: [{ pubkey: me.pubkey, name: me.name, rsvp: "accepted" }],
    },
    "mine",
  );
  if (!held) throw new Error("the invitation was not stored");
  const editor = await book.edit(held.id, 0);
  if (!editor) throw new Error("the invitation is missing");
  expect(editor.attendeeCopy).toBe(true);
  await book.save({ ...editor.form, startTime: "11:00", endTime: "12:00" });
  expect(memory.sent()).toEqual([{ kind: "counter", eventId: held.id, to: [organizer] }]);
  // The proposal leaves the organizer's time alone.
  expect(memory.core.event(held.id)?.dtStart).toBe(start);
  book.close();
});
