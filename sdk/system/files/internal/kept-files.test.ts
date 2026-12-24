import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindFilePanelHost } from "../../../platform/file-panels.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { keptPlace } from "./kept-files.ts";
import { createRealFileSystem } from "./real-file-system.ts";

let root = "";
let home = "";
let support = "";
let appData = "";
let fs: FileSystemHost;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-kept-files-")));
  home = join(root, "home");
  support = join(home, "Library", "Application Support");
  appData = join(support, "Yore");
  await mkdir(join(home, "Documents"), { recursive: true });
  await mkdir(join(appData, "Profiles", "text"), { recursive: true });
  await mkdir(join(appData, "text"), { recursive: true });
  await writeFile(join(appData, "identity.sqlite3"), "the key");
  await writeFile(join(appData, "settings.sqlite3-wal"), "the switches");
  await writeFile(join(appData, "Profiles", "text", "settings.json"), "an app's settings");
  await writeFile(join(appData, "text", "draft.txt"), "a draft");
  fs = createRealFileSystem({
    ops: {
      ...bunRealFileOperations(async (device, inode) => {
        const key = join(appData, "identity.sqlite3");
        const info = await stat(key);
        return info.dev === device && info.ino === inode ? key : null;
      }),
      homeDirectory: () => home,
    },
    appDataRoot: appData,
  });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function refused(call: () => Promise<unknown>): Promise<void> {
  let code: unknown = "nothing was refused";
  try {
    await call();
  } catch (error) {
    code = (error as { code?: unknown }).code;
  }
  expect(code).toBe("EACCES");
}

test("which places are Yore's own", () => {
  const at = "/Users/me/Library/Application Support/Yore";
  expect(keptPlace(at, `${at}/identity.sqlite3`)).toBe("kept");
  expect(keptPlace(at, `${at}/SETTINGS.SQLITE3-WAL`)).toBe("kept");
  expect(keptPlace(at.toLowerCase(), `${at}/profiles/x/settings.sqlite3`)).toBe("kept");
  expect(keptPlace(at, `${at}/Profiles`)).toBe("kept");
  expect(keptPlace(at, at)).toBe("holds");
  expect(keptPlace(at, "/Users/me/Library")).toBe("holds");
  expect(keptPlace(at, "/")).toBe("holds");
  expect(keptPlace(at, `${at}/text`)).toBeNull();
  // An app's own database in its own folder is the app's.
  expect(keptPlace(at, `${at}/mail/mail.sqlite3`)).toBeNull();
  expect(keptPlace(at, `${at}2/identity.sqlite3`)).toBeNull();
  expect(keptPlace(at, "/Users/me/identity.sqlite3")).toBeNull();
  // An accent written as one character or as two is the same name.
  expect(keptPlace("/Users/ren\u00e9/Yore", "/Users/rene\u0301/Yore/files.sqlite3")).toBe("kept");
});

test("Yore's own files are neither read nor written, however they are named", async () => {
  await symlink(join(appData, "identity.sqlite3"), join(home, "Documents", "key"));
  await symlink(support, join(home, "Documents", "support"));
  await symlink(join(appData, "settings.sqlite3-shm"), join(home, "Documents", "not there yet"));
  const documents = join(home, "Documents");
  const paths = [
    join(appData, "identity.sqlite3"),
    `${appData}/text/../identity.sqlite3`,
    `${documents}/key`,
    `${documents}/support/Yore/identity.sqlite3`,
    `${documents}/support/Yore/Profiles/text/settings.json`,
  ];
  // A volume that does not tell case, as the Mac's.
  if (await stat(join(appData, "IDENTITY.sqlite3")).catch(() => null))
    paths.push(join(appData, "IDENTITY.sqlite3"));
  for (const path of paths) {
    await refused(() => fs.readBlob(path));
    await refused(() => fs.readText(path));
    await refused(() => fs.readURL(path));
    await refused(() => fs.writeText(path, "mine"));
    await refused(() => fs.writeBlob(path, new Uint8Array([1])));
    await refused(() => fs.write(path, { type: "note", body: "mine" }));
    await refused(async () => {
      const writer = await fs.openWrite(path, { append: true });
      await writer.write(new Uint8Array([1]));
    });
    await refused(async () => {
      const source = await fs.openReadSource(path);
      if (source instanceof Blob) await source.slice(0, 3).text();
      else await source.read(0, 3);
    });
    await refused(() => fs.copy(path, join(documents, "a copy")));
    await refused(() => fs.patch(path, { body: "mine" }));
  }
  // The link's target would be made, and be Yore's.
  await refused(() => fs.writeText(join(documents, "not there yet"), "mine"));
  expect(await fs.readTexts([join(appData, "identity.sqlite3")])).toEqual([null]);
  expect(await readFile(join(appData, "identity.sqlite3"), "utf8")).toBe("the key");
  expect(await stat(join(appData, "settings.sqlite3-shm")).catch(() => null)).toBeNull();
});

