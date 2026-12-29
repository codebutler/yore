// Removable volumes over a standalone app's real files: a disc image mounted
// at /Discs/<Volume> through the same mountIso the installer uses.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRealFileSystem } from "./real-file-system.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindFileSystem, type FileSystemHost } from "./files-binding.ts";
import { ejectIso, mountIso } from "./iso-mount.ts";
import { isEjectable, list, readBlob, stat, unmount, write } from "../../files.ts";

const SAMPLE = join(import.meta.dir, "../../../../test-fixtures/sample-disc.iso");

let root = "";
let fs: FileSystemHost;
let release: () => void = () => {};
let iso = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-real-mounts-")));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  fs = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: join(root, "support"),
    closed: { yore: [] },
  });
  release = bindFileSystem(fs);
  iso = join(root, "support/packages/Discs/sample.iso");
  await mkdir(join(root, "support/packages/Discs"), { recursive: true });
  await copyFile(SAMPLE, iso);
});

afterEach(async () => {
  release();
  await rm(root, { recursive: true, force: true });
});

test("a disc image mounts at /Discs/<Volume> over real files and reads its files", async () => {
  const source = await stat(iso);
  expect(source).not.toBeNull();
  const volume = await mountIso({ id: source?.id, path: iso }, { base: "/Discs" });
  expect(volume).toBe("/Discs/Sample Disc");
  expect(isEjectable(volume)).toBe(true);
  expect(isEjectable("/Discs")).toBe(false);

  // /Discs does not exist on the disk: it is the folder the mounts make.
  expect((await stat("/Discs"))?.type).toBe("folder");
  expect((await list("/Discs")).map((e) => e.name)).toEqual(["Sample Disc"]);
  const root = await list(volume);
  expect(root.map((e) => e.name).sort((a, b) => a.localeCompare(b))).toEqual([
    "extras",
    "README.txt",
  ]);
  expect(root.every((e) => e.writable === false)).toBe(true);
  expect((await readBlob(`${volume}/extras/About.txt`)).size).toBe(56);
  expect((await stat(`${volume}/README.txt`))?.size).toBe(129);
  expect((await readBlob(`${volume}/README.txt`)).size).toBe(129);
  expect(fs.listMounts().map((m) => m.path)).toEqual([volume]);

  // Mounting the same image again answers the volume it has.
  expect(await mountIso({ id: source?.id, path: iso }, { base: "/Discs" })).toBe(volume);
  ejectIso(volume);
});

test("a mounted volume refuses writes, and a file copied out lands on the disk", async () => {
  const source = await stat(iso);
  const volume = await mountIso({ id: source?.id, path: iso }, { base: "/Discs" });
  const refused = (promise: Promise<unknown>) =>
    promise.then(
      () => "written",
      (error: unknown) => (error as { code?: string }).code,
    );
  expect(await refused(write(`${volume}/new.txt`, { type: "note", body: "x" }))).toBe("EROFS");
  expect(await refused(fs.remove(`${volume}/README.txt`))).toBe("EROFS");
  expect(await refused(fs.move(`${volume}/README.txt`, join(root, "home/r.txt")))).toBe("EROFS");
  expect(await refused(fs.mkdir(`${volume}/dir`))).toBe("EROFS");

  const out = join(root, "home/README.txt");
  await fs.copy(`${volume}/README.txt`, out);
  expect(Bun.file(out).size).toBe(129);
  ejectIso(volume);
});

test("ejecting unmounts the volume and leaves the stored image", async () => {
  const source = await stat(iso);
  const volume = await mountIso({ id: source?.id, path: iso }, { base: "/Discs" });
  expect(ejectIso(volume)).toBe(true);
  expect(await stat(volume)).toBeNull();
  expect(await stat("/Discs")).toBeNull();
  expect(isEjectable(volume)).toBe(false);
  expect(await stat(iso)).not.toBeNull();
  expect(() => {
    unmount(volume);
  }).toThrow("Not an ejectable mount");
});

test("a second mount inside a mounted volume is refused", async () => {
  const source = await stat(iso);
  const volume = await mountIso({ id: source?.id, path: iso }, { base: "/Discs" });
  expect(() =>
    fs.mount?.(`${volume}/extras`, {
      list: () => Promise.resolve([]),
      stat: () => Promise.resolve(null),
    }),
  ).toThrow("Mount point busy");
  ejectIso(volume);
});
