import { describe, expect, test } from "bun:test";
import { decideMerge, gcTombstones, mergeClocks, clockLte } from "./merge.ts";
import { PROTOCOL_VERSION, TOMBSTONE_TTL_MS, type SyncEntry } from "./protocol.ts";
import { conflictName, sanitizeRelPath, relFromRoot, joinRoot } from "./paths.ts";
import { buildSyncJoinUrl, mintInvite, parseSyncJoinParams } from "../invite.ts";
import { parseJoinParams, roomIdForSecret } from "../../../net/yorelink/invite.ts";
import { ChunkAssembler, verifyAssembled } from "./transfer.ts";
import { sha256Hex } from "./hash.ts";

function entry(partial: Partial<SyncEntry> & { path: string; hash: string }): SyncEntry {
  return {
    type: "file",
    size: 1,
    mtime: 1,
    peer: "aaa",
    seq: 1,
    ...partial,
  };
}

describe("folder-sync paths", () => {
  test("sanitizeRelPath rejects traversal", () => {
    expect(sanitizeRelPath("../x")).toBeNull();
    expect(sanitizeRelPath("/abs")).toBe("abs");
    expect(sanitizeRelPath("a/b/c")).toBe("a/b/c");
  });

  test("relFromRoot / joinRoot round-trip", () => {
    expect(relFromRoot("/Home/Sync/Doc", "/Home/Sync/Doc/a.txt")).toBe("a.txt");
    expect(joinRoot("/Home/Sync/Doc", "a/b.txt")).toBe("/Home/Sync/Doc/a/b.txt");
  });

  test("conflictName keeps extension", () => {
    const n = conflictName("notes.txt", "alice", new Date("2026-07-25T00:00:00Z"));
    expect(n).toBe("notes (conflicted copy from alice 2026-07-25).txt");
  });
});

describe("folder-sync merge", () => {
  test("download when local missing", () => {
    const remote = entry({ path: "a.txt", hash: "h1" });
    expect(
      decideMerge({
        synced: null,
        diskHash: null,
        diskType: null,
        remote,
        peerHostname: "bob",
      }).op,
    ).toBe("download");
  });

  test("noop when hashes match", () => {
    const remote = entry({ path: "a.txt", hash: "h1" });
    expect(
      decideMerge({
        synced: remote,
        diskHash: "h1",
        diskType: "file",
        remote,
        peerHostname: "bob",
      }).op,
    ).toBe("noop");
  });

  test("download when local unchanged and remote newer", () => {
    const synced = entry({ path: "a.txt", hash: "h1", seq: 1 });
    const remote = entry({ path: "a.txt", hash: "h2", seq: 2, peer: "bob" });
    expect(
      decideMerge({
        synced,
        diskHash: "h1",
        diskType: "file",
        remote,
        peerHostname: "bob",
      }).op,
    ).toBe("download");
  });

  test("conflict when both changed", () => {
    const synced = entry({ path: "a.txt", hash: "h0", seq: 1 });
    const remote = entry({ path: "a.txt", hash: "h2", seq: 2, peer: "bob" });
    const d = decideMerge({
      synced,
      diskHash: "h1",
      diskType: "file",
      remote,
      peerHostname: "bob",
    });
    expect(d.op).toBe("conflict");
    if (d.op === "conflict") expect(d.conflictBasename).toContain("conflicted copy from bob");
  });

  test("delete-local when remote tombstone and local clean", () => {
    const synced = entry({ path: "a.txt", hash: "h1" });
    const remote = entry({ path: "a.txt", hash: "h1", deleted: true, seq: 2 });
    expect(
      decideMerge({
        synced,
        diskHash: "h1",
        diskType: "file",
        remote,
        peerHostname: "bob",
      }).op,
    ).toBe("delete-local");
  });

  test("offer when we have local edits peer lacks", () => {
    const synced = entry({ path: "a.txt", hash: "h1" });
    const remote = entry({ path: "a.txt", hash: "h1", peer: "bob" });
    expect(
      decideMerge({
        synced,
        diskHash: "h2",
        diskType: "file",
        remote,
        peerHostname: "bob",
      }).op,
    ).toBe("offer");
  });

  test("mergeClocks / clockLte", () => {
    expect(mergeClocks({ a: 1 }, { a: 2, b: 1 })).toEqual({ a: 2, b: 1 });
    expect(clockLte({ a: 1 }, { a: 2 })).toBe(true);
    expect(clockLte({ a: 3 }, { a: 2 })).toBe(false);
  });

  test("read-only role enforcement in decideMerge", () => {
    const synced = entry({ path: "a.txt", hash: "h1" });
    const remoteNew = entry({ path: "a.txt", hash: "h2", peer: "bob", seq: 2 });

    // Remote read-only peer mutations are always ignored.
    expect(
      decideMerge({
        synced,
        diskHash: "h1",
        diskType: "file",
        remote: remoteNew,
        peerHostname: "viewer",
        remoteRole: "read-only",
      }).op,
    ).toBe("noop");

    // Local read-only peer never offers local edits back to remote peers.
    expect(
      decideMerge({
        synced,
        diskHash: "local-edit",
        diskType: "file",
        remote: entry({ path: "a.txt", hash: "h1", peer: "bob" }),
        peerHostname: "bob",
        localRole: "read-only",
      }).op,
    ).toBe("noop");

    // Local read-only peer still downloads remote updates when clean.
    expect(
      decideMerge({
        synced,
        diskHash: "h1",
        diskType: "file",
        remote: remoteNew,
        peerHostname: "bob",
        localRole: "read-only",
      }).op,
    ).toBe("download");
  });
});

