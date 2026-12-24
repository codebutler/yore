// Writing a file on another computer: what is there at every moment, and after
// each thing that can fail.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { YoreError } from "../../../std/errors.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import type * as Replacing from "./replace.ts";
import {
  namesBeside,
  besideName,
  passingName,
  putRightNotice,
  restoreThere,
  writeThere,
  type FilesThere,
} from "./replace.ts";

const enc = new TextEncoder();
const NEVER = /^$/;
const place = { volume: "disk", folder: "" };
const names = {
  folder: "",
  tried: "try",
  made: "new",
  old: (count: number) => (count > 1 ? `aside${String(count)}` : "aside"),
  fresh: (count: number) => (count > 1 ? `fresh${String(count)}` : "fresh"),
};
/** A visit to the disk of `world`. */
const visit = (world: { there: FilesThere }, volume = "disk", restore = restoreThere) =>
  restore(
    volume,
    () => Promise.resolve(world.there),
    () => names,
  );
const local = new Map<string, string>();
let unbind = () => {};
beforeEach(async () => {
  local.clear();
  unbind = bindTestStorage(local);
  // What was learnt of a folder is asked again at the next visit.
  await visit(folder({}));
});
afterEach(() => {
  unbind();
});

/** A folder there. `fails` tells which calls do, by their words; with `lost`
 *  the work is done and only its answer does not come. What it `denies` is refused
 *  for want of the right. */
function folder(start: Record<string, string>) {
  const files = new Map(Object.entries(start));
  const world = { files, fails: NEVER, denies: NEVER, lost: false };
  const act = <T>(what: string, work: () => T): Promise<T> =>
    fixturePromise(() => {
      if (world.denies.test(what)) throw new YoreError(`denied: ${what}`, "EACCES");
      const failing = world.fails.test(what);
      if (failing && !world.lost) throw new Error(what);
      const result = work();
      if (failing) throw new Error(`no answer: ${what}`);
      return result;
    });
  const calls = {
    size: (path: string) => act(`size ${path}`, () => files.get(path)?.length ?? null),
    remove: (path: string) =>
      act(`remove ${path}`, () => {
        if (!files.delete(path)) throw new Error(`no ${path}`);
      }),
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
  const writer = await writeThere(there, "a", append, names, place);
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
  const empty = folder({});
  await put(empty, "added to none", true);
  expect(empty.left()).toEqual({ a: "added to none" });
});

test("a writer that gives up takes only what it made: another's file of that name stays", async () => {
  for (const start of [{}, { a: "" }, { a: "old" }] as Record<string, string>[])
    for (const ends of ["drop", "short", "finish"]) {
      const world = folder(start);
      const own = { ...names, made: "mine" };
      const writer = await writeThere(world.there, "a", false, own, place);
      await writer.write(enc.encode("half"));
      // Somebody else saves it whole in the meantime.
      await put(world, "theirs, whole");
      if (ends === "short") world.files.set("mine", "ha");
      const error = ends === "drop" ? "" : await failure(writer.finish());
      await writer.drop();
      const isNew = start.a === undefined;
      // The later one to finish has it, unless it was to be a new file.
      if (ends === "finish" && !isNew) expect(world.left()).toEqual({ a: "half" });
      else {
        expect([start, ends, error !== ""]).toEqual([start, ends, ends !== "drop"]);
        expect(world.left()).toEqual({ a: "theirs, whole" });
      }
      expect(local.size).toBe(0);
    }
});