test("an id leads there no more than a path does", async () => {
  const listed = (await fs.list(appData)).find(({ name }) => name === "identity.sqlite3");
  // A listing may show that it is there.
  expect(listed?.size).toBe(7);
  const id = listed?.id ?? "";
  await refused(() => fs.readById(id));
  await refused(() => fs.writeById(id, { type: "note", body: "mine" }));
  await refused(() => fs.renameById(id, { name: "key.txt" }));
  await refused(() => fs.removeById(id));
  expect(await readFile(join(appData, "identity.sqlite3"), "utf8")).toBe("the key");
});

test("a folder they are in is not moved, copied or removed whole", async () => {
  const asked: string[] = [];
  const release = bindFilePanelHost({
    embeddable: false,
    pick: () => Promise.resolve(null),
    trash: (path) => {
      asked.push(path);
      return Promise.resolve(path);
    },
  });
  try {
    for (const path of [join(appData, "Profiles"), appData, support, join(home, "Library")]) {
      await refused(() => fs.move(path, join(home, "Documents", "taken")));
      await refused(() => fs.rename(path, `${path} 2`));
      await refused(() => fs.copy(path, join(home, "Documents", "taken")));
      await refused(() => fs.remove(path));
      await refused(() => fs.moveToTrash(path));
    }
  } finally {
    release();
  }
  expect(asked).toEqual([]);
  expect(await stat(join(home, "Documents", "taken")).catch(() => null)).toBeNull();
  expect(await readFile(join(appData, "text", "draft.txt"), "utf8")).toBe("a draft");
});

test("nothing is put in their place", async () => {
  const mine = join(home, "Documents", "mine");
  await fs.writeText(mine, "mine");
  await refused(() => fs.move(mine, join(appData, "settings.sqlite3")));
  await refused(() => fs.copy(mine, join(appData, "settings.sqlite3")));
  await refused(() => fs.writeText(join(appData, "settings.sqlite3"), "mine"));
  await refused(() => fs.move(mine, join(appData, "identity.sqlite3"), { overwrite: true }));
  await refused(() => fs.mkAlias(join(appData, "Profiles", "wrench"), mine));
  await refused(() => fs.mkdir(join(appData, "Profiles", "wrench")));
  expect(await stat(join(appData, "settings.sqlite3")).catch(() => null)).toBeNull();
});

test("the apps' data folders beside them stay the apps'", async () => {
  const draft = join(fs.appDataFolder("text"), "draft.txt");
  expect(await fs.readText(draft)).toBe("a draft");
  await fs.writeText(draft, "changed");
  await fs.mkdir(fs.appDataFolder("notes"));
  await fs.writeText(join(fs.appDataFolder("notes"), "notes.sqlite3"), "its own");
  await fs.rename(draft, join(fs.appDataFolder("text"), "kept.txt"));
  await fs.remove(fs.appDataFolder("text"));
  expect((await fs.list(appData)).map(({ name }) => name)).toContain("notes");
});

test("a link is moved and removed as itself", async () => {
  const link = join(home, "Documents", "key");
  await symlink(join(appData, "identity.sqlite3"), link);
  await fs.remove(link);
  expect(await stat(link).catch(() => null)).toBeNull();
  expect(await readFile(join(appData, "identity.sqlite3"), "utf8")).toBe("the key");
});

test("a move still replaces what the user said it may", async () => {
  const [mine, other] = [join(home, "Documents", "mine"), join(home, "Documents", "other")];
  await writeFile(mine, "mine");
  await writeFile(other, "other");
  await fs.move(mine, other, { overwrite: true });
  expect(await readFile(other, "utf8")).toBe("mine");
});
