// Letters between apps in mail's own folders: sealed there, whole in memory,
// and never lost for want of a key or for a write that stops.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { rejection } from "../../../std/testing/promise.ts";
import { bindFileSystem, type FileSystemHost } from "../../files/internal/files-binding.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { createMemoryRealFileRecords } from "../../files/internal/real-file-records.ts";
import * as storage from "../../identity/internal/identity-storage.ts";
import * as persistence from "../../identity/internal/identity-persistence.ts";
import * as keys from "../../identity/internal/keys.ts";
import * as mail from "../../mail.ts";
import { programFor } from "./kinds.ts";
import type { StoredEnvelope } from "./mail-model.ts";
import { letterFileFor } from "./letter-seal.ts";
import { settleLetters } from "./older-letters.ts";
import * as store from "./store.ts";

let root = "";
let files: FileSystemHost;
const cleanups: Array<() => unknown> = [];
/** Who the user is, and whose identity the computer keeps: a byte of the key. */
let me: number | null = 1;
let kept: number | null = 1;

const person = (byte: number | null) =>
  byte === null
    ? null
    : ({
        nostrPrivKey: new Uint8Array(32).fill(byte),
        nostrPubkey: String(byte).repeat(64),
        signingPubkey: String(byte).repeat(64),
        screenName: "Ada",
      } as never);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-mail-")));
  me = kept = 1;
  files = createRealFileSystem({
    closed: { yore: [] },
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => root },
    appDataRoot: join(root, "data"),
    records: createMemoryRealFileRecords(),
  });
  const spies = [
    spyOn(keys, "current").mockImplementation(() => person(me)),
    spyOn(keys, "requireCurrent").mockImplementation(() => person(me) as never),
    spyOn(keys, "loadOrCreate").mockImplementation(() =>
      me === null ? Promise.reject(new Error("no identity")) : Promise.resolve(person(me) as never),
    ),
    spyOn(storage, "getIdentity").mockImplementation(() => Promise.resolve(person(kept))),
  ];
  cleanups.push(bindFileSystem(files), bindTestStorage(new Map()), () => {
    for (const spy of spies) spy.mockRestore();
  });
  await store.ensureAllFolders();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await rm(root, { recursive: true, force: true });
});

const PASSWORD = "0123456789abcdef";
const INVITATION: StoredEnvelope = {
  v: 2,
  msgId: "m1",
  from: "a".repeat(64),
  fromName: "Grace",
  to: "1".repeat(64),
  subject: "Party",
  body: JSON.stringify({ password: PASSWORD }),
  sentAt: 5,
  kind: "calendar-invite",
  sig: "cd".repeat(64),
  proof: { protected: "p", payload: `has ${PASSWORD}`, signature: "s" },
};

const textOf = async (id: string) => (await files.readById(id)).body ?? "";
/** A letter as an older Yore filed it. */
async function older(folder: string, letter: StoredEnvelope): Promise<string> {
  const path = `${files.appDataFolder("mail")}/${folder}/older`;
  const { id } = await files.write(path, {
    type: "mail",
    creator: "mail",
    body: JSON.stringify(letter),
  } as never);
  if (!id) throw new Error("the letter has no id");
  return id;
}
const letters = async () =>
  (await files.list(files.appDataFolder("mail")))
    .map(({ name }) => name ?? "")
    .sort((a, b) => (a < b ? -1 : 1));

test("a letter between apps says in its file who, when and what kind, and is whole in memory", async () => {
  const { id } = await store.writeMessage("Inbox", INVITATION);
  const file = await textOf(id);
  expect(file).not.toContain(PASSWORD);
  expect(file).not.toContain(String(INVITATION.sig));
  const { body: _body, sig: _sig, proof: _proof, ...outside } = INVITATION;
  expect(JSON.parse(file)).toEqual({ ...outside, sealed: expect.any(String) as unknown });
  expect(await store.readEnvelope(id)).toEqual({ ...INVITATION, sealed: "" });

  await store.markRead(id, 9);
  expect(await textOf(id)).not.toContain(PASSWORD);
  expect(await store.readEnvelope(id)).toMatchObject({ ...INVITATION, readAt: 9 });
  // One whose kind is taken off it is no letter for people to read.
  await store.updateEnvelope(id, { kind: undefined });
  expect(await textOf(id)).not.toContain(PASSWORD);
  expect((await store.readEnvelope(id))?.body).toBe(INVITATION.body);
});

test("an ordinary letter's file can be read", async () => {
  const { id } = await store.writeMessage("Inbox", { ...INVITATION, kind: undefined, body: "Hi" });
  expect(JSON.parse(await textOf(id))).toMatchObject({ body: "Hi", sig: INVITATION.sig });
});

