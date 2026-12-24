// What a neighbor is given of a computer's real files, over the wire's own
// requests.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { base64ToBytes, bytesToBase64 } from "../../../std/internal/base64.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { answerFiles, normalizeRemote, sanitizeEntry } from "./host-files.ts";
import { MAX_PART_BYTES } from "./protocol.ts";

let home = "";
let unbind = () => {};
/** Runs as a file is written, after a neighbor's request was looked at. */
let meanwhile = async () => {};
beforeAll(async () => {
  home = await mkdtemp(join(await realpath(tmpdir()), "yore-host-"));
  await mkdir(join(home, "Public/Sub"), { recursive: true });
  await mkdir(join(home, "Private"));
  await writeFile(join(home, "Private/key"), "secret");
  await writeFile(join(home, "Public/note.txt"), "a note");
  await writeFile(join(home, "Public/pic.png"), new Uint8Array([0x89, 0, 0xff, 1]));
  await symlink("../Private", join(home, "Public/out"));
  await symlink("../Private/new", join(home, "Public/dangling"));
  const real = bunRealFileOperations(() => Promise.resolve(null));
  const ops = {
    ...real,
    async write(path: string, bytes: Uint8Array) {
      await meanwhile();
      await real.write(path, bytes);
    },
    homeDirectory: () => home,
    watch: () => () => {},
  };
  unbind = bindFileSystem(
    createRealFileSystem({ ops, appDataRoot: join(home, "data"), closed: { yore: [] } }),
  );
});
afterAll(async () => {
  unbind();
  await rm(home, { recursive: true });
});

async function ask(kind: string, path: string, payload?: unknown) {
  const answer = await answerFiles(kind, path, payload, ["/Public"]);
  if (!answer) throw new Error("no answer");
  return answer.ok ? answer : { ...answer, data: undefined };
}

test("a listing says how long files are, and leaves out what leads elsewhere", async () => {
  const { data } = await ask("list", "/Public");
  const items = data as { name: string; size?: number }[];
  expect(items.map((each) => each.name).sort()).toEqual(["Sub", "note.txt", "pic.png"]);
  expect(items.find((each) => each.name === "note.txt")?.size).toBe(6);
});

test("an entry's own icon goes with it: its two glyphs and nothing else", () => {
  const icon = (value: unknown) =>
    sanitizeEntry(
      { name: "Shared", type: "folder", path: "/h/Shared", modifiedAt: 1, icon: value },
      "/h".length,
    ).icon;
  expect(icon({ base: "px-folder", inside: "px-users" })).toEqual({
    base: "px-folder",
    inside: "px-users",
  });
  expect(icon({ base: "px-note", owner: "me" })).toEqual({ base: "px-note" });
  expect(icon({ base: "px-note", inside: { secret: 1 } })).toEqual({ base: "px-note" });
  for (const none of [undefined, null, {}, { base: 3 }, 7]) expect(icon(none)).toBeUndefined();
});

test("a link out of the shared folder leads nowhere", async () => {
  for (const kind of ["list", "stat", "read"])
    expect(await ask(kind, "/Public/out/key")).toMatchObject({ ok: false, error: "ENOENT" });
  expect(await ask("list", "/Public/out")).toMatchObject({ ok: false, error: "ENOENT" });
  expect(await ask("bytes", "/Public/out/key", { at: 0, count: 9 })).toMatchObject({
    error: "ENOENT",
  });
  expect(await ask("read", "/Private/key")).toMatchObject({ error: "ENOENT" });
  expect(normalizeRemote("/Public/../Private/key")).toBeNull();
  expect(await ask("write", "/Public/dangling", { type: "page", body: "x" })).toMatchObject({
    error: "EROFS",
  });
  expect(readFile(join(home, "Private/new"))).rejects.toThrow();
});

test("a file that is no text is given as its bytes, whole or in parts", async () => {
  const { data } = await ask("read", "/Public/pic.png");
  expect((data as { body: string }).body).toBe("data:image/png;base64,iQD/AQ==");
  const part = await ask("bytes", "/Public/pic.png", { at: 1, count: 2 });
  const { bytes, size } = part.data as { bytes: string; size: number };
  expect([[...base64ToBytes(bytes)], size]).toEqual([[0, 0xff], 4]);
  for (const payload of [null, {}, { at: -1, count: 1 }, { at: 0, count: MAX_PART_BYTES + 1 }])
    expect(await ask("bytes", "/Public/pic.png", payload)).toMatchObject({ error: "EINVAL" });
  expect(await ask("bytes", "/Public/Sub", { at: 0, count: 1 })).toMatchObject({ error: "EISDIR" });
});

test("a new file is taken as it was sent, and never over another", async () => {
  const bytes = new Uint8Array([1, 0, 0xfe]);
  const body = `data:application/octet-stream;base64,${bytesToBase64(bytes)}`;
  expect(await ask("write", "/Public/new.bin", { type: "file", body })).toMatchObject({ ok: true });
  expect([...(await readFile(join(home, "Public/new.bin")))]).toEqual([1, 0, 0xfe]);
  expect(await ask("write", "/Public/new.bin", { type: "page", body: "x" })).toMatchObject({
    error: "EEXIST",
  });
  expect(await ask("write", "/Public/Sub/x", { type: "page", body: "x" })).toMatchObject({
    error: "EROFS",
  });
});

test("a neighbor leaves files, and nothing that is none", async () => {
  const before = await readdir(join(home, "Public"));
  for (const type of ["folder", "alias", "shortcut", "app"])
    expect(await ask("write", "/Public/made", { type, body: "../Private" })).toMatchObject({
      error: "EINVAL",
    });
  expect(await readdir(join(home, "Public"))).toEqual(before);
});

test("what took the name while a file came is not written over", async () => {
  const path = join(home, "Public/later.txt");
  meanwhile = async () => {
    meanwhile = async () => {};
    await writeFile(path, "mine");
  };
  expect(await ask("write", "/Public/later.txt", { type: "page", body: "theirs" })).toMatchObject({
    error: "EEXIST",
  });
  expect(await readFile(path, "utf8")).toBe("mine");
  expect((await readdir(join(home, "Public"))).filter((name) => name.startsWith("."))).toEqual([]);
});
