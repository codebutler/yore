import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleKeyring } from "../../../sdk/platform/native/linux/fixtures/keyring-sample.ts";
import { keepKeyrings, mendKeyrings, type Unsaved } from "./keyring-keeper.ts";
import { saveKeyringAgain } from "../../../sdk/platform/native/linux/keyring.ts";

const LOGIN = "login.keyring";
let folder = "";
let ended = new AbortController();
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "yore-keeper-"));
  ended = new AbortController();
});
afterEach(() => {
  ended.abort();
  rmSync(folder, { recursive: true, force: true });
});

/** oo7 as it is: it has everything in memory, and takes any write for one that
 *  went well. */
function oo7() {
  const disk = { full: false };
  const it = {
    disk,
    owner: ":1.7",
    locked: false,
    refuses: false,
    /** Each save of what is new has its own. */
    savedAt: 1_750_000_000,
    said: [] as Unsaved[],
    settled: 0,
    save() {
      const whole = sampleKeyring("test", it.savedAt);
      writeFileSync(join(folder, ".tmp"), disk.full ? "" : whole);
      renameSync(join(folder, ".tmp"), join(folder, LOGIN));
    },
    onDisk: () => readFileSync(join(folder, LOGIN)),
    async until(done: () => boolean) {
      for (let tries = 0; !done(); tries++) {
        if (tries > 400) throw new Error(`it did not come: ${it.said.join(", ")}`);
        await Bun.sleep(10);
      }
    },
  };
  keepKeyrings({
    folder,
    copies: new Map(),
    owner: () => Promise.resolve({ name: it.owner, startedAt: 0 }),
    saveAgain() {
      if (it.refuses) return Promise.reject(new Error("The target file has changed"));
      if (it.locked) return Promise.resolve("locked");
      it.save();
      return Promise.resolve("asked");
    },
    tell: (unsaved) => void it.said.push(unsaved),
    settled: () => void it.settled++,
    signal: ended.signal,
    againMs: 50,
    write(path, bytes) {
      if (disk.full) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
      writeFileSync(path, bytes, { flag: "wx" });
    },
  });
  return it;
}
const copied = () => {
  try {
    return readFileSync(join(folder, `${LOGIN}.yore-copy`));
  } catch {
    return null;
  }
};

test("on a full disk the file is mended, and what is new is saved once there is room", async () => {
  const it = oo7();
  it.save();
  const good = it.onDisk();
  await it.until(() => copied()?.equals(good) === true);
  it.disk.full = true;
  it.savedAt = 1_760_000_000;
  it.save();
  expect(it.onDisk()).toHaveLength(0);
  await it.until(() => it.said.length === 1);
  expect(it.said).toEqual(["full"]);
  expect(it.onDisk()).toEqual(good);
  const { settled } = it;
  await Bun.sleep(120);
  expect(it.settled).toBe(settled);
  it.disk.full = false;
  await it.until(() => it.settled > settled);
  expect(it.said).toEqual(["full", "saved"]);
  expect(it.onDisk()).toEqual(sampleKeyring("test", 1_760_000_000));
});

test("a keyring that was locked meanwhile has to be unlocked for it", async () => {
  const it = oo7();
  it.save();
  await it.until(() => copied() !== null);
  it.disk.full = true;
  it.locked = true;
  it.savedAt = 1_760_000_000;
  it.save();
  await it.until(() => it.said.at(-1) === "full");
  it.disk.full = false;
  await it.until(() => it.said.at(-1) === "locked");
  it.locked = false;
  await it.until(() => it.said.at(-1) === "saved");
});

test("one that cannot write it again is said to be failing", async () => {
  const it = oo7();
  it.save();
  await it.until(() => copied() !== null);
  it.disk.full = true;
  it.refuses = true;
  it.savedAt = 1_760_000_000;
  it.save();
  await it.until(() => it.said.at(-1) === "full");
  it.disk.full = false;
  await it.until(() => it.said.at(-1) === "failing");
  it.refuses = false;
  await it.until(() => it.said.at(-1) === "saved");
});