test("a letter that another identity sealed stays as it is until that one is back", async () => {
  const inbox = await store.writeMessage("Inbox", INVITATION);
  const outbox = await store.writeMessage("Outbox", INVITATION);
  const file = await textOf(inbox.id);
  me = kept = 2;
  const locked = await store.readEnvelope(inbox.id);
  expect(locked).toMatchObject({ msgId: "m1", subject: "Party", kind: "calendar-invite" });
  expect([locked?.body, locked?.sig, locked?.proof]).toEqual([undefined, undefined, undefined]);
  expect((await store.listFolder("Inbox")).map((item) => item.id)).toEqual([inbox.id]);

  expect(await store.updateEnvelope(inbox.id, { subject: "Mine" })).toBeNull();
  expect((await store.markRead(inbox.id))?.readAt).toBeUndefined();
  await settleLetters();
  expect(await textOf(inbox.id)).toBe(file);
  // It does not go out empty, and the same letter sent again is filed.
  expect(await store.findOutboxEnvelopes()).toEqual([]);
  expect((await store.findInboxLetters()).size).toBe(0);
  const shown = await mail.read(outbox.id);
  expect(shown?.envelope).toMatchObject({ body: "", bodyState: "sealed", kind: "calendar-invite" });

  me = kept = 1;
  expect(await store.readEnvelope(inbox.id)).toEqual({ ...INVITATION, sealed: "" });
  expect(await store.findOutboxEnvelopes()).toHaveLength(1);
});

test("a seal opens only the letter it was made for", async () => {
  const { id } = await store.writeMessage("Inbox", INVITATION);
  const { sealed } = JSON.parse(await textOf(id)) as StoredEnvelope;
  const other = await older("Inbox", { ...INVITATION, msgId: "m2", body: undefined, sealed });
  expect(await store.readEnvelope(other)).toMatchObject({ msgId: "m2", sealed });
});

test("an older letter is sealed, and says all that it said", async () => {
  const id = await older("Sent", INVITATION);
  await settleLetters();
  expect(await textOf(id)).not.toContain(PASSWORD);
  expect(await store.readEnvelope(id)).toEqual({ ...INVITATION, sealed: "" });
  expect(await letters()).toEqual([...store.FOLDERS].sort());
});

test("whatever stops the sealing leaves an older letter whole", async () => {
  const id = await older("Inbox", INVITATION);
  const before = await textOf(id);
  const whole = async () => {
    await settleLetters();
    expect(await textOf(id)).toBe(before);
    expect(await store.readEnvelope(id)).toEqual(INVITATION);
  };
  // No room for the copy; a copy that is not what was written; no write in place.
  const full = spyOn(files, "write").mockRejectedValue(new Error("ENOSPC"));
  await whole();
  full.mockRestore();
  const readById = files.readById.bind(files);
  const torn = spyOn(files, "readById").mockImplementation(async (asked: string) => {
    const record = await readById(asked);
    return asked === id ? record : { ...record, body: record.body?.slice(0, 40) };
  });
  await whole();
  torn.mockRestore();
  const refused = spyOn(files, "writeById").mockRejectedValue(new Error("EIO"));
  await whole();
  refused.mockRestore();
  // No identity, or not the one that the computer keeps.
  me = null;
  expect(await textOf(id)).toBe(before);
  await settleLetters();
  me = 1;
  for (const other of [null, 2]) {
    kept = other;
    await whole();
  }
  kept = 1;
  await settleLetters();
  expect(await textOf(id)).not.toContain(PASSWORD);
});

/** What the write in the letter's place does, the first time and after that. */
function writes(...each: ((write: typeof files.writeById) => typeof files.writeById)[]) {
  const write = files.writeById.bind(files);
  let made = 0;
  return spyOn(files, "writeById").mockImplementation((...args) => {
    const how = each[Math.min(made++, each.length - 1)];
    return how ? how(write)(...args) : write(...args);
  });
}
const torn: Parameters<typeof writes>[0] = (write) => (id, record, options) =>
  write(id, { ...record, body: record.body?.slice(0, 40) ?? "" }, options);
const refused: Parameters<typeof writes>[0] = () => () => Promise.reject(new Error("EIO"));

test("a letter that a write spoiled is put back, now or at a later start", async () => {
  const id = await older("Inbox", INVITATION);
  const before = await textOf(id);
  const once = writes(torn, (write) => write);
  await settleLetters();
  once.mockRestore();
  expect(await textOf(id)).toBe(before);
  expect(await letters()).toEqual([...store.FOLDERS].sort());

  // Nor could it be put back: the copy is all there is, and stays.
  const never = writes(torn, refused);
  await settleLetters();
  never.mockRestore();
  expect(await textOf(id)).not.toBe(before);
  expect(await letters()).toContain("Sealing");
  await settleLetters();
  expect(await letters()).toContain("Sealing");
  const now = Date.now();
  const later = spyOn(Date, "now").mockImplementation(() => now + 120_000);
  await settleLetters();
  later.mockRestore();
  expect(await store.readEnvelope(id)).toEqual({ ...INVITATION, sealed: "" });
  expect(await textOf(id)).not.toContain(PASSWORD);
  expect(await letters()).toEqual([...store.FOLDERS].sort());
});

