import { rejection } from "../../../std/testing/promise.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createXdgTrash } from "../../../platform/native/linux/trash.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindCallingContext, callingProgram, forProgram } from "../../program/internal/calling.ts";
import { makeProgram, type Program } from "../../program/internal/program.ts";
import {
  bindFileSystem,
  checkMayGive,
  checkMayOpen,
  userPicked,
  type FileSystemHost,
} from "./files-binding.ts";

/** What the question's button gives, and each question asked. */
let answer: unknown = false;
const asked: { title: string; program: Program | null }[] = [];
const real = await import("../../dialog/internal/open-dialog.ts");
await mock.module("../../dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: (options: { title: string }) => {
    asked.push({ title: options.title, program: callingProgram() });
    return Promise.resolve(answer);
  },
}));
const permissions = await import("../../scripting/internal/permissions.ts");
const { createRealFileSystem } = await import("./real-file-system.ts");

const saved = new Map<string, "always" | "never">();
const releases: (() => void)[] = [];
let root = "";
let home = "";
let files: FileSystemHost;
let releaseFiles: () => void;
let releaseContext: () => void;

beforeAll(() => {
  releaseContext = bindCallingContext(createWorkContext());
  releases.push(
    () => {
      releaseContext();
    },
    permissions.setPermissionsWorkerTransport({
      loadPermissions: () =>
        Promise.resolve([...saved].map(([appId, value]) => ({ appId, value }))),
      setPermission: (appId, value) => {
        if (value === "ask") saved.delete(appId);
        else saved.set(appId, value);
        return Promise.resolve();
      },
    }),
  );
});
afterAll(() => {
  for (const release of releases) release();
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-hidden-files-")));
  home = join(root, "home");
  await mkdir(join(home, "Documents"), { recursive: true });
  await mkdir(join(home, ".ssh"));
  await writeFile(join(home, ".ssh", "id"), "a key");
  await writeFile(join(home, ".bashrc"), "one");
  await writeFile(join(home, "Documents", "letter.txt"), "a letter");
  files = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: join(home, ".local/share/yore/apps"),
    closed: { yore: [join(home, ".config/yore")] },
  });
  releaseFiles = bindFileSystem(files);
  saved.clear();
  asked.length = 0;
  answer = false;
});
afterEach(async () => {
  releaseFiles();
  await rm(root, { recursive: true, force: true });
});

const script = (more: { shipped?: boolean; trusted?: boolean } = {}) =>
  makeProgram({ title: "Script", path: "/work", end() {}, ...more });
const denied = { code: "PERMISSION_DENIED" };