/** The desktop comes, and finds oo7 with those collections, or none. */
async function comes(known: string[] | null) {
  const it = {
    restarts: 0,
    mended: [""],
    lost: [""],
    isLoaded: true,
    startOver: () => Promise.resolve(),
  };
  const paths = known?.map((name) => `/org/freedesktop/secrets/collection/${name}`) ?? null;
  await mendKeyrings({
    folder,
    copies: new Map(),
    atLogin: true,
    known: () => Promise.resolve(paths && { paths, startedAt: 1 }),
    restart: () => Promise.resolve(it.restarts++),
    tell(found, startOver, isLoaded) {
      it.isLoaded = isLoaded;
      it.mended = found.mended.map(({ name }) => name);
      it.lost = [...found.lost];
      it.startOver = startOver;
    },
  });
  return it;
}
const WORK = "work.keyring";
const put = (name: string, bytes: Uint8Array) => {
  writeFileSync(join(folder, name), bytes);
};

test("what oo7 has in memory is not started over, and it is not started again", async () => {
  put(LOGIN, new Uint8Array());
  put(WORK, new Uint8Array());
  put(`${WORK}.yore-copy`, sampleKeyring());
  // The login keyring broke since oo7 read it, and has no copy.
  const it = await comes(["login"]);
  expect([it.mended, it.lost, it.restarts]).toEqual([[WORK], [], 0]);
  await it.startOver();
  expect(readFileSync(join(folder, LOGIN))).toHaveLength(0);
});

test("oo7 is started again for what it could not read", async () => {
  put(LOGIN, sampleKeyring());
  put(WORK, new Uint8Array());
  put(`${WORK}.yore-copy`, sampleKeyring());
  expect((await comes(["login"])).restarts).toBe(1);
});

test("oo7 is not started again while it has what it could not write in an earlier session", async () => {
  put(LOGIN, new Uint8Array());
  put(`${LOGIN}.yore-copy`, sampleKeyring());
  await comes(["login"]);
  put(WORK, new Uint8Array());
  put(`${WORK}.yore-copy`, sampleKeyring());
  const it = await comes(["login"]);
  expect([it.mended, it.restarts, it.isLoaded]).toEqual([[WORK], 0, false]);
  // Once that is written, nothing keeps it from it.
  await Bun.sleep(5);
  put(LOGIN, sampleKeyring("test", 1_760_000_000));
  put(WORK, new Uint8Array());
  const next = await comes(["login"]);
  expect([next.restarts, next.isLoaded]).toEqual([1, true]);
});

test("a damaged file that nobody has is put aside when the user starts over", async () => {
  put(LOGIN, sampleKeyring().subarray(0, 90));
  const it = await comes(null);
  expect([it.lost, it.restarts]).toEqual([[LOGIN], 0]);
  await it.startOver();
  expect(readFileSync(join(folder, `${LOGIN}.broken-1`))).toHaveLength(90);
});

test("what went with the keyring's memory is not said to be saved", async () => {
  const it = oo7();
  it.save();
  await it.until(() => copied() !== null);
  it.disk.full = true;
  it.save();
  await it.until(() => it.said.length === 1);
  it.owner = ":1.9";
  it.disk.full = false;
  await it.until(() => it.said.length === 2);
  expect(it.said).toEqual(["full", "gone"]);
});

test("the keyring writes all it has when the last password is named again", async () => {
  const item = (path: string, modified: number) => ({
    path,
    collection: "/c/login",
    label: path,
    locked: false,
    attributes: {},
    created: 0,
    modified,
  });
  const renamed: string[][] = [];
  const collection = {
    path: "/c/login",
    label: "Login",
    locked: false,
    isDefault: true,
    temporary: false,
    size: 2,
  };
  const secrets = {
    collections: () => Promise.resolve([collection]),
    items: () => Promise.resolve([item("/a", 1), item("/b", 2)]),
    rename(path: string, label: string) {
      renamed.push([path, label]);
      return Promise.resolve();
    },
  };
  expect(await saveKeyringAgain(secrets, LOGIN)).toBe("asked");
  expect(renamed).toEqual([["/b", "/b"]]);
  expect(await saveKeyringAgain(secrets, "work.keyring")).toBe("nothing");
  // One that cannot be read is not one without anything in it.
  const unread = { ...secrets, collections: () => Promise.reject(new Error("no answer")) };
  expect(await saveKeyringAgain(unread, LOGIN).catch(String)).toContain("no answer");
  collection.locked = true;
  expect(await saveKeyringAgain(secrets, LOGIN)).toBe("locked");
});