describe("a folder where files may be made and not renamed", () => {
  const only = { ...place, volume: "drop box" };
  const start = (files: Record<string, string> = {}, own = names) => {
    const world = Object.assign(folder(files), { denies: /rename/ });
    return { world, open: () => writeThere(world.there, "a", false, own, only) };
  };
  beforeEach(async () => {
    await visit(folder({}), only.volume);
  });

  test("takes a new file, written at its place", async () => {
    const { world, open } = start();
    const writer = await open();
    await writer.write(enc.encode("new"));
    expect(world.left()).toEqual({ a: "new" });
    await writer.write(enc.encode("er"));
    await writer.finish();
    await writer.drop();
    expect(world.left()).toEqual({ a: "newer" });
    expect(local.size).toBe(0);
  });

  test("a failure is heard at the write, and the part goes", async () => {
    const { world, open } = start();
    const writer = await open();
    await writer.write(enc.encode("new"));
    world.fails = /write a/;
    expect(await failure(writer.write(enc.encode("er")))).toContain("write a");
    await writer.drop();
    expect(world.left()).toEqual({});
    // Where nothing may be removed either, the error is the same.
    const strict = start();
    const other = await strict.open();
    await other.write(enc.encode("new"));
    strict.world.denies = /rename|remove/;
    strict.world.fails = /write a/;
    expect(await failure(other.write(enc.encode("er")))).toContain("write a");
    await other.drop();
    expect(strict.world.left()).toEqual({ a: "new" });
  });

  test("never over a file that is there, and never away with another's", async () => {
    // It is refused before anything is written: later is too late for Linux.
    const { world, open } = start({ a: "old" });
    for (const _ of [1, 2]) {
      expect(await failure(open())).toContain("may not be replaced");
      expect(world.left()).toEqual({ a: "old" });
      expect(local.size).toBe(0);
    }
    // Made by somebody after it was looked for.
    const late = start();
    const before = { ...late.world.there };
    late.world.there.open = (path, how) => {
      if (path === "a") late.world.files.set("a", "theirs");
      return before.open(path, how);
    };
    expect(await failure(late.open())).not.toBe("");
    expect(late.world.left()).toEqual({ a: "theirs" });
    // Or in the place of the part, which somebody took away.
    for (const theirs of ["theirs, whole", "me"]) {
      const gone = start();
      const part = await gone.open();
      await part.write(enc.encode("new"));
      gone.world.files.set("a", theirs);
      await part.drop();
      expect(gone.world.left()).toEqual({ a: theirs });
    }
  });

  test("an empty one that is there, as Linux makes it, is filled", async () => {
    const { world, open } = start({ a: "" });
    const writer = await open();
    await writer.write(enc.encode("new"));
    await writer.finish();
    await writer.drop();
    expect(world.left()).toEqual({ a: "new" });
    world.files.set("a", "");
    const other = await open();
    await other.write(enc.encode("new"));
    await other.drop();
    expect(world.left()).toEqual({ a: "" });
    // One with something in it that is no part of its length is not empty.
    world.there.isEmpty = () => Promise.resolve(false);
    expect(await failure(open())).toContain("may not be replaced");
  });

  test("one that forbids it from now on is found out by the next file", async () => {
    const { world, open } = start({ a: "old" });
    world.denies = NEVER;
    const writer = await open();
    world.denies = /rename/;
    expect(await failure(writer.finish())).toContain("denied");
    await writer.drop();
    expect(await failure(open())).toContain("may not be replaced");
    expect(world.left()).toEqual({ a: "old" });
  });

  test("only a refusal for want of the right leads there", async () => {
    const { world, open } = start();
    world.denies = NEVER;
    world.fails = /rename try/;
    expect(await failure(open())).toContain("rename try");
    expect(world.left()).toEqual({});
    expect(local.size).toBe(0);
  });

  test("one empty file at most stays behind on a visit, and goes at a later one", async () => {
    const { world, open } = start();
    world.denies = /rename|remove/;
    for (const text of ["one", "two"]) {
      const writer = await open();
      await writer.write(enc.encode(text));
      await writer.finish();
      expect(world.left()).toEqual({ a: text, try: "" });
      world.files.delete("a");
    }
    world.denies = NEVER;
    expect(await visit(world, only.volume)).toEqual([]);
    expect(world.left()).toEqual({});
    expect(local.size).toBe(0);
    // Renames are allowed by now, and files are made beside their place again.
    const writer = await open();
    await writer.write(enc.encode("new"));
    expect(world.left()).toEqual({ new: "new" });
    await writer.finish();
    expect(world.left()).toEqual({ a: "new" });
  });
});

