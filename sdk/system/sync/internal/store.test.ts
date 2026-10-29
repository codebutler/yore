import { expect, mock, test } from "bun:test";
import { roomIdForSecret } from "../invite.ts";

const files = new Map<string, string>();
mock.module("../../files.ts", () => ({
  mkdir: async () => {},
  write: async (path: string, opts: { body: string }) => {
    files.set(path, opts.body);
  },
  readBlob: async (path: string) => {
    const body = files.get(path);
    if (body === undefined) throw new Error("missing");
    return new Blob([body]);
  },
  list: async () => [],
  remove: async () => {},
  moveToTrash: async () => {},
  appFolderIcon: () => ({}),
}));

const { loadShare } = await import("./store.ts");

test("older share records derive a shared room ID without changing local storage identity", async () => {
  const path = "/Home/Library/Sync/local-id/share.json";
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
  expect(rec?.id).toBe("local-id");
  expect(rec?.roomId).toBe(await roomIdForSecret("old-invite-secret"));
  expect(rec?.vectorClock).toEqual({ alice: 3 });
  expect(rec?.synced["note.txt"].hash).toBe("abc");
  expect(JSON.parse(files.get(path) || "{}").roomId).toBe(rec?.roomId);
});
