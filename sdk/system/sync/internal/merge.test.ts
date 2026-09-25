import { describe, expect, test } from "bun:test";
import { decideMerge, mergeClocks, clockLte } from "./merge.ts";
import type { SyncEntry } from "./protocol.ts";
import { conflictName, sanitizeRelPath, relFromRoot, joinRoot } from "./paths.ts";
import { buildSyncJoinUrl, mintInvite } from "../invite.ts";
import { parseJoinParams, roomIdForSecret } from "../../../../js/yorelink/invite.ts";
import { ChunkAssembler, verifyAssembled } from "./transfer.ts";
import { sha256Hex } from "./hash.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";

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