test("a folder is tried once on a visit", async () => {
  const world = folder({});
  const seen: string[] = [];
  const there: FilesThere = {
    ...world.there,
    rename: (from, to) => {
      seen.push(from);
      return world.there.rename(from, to);
    },
  };
  for (const name of ["a", "b", "c"]) {
    const writer = await writeThere(there, name, false, names, place);
    await writer.write(enc.encode(name));
    await writer.finish();
  }
  expect(seen).toEqual(["try", "new", "new", "new"]);
  expect(world.left()).toEqual({ a: "a", b: "b", c: "c" });
  await visit(world);
  await (await writeThere(there, "d", false, names, place)).drop();
  expect(seen.filter((name) => name === "try")).toHaveLength(2);
});

test("what never was there is not kept in mind, and what may be there is", async () => {
  const world = folder({});
  world.denies = /open/;
  for (let n = 0; n < 3; n++) expect(await failure(put(world, "new"))).toContain("denied");
  expect(local.size).toBe(0);
  // The connection is gone: nobody knows.
  world.denies = NEVER;
  world.fails = /open|remove|size try/;
  expect(await failure(put(world, "new"))).toContain("open try");
  expect(local.size).toBe(1);
});

test("until the new file is whole, the old one is there", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", false, names, place);
  await writer.write(enc.encode("newer"));
  expect(world.left()).toEqual({ a: "old", new: "newer" });
  await writer.drop();
  expect(world.left()).toEqual({ a: "old" });
});

