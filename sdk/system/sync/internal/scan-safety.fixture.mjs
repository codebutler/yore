// Exercise the real manifest walker and engine with an isolated VFS.
import assert from "node:assert/strict";
import { mock } from "bun:test";

const mode = process.argv[2];
const root = "/Home/Family";
const hash = (value) =>
  Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
const sameHash = hash(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("same")));
const entry = (path, type = "file", size = 4, mtime = 10, fileHash = sameHash) => ({
  path,
  type,
  size,
  mtime,
  hash: type === "folder" ? "" : fileHash,
  peer: "alice",
  seq: 1,
});
const synced =
  mode === "unlistable-subfolder"
    ? { sub: entry("sub", "folder", 0), "sub/child.txt": entry("sub/child.txt") }
    : mode === "unreadable-file"
      ? { "bad.txt": entry("bad.txt") }
      : { "same.txt": entry("same.txt") };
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
let lists = 0;
const warnings = [];
const originalWarn = console.warn;
console.warn = (...args) => {
  warnings.push(args.map(String).join(" "));
  originalWarn(...args);
};

mock.module("../../files.ts", () => ({
  watch: () => ({ cancel: () => {} }),
  write: async () => {},
  mkdir: async () => {},
  moveToTrash: async () => {},
  openWrite: async () => ({ write: async () => {}, close: async () => {} }),
  stat: async (path) => {
    if (path === root) return mode === "missing-root" ? null : { path, type: "folder" };
    return null;
  },
  list: async (path) => {
    lists++;
    if (path === `${root}/sub`) throw new Error("permission denied");
    if (path !== root || mode === "missing-root") throw new Error("missing");
    if (mode === "unlistable-subfolder") {
      return [{ path: `${root}/sub`, type: "folder", modifiedAt: 10, size: 0 }];
    }
    if (mode === "unreadable-file") {
      return [{ path: `${root}/bad.txt`, type: "file", modifiedAt: 10, size: 4 }];
    }
    return [
      { path: `${root}/same.txt`, type: "file", modifiedAt: 10, size: 4 },
      { path: `${root}/oversized.bin`, type: "file", modifiedAt: 10, size: 64 * 1024 * 1024 + 1 },
    ];
  },
  readBlob: async (path) => {
    reads++;
    if (path.endsWith("bad.txt")) throw new Error("unreadable");
    if (path.endsWith("oversized.bin")) {
      return { size: 64 * 1024 * 1024 + 1, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return new Blob(["same"]);
  },
}));
mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: async () => ({ signingPubkey: "alice", signingPrivateKey: new Uint8Array() }),
  current: () => ({ signingPubkey: "alice" }),
}));
mock.module("./store.ts", () => ({
  listShares: async () => [share],
  loadShare: async () => share,
  saveShare: async () => {},
  inviteUrlFor: () => "sync:join",
  stagingPath: () => "/Home/Library/Sync/staging",
}));
mock.module("./lobby.ts", () => ({
  joinShareRoom: async () => {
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
if (mode === "missing-root") {
  assert.equal(joins, 0, "a missing share root must not connect to peers");
  assert.equal(lists, 0, "a missing root must not be listed");
  assert.equal(share.synced["same.txt"].deleted, undefined);
  assert.ok(
    warnings.some((line) => line.includes("share root unavailable") && line.includes(root)),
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
} else {
  throw new Error(`unknown scan-safety mode: ${mode}`);
}
await stopSession(share.id);
