import { fixturePromise } from "../../../std/testing/promise.ts";
// Isolated engine harness: Bun module mocks must not leak into other test files.
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { PROTOCOL_VERSION } from "./protocol.ts";

/** @import { ShareRecord } from "./store.ts" */
/** @import { SyncEntry, NeedPayload } from "./protocol.ts" */
/** @import { ShareRoomHooks, ShareRoom } from "./lobby.ts" */
/** @import { ConflictRow } from "./status.ts" */

const mode = process.argv[2] || "resume";

/** @type {SyncEntry} */
const existing = {
  path: "existing.txt",
  type: "file",
  size: 8,
  mtime: 1,
  hash: "existing-hash",
  peer: "alice",
  seq: 1,
};
/** @type {SyncEntry} */
const added = {
  path: "added-while-paused.txt",
  type: "file",
  size: 9,
  mtime: 2,
  hash: "added-hash",
  peer: "alice",
  seq: 0,
};
/** @type {SyncEntry} */
const modifiedBefore = {
  path: "edited-while-paused.txt",
  type: "file",
  size: 4,
  mtime: 1,
  hash: "before-hash",
  peer: "alice",
  seq: 1,
};
/** @type {SyncEntry} */
const modifiedAfter = { ...modifiedBefore, size: 9, mtime: 2, hash: "after-hash" };
/** @type {SyncEntry} */
const removed = {
  path: "deleted-while-paused.txt",
  type: "file",
  size: 5,
  mtime: 1,
  hash: "deleted-hash",
  peer: "alice",
  seq: 1,
};
/** @type {SyncEntry} */
const newFolder = {
  path: "new-folder",
  type: "folder",
  size: 0,
  mtime: 2,
  hash: "",
  peer: "alice",
  seq: 0,
};
/** @type {ShareRecord} */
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
/** @type {ShareRecord} */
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
/** @type {string[]} */
let pathsAtJoin = [];
/** @type {string[]} */
let persistedPaths = [];
/** @type {{hooks:ShareRoomHooks|null}} */
const captured = { hooks: null };
/** @type {string[]} */
const downloadRequests = [];
/** @type {NeedPayload[]} */
const needPayloads = [];
/** @type {ConflictRow[]} */
const conflicts = [];
/** @type {string[]} */
const joined = [];
const absentPaths = new Set([removed.path]);
let watcherCount = 0;
let watcherCancelCount = 0;
let roomLeaveCount = 0;
let releaseSlowScan = () => {};
/** @type {Promise<void>} */
const slowScan = new Promise((resolve) => {
  releaseSlowScan = resolve;
});

await mock.module("../../files.ts", () => ({
  watch: () => {
    watcherCount++;
    return { cancel: () => watcherCancelCount++ };
  },
  write: async () => {},
  /** @param {string} path */
  mkdir: (path) => fixturePromise(() => absentPaths.delete(path.slice(share.localRoot.length + 1))),
  /** @param {string} path */
  moveToTrash: (path) =>
    fixturePromise(() => absentPaths.add(path.slice(share.localRoot.length + 1))),
  readBlob: () => fixturePromise(() => new Blob()),
  folder: () => "/Home",
  appDataFolder: (/** @type {string} */ id) => `/Home/Library/${id}`,
  openWrite: () => fixturePromise(() => ({ write: async () => {}, close: async () => {} })),
  /** @param {string} path */
  stat: (path) => {
    return fixturePromise(() => {
      const rel = path.slice(share.localRoot.length + 1);
      if (absentPaths.has(rel) || (mode === "folder-adopt" && rel === newFolder.path)) return null;
      return { type: "file", modifiedAt: 1 };
    });
  },
}));
await mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: () =>
    fixturePromise(() => ({ signingPubkey: "alice", signingPrivateKey: new Uint8Array() })),
  current: () => ({ signingPubkey: "alice" }),
}));
await mock.module("./store.ts", () => ({
  listShares: () => fixturePromise(() => shares),
  /** @param {string} id */
  loadShare: (id) => fixturePromise(() => shares.find((item) => item.id === id) || null),
  /** @param {ShareRecord} record */
  saveShare: (record) => {
    return fixturePromise(() => {
      persistedPaths = Object.keys(record.synced);
    });
  },
  inviteUrlFor: () => "sync:join",
  stagingPath: () => "/Home/Library/Sync/staging",
}));
await mock.module("./manifest.ts", () => ({
  /** @param {string} root */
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
  /** @param {string} path */
  hashFileAt: (path) =>
    fixturePromise(() => ({
      hash: path.endsWith(modifiedAfter.path)
        ? mode === "delete-adopt"
          ? modifiedBefore.hash
          : modifiedAfter.hash
        : path.endsWith(added.path)
          ? added.hash
          : existing.hash,
      size: 9,
      mtime: 2,
    })),
}));
await mock.module("./lobby.ts", () => ({
  /** @param {ShareRecord} record
   * @param {ShareRoomHooks} hooks
   * @returns {Promise<ShareRoom>} */
  joinShareRoom: async (record, hooks) => {
    joined.push(record.id);
    if (mode === "single-flight") await Bun.sleep(20);
    pathsAtJoin = Object.keys(record.synced);
    captured.hooks = hooks;
    return {
      shareId: share.id,
      roomId: share.roomId,
      peers: new Map(),
      actions: {
        sendHello: () => {},
        sendManGet: () => {},
        sendManPut: () => {},
        /** @param {NeedPayload} payload */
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
await mock.module("./status.ts", () => ({
  setShares: () => {},
  setEnabled: () => {},
  setTransfers: () => {},
  /** @param {ConflictRow} row */
  addConflict: (row) => conflicts.push(row),
}));
await mock.module("./sign.ts", () => ({ signPayload: () => fixturePromise(() => "signature") }));
await mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: () => fixturePromise(() => ({ hostname: "pc" })),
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
assert.ok(captured.hooks);
const roomHooks = captured.hooks;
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
