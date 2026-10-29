// Isolated engine harness: Bun module mocks must not leak into other test files.
import assert from "node:assert/strict";
import { mock } from "bun:test";

const mode = process.argv[2] || "resume";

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
const secondShare = {
  ...share,
  id: "second-local-share-id",
  roomId: "second-stable-room-id",
  localRoot: "/Home/Another",
  synced: {},
  vectorClock: {},
  localSeq: 0,
};
const shares = mode === "parallel-shares" ? [share, secondShare] : [share];
let pathsAtJoin = [];
let persistedPaths = [];
let roomHooks = null;
const downloadRequests = [];
const conflicts = [];
const joined = [];
let watcherCount = 0;
let watcherCancelCount = 0;
let roomLeaveCount = 0;
let releaseSlowScan = () => {};
const slowScan = new Promise((resolve) => {
  releaseSlowScan = resolve;
});

mock.module("../../files.ts", () => ({
  watch: () => {
    watcherCount++;
    return { cancel: () => watcherCancelCount++ };
  },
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
  listShares: async () => shares,
  loadShare: async (id) => shares.find((item) => item.id === id) || null,
  saveShare: async (record) => {
    persistedPaths = Object.keys(record.synced);
  },
  inviteUrlFor: () => "sync:join",
  stagingPath: () => "/Home/Library/Sync/staging",
}));
mock.module("./manifest.ts", () => ({
  walkLocalTree: async (root) => {
    if (mode === "parallel-shares" && root === share.localRoot) await slowScan;
    if (root === secondShare.localRoot) {
      return { entries: new Map(), unavailable: new Set(), rootAvailable: true };
    }
    return {
      entries: new Map([
        [existing.path, { ...existing }],
        [added.path, { ...added }],
        [modifiedAfter.path, { ...modifiedAfter }],
      ]),
      unavailable: new Set(),
      rootAvailable: true,
    };
  },
  hashFileAt: async (path) => ({
    hash: path.endsWith(modifiedAfter.path) ? modifiedAfter.hash : existing.hash,
    size: 9,
    mtime: 2,
  }),
}));
mock.module("./lobby.ts", () => ({
  joinShareRoom: async (record, hooks) => {
    joined.push(record.id);
    if (mode === "single-flight") await Bun.sleep(20);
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
      leave: () => roomLeaveCount++,
      announce: () => {},
    };
  },
}));
mock.module("./status.ts", () => ({
  setShares: () => {},
  setEnabled: () => {},
  setTransfers: () => {},
  addConflict: (row) => conflicts.push(row),
}));
mock.module("./sign.ts", () => ({ signPayload: async () => "signature" }));
mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: async () => ({ hostname: "pc" }),
}));

const { reloadShare, startAllSessions, stopAllSessions, stopSession } = await import("./engine.ts");
if (mode === "single-flight") {
  await Promise.all([startAllSessions(), startAllSessions()]);
  assert.equal(joined.length, 1, "one share must join one room");
  assert.equal(watcherCount, 1, "one share must install one watcher");
  await stopAllSessions();
  assert.equal(roomLeaveCount, 1);
  assert.equal(watcherCancelCount, 1);
  process.exit(0);
}
if (mode === "parallel-shares") {
  const starting = startAllSessions();
  await Bun.sleep(20);
  try {
    assert.ok(joined.includes(secondShare.id), "fast share must join while slow share scans");
  } finally {
    releaseSlowScan();
    await starting;
    await stopAllSessions();
  }
  process.exit(0);
}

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
roomHooks.onPeer({
  peerId: "bob",
  pubkey: "bob",
  hostname: "Bob",
  vectorClock:
    mode === "stale-clock" || mode === "peer-manifest-edit"
      ? { alice: share.synced[modifiedAfter.path].seq }
      : {},
  lastSeen: 1,
});
roomHooks.onManPut(
  { v: 1, reqId: "stale-manifest", shareId: share.roomId, entries: [modifiedBefore, removed] },
  "bob",
);
await Bun.sleep(20);
assert.deepEqual(downloadRequests, [], "stale peer entries must not undo offline edits or deletes");
if (mode === "peer-manifest-edit") {
  const bobEdit = { ...modifiedAfter, hash: "bob-hash", peer: "bob", seq: 7 };
  roomHooks.onManPut(
    { v: 1, reqId: "later-manifest", shareId: share.roomId, entries: [bobEdit] },
    "bob",
  );
  await Bun.sleep(20);
  assert.deepEqual(conflicts, [], "an acknowledged peer manifest edit is not a conflict");
  assert.deepEqual(downloadRequests, [modifiedAfter.path]);
}
if (mode === "peer-edit") {
  const bobEdit = { ...modifiedAfter, hash: "bob-hash", peer: "bob", seq: 7 };
  roomHooks.onChg(
    {
      v: 1,
      shareId: share.roomId,
      pubkey: "bob",
      entries: [bobEdit],
      vectorClock: { alice: share.synced[modifiedAfter.path].seq, bob: 7 },
    },
    "bob",
  );
  await Bun.sleep(20);
  assert.deepEqual(conflicts, [], "a peer edit after acknowledging ours is not a conflict");
  assert.deepEqual(downloadRequests, [modifiedAfter.path], "peer edit downloads in place");
}
await stopSession(share.id);
