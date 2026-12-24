import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindFilePanelHost } from "../../../platform/file-panels.ts";
import { createXdgTrash } from "../../../platform/native/linux/trash.ts";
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
    closed: { yore: [] },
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
  const kind = (place: string, appDataRoot = at) => keptPlace({ appDataRoot, yore: [] }, place);
  expect(kind(`${at}/identity.sqlite3`)).toBe("kept");
  expect(kind(`${at}/SETTINGS.SQLITE3-WAL`)).toBe("kept");
  expect(kind(`${at}/profiles/x/settings.sqlite3`, at.toLowerCase())).toBe("kept");
  expect(kind(`${at}/Profiles`)).toBe("kept");
  expect(kind(at)).toBe("holds");
  expect(kind("/Users/me/Library")).toBe("holds");
  expect(kind("/")).toBe("holds");
  expect(kind(`${at}/text`)).toBeNull();
  // An app's own database in its own folder is the app's.
  expect(kind(`${at}/mail/mail.sqlite3`)).toBeNull();
  expect(kind(`${at}2/identity.sqlite3`)).toBeNull();
  expect(kind("/Users/me/identity.sqlite3")).toBeNull();
  // An accent written as one character or as two is the same name.
  expect(kind("/Users/rene\u0301/Yore/files.sqlite3", "/Users/ren\u00e9/Yore")).toBe("kept");
});

test("the settings and records in folders of their own are Yore's too", () => {
  const share = "/home/me/.local/share/yore";
  const config = "/home/me/.config/yore";
  const run = "/run/user/1000/yore";
  const places = {
    appDataRoot: `${share}/apps`,
    yore: [share, config, run],
    open: [`${run}/neighbors`],
  };
  const kind = (place: string) => keptPlace(places, place);
  expect(kind(`${config}/settings.sqlite3`)).toBe("kept");
  expect(kind(config)).toBe("kept");
  expect(kind(`${share}/services/storage.sqlite3`)).toBe("kept");
  expect(kind(`${share}/apps/identity.sqlite3`)).toBe("kept");
  expect(kind(`${share}/apps/text/draft.txt`)).toBeNull();
  expect(kind("/home/me/.config")).toBe("holds");
  expect(kind("/home/me/.config/other")).toBeNull();
  // The neighbors' folders are mounted beside its sockets.
  expect(kind(`${run}/desktop.sock`)).toBe("kept");
  expect(kind(`${run}/neighbors/desk/Shared/a.txt`)).toBeNull();
  // What a process has in memory and has open.
  expect(kind("/proc/1234/mem")).toBe("kept");
  expect(kind("/proc/cpuinfo")).toBeNull();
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

test("folders a host names are closed as well", async () => {
  const config = join(home, ".config", "yore");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "settings.sqlite3"), "the switches");
  fs = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: appData,
    closed: { yore: [config] },
  });
  await refused(() => fs.readText(join(config, "settings.sqlite3")));
  await refused(() => fs.writeText(join(config, "settings.sqlite3"), "mine"));
  await refused(() => fs.move(join(home, ".config"), join(home, "Documents", "taken")));
  await fs.writeText(join(home, ".config", "other"), "mine");
});

test("a link that leads to one of them is not made, and not copied", async () => {
  const documents = join(home, "Documents");
  await refused(() => fs.mkAlias(join(documents, "key"), join(appData, "identity.sqlite3")));
  await symlink(join(appData, "identity.sqlite3"), join(documents, "there"));
  await refused(() => fs.copy(join(documents, "there"), join(documents, "again")));
  expect(await readdir(documents)).toEqual(["there"]);
});

