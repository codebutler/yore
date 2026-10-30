// Isolated engine harness: Bun module mocks must not leak into other test files.
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { PROTOCOL_VERSION } from "./protocol.ts";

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
const newFolder = {
  path: "new-folder",
  type: "folder",
  size: 0,
  mtime: 2,
  hash: "",
  peer: "alice",
  seq: 0,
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
const needPayloads = [];
const conflicts = [];
const joined = [];
const absentPaths = new Set([removed.path]);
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
  mkdir: async (path) => absentPaths.delete(path.slice(share.localRoot.length + 1)),
  moveToTrash: async (path) => absentPaths.add(path.slice(share.localRoot.length + 1)),
  readBlob: async () => new Blob(),
  openWrite: async () => ({ write: async () => {}, close: async () => {} }),
  stat: async (path) => {
    const rel = path.slice(share.localRoot.length + 1);
    if (absentPaths.has(rel) || (mode === "folder-adopt" && rel === newFolder.path)) return null;
    return { type: "file", modifiedAt: 1 };
  },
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
    const entries = new Map([
      [existing.path, { ...existing }],
      [added.path, { ...added }],
      [modifiedAfter.path, { ...modifiedAfter }],
    ]);
    if (mode === "folder-adopt") entries.set(newFolder.path, { ...newFolder });
    return {
      entries,
      unavailable: new Set(),
      rootAvailable: true,
    };
  },
  hashFileAt: async (path) => ({
    hash: path.endsWith(modifiedAfter.path)
      ? mode === "delete-adopt"
        ? modifiedBefore.hash
        : modifiedAfter.hash
      : path.endsWith(added.path)
        ? added.hash
        : existing.hash,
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
        sendNeed: (payload) => {
          downloadRequests.push(payload.path);
          needPayloads.push(payload);
        },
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

const { reloadShare, startAllSessions, stopAllSessions, stopSession, getSessions } =
  await import("./engine.ts");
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
if (mode === "folder-adopt") expectedPaths.push(newFolder.path);
assert.deepEqual(pathsAtJoin, expectedPaths, "the room must join after the local scan");
assert.deepEqual(persistedPaths, expectedPaths);
assert.equal(share.synced[existing.path].hash, existing.hash);
assert.equal(share.synced[added.path].hash, added.hash);
assert.equal(share.synced[modifiedBefore.path].hash, modifiedAfter.hash);
assert.equal(share.synced[removed.path].deleted, true);
assert.equal(share.localSeq, mode === "folder-adopt" ? 5 : 4);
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
  {
    v: PROTOCOL_VERSION,
    reqId: "stale-manifest",
    shareId: share.roomId,
    entries: [modifiedBefore, removed],
  },
  "bob",
);
await Bun.sleep(20);
assert.deepEqual(downloadRequests, [], "stale peer entries must not undo offline edits or deletes");
if (mode === "noop-adopt") {
  const aliceSeq = share.synced[added.path].seq;
  const bobSame = { ...added, peer: "bob", seq: 5 };
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "identical-bytes", shareId: share.roomId, entries: [bobSame] },
    "bob",
  );
  await Bun.sleep(20);
  assert.equal(share.synced[added.path].peer, "bob");
  const bobEdit = { ...bobSame, hash: "bob-edited-hash", seq: 6 };
  roomHooks.onChg(
    {
      v: PROTOCOL_VERSION,
      shareId: share.roomId,
      pubkey: "bob",
      entries: [bobEdit],
      vectorClock: { alice: aliceSeq, bob: 6 },
    },
    "bob",
  );
  await Bun.sleep(20);
  assert.deepEqual(conflicts, [], "the next peer edit must not make a conflict copy");
  assert.deepEqual(downloadRequests, [added.path]);
  assert.equal(getSessions()[0].startupBaseline.has(added.path), false);
}
if (mode === "delete-adopt") {
  const bobDelete = { ...modifiedBefore, deleted: true, peer: "bob", seq: 5 };
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "peer-deletion", shareId: share.roomId, entries: [bobDelete] },
    "bob",
  );
  await Bun.sleep(20);
  assert.equal(share.synced[modifiedBefore.path].deleted, true);
  assert.equal(getSessions()[0].startupBaseline.has(modifiedBefore.path), false);
}
if (mode === "folder-adopt") {
  const bobFolder = { ...newFolder, peer: "bob", seq: 5 };
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "peer-folder", shareId: share.roomId, entries: [bobFolder] },
    "bob",
  );
  await Bun.sleep(20);
  assert.equal(share.synced[newFolder.path].peer, "bob");
  assert.equal(getSessions()[0].startupBaseline.has(newFolder.path), false);
}
if (mode === "chunk-adopt") {
  const bytes = new TextEncoder().encode("restored by Bob");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const bobRestore = { ...removed, size: bytes.byteLength, hash, peer: "bob", seq: 5 };
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "peer-restore", shareId: share.roomId, entries: [bobRestore] },
    "bob",
  );
  await Bun.sleep(20);
  const need = needPayloads.find((payload) => payload.path === removed.path);
  assert.ok(need, "a restored file must request a download");
  roomHooks.onChunk(
    bytes,
    {
      v: PROTOCOL_VERSION,
      reqId: need.reqId,
      shareId: share.roomId,
      path: removed.path,
      hash,
      seq: 0,
      total: 1,
      done: true,
      size: bytes.byteLength,
    },
    "bob",
  );
  await Bun.sleep(20);
  assert.equal(share.synced[removed.path].peer, "bob");
  assert.equal(getSessions()[0].startupBaseline.has(removed.path), false);
}
if (mode === "peer-manifest-edit") {
  const bobEdit = { ...modifiedAfter, hash: "bob-hash", peer: "bob", seq: 7 };
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "later-manifest", shareId: share.roomId, entries: [bobEdit] },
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
      v: PROTOCOL_VERSION,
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
