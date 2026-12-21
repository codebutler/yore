import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, mock, test } from "bun:test";

// The address book over an in-memory file, so what load() answers after an
// edit can be checked without a desktop.
const bodies = new Map<string, string>();
await mock.module("../../files.ts", () => ({
  mkdir: async () => {},
  appDataFolder: (id: string) => `/Home/Library/${id}`,
  appFolderIcon: () => ({}),
  stat: (path: string) =>
    fixturePromise(() => {
      if (!bodies.has(path)) throw new Error("missing");
      return { id: path };
    }),
  readById: (id: string) => fixturePromise(() => ({ body: bodies.get(id) ?? "" })),
  write: (path: string, opts: { body: string }) =>
    fixturePromise(() => {
      bodies.set(path, opts.body);
      return { id: path };
    }),
  writeById: (id: string, opts: { body: string }) =>
    fixturePromise(() => {
      bodies.set(id, opts.body);
    }),
}));

const book = await import("./book.ts");

test("load answers the cards as they are now, not as the first read found them", async () => {
  book.resetContactsForTests();
  const first = await book.load();
  const grace = first.find((card) => card.title === "Grace Hopper");
  if (!grace) throw new Error("the seed deck has no Grace Hopper");
  const key = "a1".repeat(32);
  await book.upsert({ id: grace.id, pubkey: key });

  const again = await book.load();
  expect(again.find((card) => card.id === grace.id)?.pubkey).toBe(key);
  expect(again).not.toBe(first);
});
