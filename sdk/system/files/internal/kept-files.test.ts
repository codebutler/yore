import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bindFilePanelHost } from "../../../platform/file-panels.ts";
import { createXdgTrash } from "../../../platform/native/linux/trash.ts";
import { withinFolders } from "../../../platform/native/open-folders.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { bindCallingContext } from "../../program/internal/calling.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { placeHolds, placeKind } from "./kept-files.ts";
import { createRealFileSystem } from "./real-file-system.ts";

let root = "";
let home = "";
let support = "";
let appData = "";
let fs: FileSystemHost;

// The tests are the desktop's own work.
afterAll(bindCallingContext(createWorkContext()));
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

test("which places are Yore's own, and which are asked about", () => {
  const home = "/home/me";
  const at = `${home}/.local/share/yore/apps`;
  const linux = {
    home,
    appDataRoot: at,
    yore: [`${home}/.local/share/yore`, `${home}/.config/yore`, "/run/user/1000/yore"],
    asked: [`${home}/Settings`, "/run/user/1000/systemd", `${home}/.local/share`, `${at}/surf/Web`],
    open: [`${home}/.local/share/Trash/files`, "/run/user/1000/yore/neighbors"],
  };
  const of = (place: string) => placeKind(linux, place);
  for (const kept of [
    `${at}/identity.sqlite3`,
    `${at}/SETTINGS.SQLITE3-WAL`,
    `${at}/profiles/x/settings.sqlite3`,
    `${at}/History/versions.sqlite3`,
    `${home}/.config/yore/settings.sqlite3`,
    `${home}/.local/share/yore/services/peers`,
    "/run/user/1000/yore/visit.sock",
    "/proc/41/environ",
    "/proc/41/root/home/me/a",
  ])
    expect([kept, of(kept)]).toEqual([kept, "kept"]);
  for (const hidden of [
    `${home}/.bashrc`,
    `${home}/.ssh`,
    `${home}/.ssh/id_ed25519`,
    `${home}/.config/autostart/x.desktop`,
    `${home}/.local/share/applications/x.desktop`,
    `${home}/Settings/autostart/x.desktop`,
    `${at}/surf/Web/cookies.sqlite`,
    "/run/user/1000/systemd/user/x.service",
  ])
    expect([hidden, of(hidden)]).toEqual([hidden, "hidden"]);
  for (const other of [
    home,
    "/",
    "/proc/cpuinfo",
    `${home}/Documents/.git/config`,
    `${at}/text/draft.txt`,
    // An app's own database in its own folder is the app's.
    `${at}/mail/mail.sqlite3`,
    `${home}/.local/share/Trash/files/a.txt`,
    "/run/user/1000/yore/neighbors/Desk/a.txt",
    "/home/me2/.bashrc",
  ])
    expect([other, of(other)]).toEqual([other, null]);
  const mac = {
    home: "/Users/me",
    appDataRoot: "/Users/me/Library/Application Support/Yore",
    yore: [],
  };
  expect(placeKind(mac, "/Users/me/Library/LaunchAgents/x.plist")).toBe("hidden");
  expect(placeKind(mac, `${mac.appDataRoot}/files.sqlite3`)).toBe("kept");
  expect(placeKind(mac, `${mac.appDataRoot}/text`)).toBeNull();
  expect(placeHolds(mac, "/Users/me/Library")).toBe("kept");
  expect(placeHolds(linux, "/")).toBe("kept");
  expect(placeHolds({ home, appDataRoot: "/data/yore", yore: [] }, "/home")).toBe("hidden");
  expect(placeHolds(mac, "/Users/me/Documents")).toBeNull();
  // All processes together are no more open than each.
  expect(placeHolds(linux, "/proc")).toBe("kept");
  const records = [`${mac.appDataRoot}/sync`, `${mac.appDataRoot}/gecko/Profile`];
  for (const folder of [...records, `${mac.appDataRoot}/gecko`])
    expect([folder, placeHolds({ ...mac, records }, folder)]).toEqual([folder, "records"]);
  expect(placeHolds({ ...mac, records }, "/Users/me/Library")).toBe("kept");
  // An accent written as one character or as two is the same name.
  const accent = { home: "/Users/ren\u00e9", appDataRoot: "/Users/ren\u00e9/Yore", yore: [] };
  expect(placeKind(accent, "/Users/rene\u0301/Yore/files.sqlite3")).toBe("kept");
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

test("another program that exchanges a folder has nothing done to what it leads to", async () => {
  const documents = join(home, "Documents");
  const folder = join(documents, "folder");
  const away = join(documents, "away");
  const file = join(folder, "identity.sqlite3");
  const real = bunRealFileOperations(() => Promise.resolve(null), { within: withinFolders });
  /** Whether it does so before the folder is opened, or after it. */
  let early = false;
  const exchange = async () => {
    if (await stat(away).catch(() => null)) return;
    await rename(folder, away);
    await symlink(appData, folder);
  };
  fs = createRealFileSystem({
    ops: {
      ...real,
      homeDirectory: () => home,
      within: async (places, run) => {
        if (early) await exchange();
        return withinFolders(places, async (at) => {
          if (!early) await exchange();
          return run(at);
        });
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  let read: unknown = null;
  const works: Record<string, () => Promise<unknown>> = {
    read: async () => {
      read = await fs.readText(file);
    },
    write: () => fs.writeText(file, "changed"),
    move: () => fs.move(file, join(documents, "moved")),
    remove: () => fs.remove(file),
    mkdir: () => fs.mkdir(join(folder, "text")),
  };
  for (early of [false, true])
    for (const [name, work] of Object.entries(works)) {
      await mkdir(folder);
      await writeFile(file, "mine");
      const done = await work().then(
        () => true,
        () => false,
      );
      // (What the file system asks after the work may find the link, and say so.)
      if (early) expect([name, done]).toEqual([name, false]);
      expect([name, await readFile(join(appData, "identity.sqlite3"), "utf8")]).toEqual([
        name,
        "the key",
      ]);
      expect(await readdir(join(appData, "text"))).toEqual(["draft.txt"]);
      if (early) expect(await readFile(join(away, "identity.sqlite3"), "utf8")).toBe("mine");
      await rm(folder, { recursive: true });
      await rm(away, { recursive: true });
      await rm(join(documents, "moved"), { force: true });
    }
  expect(read).not.toBe("the key");
});

test("a second process that exchanges a folder all the time gets nothing either", async () => {
  const documents = join(home, "Documents");
  const folder = join(documents, "folder");
  const file = join(folder, "identity.sqlite3");
  await mkdir(folder);
  await writeFile(file, "mine");
  fs = createRealFileSystem({
    ops: {
      ...bunRealFileOperations(() => Promise.resolve(null), { within: withinFolders }),
      homeDirectory: () => home,
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  const [away, link] = [join(documents, "away"), join(documents, "link")];
  await symlink(appData, link);
  const program = `
    const { renameSync } = require("node:fs");
    const [folder, away, link] = ${JSON.stringify([folder, away, link])};
    process.stdout.write("begun");
    for (const end = Date.now() + 1500; Date.now() < end; ) {
      renameSync(folder, away);
      renameSync(link, folder);
      Bun.sleepSync(1);
      renameSync(folder, link);
      renameSync(away, folder);
      Bun.sleepSync(1);
    }
  `;
  const other = Bun.spawn([process.execPath, "--eval", program], { stdout: "pipe" });
  await other.stdout.getReader().read();
  const read = new Set<string>();
  while (other.exitCode === null) {
    // Each may be refused.
    await fs.readText(file).then(
      (text) => read.add(text),
      () => {},
    );
    await fs.writeText(file, "mine").catch(() => {});
    await fs.remove(file).catch(() => {});
    await fs.writeText(file, "mine").catch(() => {});
  }
  expect(await other.exited).toBe(0);
  expect(read.has("the key")).toBe(false);
  expect(await readFile(join(appData, "identity.sqlite3"), "utf8")).toBe("the key");
});

/** A document in ~/Documents/folder, a link beside it to a folder with another
 *  file of the document's name, and a program that exchanges the two. */
async function exchanged() {
  const documents = join(home, "Documents");
  const [folder, link] = [join(documents, "folder"), join(documents, "link")];
  const elsewhere = join(home, "elsewhere");
  await mkdir(folder);
  await mkdir(elsewhere);
  await writeFile(join(folder, "settings"), "mine");
  await writeFile(join(elsewhere, "settings"), "KEEP");
  await symlink(elsewhere, link);
  const real = bunRealFileOperations(
    async (device, inode) => {
      for (const path of [folder, link]) {
        const file = join(path, "settings");
        const info = await stat(file).catch(() => null);
        if (info?.dev === device && info.ino === inode) return file;
      }
      return null;
    },
    { within: withinFolders },
  );
  /** After how many looks at a document's place the two change names. */
  let after = Infinity;
  let always = false;
  const exchange = async () => {
    const aside = join(documents, "aside");
    await rename(folder, aside);
    await rename(link, folder);
    await rename(aside, link);
  };
  const files = createRealFileSystem({
    ops: {
      ...real,
      homeDirectory: () => home,
      async stat(path) {
        const found = await real.stat(path);
        if ([folder, link].includes(dirname(path)) && --after === 0) {
          await exchange();
          if (always) after = 1;
        }
        return found;
      },
    },
    appDataRoot: appData,
    closed: { yore: [] },
  });
  const file = join(folder, "settings");
  return {
    files,
    file,
    exchange,
    id: (await files.stat(file))?.id ?? "",
    exchangeAfter: (looks: number, again = false) => {
      after = looks;
      always = again;
    },
    /** The document, wherever its folder is, and what is in the other folder. */
    now: async () => {
      const own = (await lstat(folder)).isDirectory() ? folder : link;
      return {
        own: await readdir(own),
        text: await readFile(join(own, "settings"), "utf8").catch(() => null),
        elsewhere: await readdir(elsewhere),
        kept: await readFile(join(elsewhere, "settings"), "utf8").catch(() => null),
      };
    },
  };
}
const untouched = { elsewhere: ["settings"], kept: "KEEP" };

test("a document is saved where it is, whatever gets its folder's name meanwhile", async () => {
  // At each look on the way.
  for (let looks = 1; looks <= 12; looks++) {
    const { files, id, exchangeAfter, now } = await exchanged();
    exchangeAfter(looks);
    await files.patchById(id, { body: "mine, w1" });
    expect([looks, await now()]).toEqual([
      looks,
      { ...untouched, own: ["settings"], text: "mine, w1" },
    ]);
    // It stays that document: its next save, and what is read of it.
    exchangeAfter(looks);
    const saved = await files.writeById(id, { type: "note", body: "mine, w2" });
    expect(saved.id).toBe(id);
    exchangeAfter(looks);
    expect((await files.readById(id)).body).toBe("mine, w2");
    expect(await now()).toEqual({ ...untouched, own: ["settings"], text: "mine, w2" });
    await rm(join(home, "Documents"), { recursive: true });
    await rm(join(home, "elsewhere"), { recursive: true });
    await mkdir(join(home, "Documents"));
  }
});

test("a document whose folder is never where it was is not saved, and nothing else is", async () => {
  const { files, id, exchangeAfter, now } = await exchanged();
  for (const save of [
    () => files.patchById(id, { body: "changed" }),
    () => files.writeById(id, { type: "note", body: "changed" }),
    () => files.renameById(id, { name: "renamed" }),
    () => files.removeById(id),
  ]) {
    exchangeAfter(1, true);
    let failed: unknown = null;
    await save().catch((error: unknown) => {
      failed = error;
    });
    exchangeAfter(Infinity);
    expect(["EMOVED", "ENOENT"]).toContain((failed as { code?: unknown } | null)?.code);
    expect(await now()).toEqual({ ...untouched, own: ["settings"], text: "mine" });
  }
  // Once it stays somewhere it is found there.
  await files.patchById(id, { body: "mine, later" });
  expect(await now()).toEqual({ ...untouched, own: ["settings"], text: "mine, later" });
});

test("a folder is deleted with what was in it, not with what a link in its place leads to", async () => {
  for (let looks = 1; looks <= 8; looks++) {
    const { files, file, exchangeAfter } = await exchanged();
    exchangeAfter(looks);
    // (It may be refused.)
    await files.remove(dirname(file)).catch(() => {});
    expect([looks, await readdir(join(home, "elsewhere"))]).toEqual([looks, ["settings"]]);
    await rm(join(home, "Documents"), { recursive: true });
    await rm(join(home, "elsewhere"), { recursive: true });
    await mkdir(join(home, "Documents"));
  }
});

test("what is written a part at a time stays in the file it began", async () => {
  const { files, file, exchange, now } = await exchanged();
  const writer = await files.openWrite(file);
  await writer.write("one, ");
  await exchange();
  let failed: unknown = null;
  await writer.write("two").catch((error: unknown) => {
    failed = error;
  });
  expect(failed).toMatchObject({ code: "EBUSY" });
  expect(await now()).toEqual({ ...untouched, own: ["settings"], text: "one, " });
  await exchange();
  await writer.write("three");
  await writer.close();
  expect(await now()).toEqual({ ...untouched, own: ["settings"], text: "one, three" });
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
