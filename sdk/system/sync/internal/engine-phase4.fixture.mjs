// Isolated Phase 4 Folder Sync engine integration harness.
// Runs in a subprocess so Bun module mocks never leak across test files.

import assert from "node:assert/strict";
import { mock } from "bun:test";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { generateKeypair, signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";
import { sha256Hex } from "./hash.ts";
import {
  createMemoryBlobRelayAdapter,
  encryptShareManifest,
  setBlobRelayAdapter,
} from "./blossom-relay.ts";
import { signPayload } from "./sign.ts";

/** @import { FileSystemHost } from "../../files/internal/files-binding.ts" */
/** @import { ShareRecord } from "./store.ts" */
/** @import { ShareRoomHooks } from "./lobby.ts" */
/** @import { SyncEntry } from "./protocol.ts" */

const mode = process.argv[2] || "syncignore";

const alice = generateKeypair();
const bob = generateKeypair();
const writePair = generateKeypair();
const writeKeyHex = bytesToHex(writePair.nostrPrivKey);
const writePubkeyHex = writePair.nostrPubkey;

let activeActor = alice;
let activeDeviceId = "dev-alice";

const root = "/Home/Sync/Project";
/** @type {Map<string, Blob>} */
const vfsFiles = new Map();
/** @type {Set<string>} */
const vfsFolders = new Set(["/Home", "/Home/Sync", root]);
/** @type {Array<(evt: { path?: string; from?: string; to?: string }) => void>} */
const watchListeners = [];

/** @param {string} abs @param {string | Uint8Array} content */
function putFile(abs, content) {
  const parts = abs.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts.slice(0, -1)) {
    cur += "/" + part;
    vfsFolders.add(cur);
  }
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  vfsFiles.set(abs, new Blob([copy.buffer]));
}

/** @param {string} dir */
function listDir(dir) {
  const prefix = dir.replace(/\/+$/, "") + "/";
  /** @type {Map<string, { path: string; name: string; type: string; size: number; modifiedAt: number }>} */
  const out = new Map();
  for (const folderPath of vfsFolders) {
    if (!folderPath.startsWith(prefix)) continue;
    const rest = folderPath.slice(prefix.length);
    if (!rest || rest.includes("/")) continue;
    out.set(folderPath, { path: folderPath, name: rest, type: "folder", size: 0, modifiedAt: 100 });
  }
  for (const [filePath, blob] of vfsFiles) {
    if (!filePath.startsWith(prefix)) continue;
    const rest = filePath.slice(prefix.length);
    if (!rest || rest.includes("/")) continue;
    out.set(filePath, {
      path: filePath,
      name: rest,
      type: "file",
      size: blob.size,
      modifiedAt: 100,
    });
  }
  return [...out.values()];
}

