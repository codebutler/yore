import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, mock, test } from "bun:test";
import { roomIdForSecret } from "../invite.ts";

const files = new Map<string, string>();
await mock.module("../../files.ts", () => ({
  mkdir: async () => {},
  folder: (name: string) => (name === "home" ? "/Home" : `/Home/${name}`),
  appDataFolder: (id: string) => `/Home/Library/${id}`,
  write: (path: string, opts: { body: string }) => {
    return fixturePromise(() => {
      files.set(path, opts.body);
    });
  },
  readBlob: (path: string) => {
    return fixturePromise(() => {
      const body = files.get(path);
      if (body === undefined) throw new Error("missing");
      return new Blob([body]);
    });
  },
  list: () => fixturePromise(() => []),
  remove: async () => {},
  moveToTrash: async () => {},
  appFolderIcon: () => ({}),
}));

const { loadShare } = await import("./store.ts");

test("older share records derive a shared room ID without changing local storage identity", async () => {
  const path = "/Home/Library/sync/local-id/share.json";
  files.set(
    path,
    JSON.stringify({
      id: "local-id",
      name: "Family",
      secret: "old-invite-secret",
      creatorPubkey: "alice",
      localRoot: "/Home/Family",
      createdAt: 1,
      vectorClock: { alice: 3 },
      localSeq: 3,
      synced: { "note.txt": { path: "note.txt", hash: "abc" } },
      lastSyncAt: 2,
    }),
  );
  const rec = await loadShare("local-id");
  const storedRaw: unknown = JSON.parse(files.get(path) || "{}");
  if (storedRaw === null || typeof storedRaw !== "object" || !("roomId" in storedRaw)) {
    throw new Error("Stored share fixture is missing its room ID");
  }
  expect(rec?.id).toBe("local-id");
  expect(rec?.roomId).toBe(await roomIdForSecret("old-invite-secret"));
  expect(rec?.vectorClock).toEqual({ alice: 3 });
  expect(rec?.synced["note.txt"].hash).toBe("abc");
  expect(storedRaw.roomId).toBe(rec?.roomId);
});
