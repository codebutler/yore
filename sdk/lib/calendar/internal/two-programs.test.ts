// Calendar and Mail as programs of their own over one calendar folder: what
// one writes from an old copy must not undo what the other wrote.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import type { FileSystemHost } from "../../../system/files/internal/files-binding.ts";
import { bindFileSystem } from "../../../system/files/internal/files-binding.ts";
import { createRealFileSystem } from "../../../system/files/internal/real-file-system.ts";
import {
  createMemoryRealFileRecords,
  type RealFileRecords,
} from "../../../system/files/internal/real-file-records.ts";
import * as keys from "../../../system/identity/internal/keys.ts";
import * as mail from "../../../system/mail.ts";
import { calendarRoot, eventFromText, serializeEvent } from "./calendars.ts";
import { respondToInvite } from "./invites.ts";
import {
  createCalendar,
  createEvent,
  getEvent,
  moveEventToCalendar,
  reloadEvents,
  settleRooms,
  updateEvent,
} from "./store.ts";

let root = "";
let mine: FileSystemHost;
/** One database, as the programs of one computer share it. */
let records: RealFileRecords;
const cleanups: Array<() => unknown> = [];

function program(): FileSystemHost {
  return createRealFileSystem({
    closed: { yore: [] },
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => root },
    appDataRoot: join(root, "data"),
    records,
  });
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-calendar-")));
  records = createMemoryRealFileRecords();
  mine = program();
  cleanups.push(bindFileSystem(mine), bindTestStorage(new Map()));
  await reloadEvents();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await rm(root, { recursive: true, force: true });
});

/** The one event file, as another program sees and writes it. */
async function theOther() {
  const files = program();
  const [entry] = (await files.list(calendarRoot())).filter((each) => each.type !== "folder");
  const path = entry?.path;
  if (!path) throw new Error("no event file");
  const read = async () => {
    const event = eventFromText(await files.readText(path));
    if (!event) throw new Error("not an event");
    return event;
  };
  return {
    path,
    files,
    read,
    write: async (change: Record<string, unknown>) =>
      files.writeText(path, serializeEvent({ ...(await read()), ...change })),
  };
}

const HOUR = 3_600_000;

test("a change is laid over the file as it is now, not over the copy read before", async () => {
  const made = await createEvent({ title: "Lunch", dtStart: HOUR, dtEnd: 2 * HOUR });
  const id = String(made?.id);
  const other = await theOther();
  await other.write({ location: "Garden", privateNote: "bring cake" });
  // This program has not heard of it.
  expect(getEvent(id)?.location).not.toBe("Garden");

  await updateEvent(id, { title: "Late lunch" });
  expect(await other.read()).toMatchObject({
    title: "Late lunch",
    location: "Garden",
    privateNote: "bring cake",
  });
  expect(getEvent(id)).toMatchObject({ title: "Late lunch", location: "Garden" });
});

test("a write that lands between the read and the write is not lost either", async () => {
  const id = String((await createEvent({ title: "Lunch", dtStart: HOUR, dtEnd: 2 * HOUR }))?.id);
  const other = await theOther();
  const write = mine.writeById;
  let raced = 0;
  const writing = spyOn(mine, "writeById").mockImplementation(async (...args) => {
    if (raced++ === 0) await other.write({ location: "Garden, at the back" });
    return write.apply(mine, args);
  });
  cleanups.push(() => {
    writing.mockRestore();
  });
  await updateEvent(id, { title: "Late lunch" });
  expect(raced).toBe(2);
  expect(await other.read()).toMatchObject({
    title: "Late lunch",
    location: "Garden, at the back",
  });
});

test("a file another program put in its place, unknown to the records, is the event still", async () => {
  const id = String((await createEvent({ title: "Lunch", dtStart: HOUR, dtEnd: 2 * HOUR }))?.id);
  const other = await theOther();
  records = createMemoryRealFileRecords();
  const stranger = await theOther();
  await stranger.write({ location: "Garden" });
  await updateEvent(id, { title: "Late lunch" });
  expect(await other.read()).toMatchObject({ title: "Late lunch", location: "Garden" });
});