await mock.module("../../files.ts", () => ({
  watch: (
    /** @type {string} */ _root,
    /** @type {(evt: { path?: string; from?: string; to?: string }) => void} */ cb,
  ) => {
    watchListeners.push(cb);
    return {
      cancel: () => {
        const idx = watchListeners.indexOf(cb);
        if (idx >= 0) watchListeners.splice(idx, 1);
      },
    };
  },
  folder: (/** @type {string} */ name) => (name === "home" ? "/Home" : `/Home/${name}`),
  appDataFolder: (/** @type {string} */ id) => `/Home/Library/${id}`,
  /** @param {string} path @param {{ blob?: Blob; body?: string }} record */
  write: (path, record) =>
    fixturePromise(() => {
      if (record.blob) {
        vfsFiles.set(path, record.blob);
      } else if (typeof record.body === "string") {
        putFile(path, record.body);
      }
    }),
  /** @param {string} path */
  mkdir: (path) =>
    fixturePromise(() => {
      vfsFolders.add(path);
    }),
  /** @param {string} path */
  moveToTrash: (path) =>
    fixturePromise(() => {
      vfsFiles.delete(path);
      vfsFolders.delete(path);
    }),
  /** @param {string} from @param {string} to */
  rename: (from, to) =>
    fixturePromise(() => {
      const moved = vfsFiles.get(from);
      if (!moved) throw new Error(`ENOENT: ${from}`);
      vfsFiles.delete(from);
      vfsFiles.set(to, moved);
    }),
  /** @param {string} path */
  remove: (path) =>
    fixturePromise(() => {
      vfsFiles.delete(path);
      vfsFolders.delete(path);
    }),
  /** @param {string} path */
  readBlob: (path) =>
    fixturePromise(() => {
      const b = vfsFiles.get(path);
      if (!b) throw new Error(`ENOENT: ${path}`);
      return b;
    }),
  /** @param {string} path */
  list: (path) =>
    fixturePromise(() => {
      if (!vfsFolders.has(path)) throw new Error(`ENOENT dir: ${path}`);
      return listDir(path);
    }),
  /** @param {string} path */
  stat: (path) =>
    fixturePromise(() => {
      if (vfsFolders.has(path)) return { path, type: "folder", modifiedAt: 100 };
      const b = vfsFiles.get(path);
      if (b) return { path, type: "file", size: b.size, modifiedAt: 100 };
      return null;
    }),
  /** @param {string} path @param {{ append?: boolean }} [opts] */
  openWrite: (path, opts) =>
    fixturePromise(() => {
      /** @type {Blob[]} */
      let parts =
        opts?.append && vfsFiles.has(path) ? [/** @type {Blob} */ (vfsFiles.get(path))] : [];
      const flushSync = () => vfsFiles.set(path, new Blob(parts));
      if (!opts?.append) flushSync();
      return {
        path,
        get size() {
          return parts.reduce((sum, p) => sum + p.size, 0);
        },
        /** @param {Blob | BufferSource} chunk */
        write: (chunk) =>
          fixturePromise(() => {
            parts.push(chunk instanceof Blob ? chunk : new Blob([/** @type {BlobPart} */ (chunk)]));
            flushSync();
          }),
        /** @param {number} size */
        truncate: (size) =>
          fixturePromise(() => {
            const combined = new Blob(parts);
            parts = size > 0 ? [combined.slice(0, size)] : [];
            flushSync();
          }),
        flush: async () => {},
        close: async () => {},
        abort: async () => {},
      };
    }),
}));

await mock.module("../../identity/internal/keys.ts", () => ({
  generateKeypair,
  signBytes,
  verifyBytes,
  loadOrCreate: () =>
    fixturePromise(() => ({
      signingPubkey: activeActor.nostrPubkey,
      signingPrivateKey: activeActor.nostrPrivKey,
      nostrPubkey: activeActor.nostrPubkey,
      nostrPrivKey: activeActor.nostrPrivKey,
      screenName: activeActor === alice ? "Alice" : "Bob",
    })),
  current: () => ({
    signingPubkey: activeActor.nostrPubkey,
    signingPrivateKey: activeActor.nostrPrivKey,
    nostrPubkey: activeActor.nostrPubkey,
    nostrPrivKey: activeActor.nostrPrivKey,
    screenName: activeActor === alice ? "Alice" : "Bob",
  }),
}));

await mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: () =>
    fixturePromise(() => ({ hostname: activeActor === alice ? "AliceMac" : "BobPC" })),
}));

/** @type {ShareRecord[]} */
const storedShares = [];
await mock.module("./store.ts", () => ({
  listShares: () => fixturePromise(() => storedShares),
  /** @param {string} id */
  loadShare: (id) => fixturePromise(() => storedShares.find((s) => s.id === id) || null),
  /** @param {ShareRecord} rec */
  saveShare: (rec) =>
    fixturePromise(() => {
      const idx = storedShares.findIndex((s) => s.id === rec.id);
      if (idx >= 0) storedShares[idx] = rec;
      else storedShares.push(rec);
    }),
  /** @param {ShareRecord} _rec @param {{ role?: string }} [opts] */
  inviteUrlFor: (_rec, opts) =>
    opts?.role === "read-only" ? "sync:join?s=sec&k=k&r=ro" : "sync:join?s=sec&k=k",
  /** @param {string} shareId @param {string} rel */
  stagingPath: (shareId, rel) =>
    `/Home/Library/sync/${shareId}/staging/${rel.replace(/\//g, "__")}.part`,
}));

