import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleKeyring } from "./fixtures/keyring-sample.ts";
import {
  guardKeyrings,
  isFileOf,
  keyringFolder,
  notWrittenSince,
  requireRoom,
  setBrokenAside,
  tendKeyrings,
  type WriteWhole,
} from "./keyring-files.ts";

const LOGIN = "login.keyring";
const WORK = "work.keyring";
const PATH = "/org/freedesktop/secrets/collection/login";

let data = "";
let folder = "";
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "yore-keyrings-"));
  folder = keyringFolder(data);
  mkdirSync(folder, { recursive: true });
});
afterEach(() => {
  rmSync(data, { recursive: true, force: true });
});

const file = (name: string) => join(folder, name);
const bytesOf = (name: string): Uint8Array => readFileSync(file(name));
const timeOf = (name: string) => statSync(file(name), { bigint: true }).mtimeNs;
/** Writes one as oo7 does: another file, which takes the name. */
const save = (name: string, bytes: Uint8Array) => {
  writeFileSync(file(".tmp"), bytes);
  renameSync(file(".tmp"), file(name));
};
const names = () => readdirSync(folder).sort();
const bytes = (text: string) => new TextEncoder().encode(text);

/** A disk on which `room` more bytes find a place. */
const full =
  (room = 0): WriteWhole =>
  (path, given) => {
    writeFileSync(path, given.subarray(0, room), { flag: "wx" });
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  };

test("each keyring has a copy of its own, for the user alone", async () => {
  save(LOGIN, sampleKeyring("one"));
  save(WORK, sampleKeyring("two"));
  const copies = new Map<string, bigint>();
  expect([...(await tendKeyrings(folder, { copies })).renewed].sort()).toEqual([LOGIN, WORK]);
  expect(bytesOf(`${LOGIN}.yore-copy`)).toEqual(bytesOf(LOGIN));
  expect(bytesOf(`${WORK}.yore-copy`)).toEqual(bytesOf(WORK));
  expect(statSync(file(`${LOGIN}.yore-copy`)).mode & 0o777).toBe(0o600);
  // None of them ends as oo7 has its keyrings end.
  expect(names().filter((name) => name.endsWith(".keyring"))).toEqual([LOGIN, WORK]);
  expect(await tendKeyrings(folder, { copies })).toEqual({
    mended: [],
    lost: [],
    renewed: [],
    emptied: [],
  });
});

for (const [how, left] of [
  ["empty", 0],
  ["cut off halfway", 100],
] as const)
  test(`a file that a save left ${how} is mended, and the others are not touched`, async () => {
    const good = sampleKeyring("one", 1_750_000_000);
    save(LOGIN, good);
    save(WORK, sampleKeyring("two"));
    const copies = new Map<string, bigint>();
    await tendKeyrings(folder, { copies });
    const work = timeOf(WORK);
    save(LOGIN, sampleKeyring("one", 1_760_000_000).subarray(0, left));
    const written = timeOf(LOGIN);
    const { mended, lost } = await tendKeyrings(folder, { copies, write: full() });
    expect(mended).toEqual([{ name: LOGIN, savedAt: 1_750_000_000_000 }]);
    expect(lost).toEqual([]);
    expect(bytesOf(LOGIN)).toEqual(good);
    // oo7 writes to a file only while it has the time that oo7 gave it.
    expect(timeOf(LOGIN)).toBe(written);
    expect(timeOf(WORK)).toBe(work);
    // The copy is one still, and the broken file is kept.
    expect(bytesOf(`${LOGIN}.yore-copy`)).toEqual(good);
    expect(bytesOf(`${LOGIN}.broken`).length).toBe(left);
    expect(names().filter((name) => name.startsWith("."))).toEqual([]);
  });

test("a full disk leaves a copy of what was saved last", async () => {
  save(LOGIN, sampleKeyring("one"));
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies });
  const newer = sampleKeyring("one", 1_760_000_000);
  save(LOGIN, newer);
  expect((await tendKeyrings(folder, { copies, write: full(40) })).renewed).toEqual([LOGIN]);
  expect(bytesOf(`${LOGIN}.yore-copy`)).toEqual(newer);
  save(LOGIN, new Uint8Array());
  await tendKeyrings(folder, { copies, write: full(40) });
  expect(bytesOf(LOGIN)).toEqual(newer);
  // With room again it is a file of its own.
  await tendKeyrings(folder, { copies });
  const inode = (name: string) => statSync(file(name)).ino;
  expect(inode(`${LOGIN}.yore-copy`)).not.toBe(inode(LOGIN));
});