describe("folder-sync invite", () => {
  test("mint + parse round-trip", async () => {
    const { secret, roomId, url } = await mintInvite("abcd".repeat(16));
    expect(roomId).toBe(await roomIdForSecret(secret));
    const parsed = parseJoinParams(new URL(url));
    expect(parsed?.secret).toBe(secret);
    expect(parsed?.hostPubkey).toBe("abcd".repeat(16));
    expect(buildSyncJoinUrl(secret, "abcd".repeat(16))).toBe(url);
  });

  test("read-only and write-capability invite parameters round-trip and reject invalid roles", () => {
    const host = "abcd".repeat(16);
    const writeKey = "11".repeat(32);
    const writePubkey = "22".repeat(32);

    const rwUrl = buildSyncJoinUrl("sec1", host, { role: "read-write", writeKey });
    const rwParsed = parseSyncJoinParams(new URL(rwUrl));
    expect(rwParsed).toEqual({
      secret: "sec1",
      hostPubkey: host,
      role: "read-write",
      writeKey,
    });

    const roUrl = buildSyncJoinUrl("sec1", host, {
      role: "read-only",
      writeKey, // must never leak into read-only URL
      writePubkey,
    });
    expect(roUrl).toContain("r=ro");
    expect(roUrl).not.toContain(`w=${writeKey}`);
    const roParsed = parseSyncJoinParams(new URL(roUrl));
    expect(roParsed).toEqual({
      secret: "sec1",
      hostPubkey: host,
      role: "read-only",
      writePubkey,
    });

    // Reject unknown role or malformed hex write params.
    expect(parseSyncJoinParams(new URL(`sync:join?s=sec1&k=${host}&r=admin`))).toBeNull();
    expect(parseSyncJoinParams(new URL(`sync:join?s=sec1&k=${host}&w=not-hex`))).toBeNull();
    expect(parseSyncJoinParams(new URL(`sync:join?s=sec1&k=${host}&wp=short`))).toBeNull();
  });
});

describe("folder-sync transfer assembler", () => {
  test("assembles chunks and verifies hash", async () => {
    const data = new TextEncoder().encode("hello sync world");
    const hash = await sha256Hex(data);
    const asm = new ChunkAssembler();
    const mid = 5;
    let r = asm.accept(data.subarray(0, mid), {
      v: PROTOCOL_VERSION,
      reqId: "1",
      shareId: "s",
      path: "a.txt",
      hash,
      seq: 0,
      total: 2,
      done: false,
      size: data.byteLength,
    });
    expect(r.done).toBe(false);
    r = asm.accept(data.subarray(mid), {
      v: PROTOCOL_VERSION,
      reqId: "1",
      shareId: "s",
      path: "a.txt",
      hash,
      seq: 1,
      total: 2,
      done: true,
      size: data.byteLength,
    });
    expect(r.done).toBe(true);
    expect(r.complete && (await verifyAssembled(r.complete, hash))).toBe(true);
    expect(new TextDecoder().decode(r.complete)).toBe("hello sync world");
  });
});

