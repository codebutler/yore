import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { bindFileSystem, isFileInside, readFileRange } from "./files-binding.ts";
import { createRealFileSystem } from "./real-file-system.ts";

let root = "";
let unbind = () => {};
beforeAll(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "yore-inside-"));
  await mkdir(join(root, "Public/Sub"), { recursive: true });
  await mkdir(join(root, "Private"));
  await writeFile(join(root, "Private/key"), "secret");
  await writeFile(join(root, "Public/a"), "0123456789");
  await symlink("../Private", join(root, "Public/out"));
  await symlink("../Private/key", join(root, "Public/key"));
  await symlink("../Private/new", join(root, "Public/dangling"));
  await symlink("Sub", join(root, "Public/within"));
  const ops = bunRealFileOperations(() => Promise.resolve(null));
  const release = bindFileSystem(createRealFileSystem({ ops, appDataRoot: join(root, "data") }));
  unbind = release;
});
afterAll(async () => {
  unbind();
  await rm(root, { recursive: true });
});

test("a link out of a shared folder is not in it", async () => {
  const inside = (path: string) => isFileInside(join(root, path), join(root, "Public"));
  expect(await inside("Public")).toBe(true);
  expect(await inside("Public/a")).toBe(true);
  expect(await inside("Public/new")).toBe(true);
  expect(await inside("Public/within")).toBe(true);
  expect(await inside("Public/out")).toBe(false);
  expect(await inside("Public/out/key")).toBe(false);
  expect(await inside("Public/out/new")).toBe(false);
  expect(await inside("Public/key")).toBe(false);
  // Writing through it would make a file outside.
  expect(await inside("Public/dangling")).toBe(false);
  expect(await inside("Private/key")).toBe(false);
});

test("a part of a file is read, and no more than there is", async () => {
  const part = async (at: number, count: number) =>
    new TextDecoder().decode(await readFileRange(join(root, "Public/a"), at, count));
  expect(await part(2, 3)).toBe("234");
  expect(await part(8, 100)).toBe("89");
  expect(await part(10, 5)).toBe("");
});