test("an event the other program removed is not written back", async () => {
  const id = String((await createEvent({ title: "Lunch", dtStart: HOUR, dtEnd: 2 * HOUR }))?.id);
  const other = await theOther();
  await other.files.remove(other.path);
  const error = await updateEvent(id, { title: "Late lunch" }).catch((reason: unknown) => reason);
  expect(String(error)).toContain("removed or replaced");
  expect(await other.files.exists(other.path)).toBe(false);
  expect(getEvent(id)).toBeNull();
});

/** Whose desktop this is: its key is all these bytes. */
function identity(byte: number) {
  const loading = spyOn(keys, "loadOrCreate").mockResolvedValue({
    nostrPrivKey: new Uint8Array(32).fill(byte),
  } as never);
  cleanups.push(() => {
    loading.mockRestore();
  });
}
const PASSWORD = "0123456789abcdef".repeat(2);
const ROOM = { kind: "buzz-room" as const, room: "cal-party", password: PASSWORD };

test("an event's file has its room's password sealed, and a change leaves it so", async () => {
  identity(1);
  await createEvent({ id: "party", title: "Party", dtStart: HOUR, dtEnd: 2 * HOUR, meeting: ROOM });
  const other = await theOther();
  const { meeting } = await other.read();
  expect(await other.files.readText(other.path)).not.toContain(PASSWORD);
  expect(meeting).toMatchObject({ kind: "buzz-room", room: "cal-party" });
  expect(meeting).toHaveProperty("sealed");
  expect(meeting).not.toHaveProperty("password");

  await reloadEvents();
  expect(getEvent("party")?.meeting).toEqual(ROOM);
  await updateEvent("party", { title: "Party, moved" });
  expect(await other.read()).toMatchObject({ title: "Party, moved", meeting });
  expect(getEvent("party")?.meeting).toEqual(ROOM);
});

test("a file that says its room's password is sealed, and is otherwise as it was", async () => {
  identity(1);
  await createEvent({ id: "party", title: "Party", dtStart: HOUR, dtEnd: 2 * HOUR });
  const other = await theOther();
  await other.write({ meeting: ROOM, updatedAt: 5 });
  const before = await other.read();
  await reloadEvents();
  expect(getEvent("party")?.meeting).toEqual(ROOM);
  await settleRooms();
  const after = await other.read();
  expect(JSON.stringify(after)).not.toContain(PASSWORD);
  expect({ ...after, meeting: null }).toEqual({ ...before, meeting: null });
  // Another desktop of the same user makes the same file of it.
  const sealed = await other.files.readText(other.path);
  await other.write({ meeting: ROOM });
  await settleRooms();
  expect(await other.files.readText(other.path)).toBe(sealed);
  await reloadEvents();
  expect(getEvent("party")?.meeting).toEqual(ROOM);
});

test("another identity has no password from the file, and leaves the seal in it", async () => {
  identity(1);
  await createEvent({ id: "party", title: "Party", dtStart: HOUR, dtEnd: 2 * HOUR, meeting: ROOM });
  const other = await theOther();
  const { meeting } = await other.read();
  identity(2);
  await reloadEvents();
  expect(getEvent("party")?.meeting).toMatchObject({ room: "cal-party", password: "" });
  await updateEvent("party", { privateNote: "bring cake" });
  expect(await other.read()).toMatchObject({ privateNote: "bring cake", meeting });
});

/** Whether the folder is kept in step with other desktops. */
async function synced(folder: string, isSynced: boolean): Promise<void> {
  const record = `${mine.appDataFolder("sync")}/share`;
  await mine.mkdir(mine.appDataFolder("sync"));
  await mine.mkdir(record);
  if (isSynced) await mine.writeText(`${record}/share.json`, JSON.stringify({ localRoot: folder }));
  else await mine.remove(`${record}/share.json`);
}