test("nothing takes the place of what was judged before it is used", async () => {
  const documents = join(home, "Documents");
  const folder = join(documents, "folder");
  await mkdir(folder);
  await writeFile(join(folder, "identity.sqlite3"), "mine");
  await symlink(appData, join(documents, "link"));
  const real = bunRealFileOperations(() => Promise.resolve(null));
  let armed = true;
  let swapped: Promise<unknown> = Promise.resolve();
  // Once the operation was judged, and before it is done, the folder it is in
  // goes and a link to Yore's own gets its name.
  const swap = async () => {
    if (armed) {
      armed = false;
      swapped = fs
        .move(folder, join(documents, "away"))
        .then(() => fs.move(join(documents, "link"), folder));
    }
    await Bun.sleep(50);
  };
  fs = createRealFileSystem({
    ops: {
      ...real,
      homeDirectory: () => home,
      async read(path) {
        await swap();
        return real.read(path);
      },
      async write(path, bytes) {
        await swap();
        await real.write(path, bytes);
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  const path = join(folder, "identity.sqlite3");
  expect(await fs.readText(path)).toBe("mine");
  await swapped;
  await refused(() => fs.readText(path));

  // The same of a write.
  await fs.move(folder, join(documents, "link"));
  await fs.move(join(documents, "away"), folder);
  armed = true;
  await fs.writeText(path, "changed");
  await swapped;
  expect(await readFile(join(documents, "away", "identity.sqlite3"), "utf8")).toBe("changed");
  expect(await readFile(join(appData, "identity.sqlite3"), "utf8")).toBe("the key");
});

test("what does not touch a place in use does not wait for it", async () => {
  const documents = join(home, "Documents");
  await writeFile(join(documents, "long"), "long");
  await writeFile(join(documents, "other"), "other");
  const real = bunRealFileOperations(() => Promise.resolve(null));
  let end = () => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  fs = createRealFileSystem({
    ops: {
      ...real,
      homeDirectory: () => home,
      async read(path) {
        if (path.endsWith("/long")) await ended;
        return real.read(path);
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  const long = fs.readText(join(documents, "long"));
  await fs.move(join(documents, "other"), join(documents, "renamed"));
  expect(await fs.readText(join(documents, "renamed"))).toBe("other");
  end();
  expect(await long).toBe("long");
});

test("a folder is usable while something is copied into it, and is not taken away", async () => {
  const documents = join(home, "Documents");
  await mkdir(join(home, "films"));
  await mkdir(join(documents, "films"));
  const real = bunRealFileOperations(() => Promise.resolve(null));
  let end = () => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  let copying = () => {};
  const begun = new Promise<void>((resolve) => {
    copying = resolve;
  });
  fs = createRealFileSystem({
    ops: {
      ...real,
      homeDirectory: () => home,
      async copy(from, to) {
        copying();
        await ended;
        await real.copy(from, to);
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  const copy = fs.copy(join(home, "films"), join(documents, "films", "copy"));
  await begun;
  // None of these waits for the copy.
  expect((await fs.list(home)).map(({ name }) => name)).toContain("Documents");
  expect(await fs.list(join(documents, "films"))).toEqual([]);
  expect((await fs.stat(join(documents, "films")))?.name).toBe("films");
  await fs.writeText(join(documents, "films", "note"), "mine");
  // Taking away a folder it goes into does.
  let moved = false;
  const move = fs.move(join(documents, "films"), join(documents, "away")).then(() => {
    moved = true;
  });
  await Bun.sleep(50);
  expect(moved).toBe(false);
  end();
  await copy;
  await move;
  expect((await readdir(join(documents, "away"))).sort()).toEqual(["copy", "note"]);
});

test("a record in the Trash puts nothing among them", async () => {
  const share = join(home, "Trash");
  const files = join(share, "files");
  await mkdir(files, { recursive: true, mode: 0o700 });
  await mkdir(join(share, "info"), { mode: 0o700 });
  const trash = createXdgTrash({ home: share, uid: process.getuid?.() ?? 0 });
  fs = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: appData,
    closed: { yore: [] },
    folders: { trash: files },
    trash,
  });
  await symlink(appData, join(home, "Documents", "link"));
  const record = (path: string) =>
    writeFile(join(share, "info", "a.trashinfo"), `[Trash Info]\nPath=${encodeURI(path)}\n`);
  await writeFile(join(files, "a"), "mine");
  for (const path of [
    join(appData, "settings.sqlite3"),
    join(appData, "Profiles", "wrench", "settings.sqlite3"),
    join(home, "Documents", "link", "files.sqlite3-wal"),
  ]) {
    await record(path);
    await refused(() => fs.restoreFromTrash(join(files, "a")));
    expect(await stat(path).catch(() => null)).toBeNull();
  }
  // Nor was a folder made for it.
  expect(await stat(join(appData, "Profiles", "wrench")).catch(() => null)).toBeNull();
  const back = join(home, "Documents", "a");
  await record(back);
  expect(await fs.restoreFromTrash(join(files, "a"))).toBe(back);
  expect(await readFile(back, "utf8")).toBe("mine");
});
