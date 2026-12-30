import { expect, test } from "bun:test";
import type { ProgramDatabase } from "../../../system/database.ts";
import type { BlogEvent } from "./events.ts";
import { databaseStorage, SEEN_CAP, type BlogStore, type ListFile } from "./store.ts";

const ME = "aa".repeat(32);
const GRACE = "bb".repeat(32);

/** A program database over Maps: the calls the store makes. */
function memoryDatabase() {
  const stores = new Map<BlogStore, Map<string, unknown>>();
  const store = (name: BlogStore) => {
    const had = stores.get(name) ?? new Map<string, unknown>();
    stores.set(name, had);
    return had;
  };
  const calls = {
    entries: (name: BlogStore) => Promise.resolve([...store(name)]),
    get: (name: BlogStore, key: string) => Promise.resolve(store(name).get(key)),
    put: (name: BlogStore, key: string, value: unknown) => {
      store(name).set(key, value);
      return Promise.resolve();
    },
    delete: (name: BlogStore, key: string) => {
      store(name).delete(key);
      return Promise.resolve();
    },
  };
  const db = {
    ...calls,
    transaction: (
      _names: BlogStore[],
      _mode: string,
      run: (tx: typeof calls) => Promise<unknown>,
    ) => run(calls),
  };
  return { db: db as unknown as ProgramDatabase<BlogStore>, store };
}

function files(start: Partial<Record<ListFile, string>> = {}) {
  const texts = new Map<string, string>(Object.entries(start));
  return {
    texts,
    read: (list: ListFile) => Promise.resolve(texts.get(list) ?? null),
    write: (list: ListFile, text: string) => {
      texts.set(list, text);
      return Promise.resolve();
    },
  };
}

const post = (id: string, ts: number, author = GRACE): BlogEvent => ({
  id,
  kind: "post",
  author,
  ts,
  text: id,
});

test("the newest events are kept, and all of the user's own", async () => {
  const { db, store } = memoryDatabase();
  const storage = databaseStorage(db, files());
  await storage.put([post("mine", 1, ME)], ME);
  await storage.put(
    Array.from({ length: SEEN_CAP }, (_, i) => post(`n${String(i)}`, i + 10)),
    ME,
  );
  expect(store("seen").size).toBe(SEEN_CAP);
  expect((await storage.seen(2)).map((e) => e.id)).toEqual([
    `n${String(SEEN_CAP - 1)}`,
    `n${String(SEEN_CAP - 2)}`,
  ]);
  expect((await storage.mine()).map((e) => e.id)).toEqual(["mine"]);
  await storage.remove(["mine"]);
  expect(await storage.mine()).toEqual([]);
});

test("a row that is no event, or no profile, is left out", async () => {
  const { db, store } = memoryDatabase();
  store("seen").set("bad", { id: "bad", kind: "chirp:v0" });
  store("seen").set("good", post("good", 5));
  store("profiles").set("x", "nobody");
  const storage = databaseStorage(db, files());
  expect((await storage.seen(10)).map((e) => e.id)).toEqual(["good"]);
  expect(await storage.profiles()).toEqual([]);
});

test("the list files read as native Chirp wrote them, and a broken one is empty", async () => {
  const { db } = memoryDatabase();
  const kept = files({
    follows: JSON.stringify([{ pubkey: GRACE, screenName: "Grace", addedAt: 5 }, { pubkey: "no" }]),
    lists: JSON.stringify([{ id: "l1", name: "Pals", members: [{ pubkey: ME }] }, { name: "?" }]),
    bookmarks: JSON.stringify(["e1", 7]),
    mutes: "{not json",
  });
  const storage = databaseStorage(db, kept);
  expect(await storage.people("follows")).toEqual([{ pubkey: GRACE, screenName: "Grace" }]);
  expect(await storage.people("mutes")).toEqual([]);
  expect(await storage.lists()).toEqual([
    { id: "l1", name: "Pals", members: [{ pubkey: ME, screenName: "" }] },
  ]);
  expect(await storage.bookmarks()).toEqual(["e1"]);
  await storage.saveList("bookmarks", ["e2"]);
  expect(kept.texts.get("bookmarks")).toBe('["e2"]');
});
