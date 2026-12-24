import { fixturePromise } from "../../../std/testing/promise.ts";
// Exercise the real manifest walker and engine with an isolated VFS.
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { bindFileSystem } from "../../files/internal/files-binding.ts";

/** @import { FileSystemHost } from "../../files/internal/files-binding.ts" */
/** @import { ShareRecord } from "./store.ts" */
/** @import { SyncEntry, SyncEntryType } from "./protocol.ts" */

const mode = process.argv[2];
const root = "/Home/Family";
/** @param {ArrayBuffer} value */
const hash = (value) =>
  Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
const sameHash = hash(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("same")));
/** @param {string} path
 * @param {SyncEntryType} [type]
 * @param {number} [size]
 * @param {number} [mtime]
 * @param {string} [fileHash]
 * @returns {SyncEntry} */
const entry = (path, type = "file", size = 4, mtime = 10, fileHash = sameHash) => ({
  path,
  type,
  size,
  mtime,
  hash: type === "folder" ? "" : fileHash,
  peer: "alice",
  seq: 1,
});
/** @type {Record<string,SyncEntry>} */
const synced =
  mode === "unlistable-subfolder"
    ? { sub: entry("sub", "folder", 0), "sub/child.txt": entry("sub/child.txt") }
    : mode === "unreadable-file"
      ? { "bad.txt": entry("bad.txt") }
      : mode === "links"
        ? {
            linked: entry("linked", "folder", 0),
            "linked/child.txt": entry("linked/child.txt"),
            key: entry("key"),
          }
        : { "same.txt": entry("same.txt") };
/** @type {ShareRecord} */
const share = {
  id: "local-share-id",
  name: "Family",
  secret: "invite-secret",
  roomId: "stable-room-id",
  creatorPubkey: "alice",
  localRoot: root,
  createdAt: 1,
  vectorClock: { alice: 1 },
  localSeq: 1,
  synced,
  lastSyncAt: null,
};
let joins = 0;
let reads = 0;
/** @type {string[]} */
const listed = [];
/** @type {string[]} */
const warnings = [];
const originalWarn = console.warn;
/** @param {...unknown} args */
console.warn = (...args) => {
  warnings.push(args.map(String).join(" "));
  originalWarn(...args);
};

await mock.module("../../files.ts", () => ({
  watch: () => ({ cancel: () => {} }),
  folder: (/** @type {string} */ name) => (name === "home" ? "/Home" : `/Home/${name}`),
  appDataFolder: (/** @type {string} */ id) => `/Home/Library/${id}`,
  write: async () => {},
  mkdir: async () => {},
  moveToTrash: async () => {},
  rename: async () => {},
  remove: async () => {},
  openWrite: () => fixturePromise(() => ({ write: async () => {}, close: async () => {} })),
  /** @param {string} path */
  stat: (path) => {
    return fixturePromise(() => {
      if (path === root) return mode === "missing-root" ? null : { path, type: "folder" };
      return null;
    });
  },
  /** @param {string} path */
  list: (path) => {
    return fixturePromise(() => {
      listed.push(path);
      if (path === `${root}/sub`) throw new Error("permission denied");
      if (path !== root || mode === "missing-root") throw new Error("missing");
      if (mode === "unlistable-subfolder") {
        return [{ path: `${root}/sub`, type: "folder", modifiedAt: 10, size: 0 }];
      }
      if (mode === "unreadable-file") {
        return [{ path: `${root}/bad.txt`, type: "file", modifiedAt: 10, size: 4 }];
      }
      if (mode === "links") {
        const link = { modifiedAt: 11, size: 9, linkTarget: "/elsewhere" };
        return [
          { ...link, path: `${root}/linked`, type: "folder" },
          { ...link, path: `${root}/key`, type: "file" },
        ];
      }
      return [
        { path: `${root}/same.txt`, type: "file", modifiedAt: 10, size: 4 },
        { path: `${root}/oversized.bin`, type: "file", modifiedAt: 10, size: 64 * 1024 * 1024 + 1 },
      ];
    });
  },
  /** @param {string} path */
  readBlob: (path) => {
    return fixturePromise(() => {
      reads++;
      if (path.endsWith("bad.txt")) throw new Error("unreadable");
      if (path.endsWith("oversized.bin")) {
        return {
          size: 64 * 1024 * 1024 + 1,
          arrayBuffer: () => fixturePromise(() => new ArrayBuffer(0)),
        };
      }
      return new Blob(["same"]);
    });
  },
}));
await mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: () =>
    fixturePromise(() => ({ signingPubkey: "alice", signingPrivateKey: new Uint8Array() })),
  current: () => ({ signingPubkey: "alice" }),
}));
await mock.module("./store.ts", () => ({
  listShares: () => fixturePromise(() => [share]),
  loadShare: () => fixturePromise(() => share),
  saveShare: async () => {},
  inviteUrlFor: () => "sync:join",
  stagingPath: () => "/Home/Library/Sync/staging",
}));
await mock.module("./lobby.ts", () => ({
  joinShareRoom: () => {
    return fixturePromise(() => {
      joins++;
      return {
        shareId: share.id,
        roomId: share.roomId,
        peers: new Map(),
        actions: {
          sendHello: () => {},
          sendManGet: () => {},
          sendManPut: () => {},
          sendNeed: () => {},
          sendChunk: () => {},
          sendChg: () => {},
          sendAck: () => {},
        },
        leave: () => {},
        announce: () => {},
      };
    });
  },
}));
await mock.module("./status.ts", () => ({
  setShares: () => {},
  setEnabled: () => {},
  setTransfers: () => {},
  addConflict: () => {},
}));
await mock.module("./sign.ts", () => ({ signPayload: () => fixturePromise(() => "signature") }));
await mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: () => fixturePromise(() => ({ hostname: "pc" })),
}));

// What asks for the files bound (a folder's lasting id, the room on its disk)
// gets these.
bindFileSystem(
  /** @type {FileSystemHost} */ (/** @type {unknown} */ (await import("../../files.ts"))),
);

const { reloadShare, stopSession } = await import("./engine.ts");
await reloadShare(share.id);
if (mode === "missing-root") {
  assert.equal(joins, 0, "a missing share root must not connect to peers");
  assert.deepEqual(listed, [], "a missing root must not be listed");
  assert.equal(share.synced["same.txt"].deleted, undefined);
  assert.ok(
    warnings.some((line) => line.includes("stopped: gone") && line.includes(root)),
    "a missing share root must emit a visible warning",
  );
} else if (mode === "unlistable-subfolder") {
  assert.equal(share.synced["sub/child.txt"].deleted, undefined);
  assert.equal(share.localSeq, 1);
} else if (mode === "unreadable-file") {
  assert.equal(share.synced["bad.txt"].deleted, undefined);
  assert.equal(share.localSeq, 1);
} else if (mode === "scan-cost") {
  assert.equal(reads, 0, "unchanged and oversized files need no blob reads");
  assert.equal(share.synced["same.txt"].hash, sameHash);
  assert.equal(share.synced["oversized.bin"], undefined, "oversized file is not announced");
} else if (mode === "links") {
  assert.equal(reads, 0, "what a link leads to is not read");
  assert.deepEqual([...new Set(listed)], [root], "nor listed");
  for (const each of Object.values(share.synced)) assert.equal(each.deleted, undefined);
  assert.equal(share.localSeq, 1);
} else {
  throw new Error(`unknown scan-safety mode: ${String(mode)}`);
}
await stopSession(share.id);