/** @type {{ hooks: ShareRoomHooks | null }} */
const captured = { hooks: null };
/** @type {Array<{ kind: string; payload: unknown; peerId?: string }>} */
const sent = [];

await mock.module("./lobby.ts", () => ({
  joinShareRoom: (/** @type {ShareRecord} */ share, /** @type {ShareRoomHooks} */ hooks) => {
    captured.hooks = hooks;
    return fixturePromise(() => ({
      shareId: share.id,
      roomId: share.roomId,
      deviceId: activeDeviceId,
      peers: new Map(),
      actions: {
        sendHello: async () => {},
        sendManGet: (/** @type {unknown} */ payload, /** @type {string} */ peerId) => {
          sent.push({ kind: "manGet", payload, peerId });
          return Promise.resolve();
        },
        sendManPut: (/** @type {unknown} */ payload, /** @type {string} */ peerId) => {
          sent.push({ kind: "manPut", payload, peerId });
          return Promise.resolve();
        },
        sendNeed: (/** @type {unknown} */ payload, /** @type {string} */ peerId) => {
          sent.push({ kind: "need", payload, peerId });
          return Promise.resolve();
        },
        sendChunk: (
          /** @type {unknown} */ bytes,
          /** @type {unknown} */ meta,
          /** @type {string} */ peerId,
        ) => {
          sent.push({ kind: "chunk", payload: { bytes, meta }, peerId });
          return Promise.resolve();
        },
        sendChg: (/** @type {unknown} */ payload, /** @type {string | undefined} */ peerId) => {
          sent.push({ kind: "chg", payload, peerId });
          return Promise.resolve();
        },
        sendAck: (/** @type {unknown} */ payload, /** @type {string | undefined} */ peerId) => {
          sent.push({ kind: "ack", payload, peerId });
          return Promise.resolve();
        },
      },
      leave: async () => {},
      announce: async () => {},
    }));
  },
}));

// What asks for the files bound (a folder's lasting id, the room on its disk)
// gets these.
bindFileSystem(
  /** @type {FileSystemHost} */ (/** @type {unknown} */ (await import("../../files.ts"))),
);

const status = await import("./status.ts");
const engine = await import("./engine.ts");