test("the copy before the last one is there when the last one is damaged", async () => {
  const copies = new Map<string, bigint>();
  const [first, second, third] = [1, 2, 3].map((day) => sampleKeyring("one", 1_750_000_000 + day));
  for (const each of [first, second, third]) {
    save(LOGIN, each ?? new Uint8Array());
    await tendKeyrings(folder, { copies });
  }
  expect(bytesOf(`${LOGIN}.yore-copy`)).toEqual(third ?? Buffer.alloc(0));
  expect(bytesOf(`${LOGIN}.yore-copy-2`)).toEqual(second ?? Buffer.alloc(0));
  writeFileSync(file(`${LOGIN}.yore-copy`), "");
  save(LOGIN, new Uint8Array());
  expect((await tendKeyrings(folder, { copies })).mended).toHaveLength(1);
  expect(bytesOf(LOGIN)).toEqual(second ?? Buffer.alloc(0));
});

test("a broken file never becomes a copy", async () => {
  const copies = new Map<string, bigint>();
  const good = sampleKeyring("one");
  save(LOGIN, good);
  await tendKeyrings(folder, { copies });
  for (const left of [0, 100, 229]) {
    save(LOGIN, sampleKeyring("one", 1_760_000_000).subarray(0, left));
    await tendKeyrings(folder, { copies });
    expect(bytesOf(`${LOGIN}.yore-copy`)).toEqual(good);
  }
});

test("once a new password is known to open the file, nothing has the old one", async () => {
  save(LOGIN, sampleKeyring("old"));
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies });
  save(LOGIN, sampleKeyring("old", 1_760_000_000));
  await tendKeyrings(folder, { copies });
  save(LOGIN, sampleKeyring("new"));
  guardKeyrings(folder).forgetOlder(PATH);
  expect(names()).toEqual([LOGIN, `${LOGIN}.yore-copy`]);
  expect(bytesOf(`${LOGIN}.yore-copy`)).toEqual(bytesOf(LOGIN));
});

test("the user can start over, and keeps the damaged file", () => {
  save(LOGIN, sampleKeyring().subarray(0, 100));
  save(WORK, sampleKeyring());
  setBrokenAside(folder, [LOGIN, WORK]);
  expect(names()).toEqual([`${LOGIN}.broken-1`, WORK]);
});

test("after a new password the copy has it too", async () => {
  save(LOGIN, sampleKeyring("old"));
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies });
  save(LOGIN, sampleKeyring("new"));
  await tendKeyrings(folder, { copies });
  save(LOGIN, new Uint8Array());
  await tendKeyrings(folder, { copies });
  const guard = guardKeyrings(folder);
  expect(await guard.opens(PATH, bytes("new"))).toBe(true);
  expect(await guard.opens(PATH, bytes("old"))).toBe(false);
  expect(await guard.opens("/org/freedesktop/secrets/collection/other", bytes("new"))).toBeNull();
});

test("what cannot be mended is left, and out of the way when it was empty", async () => {
  save(LOGIN, new Uint8Array());
  save(WORK, sampleKeyring().subarray(0, 90));
  const copies = new Map<string, bigint>();
  // While oo7 runs it has more than the file.
  expect([...(await tendKeyrings(folder, { copies })).lost].sort()).toEqual([LOGIN, WORK]);
  expect(names()).toEqual([LOGIN, WORK]);
  const { lost, emptied } = await tendKeyrings(folder, { copies, atRest: true });
  expect([lost, emptied]).toEqual([[WORK], [LOGIN]]);
  expect(names()).toEqual([`${LOGIN}.broken`, WORK]);
});

test("before oo7 starts, each broken file with something in it is kept", async () => {
  save(LOGIN, sampleKeyring());
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies });
  for (const length of [50, 60]) {
    save(LOGIN, sampleKeyring().subarray(0, length));
    await tendKeyrings(folder, { copies, atRest: true });
  }
  expect([1, 2].map((nth) => bytesOf(`${LOGIN}.broken-${String(nth)}`).length)).toEqual([50, 60]);
});

test("a deleted keyring's copy goes with it, and another version is left alone", async () => {
  save(LOGIN, sampleKeyring());
  const newer = sampleKeyring();
  newer[16] = 2;
  save(WORK, newer);
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies });
  save(LOGIN, sampleKeyring("another"));
  await tendKeyrings(folder, { copies });
  expect(names()).toEqual([LOGIN, `${LOGIN}.yore-copy`, `${LOGIN}.yore-copy-2`, WORK]);
  rmSync(file(LOGIN));
  await tendKeyrings(folder, { copies });
  expect(names()).toEqual([WORK]);
});

