// A program's calendar book asks before it changes what this desktop shares
// or syncs, as the Sharing and Sync services do: publishing asks "network",
// sharing, joining, stopping and leaving ask "sync". A program that ships
// with the desktop (Calendar itself) is not asked. The prompt is the dialog
// service, stubbed here to refuse.
import { expect, mock, test } from "bun:test";

const asked: string[] = [];
const real = await import("../../../system/dialog.ts");
await mock.module("../../../system/dialog.ts", () => ({
  ...real,
  customDialog: (opts: { title: string }) => {
    asked.push(opts.title);
    return { result: () => Promise.resolve(false) };
  },
}));

const { bookFor } = await import("./book.ts");
type CalendarBook = import("./book.ts").CalendarBook;
const { memoryCalendar } = await import("./testing.ts");
const { makeProgram } = await import("../../../system/program/internal/program.ts");

const me = { pubkey: "a".repeat(64), name: "Ada" };
const stranger = () => makeProgram({ title: "Script", path: "", end() {} });

test("publishing asks an unshipped program before it touches File Sharing", async () => {
  asked.length = 0;
  const book = bookFor(memoryCalendar(() => 0, me).core, undefined, stranger());
  expect(await book.publish("mine", false, false).catch((e: unknown) => e)).toBeInstanceOf(Error);
  expect(asked).toEqual(["Change Network Settings"]);
  book.close();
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