test("who has a shared calendar too can join its meetings", async () => {
  identity(1);
  const family = await createCalendar("Family");
  const when = { dtStart: HOUR, dtEnd: 2 * HOUR, meeting: ROOM };
  await createEvent({ id: "party", title: "Party", ...when }, { calendarId: family.id });
  const seenBy = async (byte: number) => {
    identity(byte);
    await reloadEvents();
    const seen = getEvent("party")?.meeting?.password;
    identity(1);
    await reloadEvents();
    return seen;
  };
  expect(await seenBy(2)).toBe("");
  await synced(family.path, true);
  await settleRooms();
  expect(await seenBy(2)).toBe(PASSWORD);
  await updateEvent("party", { title: "Party, moved" });
  expect(await seenBy(2)).toBe(PASSWORD);

  // One that comes from My Calendar, and all once it is shared no more.
  await createEvent({ id: "lunch", title: "Lunch", ...when });
  await moveEventToCalendar("lunch", family.id);
  const textOf = async (title: string) => mine.readText(`${family.path}/${title}`);
  const names = (await mine.list(family.path)).map(({ name }) => name ?? "");
  const lunch = names.find((name) => name.startsWith("Lunch")) ?? "";
  expect(await textOf(lunch)).toContain(PASSWORD);
  await synced(family.path, false);
  await settleRooms();
  expect(await textOf(lunch)).not.toContain(PASSWORD);
  expect(await seenBy(2)).toBe("");
  expect(getEvent("party")?.meeting).toEqual(ROOM);
});

const ORGANIZER = "ab".repeat(32);
const ME = { pubkey: "cd".repeat(32), screenName: "Me" };
const invitation = (over: Record<string, unknown> = {}) =>
  ({
    eventId: "party",
    sequence: 1,
    title: "Party",
    dtStart: HOUR,
    dtEnd: 2 * HOUR,
    organizer: { pubkey: ORGANIZER, name: "Your bank" },
    ...over,
  }) as unknown as Parameters<typeof respondToInvite>[0];

test("an invitation answered from an old copy leaves the newer version alone", async () => {
  await createEvent({
    id: "party",
    title: "Party",
    dtStart: HOUR,
    dtEnd: 2 * HOUR,
    organizer: ORGANIZER,
    sequence: 1,
    attendees: [],
  });
  const sent = spyOn(mail, "send").mockResolvedValue({} as never);
  cleanups.push(() => {
    sent.mockRestore();
  });
  const other = await theOther();
  await other.write({ sequence: 3, title: "Party, moved", dtStart: 5 * HOUR, dtEnd: 6 * HOUR });
  await respondToInvite(invitation(), "accepted", ME, ORGANIZER, "Ann").catch(() => {});
  expect(await other.read()).toMatchObject({
    sequence: 3,
    title: "Party, moved",
    dtStart: 5 * HOUR,
  });
});

test("an answer goes out only once the event is stored, under the name the user knows", async () => {
  const order: string[] = [];
  const sent = spyOn(mail, "send").mockImplementation(async (letter) => {
    const other = await theOther();
    order.push(`${String(letter.kind)}: ${String((await other.read()).title).slice(0, 5)}`);
    return {} as never;
  });
  const inbox = spyOn(mail, "list").mockResolvedValue([]);
  cleanups.push(() => {
    sent.mockRestore();
    inbox.mockRestore();
  });
  // Longer than a disk takes for a name, and with what no name may hold.
  await respondToInvite(
    invitation({ title: `Party\u0000 ${"é".repeat(400)}` }),
    "accepted",
    ME,
    ORGANIZER,
    "Ann",
  );
  expect(order).toEqual(["calendar-rsvp: Party"]);
  expect(getEvent("party")?.organizerName).toBe("Ann");

  // Nothing is sent when it could not be stored.
  sent.mockClear();
  const failing = spyOn(mine, "write").mockRejectedValue(new Error("The disk is full"));
  const failingText = spyOn(mine, "writeText").mockRejectedValue(new Error("The disk is full"));
  cleanups.push(() => {
    failing.mockRestore();
    failingText.mockRestore();
  });
  const error = await respondToInvite(
    invitation({ eventId: "other" }),
    "accepted",
    ME,
    ORGANIZER,
    "Ann",
  ).catch((reason: unknown) => reason);
  expect(String(error)).toContain("The disk is full");
  expect(sent).not.toHaveBeenCalled();
});