test("copies stay when nobody saw the keyring go", async () => {
  save(LOGIN, sampleKeyring());
  await tendKeyrings(folder, { copies: new Map() });
  rmSync(file(LOGIN));
  await tendKeyrings(folder, { copies: new Map(), atRest: true });
  expect(names()).toEqual([`${LOGIN}.yore-copy`]);
});

test("a desktop that starts again knows what was put back and not written since", async () => {
  save(LOGIN, sampleKeyring());
  await tendKeyrings(folder, { copies: new Map() });
  save(LOGIN, new Uint8Array());
  await tendKeyrings(folder, { copies: new Map() });
  const comes = async (started?: number) =>
    (await tendKeyrings(folder, { copies: new Map(), ...(started ? { started } : {}) })).mended;
  expect(await comes(1)).toHaveLength(1);
  // An oo7 that started later has read it, and one that does not run has nothing.
  expect(await comes(Date.now() + 1000)).toEqual([]);
  expect(await comes()).toEqual([]);
  await Bun.sleep(5);
  save(LOGIN, sampleKeyring("test", 1_760_000_000));
  await tendKeyrings(folder, { copies: new Map() });
  expect(await comes(1)).toEqual([]);
});

test("a clock that is set does not hide what is in memory alone", async () => {
  const now = { boot: "0d5cbd1c-3d2a-4c36-8f0e-000000000001", since: 50_000 };
  const clock = () => now;
  save(LOGIN, sampleKeyring());
  await tendKeyrings(folder, { copies: new Map(), clock });
  save(LOGIN, new Uint8Array());
  await tendKeyrings(folder, { clock });
  // Whatever the date: the one that started before has more, a later one has not.
  now.since = 90_000;
  expect(notWrittenSince(folder, 40_000, clock)).toEqual([LOGIN]);
  expect(notWrittenSince(folder, 60_000, clock)).toEqual([]);
  // After the computer has started again nothing is in memory any more.
  const next = { boot: "77aa0c1e-3d2a-4c36-8f0e-000000000002", since: 9000 };
  expect(notWrittenSince(folder, 8000, () => next)).toEqual([]);
  // What is written since makes the note an old one.
  await Bun.sleep(5);
  save(LOGIN, sampleKeyring("test", 1_760_000_000));
  expect(notWrittenSince(folder, 40_000, clock)).toEqual([]);
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies, clock });
  rmSync(file(LOGIN));
  await tendKeyrings(folder, { copies, clock });
  expect(names()).toEqual([`${LOGIN}.broken`]);
});

test("a password is held against the file while something is in memory alone", async () => {
  const guard = guardKeyrings(folder);
  save(LOGIN, sampleKeyring("old"));
  await tendKeyrings(folder, { copies: new Map() });
  // The file has all: a wrong one costs nothing.
  expect(await guard.wouldLose(PATH, 1, bytes("bad"))).toBe("nothing");
  save(LOGIN, new Uint8Array());
  expect(await guard.wouldLose(PATH, 1, bytes("bad"))).toBe("wrong");
  expect(await guard.wouldLose(PATH, 1, bytes("old"))).toBe("nothing");
  const work = "/org/freedesktop/secrets/collection/work";
  expect(await guard.wouldLose(work, 1, bytes("bad"))).toBe("nothing");
  // Broken, and no copy: only oo7 has it.
  save(WORK, new Uint8Array());
  expect(await guard.wouldLose(work, 1, bytes("bad"))).toBe("unknown");
});

test("a broken file without a copy is written before a change too", async () => {
  save(LOGIN, new Uint8Array());
  const settled = guardKeyrings(folder).settle(PATH, 1, (name) => {
    save(name, sampleKeyring());
    return Promise.resolve("asked");
  });
  expect(await settled).toBe(true);
  expect(bytesOf(LOGIN)).toEqual(sampleKeyring());
});

test("a keyring that cannot be looked at does not keep the others from being saved", async () => {
  save(LOGIN, sampleKeyring());
  mkdirSync(file(WORK));
  const saved = guardKeyrings(folder).saving(() => {
    save(LOGIN, sampleKeyring("test", 1_760_000_000));
    return Promise.resolve("done");
  });
  expect(await saved).toBe("done");
});

test("the desktop learns what another of its programs has mended", async () => {
  save(LOGIN, sampleKeyring());
  const copies = new Map<string, bigint>();
  await tendKeyrings(folder, { copies });
  save(LOGIN, new Uint8Array());
  expect((await tendKeyrings(folder)).mended).toHaveLength(1);
  expect((await tendKeyrings(folder, { copies })).mended).toHaveLength(1);
  expect((await tendKeyrings(folder, { copies })).mended).toHaveLength(0);
});