test("a program is asked before it reads, writes or makes a hidden file, in every way", async () => {
  const program = script();
  const documents = join(home, "Documents");
  await symlink(home, join(documents, "home"));
  await symlink(join(home, ".new"), join(documents, "new"));
  const bashrc = join(home, ".bashrc");
  const ways: [string, () => Promise<unknown>][] = [
    ["read", () => files.readText(bashrc)],
    ["read bytes", () => files.readBlob(bashrc)],
    ["read by address", () => files.readURL(bashrc)],
    ["by a folder with ..", () => files.readText(`${documents}/../.bashrc`)],
    ["through a link", () => files.readText(join(documents, "home", ".bashrc"))],
    ["list", () => files.list(join(home, ".ssh"))],
    ["write", () => files.writeText(bashrc, "mine")],
    ["make", () => files.writeText(join(home, ".profile"), "mine")],
    ["make through a link", () => files.writeText(join(documents, "new"), "mine")],
    ["make a folder", () => files.mkdir(join(home, ".config", "autostart"))],
    [
      "append",
      async () => (await files.openWrite(bashrc, { append: true })).write(new Uint8Array([1])),
    ],
    ["move there", () => files.move(join(documents, "letter.txt"), join(home, ".profile"))],
    ["move from there", () => files.move(join(home, ".ssh"), join(documents, "ssh"))],
    ["copy there", () => files.copy(join(documents, "letter.txt"), join(home, ".profile"))],
    ["copy from there", () => files.copy(join(home, ".ssh"), join(documents, "ssh"))],
    ["remove", () => files.remove(bashrc)],
    ["a link to it", () => files.mkAlias(join(documents, "keys"), join(home, ".ssh"))],
    ["give it to a service", () => checkMayGive(join(home, ".ssh"))],
    ["give a service a link to it", () => checkMayGive(join(documents, "home", ".ssh"))],
    ["name it to the desktop", () => checkMayOpen(bashrc)],
  ];
  for (const [way, go] of ways) {
    asked.length = 0;
    expect(await rejection(forProgram(program, go))).toMatchObject(denied);
    expect([way, asked.map(({ title }) => title)]).toEqual([way, ["Open Hidden Files"]]);
  }
  expect(await readFile(bashrc, "utf8")).toBe("one");
  expect(await readFile(join(home, ".ssh", "id"), "utf8")).toBe("a key");
  expect(
    (await files.list(documents)).map(({ name }) => name).sort((a, b) => a.localeCompare(b)),
  ).toEqual(["home", "letter.txt", "new"]);
  // (`new` is the link made above.) Nothing hidden was made.
  expect(await readlink(join(documents, "new"))).toBe(join(home, ".new"));
  const inHome = await readdir(home);
  for (const name of [".new", ".profile", ".config"]) expect(inHome).not.toContain(name);
  // The home folder has Yore's own files in it too: no link to it, and no question.
  asked.length = 0;
  expect(
    await rejection(forProgram(program, () => files.mkAlias(join(documents, "h"), home))),
  ).toMatchObject({ code: "EACCES" });
  expect(asked).toEqual([]);
});

test("the question is asked once, by the desktop, and the answer kept for this alone", async () => {
  const program = script();
  answer = true;
  expect(await forProgram(program, () => files.readText(join(home, ".bashrc")))).toBe("one");
  expect(await forProgram(program, () => files.readText(join(home, ".ssh", "id")))).toBe("a key");
  expect(asked).toEqual([{ title: "Open Hidden Files", program: null }]);
  expect([...saved]).toEqual([["hidden-files:/work/Script", "always"]]);
  // A yes to anything else is none to this.
  saved.clear();
  saved.set("network:/work/Script", "always");
  answer = false;
  expect(
    await rejection(forProgram(script(), () => files.readText(join(home, ".bashrc")))),
  ).toMatchObject(denied);
});

test("Yore's own programs, and the desktop, are not asked", async () => {
  const read = () => files.readText(join(home, ".bashrc"));
  expect(await read()).toBe("one");
  expect(await forProgram(script({ shipped: true }), read)).toBe("one");
  expect(await forProgram(script({ trusted: true }), read)).toBe("one");
  expect(asked).toEqual([]);
});

test("a program is not asked about what is not hidden, nor for seeing that they are there", async () => {
  const program = script();
  const names = await forProgram(program, () => files.list(home));
  expect(names.map(({ name }) => name)).toContain(".ssh");
  expect(await forProgram(program, () => files.exists(join(home, ".ssh")))).toBe(true);
  const letter = join(home, "Documents", "letter.txt");
  expect(await forProgram(program, () => files.readText(letter))).toBe("a letter");
  // A hidden file further down is of that folder's.
  await forProgram(program, () => files.writeText(join(home, "Documents", ".draft"), "x"));
  // The program's own folder.
  const own = files.appDataFolder("script");
  await forProgram(program, async () => {
    await files.mkdir(own);
    await files.writeText(join(own, "a.txt"), "mine");
  });
  expect(asked).toEqual([]);
});

