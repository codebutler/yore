import { afterEach, beforeEach, expect, test } from "bun:test";
import { link, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileAttributes } from "./real-file-attributes.ts";
import { bunRealFileOperations } from "./real-files.ts";
import { macInodePath } from "./macos/inode-path.ts";

const attributes = bunRealFileAttributes();
const supported =
  attributes !== null && (process.platform === "darwin" || process.platform === "linux");
const it = supported ? test : test.skip;

let root = "";
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-attributes-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const attrs = () => {
  if (!attributes) throw new Error("no attribute binding");
  return attributes;
};
const ops = () => bunRealFileOperations(macInodePath, { attributes: attrs() });
const value = new Uint8Array([0x09, 0x00, 0x17, 0xff]);

it("stores, reads, lists and removes binary values in Yore's namespace only", async () => {
  const path = join(root, "doc.txt");
  await writeFile(path, "x");
  expect(await attrs().support(path)).toBe("supported");
  expect(await attrs().get(path, "id")).toBeNull();
  await attrs().set(path, "id", value);
  await attrs().set(path, "attrs", new TextEncoder().encode('{"icon":"px-note"}'));
  expect(await attrs().get(path, "id")).toEqual(value);
  expect((await attrs().list(path)).sort()).toEqual(["attrs", "id"]);
  await attrs().remove(path, "id");
  await attrs().remove(path, "id");
  expect(await attrs().get(path, "id")).toBeNull();
  expect(await attrs().list(path)).toEqual(["attrs"]);
});

it("reports a missing file as ENOENT, never as an absent value", async () => {
  expect(attrs().get(join(root, "missing"), "id")).rejects.toMatchObject({ code: "ENOENT" });
  expect(attrs().set(join(root, "missing"), "id", value)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await Promise.resolve();
});

it("a save keeps Yore attributes across the staged replacement", async () => {
  const path = join(root, "doc.txt");
  await writeFile(path, "one");
  await attrs().set(path, "id", value);
  await ops().write(path, new TextEncoder().encode("two"));
  expect(await attrs().get(path, "id")).toEqual(value);
  // Through a symlink: the target keeps them, and the link stays a link.
  const alias = join(root, "alias.txt");
  await symlink(path, alias);
  await ops().write(alias, new TextEncoder().encode("three"));
  expect(await attrs().get(path, "id")).toEqual(value);
  // A file with several names is written in place: one inode, one set.
  const twin = join(root, "twin.txt");
  await link(path, twin);
  await ops().write(twin, new TextEncoder().encode("four"));
  expect(await attrs().get(path, "id")).toEqual(value);
});

it("a rename keeps them, and a copy has them too", async () => {
  const path = join(root, "a.txt");
  await writeFile(path, "a");
  await attrs().set(path, "id", value);
  await ops().move(path, join(root, "b.txt"));
  expect(await attrs().get(join(root, "b.txt"), "id")).toEqual(value);
  await ops().copy(join(root, "b.txt"), join(root, "c.txt"));
  // (The icon and place of the original: `copyItem`.)
  expect(await attrs().get(join(root, "c.txt"), "id")).toEqual(value);
});

it("rejects names outside the plain-name form", async () => {
  const path = join(root, "doc.txt");
  await writeFile(path, "x");
  expect(attrs().set(path, "../etc", value)).rejects.toThrow("Bad attribute name");
  await Promise.resolve();
});
