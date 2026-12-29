// A program's calendar book asks before it changes what this desktop shares
// or syncs, as the Sharing and Sync services do: publishing and stopping
// publishing ask "network", sharing, joining, stopping and leaving ask
// "sync". Every letter it sends as the user (invitations, updates,
// cancellations, answers, proposals, share cards) asks "mail", as Mail does,
// Find a Time's signed requests ask "sign", and opening an event's Buzz
// room asks "chat". A program that ships
// with the desktop (Calendar itself) is not asked. The prompt is the dialog
// service, stubbed here to refuse.
import { expect, mock, test } from "bun:test";
import type { CalendarBook } from "./book.ts";

const asked: string[] = [];
const real = await import("../../../system/dialog/internal/open-dialog.ts");
await mock.module("../../../system/dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: (opts: { title: string }) => {
    asked.push(opts.title);
    return Promise.resolve(false);
  },
}));

const { bookFor } = await import("./book.ts");
const { memoryCalendar } = await import("./testing.ts");
const { makeProgram } = await import("../../../system/program/internal/program.ts");

const me = { pubkey: "a".repeat(64), name: "Ada" };
const stranger = () => makeProgram({ title: "Script", path: "", end() {} });

test("publishing asks an unshipped program, which cannot turn File Sharing on by it", async () => {
  const { core } = memoryCalendar(() => 0, me);
  for (const fileSharing of [false, true]) {
    asked.length = 0;
    const publishState = () => ({ ...core.publishState(), fileSharing });
    const book = bookFor({ ...core, publishState }, undefined, stranger());
    expect(await book.publish("mine", false, false).catch((e: unknown) => e)).toBeInstanceOf(Error);
    expect(asked).toEqual(fileSharing ? ["Change Network Settings"] : []);
    book.close();
  }
});

test("sharing, joining, stopping and leaving ask an unshipped program to pair folders", async () => {
  // A fresh program each time, so no earlier answer stands in for this one.
  const calls: ((book: CalendarBook) => Promise<unknown>)[] = [
    (book) => book.share("mine", ["b".repeat(64)]),
    (book) => book.inviteLink("mine"),
    (book) => book.joinLink("calendar:join?s=x"),
    (book) => book.stopSharing("mine"),
    (book) => book.leave("mine", false),
  ];
  for (const call of calls) {
    asked.length = 0;
    const book = bookFor(memoryCalendar(() => 0, me).core, undefined, stranger());
    expect(await call(book).catch((e: unknown) => e)).toBeInstanceOf(Error);
    expect(asked).toEqual(["Pair Folders"]);
    book.close();
  }
});

test("letters signed as the user ask an unshipped program to send mail", async () => {
  const bob = { pubkey: "b".repeat(64), name: "Bob", rsvp: "pending" };
  // An invitation the user holds, organized by someone else.
  const held = async (memory: ReturnType<typeof memoryCalendar>) => {
    const event = await memory.core.create(
      {
        title: "Their meeting",
        location: "",
        notes: "",
        category: "work",
        allDay: false,
        dtStart: 3_600_000,
        dtEnd: 7_200_000,
        recur: null,
        exdates: [],
        overrides: {},
        organizer: "d".repeat(64),
        attendees: [{ pubkey: me.pubkey, name: me.name, rsvp: "pending" }],
      },
      "mine",
    );
    if (!event) throw new Error("the invitation was not stored");
    return event.id;
  };
  const calls: ((
    book: CalendarBook,
    memory: ReturnType<typeof memoryCalendar>,
  ) => Promise<unknown>)[] = [
    async (book) => book.save({ ...(await book.draft(0)).form, title: "Review", people: [bob] }),
    async (book, memory) => book.respond(await held(memory), "accepted"),
    async (book, memory) => book.remove(await held(memory), 0, true),
  ];
  for (const call of calls) {
    asked.length = 0;
    const memory = memoryCalendar(() => 0, me);
    const book = bookFor(memory.core, undefined, stranger());
    expect(await call(book, memory).catch((e: unknown) => e)).toBeInstanceOf(Error);
    expect(asked).toEqual(["Send Mail as You"]);
    // Refused before anything was sent.
    expect(memory.sent()).toEqual([]);
    book.close();
  }
});

test("a new event with nobody invited sends nothing, so asks nothing", async () => {
  asked.length = 0;
  const book = bookFor(memoryCalendar(() => 0, me).core, undefined, stranger());
  await book.save({ ...(await book.draft(0)).form, title: "Alone", people: [] });
  expect(asked).toEqual([]);
  book.close();
});

test("asking invitees when they are free asks an unshipped program to sign as the user", async () => {
  asked.length = 0;
  const book = bookFor(memoryCalendar(() => 0, me).core, undefined, stranger());
  const form = {
    ...(await book.draft(0)).form,
    people: [{ pubkey: "b".repeat(64), name: "Bob", rsvp: "pending" }],
  };
  expect(await book.ask(0, form).catch((e: unknown) => e)).toBeInstanceOf(Error);
  expect(asked).toEqual(["Sign as You"]);
  book.close();
});

test("opening an event's Buzz room asks an unshipped program to chat as the user", async () => {
  asked.length = 0;
  const memory = memoryCalendar(() => 0, me);
  const event = await memory.core.create(
    {
      title: "Standup",
      location: "",
      notes: "",
      category: "work",
      allDay: false,
      dtStart: 3_600_000,
      dtEnd: 7_200_000,
      recur: null,
      exdates: [],
      overrides: {},
      meeting: { kind: "buzz-room", room: "standup", password: "x" },
    },
    "mine",
  );
  if (!event) throw new Error("the event was not stored");
  const book = bookFor(memory.core, undefined, stranger());
  expect(await book.openRoom(event.id, 0, 0).catch((e: unknown) => e)).toBeInstanceOf(Error);
  expect(asked).toEqual(["Chat as You"]);
  book.close();
});

test("stopping publishing asks an unshipped program, as publishing does", async () => {
  asked.length = 0;
  const book = bookFor(memoryCalendar(() => 0, me).core, undefined, stranger());
  expect(await book.stopPublishing("mine").catch((e: unknown) => e)).toBeInstanceOf(Error);
  expect(asked).toEqual(["Change Network Settings"]);
  book.close();
});

test("Calendar itself, a shipped program, is not asked", async () => {
  asked.length = 0;
  const calendar = makeProgram({
    title: "Calendar",
    path: "/Apps/Personal",
    shipped: true,
    end() {},
  });
  const book = bookFor(memoryCalendar(() => 0, me).core, undefined, calendar);
  await book.stopSharing("mine");
  expect(asked).toEqual([]);
  book.close();
});