describe("folder-sync tombstone GC", () => {
  const NOW = 1_800_000_000_000;

  test("keeps live entries and unacknowledged tombstones within TTL", () => {
    const synced: Record<string, SyncEntry> = {
      "live.txt": entry({ path: "live.txt", hash: "h1", peer: "alice", seq: 1, mtime: 1 }),
      "deleted.txt": entry({
        path: "deleted.txt",
        hash: "h2",
        peer: "alice",
        seq: 5,
        deleted: true,
        deletedAt: NOW - 1000,
        mtime: 1, // old file mtime must not trigger early TTL expiry
      }),
    };
    const res = gcTombstones({
      synced,
      peerClocks: { bob: { alice: 4 } },
      selfPubkey: "alice",
      now: NOW,
    });
    expect(res.removed).toEqual([]);
    expect(Object.keys(res.synced)).toEqual(["live.txt", "deleted.txt"]);
  });

  test("collects tombstones once every known remote peer has acknowledged past their seq", () => {
    const synced: Record<string, SyncEntry> = {
      "live.txt": entry({ path: "live.txt", hash: "h1", peer: "alice", seq: 1 }),
      "acked.txt": entry({
        path: "acked.txt",
        hash: "h2",
        peer: "alice",
        seq: 5,
        deleted: true,
        deletedAt: NOW - 5000,
      }),
      "pending.txt": entry({
        path: "pending.txt",
        hash: "h3",
        peer: "alice",
        seq: 6,
        deleted: true,
        deletedAt: NOW - 5000,
      }),
    };
    const res = gcTombstones({
      synced,
      peerClocks: {
        bob: { alice: 6 },
        charlie: { alice: 5 },
      },
      knownPeers: ["alice", "bob", "charlie"],
      selfPubkey: "alice",
      now: NOW,
    });
    expect(res.removed).toEqual(["acked.txt"]);
    expect(Object.keys(res.synced)).toEqual(["live.txt", "pending.txt"]);
  });

  test("does not collect tombstones when an offline known peer has never acked", () => {
    const synced: Record<string, SyncEntry> = {
      "gone.txt": entry({
        path: "gone.txt",
        hash: "h2",
        peer: "alice",
        seq: 3,
        deleted: true,
        deletedAt: NOW - 10_000,
      }),
    };
    const res = gcTombstones({
      synced,
      peerClocks: { bob: { alice: 10 } },
      knownPeers: ["bob", "charlie"], // charlie never acked
      selfPubkey: "alice",
      now: NOW,
    });
    expect(res.removed).toEqual([]);
    expect(res.synced["gone.txt"]?.deleted).toBe(true);
  });

  test("does not vacuously collect tombstones when there are no known remote peers", () => {
    const synced: Record<string, SyncEntry> = {
      "solo.txt": entry({
        path: "solo.txt",
        hash: "h2",
        peer: "alice",
        seq: 2,
        deleted: true,
        deletedAt: NOW - 1000,
      }),
    };
    const res = gcTombstones({
      synced,
      peerClocks: {},
      knownPeers: ["alice"],
      selfPubkey: "alice",
      now: NOW,
    });
    expect(res.removed).toEqual([]);
    expect(res.synced["solo.txt"]?.deleted).toBe(true);
  });

  test("collects tombstones past TTL even with unacked or absent peers, with legacy mtime fallback", () => {
    const synced: Record<string, SyncEntry> = {
      "expired.txt": entry({
        path: "expired.txt",
        hash: "h1",
        peer: "alice",
        seq: 2,
        deleted: true,
        deletedAt: NOW - TOMBSTONE_TTL_MS - 1,
      }),
      "legacy-expired.txt": entry({
        path: "legacy-expired.txt",
        hash: "h2",
        peer: "alice",
        seq: 0,
        deleted: true,
        mtime: NOW - TOMBSTONE_TTL_MS,
      }),
      "fresh.txt": entry({
        path: "fresh.txt",
        hash: "h3",
        peer: "alice",
        seq: 0, // seq <= 0 must not collect via ack path
        deleted: true,
        deletedAt: NOW - TOMBSTONE_TTL_MS + 1000,
      }),
    };
    const res = gcTombstones({
      synced,
      peerClocks: { bob: { alice: 99 } },
      selfPubkey: "alice",
      now: NOW,
    });
    expect(res.removed).toEqual(["expired.txt", "legacy-expired.txt"]);
    expect(Object.keys(res.synced)).toEqual(["fresh.txt"]);
  });

  test("preserves protectedPaths even when acked and past TTL", () => {
    const synced: Record<string, SyncEntry> = {
      "protected.txt": entry({
        path: "protected.txt",
        hash: "h1",
        peer: "alice",
        seq: 2,
        deleted: true,
        deletedAt: NOW - TOMBSTONE_TTL_MS - 10_000,
      }),
    };
    const res = gcTombstones({
      synced,
      peerClocks: { bob: { alice: 10 } },
      selfPubkey: "alice",
      now: NOW,
      protectedPaths: new Set(["protected.txt"]),
    });
    expect(res.removed).toEqual([]);
    expect(res.synced["protected.txt"]?.deleted).toBe(true);
  });
});