test("a file the user picked is not asked about, and only that one", async () => {
  const program = script();
  await forProgram(program, async () => {
    const paths = await userPicked(() => {
      // The dialog's own look round is the user's.
      expect(callingProgram()).toBeNull();
      return Promise.resolve([join(home, ".bashrc")]);
    });
    expect(await files.readText(paths[0] ?? "")).toBe("one");
    await files.writeText(paths[0] ?? "", "two");
  });
  expect(asked).toEqual([]);
  expect(
    await rejection(forProgram(program, () => files.readText(join(home, ".ssh", "id")))),
  ).toMatchObject(denied);
  // Another program has not been given it.
  expect(
    await rejection(forProgram(script(), () => files.readText(join(home, ".bashrc")))),
  ).toMatchObject(denied);
});

test("an address that somebody else was given is asked about too", async () => {
  const bashrc = join(home, ".bashrc");
  const address = await files.readURL(bashrc);
  expect(await rejection(forProgram(script(), () => files.readURL(bashrc)))).toMatchObject(denied);
  expect(asked).toHaveLength(1);
  answer = true;
  expect(await forProgram(script(), () => files.readURL(bashrc))).toBe(address);
});

/** Binds the files of a computer with a Trash like Linux's. */
function withTrash() {
  const thrown = join(home, ".local/share/Trash");
  const trash = createXdgTrash({ home: thrown, uid: process.getuid?.() ?? 0 });
  const all = join(thrown, "files");
  releaseFiles();
  files = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: join(home, ".local/share/yore/apps"),
    closed: { yore: [join(home, ".config/yore")] },
    folders: { trash: all },
    trash,
  });
  releaseFiles = bindFileSystem(files);
  return { trash, thrown, all };
}

test("what was thrown away is asked about by where it was", async () => {
  const { trash, all } = withTrash();
  const documents = join(home, "Documents");
  const letter = await trash.trash(join(documents, "letter.txt"));
  // Before there is a hidden one, all of it may be copied.
  await forProgram(script(), () => files.copy(all, join(documents, "all")));
  const ssh = await trash.trash(join(home, ".ssh"));
  const program = script();
  for (const go of [
    () => files.readText(join(ssh, "id")),
    () => files.list(ssh),
    () => files.copy(ssh, join(documents, "ssh")),
    () => files.copy(all, join(documents, "again")),
  ])
    expect(await rejection(forProgram(program, go))).toMatchObject(denied);
  expect(asked).toHaveLength(4);
  asked.length = 0;
  expect(await forProgram(program, () => files.readText(letter))).toBe("a letter");
  expect((await forProgram(program, () => files.list(all))).map(({ name }) => name)).toContain(
    ".ssh",
  );
  // What the user picks there is not asked about, here as elsewhere.
  await forProgram(program, () => userPicked(() => Promise.resolve([join(ssh, "id")])));
  expect(await forProgram(program, () => files.readText(join(ssh, "id")))).toBe("a key");
  // The desktop deletes it like any other.
  await files.remove(ssh);
  expect(asked).toEqual([]);
});

test("a record of the Trash that came through a link is understood", async () => {
  const { thrown } = withTrash();
  const link = join(root, "home by another way");
  await symlink(home, link);
  await mkdir(join(thrown, "files"), { recursive: true });
  await mkdir(join(thrown, "info"));
  await rename(join(home, ".bashrc"), join(thrown, "files", "bashrc"));
  await writeFile(
    join(thrown, "info", "bashrc.trashinfo"),
    `[Trash Info]\nPath=${encodeURI(join(link, ".bashrc"))}\nDeletionDate=2026-12-24T10:00:00\n`,
  );
  expect(
    await rejection(forProgram(script(), () => files.readText(join(thrown, "files", "bashrc")))),
  ).toMatchObject(denied);
});

