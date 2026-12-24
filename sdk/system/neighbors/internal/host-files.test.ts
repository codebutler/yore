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
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { base64ToBytes, bytesToBase64 } from "../../../std/internal/base64.ts";
import * as files from "../../files.ts";
import { bindFileSystem, fileOperation } from "../../files/internal/files-binding.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { Arrivals } from "./arrivals.ts";
import {
  answerFiles,
  isVisible,
  normalizeRemote,
  sanitizeEntry,
  type Sender,
} from "./host-files.ts";
import { MAX_LABEL, MAX_PART_BYTES } from "./protocol.ts";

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
    async write(...[path, bytes, holds]: Parameters<typeof real.write>) {
      await meanwhile();
      return real.write(path, bytes, holds);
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

/** Files on their way into the real folders. */
const arrivals = new Arrivals(
  {
    ...files,
    list: (path) => files.list(path),
    renameById: (id, to) => fileOperation("renameById")(id, to),
  },
  () => join(home, "data/Arriving"),
  { take: () => Promise.reject(new Error("no stranger")) },
);
const friend: Sender = {
  room: () => Promise.resolve(null),
  makeEmpty: (path, file) => arrivals.makeEmpty("friend", path, file),
};

async function ask(kind: string, path: string, payload?: unknown, from = friend) {
  const answer = await answerFiles(kind, path, payload, ["/Public"], from);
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

test("a shared folder that is a link is not served once it leads to a hidden folder", async () => {
  await mkdir(join(home, ".keys/Sub"), { recursive: true });
  await writeFile(join(home, ".keys/id"), "secret");
  await writeFile(join(home, ".keys/Sub/id"), "secret");
  const link = join(home, "Given");
  const shared = ["/Given"];
  const given = async (kind: string, path: string, payload?: unknown) =>
    (await answerFiles(kind, path, payload, shared, friend)) ?? { ok: false };
  try {
    await symlink("Public", link);
    expect(await given("stat", "/Given/note.txt")).toMatchObject({ ok: true });
    expect(await given("list", "/")).toMatchObject({ data: [{ name: "Given" }] });
    for (const place of [".keys", ".keys/Sub", "nowhere"]) {
      await unlink(link);
      await symlink(place, link);
      for (const kind of ["list", "stat"])
        expect(await given(kind, "/Given")).toMatchObject({ ok: false, error: "ENOENT" });
      expect(await given("read", "/Given/id")).toMatchObject({ error: "ENOENT" });
      expect(await given("bytes", "/Given/id", { at: 0, count: 9 })).toMatchObject({
        error: "ENOENT",
      });
      expect(await given("list", "/")).toMatchObject({ data: [] });
      expect(await given("write", "/Given/new", { type: "page", body: "x" })).toMatchObject({
        error: "EROFS",
      });
    }
    expect((await readdir(join(home, ".keys"))).sort()).toEqual(["Sub", "id"]);
  } finally {
    await rm(link, { force: true });
    await rm(join(home, ".keys"), { recursive: true });
  }
});

test("a neighbor sees and gets no hidden file, by its name or by a link to it", async () => {
  const pub = join(home, "Public");
  await mkdir(join(pub, ".git"));
  await writeFile(join(pub, ".git/config"), "secret");
  await writeFile(join(pub, ".env"), "secret");
  await symlink(".env", join(pub, "settings"));
  await symlink(".git", join(pub, "history"));
  try {
    const names = ((await ask("list", "/Public")).data as { name: string }[]).map((e) => e.name);
    expect(names.sort()).toEqual(["Sub", "note.txt", "pic.png"]);
    for (const path of [".env", ".git", ".git/config", "settings", "history", "history/config"]) {
      for (const kind of ["list", "stat", "read"])
        expect(await ask(kind, `/Public/${path}`)).toMatchObject({ ok: false, error: "ENOENT" });
      expect(await ask("bytes", `/Public/${path}`, { at: 0, count: 9 })).toMatchObject({
        error: "ENOENT",
      });
      expect(isVisible(`/Public/${path}`, ["/Public"])).toBe(!path.startsWith("."));
    }
    // Nor do they leave one that nobody here would see.
    expect(await ask("write", "/Public/.new", { type: "page", body: "x" })).toMatchObject({
      error: "EROFS",
    });
    expect(await readdir(pub)).not.toContain(".new");
  } finally {
    for (const name of [".git", ".env", "settings", "history"])
      await rm(join(pub, name), { recursive: true });
  }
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
  expect(await ask("write", "/Public/new.bin", { type: "file", body })).toMatchObject({
    data: { size: 3 },
  });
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

test("a name, a type or a creator has an end", async () => {
  const long = "x".repeat(MAX_LABEL + 1);
  expect(await ask("write", `/Public/${long}`, { type: "page", body: "x" })).toMatchObject({
    error: "ENAMETOOLONG",
  });
  for (const says of [{ type: long }, { type: "page", creator: long }])
    expect(await ask("write", "/Public/long", { ...says, body: "x" })).toMatchObject({
      error: "EINVAL",
    });
});

test("what a stranger leaves takes of their room, and what fails gives it back", async () => {
  const done: unknown[] = [];
  const stranger: Sender = {
    ...friend,
    room: (bytes) => {
      done.push(bytes);
      return Promise.resolve({
        kept: (id, path, size) => {
          done.push([typeof id, path, size]);
          return Promise.resolve();
        },
        free: () => void done.push("free"),
      });
    },
  };
  const note = { type: "page", body: "hello" };
  expect(await ask("write", "/Public/room.txt", note, stranger)).toMatchObject({ ok: true });
  expect(done.splice(0)).toEqual([5, ["string", join(home, "Public/room.txt"), 5], "free"]);
  const path = join(home, "Public/lost.txt");
  meanwhile = async () => {
    meanwhile = async () => {};
    await writeFile(path, "mine");
  };
  expect(await ask("write", "/Public/lost.txt", note, stranger)).toMatchObject({ ok: false });
  expect(done).toEqual([5, "free"]);
});

test("an empty file is filled in pieces, on a real disk too", async () => {
  expect(await ask("write", "/Public/film.bin", { type: "file", body: "" })).toMatchObject({
    data: { size: 0 },
  });
  const path = join(home, "Public/film.bin");
  const send = (piece: object) =>
    arrivals.take("friend", "peer", path, { id: "0123456789abcdef", ...piece }, () =>
      Promise.resolve(true),
    );
  expect(await send({ at: 0, bytes: "", size: 4, type: "file" })).toEqual({ at: 0 });
  expect(await send({ at: 0, bytes: bytesToBase64(new Uint8Array([1, 0, 2])) })).toEqual({ at: 3 });
  expect((await readFile(path)).length).toBe(0);
  const last = { at: 3, bytes: bytesToBase64(new Uint8Array([3])), size: 4, end: true };
  expect(await send(last)).toEqual({ size: 4 });
  expect([...(await readFile(path))]).toEqual([1, 0, 2, 3]);
  expect(await readdir(join(home, "data/Arriving"))).toEqual([]);
});

test("nothing but a file comes in pieces either", async () => {
  const start = { id: "0123456789abcdef", at: 0, bytes: "", size: 1, type: "alias", text: true };
  const path = join(home, "Public/odd");
  const come = arrivals.take("friend", "peer", path, start, () => Promise.resolve(true));
  expect(await come.catch((error: unknown) => error)).toMatchObject({ code: "EINVAL" });
});