if (mode === "syncignore") {
  putFile(`${root}/.syncignore`, "*.tmp\nbuild/\n!important.tmp\n");
  putFile(`${root}/keep.txt`, "hello");
  putFile(`${root}/scratch.tmp`, "ignored");
  putFile(`${root}/important.tmp`, "kept via negation");
  putFile(`${root}/build/bundle.js`, "ignored dir child");

  /** @type {ShareRecord} */
  const share = {
    id: "sh-ignore",
    name: "Project",
    secret: "secret-ignore",
    roomId: "room-ignore",
    creatorPubkey: alice.nostrPubkey,
    localRoot: root,
    createdAt: 1,
    role: "read-write",
    writeKey: writeKeyHex,
    writePubkey: writePubkeyHex,
    vectorClock: {},
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
  };
  storedShares.push(share);

  await engine.reloadShare(share.id);

  // Ignored files/dirs must not enter share.synced or synced badge state.
  assert.ok(share.synced["keep.txt"], "keep.txt should sync");
  assert.ok(share.synced["important.tmp"], "negated important.tmp should sync");
  assert.ok(share.synced[".syncignore"], ".syncignore itself should sync");
  assert.equal(share.synced["scratch.tmp"], undefined, "scratch.tmp must be ignored");
  assert.equal(share.synced["build"], undefined, "build/ dir must be ignored");
  assert.equal(share.synced["build/bundle.js"], undefined, "build/bundle.js must be ignored");

  // Idle synced badge state tracks synced paths & root, excludes ignored paths.
  assert.equal(status.getSyncStatus(`${root}/keep.txt`), "synced");
  assert.equal(status.getSyncStatus(`${root}/important.tmp`), "synced");
  assert.equal(status.getSyncStatus(root), "synced");
  assert.equal(status.getSyncStatus(`${root}/scratch.tmp`), "idle");
  assert.equal(status.getSyncStatus(`${root}/build/bundle.js`), "idle");

  // Adding `keep.txt` to `.syncignore` reloads rules without creating a false deletion tombstone.
  putFile(`${root}/.syncignore`, "*.tmp\nbuild/\nkeep.txt\n");
  const ruleCount = await engine.reloadShareIgnore(share.id);
  assert.equal(ruleCount, 3);
  assert.equal(
    share.synced["keep.txt"].deleted,
    undefined,
    "ignoring a file must not tombstone it",
  );
  assert.equal(
    status.getSyncStatus(`${root}/keep.txt`),
    "idle",
    "newly ignored file loses synced badge",
  );

  // Remote `manPut` / `need` for ignored paths are ignored.
  const hooks = captured.hooks;
  if (!hooks) throw new Error("expected captured hooks");
  await hooks.onPeer({
    peerId: "peer-bob",
    pubkey: bob.nostrPubkey,
    hostname: "BobPC",
    vectorClock: {},
    lastSeen: Date.now(),
    role: "read-write",
  });
  sent.length = 0;
  await hooks.onNeed(
    {
      v: PROTOCOL_VERSION,
      reqId: "req-1",
      shareId: share.roomId,
      path: "scratch.tmp",
      hash: "deadbeef",
    },
    "peer-bob",
  );
  assert.equal(
    sent.filter((m) => m.kind === "chunk").length,
    0,
    "ignored file must not upload on need",
  );

  // Removing `*.tmp` from `.syncignore` triggers re-scan and picks up `scratch.tmp`.
  putFile(`${root}/.syncignore`, "build/\n");
  await engine.reloadShareIgnore(share.id);
  assert.ok(share.synced["scratch.tmp"], "un-ignored scratch.tmp must sync after reload");
  assert.equal(status.getSyncStatus(`${root}/scratch.tmp`), "synced");

  await engine.stopSession(share.id);
  assert.equal(
    status.getSyncStatus(`${root}/scratch.tmp`),
    "idle",
    "stopping clears synced badges",
  );
} else if (mode === "read-only") {
  putFile(`${root}/local-draft.txt`, "should never be pushed");
  /** @type {ShareRecord} */
  const roShare = {
    id: "sh-ro",
    name: "Mirror",
    secret: "secret-ro",
    roomId: "room-ro",
    creatorPubkey: bob.nostrPubkey,
    localRoot: root,
    createdAt: 1,
    role: "read-only",
    writePubkey: writePubkeyHex,
    vectorClock: {},
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
  };
  storedShares.push(roShare);

  await engine.reloadShare(roShare.id);
  // Read-only startup must NOT add local files to share.synced or bump localSeq.
  assert.equal(roShare.localSeq, 0);
  assert.equal(Object.keys(roShare.synced).length, 0);

  const roHooks = captured.hooks;
  if (!roHooks) throw new Error("expected captured hooks");
  await roHooks.onPeer({
    peerId: "peer-bob",
    pubkey: bob.nostrPubkey,
    hostname: "BobPC",
    vectorClock: { [bob.nostrPubkey]: 1 },
    lastSeen: Date.now(),
    role: "read-write",
  });
  sent.length = 0;
  // Read-only peer responds to manGet with empty entries.
  await roHooks.onManGet(
    { v: PROTOCOL_VERSION, reqId: "mg-1", shareId: roShare.roomId },
    "peer-bob",
  );
  const manPut = sent.find((m) => m.kind === "manPut");
  assert.ok(manPut);
  assert.deepEqual(/** @type {{ entries: SyncEntry[] }} */ (manPut.payload).entries, []);

  // Read-only peer ignores need requests.
  await roHooks.onNeed(
    {
      v: PROTOCOL_VERSION,
      reqId: "nd-1",
      shareId: roShare.roomId,
      path: "local-draft.txt",
      hash: "abc",
    },
    "peer-bob",
  );
  assert.equal(sent.filter((m) => m.kind === "chunk").length, 0);

  // Read-only peer DOES request downloads for remote entries from a writable peer.
  const remoteBytes = new TextEncoder().encode("from owner");
  const remoteHash = await sha256Hex(remoteBytes);
  await roHooks.onManPut(
    {
      v: PROTOCOL_VERSION,
      reqId: "mp-1",
      shareId: roShare.roomId,
      entries: [
        {
          path: "official.txt",
          type: "file",
          size: remoteBytes.byteLength,
          mtime: 200,
          hash: remoteHash,
          peer: bob.nostrPubkey,
          seq: 1,
        },
      ],
    },
    "peer-bob",
  );
  assert.equal(
    sent.filter((m) => m.kind === "need").length,
    1,
    "read-only peer should download from writable peer",
  );

  await engine.stopSession(roShare.id);

  // Now verify writable share ignores manPut and chg from a read-only peer.
  storedShares.length = 0;
  /** @type {ShareRecord} */
  const rwShare = {
    id: "sh-rw",
    name: "Owner",
    secret: "secret-rw",
    roomId: "room-rw",
    creatorPubkey: alice.nostrPubkey,
    localRoot: root,
    createdAt: 1,
    role: "read-write",
    writeKey: writeKeyHex,
    writePubkey: writePubkeyHex,
    vectorClock: {},
    localSeq: 0,
    synced: {},
    lastSyncAt: null,
  };
  storedShares.push(rwShare);
  await engine.reloadShare(rwShare.id);
  const rwHooks = captured.hooks;
  if (!rwHooks) throw new Error("expected rw hooks");
  await rwHooks.onPeer({
    peerId: "peer-ro",
    pubkey: bob.nostrPubkey,
    hostname: "Viewer",
    vectorClock: {},
    lastSeen: Date.now(),
    role: "read-only",
  });
  sent.length = 0;
  await rwHooks.onManPut(
    {
      v: PROTOCOL_VERSION,
      reqId: "mp-ro",
      shareId: rwShare.roomId,
      entries: [
        {
          path: "injected.txt",
          type: "file",
          size: 5,
          mtime: 300,
          hash: remoteHash,
          peer: bob.nostrPubkey,
          seq: 1,
        },
      ],
    },
    "peer-ro",
  );
  await rwHooks.onChg(
    {
      v: PROTOCOL_VERSION,
      shareId: rwShare.roomId,
      pubkey: bob.nostrPubkey,
      entries: [
        {
          path: "injected2.txt",
          type: "file",
          size: 5,
          mtime: 300,
          hash: remoteHash,
          peer: bob.nostrPubkey,
          seq: 2,
        },
      ],
      vectorClock: { [bob.nostrPubkey]: 2 },
      sig: "sig",
    },
    "peer-ro",
  );
  assert.equal(
    sent.filter((m) => m.kind === "need").length,
    0,
    "writable share must reject RO mutations",
  );
  assert.equal(rwShare.synced["injected.txt"], undefined);
  assert.equal(rwShare.synced["injected2.txt"], undefined);
  await engine.stopSession(rwShare.id);
} else if (mode === "blossom-offline") {
  const relay = createMemoryBlobRelayAdapter("https://mock.blossom.local");
  const restoreRelay = setBlobRelayAdapter(relay);
  try {
    // Peer A (Alice) writes a file while Peer B (Bob) is offline.
    activeActor = alice;
    activeDeviceId = "dev-alice";
    putFile(`${root}/offline-note.txt`, "delivered via encrypted blossom relay!");

    /** @type {ShareRecord} */
    const aliceShare = {
      id: "sh-alice",
      name: "RelayShare",
      secret: "shared-blossom-secret",
      roomId: "room-blossom",
      creatorPubkey: alice.nostrPubkey,
      localRoot: root,
      createdAt: 1,
      role: "read-write",
      writeKey: writeKeyHex,
      writePubkey: writePubkeyHex,
      offlineRelay: true,
      vectorClock: {},
      localSeq: 0,
      synced: {},
      lastSyncAt: null,
    };
    storedShares.push(aliceShare);
    await engine.reloadShare(aliceShare.id);
    await engine.pushShareToOfflineRelay(aliceShare.id);

    // Confirm blob is stored encrypted (not plaintext) and manifest was published.
    assert.equal(relay.blobs.size, 1);
    const [storedCipher] = [...relay.blobs.values()];
    assert.ok(storedCipher);
    assert.equal(
      new TextDecoder().decode(storedCipher).includes("delivered via encrypted"),
      false,
      "Blossom blob must be encrypted, never plaintext",
    );
    assert.ok((relay.manifests.get("room-blossom")?.length ?? 0) >= 1);

    // A file that is another one by now goes out once sync has looked at it.
    const noted = aliceShare.synced["offline-note.txt"];
    if (!noted) throw new Error("expected the note");
    const { blobRef } = noted;
    delete noted.blobRef;
    putFile(`${root}/offline-note.txt`, "something else");
    await engine.pushShareToOfflineRelay(aliceShare.id);
    assert.equal(relay.blobs.size, 1);
    assert.equal(noted.blobRef, undefined);
    if (blobRef) noted.blobRef = blobRef;
    putFile(`${root}/offline-note.txt`, "delivered via encrypted blossom relay!");
    await engine.pushShareToOfflineRelay(aliceShare.id);

    // Alice goes offline before Bob starts!
    await engine.stopSession(aliceShare.id);

    // Also inject an unauthorized manifest from a non-writer (no writeSig, not creator)
    // to verify Bob rejects it!
    const intruder = generateKeypair();
    const fakeEntryHash = await sha256Hex(new TextEncoder().encode("evil"));
    const badSnapBase = {
      v: PROTOCOL_VERSION,
      shareId: "room-blossom",
      pubkey: intruder.nostrPubkey,
      hostname: "Intruder",
      entries: [
        {
          path: "evil.txt",
          type: "file",
          size: 4,
          mtime: 999,
          hash: fakeEntryHash,
          peer: intruder.nostrPubkey,
          seq: 1,
        },
      ],
      vectorClock: { [intruder.nostrPubkey]: 1 },
      ts: Date.now(),
    };
    const badSig = await signPayload(badSnapBase, intruder.nostrPrivKey);
    const badEnc = await encryptShareManifest("shared-blossom-secret", "room-blossom", {
      ...badSnapBase,
      sig: badSig,
    });
    await relay.publishManifest?.("room-blossom", badEnc);

    // Clear local VFS to simulate Bob's fresh machine with 0 live P2P peers.
    vfsFiles.clear();
    vfsFolders.clear();
    vfsFolders.add("/Home");
    vfsFolders.add("/Home/Sync");
    vfsFolders.add(root);
    storedShares.length = 0;

    activeActor = bob;
    activeDeviceId = "dev-bob";
    /** @type {ShareRecord} */
    const bobShare = {
      id: "sh-bob",
      name: "RelayShare",
      secret: "shared-blossom-secret",
      roomId: "room-blossom",
      creatorPubkey: alice.nostrPubkey,
      localRoot: root,
      createdAt: 2,
      role: "read-only",
      writePubkey: writePubkeyHex,
      offlineRelay: true,
      vectorClock: {},
      localSeq: 0,
      synced: {},
      lastSyncAt: null,
    };
    storedShares.push(bobShare);

    await engine.reloadShare(bobShare.id);
    const pulled = await engine.syncShareFromOfflineRelay(bobShare.id);
    assert.ok(pulled >= 1, "Bob must pull Alice's offline relay manifest");

    // Verify Bob decrypted & committed Alice's file, marked it synced, and rejected intruder's file!
    const receivedBlob = vfsFiles.get(`${root}/offline-note.txt`);
    assert.ok(receivedBlob, "Bob should have offline-note.txt on disk");
    assert.equal(await receivedBlob.text(), "delivered via encrypted blossom relay!");
    assert.equal(status.getSyncStatus(`${root}/offline-note.txt`), "synced");
    assert.equal(
      vfsFiles.get(`${root}/evil.txt`),
      undefined,
      "unauthorized relay manifest must be rejected",
    );

    await engine.stopSession(bobShare.id);
  } finally {
    restoreRelay();
  }
} else {
  throw new Error(`unknown engine-phase4 mode: ${mode}`);
}