test("Yore's own goes nowhere from the Trash either", async () => {
  const { trash, all } = withTrash();
  await mkdir(join(home, ".config/yore"), { recursive: true });
  await trash.trash(join(home, "Documents", "letter.txt"));
  await checkMayGive(all);
  const own = await trash.trash(join(home, ".config/yore"));
  for (const folder of [own, all])
    expect(await rejection(checkMayGive(folder))).toMatchObject({ code: "EACCES" });
});

test("a picked folder counts with what is in it", async () => {
  const program = script();
  const folder = join(home, ".ssh");
  await forProgram(program, () => userPicked(() => Promise.resolve([folder])));
  expect(await forProgram(program, () => files.readText(join(folder, "id")))).toBe("a key");
  expect(asked).toEqual([]);
  // Who picks the home folder has not picked what is hidden in it.
  await forProgram(program, () => userPicked(() => Promise.resolve([home])));
  expect(
    await rejection(forProgram(program, () => files.readText(join(home, ".bashrc")))),
  ).toMatchObject(denied);
});

test("the program stays with what it began, across waits and timers", async () => {
  const program = script();
  const later = forProgram(
    program,
    () =>
      new Promise((resolve, reject) => {
        setTimeout(() => {
          files.readText(join(home, ".bashrc")).then(resolve, reject);
        }, 1);
      }),
  );
  expect(await rejection(later)).toMatchObject(denied);
  expect(callingProgram()).toBeNull();
});

test("a service's records are the service's, and are never given away", async () => {
  const sync = files.appDataFolder("sync");
  const share = join(sync, "shares", "a.json");
  await files.mkdir(join(sync, "shares"));
  await files.writeText(share, "a secret");
  await symlink(sync, join(home, "Documents", "sync"));
  answer = true;
  for (const program of [script(), script({ shipped: true })])
    for (const go of [
      () => files.readText(share),
      () => files.writeText(share, "another folder"),
      () => files.list(join(home, "Documents", "sync")),
      () => files.mkAlias(join(home, "Documents", "s"), sync),
    ])
      expect(await rejection(forProgram(program, go))).toMatchObject({ code: "EACCES" });
  expect(await files.readText(share)).toBe("a secret");
  for (const folder of [
    sync,
    join(home, "Documents", "sync"),
    join(home, ".local"),
    join(home, ".local/share/yore/apps/Profiles"),
    home,
  ])
    // Asked by nobody in particular: by the service that carries it out.
    expect(await rejection(checkMayGive(folder))).toMatchObject({ code: "EACCES" });
  await checkMayGive(join(home, "Documents"));
  await checkMayGive(join(home, ".ssh"));
  expect(asked).toEqual([]);
});

test("a hidden folder with Yore's own in it goes nowhere whole, whatever the answer", async () => {
  const documents = join(home, "Documents");
  await mkdir(join(home, ".config", "yore"), { recursive: true });
  await writeFile(join(home, ".config", "yore", "settings.sqlite3"), "the switches");
  await writeFile(join(home, ".config", "other"), "another program's");
  await mkdir(files.appDataFolder("text"), { recursive: true });
  const program = script();
  answer = true;
  const folders = [".config", ".local", ".local/share"].map((name) => join(home, name));
  await forProgram(program, () => userPicked(() => Promise.resolve(folders)));
  for (const folder of folders) {
    const ways = [
      () => files.move(folder, join(documents, "taken")),
      () => files.copy(folder, join(documents, "taken")),
      () => files.remove(folder),
      () => checkMayGive(folder),
    ];
    for (const go of ways) {
      expect(await rejection(forProgram(program, go))).toMatchObject({ code: "EACCES" });
      // Nor for the desktop.
      expect(await rejection(go())).toMatchObject({ code: "EACCES" });
    }
    expect(
      await rejection(forProgram(program, () => files.mkAlias(join(documents, "link"), folder))),
    ).toMatchObject({ code: "EACCES" });
  }
  expect(asked).toEqual([]);
  expect((await files.list(documents)).map(({ name }) => name)).toEqual(["letter.txt"]);
  // What is beside Yore's own there is the question's, as before.
  const other = join(home, ".config", "other");
  expect(await forProgram(script(), () => files.readText(other))).toBe("another program's");
  expect(asked.map(({ title }) => title)).toEqual(["Open Hidden Files"]);
});