test("without room nothing is asked of the keyring, in words for the user", async () => {
  save(LOGIN, sampleKeyring());
  const words = "The disk is full. Make space, then try again.";
  expect(() => {
    requireRoom(folder, full(1000));
  }).toThrow(words);
  expect(names()).toEqual([LOGIN]);
  let asked = false;
  const saving = guardKeyrings(folder, full()).saving(() => {
    asked = true;
    return Promise.resolve();
  });
  expect(await saving.catch(String)).toContain(words);
  expect(asked).toBe(false);
  // A home that has no keyring yet is no fault.
  requireRoom(keyringFolder(join(data, "nobody")));
});

test("a save that is not on the disk is no success", async () => {
  const good = sampleKeyring();
  save(LOGIN, good);
  await tendKeyrings(folder, { copies: new Map() });
  const guard = guardKeyrings(folder);
  // oo7 says that it is done, as it does on a full disk.
  const failed = guard.saving(() => {
    save(LOGIN, new Uint8Array());
    return Promise.resolve("done");
  });
  expect(await failed.catch(String)).toContain("wasn’t saved");
  expect(bytesOf(LOGIN)).toEqual(good);
  // The desktop may be the first to put the copy back.
  const mended = guard.saving(async () => {
    save(LOGIN, new Uint8Array());
    await tendKeyrings(folder);
  });
  expect(await mended.catch(String)).toContain("wasn’t saved");
  const saved = guard.saving(() => {
    save(LOGIN, sampleKeyring("test", 1_760_000_000));
    return Promise.resolve("done");
  });
  expect(await saved).toBe("done");
});

test("a broken file without a copy keeps the keyring from being started again", async () => {
  const guard = guardKeyrings(folder);
  save(LOGIN, new Uint8Array());
  expect(await guard.mend(PATH, 1)).toBe(false);
  save(LOGIN, sampleKeyring());
  expect(await guard.mend(PATH, 1)).toBe(true);
});

test("what another keyring could not write keeps it from being started again", async () => {
  const guard = guardKeyrings(folder);
  save(LOGIN, new Uint8Array());
  save(`${LOGIN}.yore-copy`, sampleKeyring());
  // Its own change is the one that failed.
  expect(await guard.mend(PATH, 1)).toBe(true);
  expect(await guard.mend("/org/freedesktop/secrets/collection/work", 1)).toBe(false);
  // One that started since has nothing more in memory.
  const later = Date.now() + 1000;
  expect(await guard.mend("/org/freedesktop/secrets/collection/work", later)).toBe(true);
});

test("what is in memory alone is written before a change that may fail", async () => {
  const good = sampleKeyring();
  save(LOGIN, good);
  await tendKeyrings(folder, { copies: new Map() });
  // A save that failed: oo7 has it, and the file has the copy again.
  save(LOGIN, new Uint8Array());
  const guard = guardKeyrings(folder);
  const asked: string[] = [];
  const answering =
    (answer: "asked" | "locked", work = () => {}) =>
    (name: string) => {
      asked.push(name);
      work();
      return Promise.resolve(answer);
    };
  // oo7 says yes, and nothing is written.
  expect(await guard.settle(PATH, 1, answering("asked")).catch(String)).toContain("wasn’t saved");
  const refused = guard.settle(PATH, 1, () => Promise.reject(new Error("it is gone")));
  expect(await refused.catch(String)).toContain("wasn’t saved");
  expect(bytesOf(LOGIN)).toEqual(good);
  expect(await guard.settle(PATH, 1, answering("locked"))).toBe(false);
  expect(asked).toEqual([LOGIN, LOGIN]);
  const noRoom = guardKeyrings(folder, full()).settle(PATH, 1, answering("asked"));
  expect(await noRoom.catch(String)).toContain("The disk is full");
  // Another collection, and a keyring that started since, have nothing to wait for.
  const work = "/org/freedesktop/secrets/collection/work";
  expect(await guard.settle(work, 1, answering("asked"))).toBe(true);
  expect(await guard.settle(PATH, Date.now() + 1000, answering("asked"))).toBe(true);
  expect(asked.length).toBe(2);

  const all = sampleKeyring("test", 1_760_000_000);
  const written = answering("asked", () => {
    save(LOGIN, all);
  });
  expect(await guard.settle(PATH, 1, written)).toBe(true);
  expect(await guard.settle(PATH, 1, written)).toBe(true);
  expect(asked.length).toBe(3);
  expect(bytesOf(LOGIN)).toEqual(all);
});

test("a collection's file is known by its path", () => {
  expect(isFileOf("login.keyring", PATH)).toBe(true);
  expect(isFileOf("My Keys.keyring", "/org/freedesktop/secrets/collection/my_keys")).toBe(true);
  expect(isFileOf("work.keyring", PATH)).toBe(false);
});
