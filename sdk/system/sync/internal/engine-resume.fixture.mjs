// Isolated engine harness: Bun module mocks must not leak into other test files.
import assert from "node:assert/strict";
import { mock } from "bun:test";

const existing = {
  path: "existing.txt",
  type: "file",
  size: 8,
  mtime: 1,
  hash: "existing-hash",
  peer: "alice",
  seq: 1,
};
const added = {
  path: "added-while-paused.txt",
  type: "file",
  size: 9,
  mtime: 2,
  hash: "added-hash",
  peer: "alice",
  seq: 0,
};
const modifiedBefore = {
  path: "edited-while-paused.txt",
  type: "file",
  size: 4,
  mtime: 1,
  hash: "before-hash",
  peer: "alice",
  seq: 1,
};
const modifiedAfter = { ...modifiedBefore, size: 9, mtime: 2, hash: "after-hash" };
const removed = {
  path: "deleted-while-paused.txt",
  type: "file",
  size: 5,
  mtime: 1,
  hash: "deleted-hash",
  peer: "alice",
  seq: 1,
};
const share = {
  id: "local-share-id",
  name: "Family",
  secret: "invite-secret",
  roomId: "stable-room-id",
  creatorPubkey: "alice",
  localRoot: "/Home/Family",
  createdAt: 1,
  vectorClock: { alice: 1 },
  localSeq: 1,
  synced: {
    [existing.path]: existing,
    [modifiedBefore.path]: modifiedBefore,
    [removed.path]: removed,
  },
  lastSyncAt: null,
};
let pathsAtJoin = [];
let persistedPaths = [];
let roomHooks = null;
const downloadRequests = [];

mock.module("../../files.ts", () => ({
  watch: () => ({ cancel: () => {} }),
  write: async () => {},
  mkdir: async () => {},
  moveToTrash: async () => {},
  readBlob: async () => new Blob(),
  openWrite: async () => ({ write: async () => {}, close: async () => {} }),
  stat: async (path) => (path.endsWith(removed.path) ? null : { type: "file", modifiedAt: 1 }),
}));
mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: async () => ({ signingPubkey: "alice", signingPrivateKey: new Uint8Array() }),
  current: () => ({ signingPubkey: "alice" }),
}));
mock.module("./store.ts", () => ({
  listShares: async () => [share],
  loadShare: async () => share,
  saveShare: async (record) => {
    persistedPaths = Object.keys(record.synced);
  },
  inviteUrlFor: () => "sync:join",
  stagingPath: () => "/Home/Library/Sync/staging",
}));
mock.module("./manifest.ts", () => ({
  walkLocalTree: async () =>
    new Map([
      [existing.path, { ...existing }],
      [added.path, { ...added }],
      [modifiedAfter.path, { ...modifiedAfter }],
    ]),
  hashFileAt: async (path) => ({
    hash: path.endsWith(modifiedAfter.path) ? modifiedAfter.hash : existing.hash,
    size: 9,
    mtime: 2,
  }),
}));
mock.module("./lobby.ts", () => ({
  joinShareRoom: async (record, hooks) => {
    pathsAtJoin = Object.keys(record.synced);
    roomHooks = hooks;
    return {
      shareId: share.id,
      roomId: share.roomId,
      peers: new Map(),
      actions: {
        sendHello: () => {},
        sendManGet: () => {},
        sendManPut: () => {},
        sendNeed: (payload) => downloadRequests.push(payload.path),
        sendChunk: () => {},
        sendChg: () => {},
        sendAck: () => {},
      },
      leave: () => {},
      announce: () => {},
    };
  },
}));
mock.module("./status.ts", () => ({
  setShares: () => {},
  setEnabled: () => {},
  setTransfers: () => {},
  addConflict: () => {},
}));
mock.module("./sign.ts", () => ({ signPayload: async () => "signature" }));
mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: async () => ({ hostname: "pc" }),
}));

const { reloadShare, stopSession } = await import("./engine.ts");
await reloadShare(share.id);
const expectedPaths = [existing.path, modifiedBefore.path, removed.path, added.path];
assert.deepEqual(pathsAtJoin, expectedPaths, "the room must join after the local scan");
assert.deepEqual(persistedPaths, expectedPaths);
assert.equal(share.synced[existing.path].hash, existing.hash);
assert.equal(share.synced[added.path].hash, added.hash);
assert.equal(share.synced[modifiedBefore.path].hash, modifiedAfter.hash);
assert.equal(share.synced[removed.path].deleted, true);
assert.equal(share.localSeq, 4);
assert.ok(roomHooks);
roomHooks.onPeer({ peerId: "bob", pubkey: "bob", hostname: "Bob", vectorClock: {}, lastSeen: 1 });
roomHooks.onManPut(
  { v: 1, reqId: "stale-manifest", shareId: share.roomId, entries: [modifiedBefore, removed] },
  "bob",
);
await Bun.sleep(20);
assert.deepEqual(downloadRequests, [], "stale peer entries must not undo offline edits or deletes");
await stopSession(share.id);