test("whatever fails, a new file is there whole or not at all", async () => {
  for (const fails of [/open new/, /write new/, /close new/, /size new/, /rename new/])
    for (const lost of [false, true]) {
      const world = Object.assign(folder({}), { fails, lost });
      expect([fails, lost, await failure(put(world, "newer"))]).not.toEqual([fails, lost, ""]);
      expect([fails, lost, world.left()]).toEqual([
        fails,
        lost,
        lost && fails.test("rename new") ? { a: "newer" } : {},
      ]);
    }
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

test("an old file that cannot be put back is named, and both stay until the next visit", async () => {
  const world = Object.assign(folder({ a: "old" }), { fails: /rename (new|aside)/ });
  expect(await failure(put(world, "newer"))).toContain("may be at aside now");
  expect(world.left()).toEqual({ aside: "old", new: "newer" });
  world.fails = NEVER;
  // Another disk of that name has nothing of it, and it is not forgotten there.
  expect(await visit(folder({ b: "other" }))).toEqual([]);
  expect(await visit(world, "another disk")).toEqual([]);
  expect(await visit(world)).toEqual([{ path: "a", is: "saved", other: "aside" }]);
  expect(world.left()).toEqual({ a: "newer", aside: "old" });
  expect(local.size).toBe(0);
});

test("the last one of the two stays, and gets the name", async () => {
  const cut = async (start: string, meanwhile?: (world: World) => void) => {
    const world = folder({ a: start });
    const writer = await writeThere(world.there, "a", false, names, place);
    await writer.write(enc.encode("newer"));
    meanwhile?.(world);
    world.fails = /rename (new|aside)/;
    expect(await failure(writer.finish())).toContain("may be at aside now");
    await writer.drop();
    world.fails = NEVER;
    return world;
  };
  // Somebody tidied the old copy away.
  let world = await cut("old");
  world.files.delete("aside");
  expect(await visit(world)).toEqual([{ path: "a", is: "saved", other: null }]);
  expect(world.left()).toEqual({ a: "newer" });
  // Or the new one, of which nobody could know what it was. The old one had
  // grown after the writing began.
  world = await cut("old", ({ files }) => files.set("a", "old and more"));
  world.files.delete("new");
  expect(await visit(world)).toEqual([{ path: "a", is: "before", other: null }]);
  expect(world.left()).toEqual({ a: "old and more" });
  // Or somebody made another one of the name: what was saved is not thrown away.
  world = await cut("old");
  world.files.set("a", "theirs").set("fresh", "taken");
  expect(await visit(world)).toEqual([{ path: "a", is: "neither", other: "fresh2" }]);
  expect(world.left()).toEqual({ a: "theirs", aside: "old", fresh: "taken", fresh2: "newer" });
  // Or it lost some of its end, as the server went down as well.
  world = await cut("old");
  world.files.set("new", "new");
  expect(await visit(world)).toEqual([{ path: "a", is: "before", other: null }]);
  expect(world.left()).toEqual({ a: "old" });
  world = await cut("old");
  world.files.set("new", "new").delete("aside");
  expect(await visit(world)).toEqual([{ path: "a", is: "saved", other: null }]);
  expect(world.left()).toEqual({ a: "new" });
  expect(local.size).toBe(0);
});

test("the user is told what a file is now", () => {
  const spell = (path: string) => path.replaceAll("\\", "/");
  const said = (is: "before" | "saved" | "neither", other: string | null) =>
    putRightNotice({ path: "L\\To B", is, other }, spell);
  expect(said("before", null)).toStartWith("“L/To B” is as it was before");
  expect(said("saved", null)).not.toContain("before is");
  expect(said("saved", "L\\Old")).toEndWith("What it was before is “L/Old”.");
  expect(said("neither", "L\\New")).toContain("What was saved is “L/New”");
});

test("one that has another name for the old file by now takes the next", async () => {
  const world = Object.assign(folder({ a: "old", aside: "somebody's" }), { fails: /rename new/ });
  expect(await failure(put(world, "newer"))).toContain("rename new");
  expect(world.left()).toEqual({ a: "old", aside: "somebody's" });
  world.fails = /remove aside2/;
  await put(world, "newer");
  expect(world.left()).toEqual({ a: "newer", aside: "somebody's", aside2: "old" });
});

test("wherever this computer goes away, the next visit puts it right", async () => {
  // It goes away at the nth call: nothing after it is done, not even tidying.
  for (const start of [{}, { a: "" }, { a: "old" }] as Record<string, string>[]) {
    const seen = new Set<string>();
    for (let gone = 0; ; gone++) {
      local.clear();
      const world = folder(start);
      let calls = 0;
      const stops =
        <A extends unknown[], T>(work: (...args: A) => Promise<T>) =>
        (...args: A): Promise<T> =>
          calls++ < gone ? work(...args) : new Promise<T>(() => {});
      const there = world.there;
      const until: FilesThere = {
        size: stops((path: string) => there.size(path)),
        remove: stops((path: string) => there.remove(path)),
        rename: stops((from: string, to: string) => there.rename(from, to)),
        open: stops(async (path: string, how: "there" | "new") => {
          const file = await there.open(path, how);
          return {
            write: stops((at: number, bytes: Uint8Array) => file.write(at, bytes)),
            close: stops(() => file.close()),
          };
        }),
      };
      await visit(world); // so that it tries the folder each time
      // Its own names, as those under way are not touched while this one runs.
      const own = { ...names, made: `new${String(gone)}` };
      const work = (async () => {
        const writer = await writeThere(until, "a", false, own, place);
        await writer.write(enc.encode("newer"));
        await writer.finish();
        return "done";
      })();
      const ended = await Promise.race([
        work,
        new Promise<string>((resolve) => {
          setTimeout(() => {
            resolve("gone");
          }, 5);
        }),
      ]);
      if (ended === "done") {
        expect(world.left()).toEqual({ a: "newer" });
        expect(local.size).toBe(0);
        break;
      }
      const whole = local.get("yore.neighbors.replacing")?.includes('"whole":5') ?? false;
      // A computer that starts again knows only what it noted.
      const { restoreThere: after } = (await import(
        `./replace.ts?start=${String(gone)}${start.a ?? "-"}`
      )) as typeof Replacing;
      for (const { is } of await visit(world, "disk", after)) seen.add(is);
      const { a, aside, fresh, ...others } = world.left();
      expect([gone, others]).toEqual([gone, {}]);
      // The old one is there, and so is the new one as soon as it was whole.
      if (start.a) expect([a, aside]).toContain("old");
      if (whole) expect([a, fresh]).toContain("newer");
      expect(a).toBe(a === "newer" ? a : start.a);
    }
    expect([...seen].sort()).toEqual(start.a === undefined ? ["saved"] : ["neither", "saved"]);
  }
});

test("a visit touches nothing that is being written, or is not what was noted", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", false, names, place);
  await writer.write(enc.encode("newer"));
  expect(await visit(world)).toEqual([]);
  expect(world.left()).toEqual({ a: "old", new: "newer" });
  await writer.finish();

  const note = { ...place, path: "a", made: "gone", whole: 5, aside: "aside", size: 3 };
  const after = async (files: Record<string, string>, fails = NEVER) => {
    local.set("yore.neighbors.replacing", JSON.stringify([note, "nonsense", { volume: "disk" }]));
    const there = Object.assign(folder(files), { fails });
    await visit(there);
    return there.left();
  };
  // Somebody made another file of that name.
  expect(await after({ a: "theirs", aside: "old" })).toEqual({ a: "theirs", aside: "old" });
  expect(local.size).toBe(0);
  // The name of the old one is another file's. What was to be there may be on
  // another disk, so it is not forgotten; nor what did not work.
  expect(await after({ aside: "longer" })).toEqual({ aside: "longer" });
  expect(local.size).toBe(1);
  expect(await after({ aside: "old" }, /rename/)).toEqual({ aside: "old" });
  expect(local.size).toBe(1);
  // Nor when that other disk has a file of that name, unless it is the new one.
  expect(await after({ a: "theirs" })).toEqual({ a: "theirs" });
  expect(local.size).toBe(1);
  expect(await after({ a: "newer" })).toEqual({ a: "newer" });
  expect(local.size).toBe(0);
  local.set("yore.neighbors.replacing", "{");
  expect(await visit(world)).toEqual([]);
});

test("what is noted does not grow without end", async () => {
  const notes = Array.from({ length: 80 }, (_, at) => {
    const made = `gone${String(at)}`;
    return { ...place, volume: "gone", path: "b", made, whole: null, aside: null, size: 0 };
  });
  local.set("yore.neighbors.replacing", JSON.stringify(notes));
  const writer = await writeThere(folder({}).there, "a", false, names, place);
  const kept = JSON.parse(local.get("yore.neighbors.replacing") ?? "") as { made: string }[];
  // The empty file that is tried first has had a note of its own for a moment.
  expect([kept.length, kept.at(-1)?.made]).toEqual([49, "new"]);
  await writer.drop();
});

test("a file beside another has a name that says what it is", () => {
  expect(besideName("Letter.txt", "old")).toBe("Letter (old copy).txt");
  expect(besideName("Letter", "old", 2)).toBe("Letter (old copy 2)");
  expect(besideName("Dr. Smith's Letter", "old", 1, 31)).toBe("Dr. Smith's Letter (old copy)");
  expect(besideName(".profile", "old")).toBe(".profile (old copy)");
  const long = besideName("A classic Mac's longest name.txt", "old", 1, 31);
  expect(long).toHaveLength(31);
  expect(long).toEndWith(" (old copy).txt");
  const beside = namesBeside("Letters\\To B.txt", "\\");
  expect(beside.old(1)).toBe("Letters\\To B (old copy).txt");
  expect(beside.fresh(2)).toBe("Letters\\To B (new copy 2).txt");
  expect(beside.made).toMatch(/^Letters\\~yore-[\da-f]{8}\.tmp$/);
});

test("a file that lacks some of what was sent takes no other's place", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", false, names, place);
  await writer.write(enc.encode("newer"));
  world.files.set("new", "new");
  expect(await failure(writer.finish())).toContain("Only 3 of 5 bytes");
  await writer.drop();
  expect(world.left()).toEqual({ a: "old" });
});

test("what was added goes again when it cannot be finished", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", true, names, place);
  await writer.write(enc.encode(" and"));
  world.fails = /write a/;
  expect(await failure(writer.write(enc.encode(" more")))).not.toBe("");
  await writer.drop();
  expect(world.left()).toEqual({ a: "old" });
});

test("what somebody else added meanwhile is not cut off", async () => {
  const world = folder({ a: "old" });
  const writer = await writeThere(world.there, "a", true, names, place);
  await writer.write(enc.encode(" more"));
  world.files.set("a", "old more, and theirs");
  await writer.drop();
  expect(world.left()).toEqual({ a: "old more, and theirs" });
});

test("a passing name is one that every computer can have", () => {
  expect(passingName()).toMatch(/^~yore-[\da-f]{8}\.tmp$/);
});