test("what somebody wrote meanwhile is not written over", async () => {
  const id = await older("Outbox", INVITATION);
  const raced = writes(
    (write) => async (at, record, options) => {
      const entry = await write(at, record, options);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await write(at, { ...record, body: JSON.stringify({ ...INVITATION, attempts: 3 }) });
      return entry;
    },
    (write) => write,
  );
  await settleLetters();
  raced.mockRestore();
  expect(await store.readEnvelope(id)).toMatchObject({ body: INVITATION.body, attempts: 3 });
});

test("who became somebody else here still has the letters of who they were", async () => {
  const { id } = await store.writeMessage("Inbox", INVITATION);
  me = kept = 2;
  const earlier = spyOn(persistence, "identityPersistence").mockReturnValue({
    earlierIdentities: () => Promise.resolve([person(1)]),
  } as never);
  cleanups.push(() => {
    earlier.mockRestore();
  });
  expect(await store.readEnvelope(id)).toEqual({ ...INVITATION, sealed: "" });
  expect((await store.markRead(id, 9))?.readAt).toBe(9);
  me = kept = 1;
  // (Now it is sealed for who they are.)
  earlier.mockReturnValue({ earlierIdentities: () => Promise.resolve([]) } as never);
  expect((await store.readEnvelope(id))?.body).toBeUndefined();
});

test("while mail's folder is synced nothing in it is sealed", async () => {
  const { id } = await store.writeMessage("Inbox", INVITATION);
  const share = `${files.appDataFolder("sync")}/share`;
  await files.mkdir(files.appDataFolder("sync"));
  await files.mkdir(share);
  await files.writeText(
    `${share}/share.json`,
    JSON.stringify({ id: "share", localRoot: files.appDataFolder("mail") }),
  );
  await settleLetters();
  expect(JSON.parse(await textOf(id))).toEqual(INVITATION);
  expect(await store.readEnvelope(id)).toEqual(INVITATION);
  await store.markRead(id, 9);
  expect(JSON.parse(await textOf(id))).toEqual({ ...INVITATION, readAt: 9 });

  // While nobody can say, all stay as they are.
  await files.writeText(`${share}/share.json`, "{");
  const before = await textOf(id);
  expect(await rejection(settleLetters())).toBeInstanceOf(Error);
  expect(await textOf(id)).toBe(before);

  await files.remove(`${share}/share.json`);
  await settleLetters();
  expect(await textOf(id)).not.toContain(PASSWORD);
  expect(await store.readEnvelope(id)).toEqual({ ...INVITATION, readAt: 9, sealed: "" });
});

test("a letter's file is made another identity's only with the key that sealed it", async () => {
  const { id } = await store.writeMessage("Inbox", INVITATION);
  const file = await textOf(id);
  const key = (byte: number) => new Uint8Array(32).fill(byte);
  expect(await letterFileFor(file, key(1), null)).toEqual({ text: file, closed: false });
  expect(await letterFileFor(file, key(2), null)).toEqual({ text: file, closed: true });
  expect(await letterFileFor(file, key(2), key(3))).toEqual({ text: file, closed: true });
  const { text, closed } = await letterFileFor(file, key(2), key(1));
  expect(closed).toBe(false);
  expect(text).not.toContain(PASSWORD);
  me = kept = 2;
  expect(await store.envelopeFromRecord({ body: text })).toEqual({ ...INVITATION, sealed: "" });
});

test("a program that does not declare the kind sees that there is a letter, not its text", async () => {
  const program = programFor({ app: "" });
  const draft = { to: "a".repeat(64), subject: "Party", body: PASSWORD, kind: "calendar-invite" };
  const id = await mail.saveDraft(draft);
  expect((await mail.read(id))?.envelope).toMatchObject({ body: PASSWORD, bodyState: "open" });
  expect((await mail.read(id, { program }))?.envelope).toMatchObject({
    subject: "Party",
    kind: "calendar-invite",
    body: "",
    bodyState: "withheld",
  });
  const [listed] = await mail.list("Drafts", { program });
  expect(listed?.envelope).toMatchObject({ body: "", bodyState: "withheld" });
  expect(await rejection(mail.proofFor(id, { program }))).toMatchObject({
    code: "PERMISSION_DENIED",
  });
  // What it saves over it is a letter of its own.
  expect(await mail.saveDraft({ body: "" }, id, { program })).not.toBe(id);
  expect((await mail.read(id))?.envelope.body).toBe(PASSWORD);
});
