import { beforeEach, expect, test } from "bun:test";
import { StrangerRoom, STRANGERS_BYTES } from "./strangers.ts";

const MB = 1024 * 1024;
let list: string | null = null;
let there = new Set<string>();
let clock = 0;
let asked = 0;
let isBroken = false;
const files = {
  find(id: string, path: string) {
    asked++;
    return Promise.resolve(there.has(id) ? path : null);
  },
  read: () => (isBroken ? Promise.reject(new Error("no list")) : Promise.resolve(list)),
  save(text: string) {
    list = text;
    return Promise.resolve();
  },
};
const start = () => new StrangerRoom(files, () => clock);
let next = 0;
/** A file that is stored whole. */
async function store(room: StrangerRoom, bytes: number): Promise<string> {
  const share = await room.take(bytes);
  const id = `f${String(next++)}`;
  there.add(id);
  await share.kept(id, `/Home/Shared/${id}`, bytes);
  share.free();
  return id;
}
const code = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

beforeEach(() => {
  list = null;
  there = new Set();
  clock = asked = 0;
  isBroken = false;
});

test("what is on its way counts, and what was given up does not", async () => {
  const room = start();
  const all = await room.take(STRANGERS_BYTES);
  expect(await code(room.take(1))).toBe("ENOSPC");
  all.free();
  all.free();
  const half = await room.take(STRANGERS_BYTES / 2);
  // Less came than there was room for.
  there.add("a");
  await half.kept("a", "/Home/Shared/a", MB);
  half.free();
  await store(room, STRANGERS_BYTES - MB);
  expect(await code(room.take(1))).toBe("ENOSPC");
});

test("requests at the same time do not find the same room", async () => {
  const room = start();
  const shares = Array.from({ length: 150 }, () => code(room.take(MB)));
  expect((await Promise.all(shares)).filter((one) => one === "")).toHaveLength(100);
});

test("a restart keeps the count, and a file that is gone makes room", async () => {
  const first = await store(start(), 60 * MB);
  await store(start(), 40 * MB);
  const room = start();
  expect(await code(room.take(MB))).toBe("ENOSPC");
  there.delete(first);
  // The files are not looked for at every request.
  const before = asked;
  expect(await code(room.take(MB))).toBe("ENOSPC");
  expect(asked).toBe(before);
  clock += 5_000;
  await store(room, 60 * MB);
  expect(await code(room.take(MB))).toBe("ENOSPC");
  await room.reset();
  await store(room, 100 * MB);
  expect(JSON.parse(list ?? "")).toHaveLength(1);
});

test("empty files are not free of charge", async () => {
  const room = start();
  let count = 0;
  while ((await code(store(room, 0))) === "") count++;
  expect(count).toBe(6400);
});

test("nothing is taken while the list cannot be read", async () => {
  isBroken = true;
  const room = start();
  expect(await code(room.take(1))).toContain("no list");
  isBroken = false;
  await store(room, 1);
  isBroken = true;
  const other = start();
  expect(await code(other.take(1))).toContain("no list");
  await other.reset();
  await store(other, 1);
});

test("a file is looked for where it was last", async () => {
  let at = "/Home/Shared/Letter.txt";
  const asks: string[] = [];
  const found = {
    ...files,
    find(_id: string, path: string) {
      asks.push(path);
      return Promise.resolve(at);
    },
  };
  const share = await new StrangerRoom(found, () => clock).take(100 * MB);
  await share.kept("a", at, 100 * MB);
  at = "/Home/Documents/Letter.txt";
  for (let round = 0; round < 2; round++)
    expect(await code(new StrangerRoom(found, () => clock).take(1))).toBe("ENOSPC");
  expect(asks).toEqual(["/Home/Shared/Letter.txt", "/Home/Documents/Letter.txt"]);
});
