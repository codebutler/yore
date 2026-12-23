// Writing a file on another computer: what is there at every moment, and after
// each thing that can fail.

import { expect, test } from "bun:test";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { passingName, swapFiles, writeThere, type FilesThere } from "./replace.ts";

const enc = new TextEncoder();
const NEVER = /^$/;

/** A folder there. `fails` tells which calls do, by their words; with `lost`
 *  the work is done and only its answer does not come. */
function folder(start: Record<string, string>) {
  const files = new Map(Object.entries(start));
  const world = { files, fails: NEVER, lost: false };
  const act = <T>(what: string, work: () => T): Promise<T> =>
    fixturePromise(() => {
      const failing = world.fails.test(what);
      if (failing && !world.lost) throw new Error(what);
      const result = work();
      if (failing) throw new Error(`no answer: ${what}`);
      return result;
    });
  const calls = {
    size: (path: string) => act(`size ${path}`, () => files.get(path)?.length ?? null),
    remove: (path: string) => act(`remove ${path}`, () => void files.delete(path)),
    rename: (from: string, to: string) =>
      act(`rename ${from}`, () => {
        const text = files.get(from);
        if (text === undefined || files.has(to)) throw new Error("not so");
        files.delete(from);
        files.set(to, text);
      }),
  };
  const there: FilesThere = {
    ...calls,
    replace: (made, path) => swapFiles(calls, made, path, "aside"),
    open: (path, how) =>
      act(`open ${path}`, () => {
        if (files.has(path) === (how === "new")) throw new Error(`${path} is not ${how}`);
        if (how === "new") files.set(path, "");
        const text = () => files.get(path) ?? "";
        return {
          write: (at, bytes) =>
            act(`write ${path}`, () => {
              files.set(path, text().slice(0, at) + new TextDecoder().decode(bytes));
            }),
          setLength: (size) =>
            act(`cut ${path}`, () => void files.set(path, text().slice(0, size))),
          close: () => act(`close ${path}`, () => {}),
        };
      }),
  };
  return Object.assign(world, { there, left: () => Object.fromEntries(files) });
}
type World = ReturnType<typeof folder>;

async function put({ there }: World, text: string, append = false): Promise<void> {
  const writer = await writeThere(there, "a", "new", append);
  try {
    for (const some of text.match(/.{1,3}/g) ?? []) await writer.write(enc.encode(some));
    await writer.finish();
  } finally {
    await writer.drop(); // does nothing to a finished one
  }
}
const failure = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => String(error),
  );

test("a new file, one that is replaced, one that is added to, an empty one", async () => {
  const world = folder({});
  await put(world, "first");
  expect(world.left()).toEqual({ a: "first" });
  await put(world, "second one");
  expect(world.left()).toEqual({ a: "second one" });
  await put(world, " and more", true);
  expect(world.left()).toEqual({ a: "second one and more" });
  await put(world, "");
  expect(world.left()).toEqual({ a: "" });
  await put(world, "once more");
  expect(world.left()).toEqual({ a: "once more" });
});

test("until the new file is whole, the old one is there", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", "new", false);
  await writer.write(enc.encode("newer"));
  expect(world.left()).toEqual({ a: "old", new: "newer" });
  await writer.drop();
  expect(world.left()).toEqual({ a: "old" });
});

test("whatever fails, the old file stays and nothing is left beside it", async () => {
  for (const fails of [/open new/, /write new/, /close new/, /size new/, /rename a$/, /rename new/])
    for (const lost of [false, true]) {
      const world = Object.assign(folder({ a: "old" }), { fails, lost });
      expect([fails, lost, await failure(put(world, "newer"))]).not.toEqual([fails, lost, ""]);
      const { a, aside, ...others } = world.left();
      expect(others).toEqual({});
      // It was replaced, and only the answer to that was lost: both are there.
      if (lost && fails.test("rename new")) expect([a, aside]).toEqual(["newer", "old"]);
      else expect([a, aside]).toEqual(["old", undefined]);
    }
});

test("an old file that cannot be put back is named", async () => {
  const world = Object.assign(folder({ a: "old" }), { fails: /rename (new|aside)/ });
  expect(await failure(put(world, "newer"))).toContain("may be at aside now");
  expect(world.left()).toEqual({ aside: "old" });
});

test("a file that lacks some of what was sent takes no other's place", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", "new", false);
  await writer.write(enc.encode("newer"));
  world.files.set("new", "new");
  expect(await failure(writer.finish())).toContain("Only 3 of 5 bytes");
  await writer.drop();
  expect(world.left()).toEqual({ a: "old" });
});

test("what was added goes again when it cannot be finished", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", "new", true);
  await writer.write(enc.encode(" and"));
  world.fails = /write a/;
  expect(await failure(writer.write(enc.encode(" more")))).not.toBe("");
  await writer.drop();
  expect(world.left()).toEqual({ a: "old" });
});

test("a passing name is one that every computer can have", () => {
  expect(passingName()).toMatch(/^~yore-[\da-f]{8}\.tmp$/);
});
