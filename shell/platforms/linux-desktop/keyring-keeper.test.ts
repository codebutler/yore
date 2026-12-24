import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleKeyring } from "../../../sdk/platform/native/linux/fixtures/keyring-sample.ts";
import { keepKeyrings, type Unsaved } from "./keyring-keeper.ts";
import { saveKeyringAgain } from "./keyring-session.ts";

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
    savedAt: 1_750_000_000,
    said: [] as Unsaved[],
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
    owner: () => Promise.resolve(it.owner),
    saveAgain() {
      if (it.locked) return Promise.resolve("locked");
      it.save();
      return Promise.resolve("asked");
    },
    tell: (unsaved) => void it.said.push(unsaved),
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
  it.disk.full = false;
  await it.until(() => it.said.length === 2);
  expect(it.said).toEqual(["full", "saved"]);
  expect(it.onDisk()).toEqual(sampleKeyring("test", 1_760_000_000));
});

test("a keyring that was locked meanwhile has to be unlocked for it", async () => {
  const it = oo7();
  it.save();
  await it.until(() => copied() !== null);
  it.disk.full = true;
  it.locked = true;
  it.save();
  await it.until(() => it.said.at(-1) === "full");
  it.disk.full = false;
  await it.until(() => it.said.at(-1) === "locked");
  it.locked = false;
  await it.until(() => it.said.at(-1) === "saved");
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
  collection.locked = true;
  expect(await saveKeyringAgain(secrets, LOGIN)).toBe("locked");
});