test("a folder with a service's records in it is moved by the desktop alone", async () => {
  const gecko = files.appDataFolder("gecko");
  const taken = join(home, "Documents", "taken");
  await mkdir(join(gecko, "Profile"), { recursive: true });
  answer = true;
  for (const program of [script(), script({ shipped: true })])
    for (const go of [
      () => files.move(gecko, taken),
      () => files.copy(gecko, taken),
      () => files.remove(gecko),
    ])
      expect(await rejection(forProgram(program, go))).toMatchObject({ code: "EACCES" });
  expect(await rejection(checkMayGive(gecko))).toMatchObject({ code: "EACCES" });
  await files.move(gecko, taken);
  expect((await files.list(taken)).map(({ name }) => name)).toEqual(["Profile"]);
  expect(asked).toEqual([]);
});

test("a folder goes nowhere while there is no file system to ask", async () => {
  releaseFiles();
  expect((await rejection(checkMayGive(join(home, "Documents")))).message).toContain("not bound");
  expect((await rejection(checkMayOpen(join(home, "Documents")))).message).toContain("not bound");
});

test("where nobody can say who asks, it is not taken for the desktop", async () => {
  await mkdir(files.appDataFolder("sync"), { recursive: true });
  releaseContext();
  try {
    const ways = [
      () => files.readText(join(home, ".bashrc")),
      () => files.writeText(join(home, ".profile"), "mine"),
      () => files.remove(join(home, ".ssh")),
      () => files.list(files.appDataFolder("sync")),
      () => checkMayGive(join(home, ".ssh")),
      // A program's own call, too: the name it goes by is lost.
      () => forProgram(script(), () => files.readText(join(home, ".bashrc"))),
    ];
    for (const way of ways) expect(await rejection(way())).toMatchObject({ code: "EACCES" });
    expect(asked).toEqual([]);
    expect(await files.readText(join(home, "Documents", "letter.txt"))).toBe("a letter");
  } finally {
    releaseContext = bindCallingContext(createWorkContext());
  }
  expect(await files.readText(join(home, ".bashrc"))).toBe("one");
});

test("the picture of the desktop is one the program may open", async () => {
  const appearance = await import("../../appearance.ts");
  const before = appearance.desktopPicture.get();
  for (const set of [appearance.setDesktopPicture, appearance.setDarkDesktopPicture])
    expect(
      await rejection(forProgram(script(), () => set(join(home, ".ssh", "id")))),
    ).toMatchObject(denied);
  expect(appearance.desktopPicture.get()).toEqual(before);
  expect(asked).toHaveLength(2);
});

test("a synced folder that came to lead to Yore's own is not looked into", async () => {
  const { lookAtRoot } = await import("../../sync/internal/disk.ts");
  expect(await lookAtRoot(join(home, "Documents"))).toHaveProperty("id");
  await mkdir(files.appDataFolder("sync"), { recursive: true });
  await symlink(files.appDataFolder("sync"), join(home, "Recipes"));
  expect(await lookAtRoot(join(home, "Recipes"))).toEqual({ stopped: "unreadable" });
});

test("a page's files are asked about for the program that opened it", async () => {
  const { createPageAsker } = await import("../../../lib/webkit/asker.ts");
  const asker = createPageAsker();
  const read = () => files.readText(join(home, ".bashrc"));
  asker.opened();
  // The app's own page, as in Surf.
  expect(await asker.answer(read)).toBe("one");
  forProgram(script(), () => {
    asker.opened();
  });
  expect(await rejection(asker.answer(read))).toMatchObject(denied);
  asker.opened();
  expect(await rejection(asker.answer(read))).toMatchObject(denied);
});
