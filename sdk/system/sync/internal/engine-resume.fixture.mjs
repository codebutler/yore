import { fixturePromise } from "../../../std/testing/promise.ts";
// Isolated engine harness: Bun module mocks must not leak into other test files.
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { CHUNK_SIZE, PROTOCOL_VERSION, TOMBSTONE_TTL_MS } from "./protocol.ts";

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
/** @type {Array<Array<{ id: string; paused: boolean }>>} */
const publishedShareSnapshots = [];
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

/** @type {Map<string, Blob>} */
const blobs = new Map();
/** @param {Blob | BufferSource} data */
function toBlob(data) {
  if (data instanceof Blob) return data;
  return new Blob([/** @type {BlobPart} */ (data)]);
}

await mock.module("../../files.ts", () => ({
  watch: () => {
    watcherCount++;
    return { cancel: () => watcherCancelCount++ };
  },
  /** @param {string} path
   * @param {{ blob?: Blob }} record */
  write: (path, record) =>
    fixturePromise(() => {
      if (record.blob) blobs.set(path, record.blob);
    }),
  /** @param {string} path */
  mkdir: (path) => fixturePromise(() => absentPaths.delete(path.slice(share.localRoot.length + 1))),
  /** @param {string} path */
  moveToTrash: (path) =>
    fixturePromise(() => {
      blobs.delete(path);
      absentPaths.add(path.slice(share.localRoot.length + 1));
    }),
  /** @param {string} path */
  remove: (path) => fixturePromise(() => blobs.delete(path)),
  /** @param {string} path */
  readBlob: (path) => fixturePromise(() => blobs.get(path) || new Blob()),
  folder: () => "/Home",
  appDataFolder: (/** @type {string} */ id) => `/Home/Library/${id}`,
  /** @param {string} path
   * @param {{ append?: boolean }} [opts] */
  openWrite: (path, opts) =>
    fixturePromise(() => {
      /** @type {Blob[]} */
      let parts = opts?.append && blobs.has(path) ? [/** @type {Blob} */ (blobs.get(path))] : [];
      const sync = () => blobs.set(path, new Blob(parts));
      if (!opts?.append) sync();
      return {
        path,
        get size() {
          return parts.reduce((sum, part) => sum + part.size, 0);
        },
        /** @param {Blob | BufferSource} chunk */
        write: (chunk) =>
          fixturePromise(() => {
            parts.push(toBlob(chunk));
            sync();
          }),
        /** @param {number} size */
        truncate: (size) =>
          fixturePromise(() => {
            const combined = new Blob(parts);
            parts = size > 0 ? [combined.slice(0, size)] : [];
            sync();
          }),
        flush: async () => {},
        close: async () => {},
        abort: async () => {},
      };
    }),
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
  /** @param {Array<{ id: string; paused: boolean }>} list */
  setShares: (list) => {
    publishedShareSnapshots.push(list);
  },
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

if (mode === "tombstone-gc-ttl") {
  const now = Date.now();
  share.synced["expired.txt"] = {
    path: "expired.txt",
    type: "file",
    size: 4,
    mtime: now - TOMBSTONE_TTL_MS - 60_000,
    deleted: true,
    deletedAt: now - TOMBSTONE_TTL_MS - 60_000,
    hash: "exp",
    peer: "alice",
    seq: 1,
  };
  share.synced["fresh.txt"] = {
    path: "fresh.txt",
    type: "file",
    size: 4,
    mtime: now - 1000,
    deleted: true,
    deletedAt: now - 1000,
    hash: "fresh",
    peer: "alice",
    seq: 1,
  };
  await reloadShare(share.id);
  assert.equal(share.synced["expired.txt"], undefined, "expired tombstone must be GC'd at startup");
  assert.equal(share.synced["fresh.txt"].deleted, true, "fresh tombstone must survive");
  await stopSession(share.id);
  process.exit(0);
}
if (mode === "paused-share-visible") {
  await reloadShare(share.id);
  share.paused = true;
  await reloadShare(share.id);
  const latest = publishedShareSnapshots[publishedShareSnapshots.length - 1] || [];
  assert.equal(latest.length, 1, "paused share must remain visible in published shares");
  assert.equal(latest[0].id, share.id);
  assert.equal(latest[0].paused, true);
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
if (mode === "tombstone-gc-ack") {
  // Bob already received our tombstone seq via ack; once baseline clears and ack arrives, GC runs.
  const tombstoneSeq = share.synced[removed.path].seq;
  getSessions()[0].startupBaseline.delete(removed.path);
  roomHooks.onAck(
    {
      v: PROTOCOL_VERSION,
      shareId: share.roomId,
      pubkey: "bob",
      vectorClock: { alice: tombstoneSeq - 1 },
    },
    "bob",
  );
  await Bun.sleep(20);
  assert.equal(share.synced[removed.path].deleted, true, "tombstone kept before seq is acked");
  roomHooks.onAck(
    {
      v: PROTOCOL_VERSION,
      shareId: share.roomId,
      pubkey: "bob",
      vectorClock: { alice: tombstoneSeq },
    },
    "bob",
  );
  await Bun.sleep(20);
  assert.equal(share.synced[removed.path], undefined, "tombstone GC'd once all peers ack past seq");
}
if (mode === "resumable-download") {
  const payload = new Uint8Array(CHUNK_SIZE + 512);
  for (let i = 0; i < payload.byteLength; i++) payload[i] = (i * 13 + 7) & 0xff;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", payload));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const bigEntry = {
    path: "large.bin",
    type: "file",
    size: payload.byteLength,
    mtime: 10,
    hash,
    peer: "bob",
    seq: 9,
  };
  absentPaths.add("large.bin");
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "big-1", shareId: share.roomId, entries: [bigEntry] },
    "bob",
  );
  await Bun.sleep(20);
  const firstNeed = needPayloads.find((p) => p.path === "large.bin");
  assert.ok(firstNeed, "initial download must request need");
  assert.equal(firstNeed.offset, undefined, "initial need starts at offset 0");
  // Deliver only chunk 0, then disconnect peer.
  await roomHooks.onChunk(
    payload.subarray(0, CHUNK_SIZE),
    {
      v: PROTOCOL_VERSION,
      reqId: firstNeed.reqId,
      shareId: share.roomId,
      path: "large.bin",
      hash,
      seq: 0,
      total: 2,
      done: false,
      size: payload.byteLength,
    },
    "bob",
  );
  roomHooks.onPeerLeave("bob");
  await Bun.sleep(20);

  // Peer reconnects and sends manifest again -> engine resumes from CHUNK_SIZE!
  roomHooks.onPeer({
    peerId: "bob-2",
    pubkey: "bob",
    hostname: "Bob",
    vectorClock: { bob: 9 },
    lastSeen: 2,
  });
  roomHooks.onManPut(
    { v: PROTOCOL_VERSION, reqId: "big-2", shareId: share.roomId, entries: [bigEntry] },
    "bob-2",
  );
  await Bun.sleep(20);
  const resumeNeed = needPayloads.filter((p) => p.path === "large.bin")[1];
  assert.ok(resumeNeed, "reconnect must issue a resumed need");
  assert.equal(
    resumeNeed.offset,
    CHUNK_SIZE,
    "resumed need must start at persisted chunk boundary",
  );

  // Deliver only chunk 1 (the remaining bytes).
  await roomHooks.onChunk(
    payload.subarray(CHUNK_SIZE),
    {
      v: PROTOCOL_VERSION,
      reqId: resumeNeed.reqId,
      shareId: share.roomId,
      path: "large.bin",
      hash,
      seq: 1,
      total: 2,
      done: true,
      size: payload.byteLength,
    },
    "bob-2",
  );
  await Bun.sleep(20);
  assert.equal(share.synced["large.bin"].hash, hash, "resumed download must verify and commit");
  const committed = blobs.get(`${share.localRoot}/large.bin`);
  assert.ok(committed, "committed file blob must exist");
  assert.deepEqual(new Uint8Array(await committed.arrayBuffer()), payload);
}
await stopSession(share.id);
