import { describe, expect, test } from "bun:test";
import {
  clockLte,
  decideMerge,
  gcTombstones,
  hastyDeletion,
  localVersion,
  manyDeleted,
  mergeClocks,
  relate,
  succeed,
  winsName,
} from "./merge.ts";
import { PAST_MAX, PROTOCOL_VERSION, TOMBSTONE_TTL_MS, type SyncEntry } from "./protocol.ts";
import { conflictName, isOwnName, sanitizeRelPath, relFromRoot, joinRoot } from "./paths.ts";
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

  test("the other version is named after the computer it was made on", () => {
    expect(conflictName("Letter.txt", "Laptop")).toBe("Letter (from Laptop).txt");
    expect(conflictName("Makefile", "a/b:c")).toBe("Makefile (from a_b_c)");
    expect(conflictName(".profile", "")).toBe(".profile (from peer)");
    expect(conflictName("Letter.txt", "Laptop", 2)).toBe("Letter (from Laptop 2).txt");
    // The number is there however long the computer's name is.
    const long = "L".repeat(60);
    expect(conflictName("a", long, 2)).not.toBe(conflictName("a", long, 3));
  });

  test("a file Yore is just writing is not one of the user's", () => {
    expect(isOwnName("Trip/.yore-write-12-1-plan.txt")).toBe(true);
    expect(isOwnName(".syncignore")).toBe(false);
  });
});

/** Nothing is known of what the other one had. */
const unsure = false;
const file = (hash: string, mtime = 1) => entry({ path: "a.txt", hash, mtime });
const gone = (last: SyncEntry): SyncEntry => ({ ...last, deleted: true, deletedAt: 9 });
/** What a Yore that does not count versions tells of the same. */
function plain({ rev: _, past: __, ...rest }: SyncEntry): SyncEntry {
  return rest;
}

describe("which version is newer", () => {
  const first = succeed(null, file("h1"));
  const second = succeed(first, file("h2", 2));
  const third = succeed(second, file("h3", 3));

  test("the one that took the other's place, however long ago", () => {
    expect(relate(first, second, unsure)).toBe("newer");
    expect(relate(first, third, unsure)).toBe("newer");
    expect(relate(third, first, unsure)).toBe("older");
    expect(relate(second, { ...second, peer: "bob", seq: 9 }, unsure)).toBe("same");
  });

  test("neither, when both took the place of the same one", () => {
    expect(relate(second, succeed(first, file("other", 9)), unsure)).toBe("apart");
  });

  test("a file changed back to what it was is newer than what lies between", () => {
    const back = succeed(second, file("h1", 3));
    expect(relate(second, back, unsure)).toBe("newer");
    expect(relate(back, second, unsure)).toBe("older");
    expect(relate(back, first, unsure)).toBe("same");
  });

  test("a deletion covers the version it deleted, and no other", () => {
    const deleted = succeed(second, gone(second));
    expect(relate(second, deleted, unsure)).toBe("newer");
    expect(relate(first, deleted, unsure)).toBe("newer");
    expect(relate(third, deleted, unsure)).toBe("apart");
    expect(relate(deleted, first, unsure)).toBe("older");
    expect(relate(deleted, succeed(deleted, file("h1", 9)), unsure)).toBe("newer");
  });

  test("past names the last versions only, never its own", () => {
    let at = first;
    for (let n = 0; n < PAST_MAX + 5; n++) at = succeed(at, file(`n${String(n)}`, n));
    expect(at.past).toHaveLength(PAST_MAX);
    expect(at.past).not.toContain(at.hash);
    expect(at.rev).toBe(PAST_MAX + 6);
  });

  test("an older Yore is behind with a version we replaced", () => {
    expect(relate(second, plain(first), true)).toBe("older");
    expect(relate(succeed(second, gone(second)), plain(second), unsure)).toBe("older");
  });

  test("an older Yore's change to a file it had from us is newer", () => {
    const edit = file("edited", 5);
    expect(relate(second, edit, true)).toBe("newer");
    expect(relate(second, edit, false)).toBe("apart");
  });

  test("an older Yore's deletion of another version is not ours", () => {
    expect(relate(second, gone(plain(second)), unsure)).toBe("newer");
    expect(relate(second, gone(file("unknown", 9)), true)).toBe("apart");
  });

  test("an older Yore deletes again what was taken back, once it had that", () => {
    const deleted = plain({ ...gone(second), mtime: 5 });
    const back = succeed(deleted, file("h2", 6));
    expect(relate(back, deleted, true)).toBe("older");
    const again = { ...deleted, mtime: 7 };
    expect(relate(back, again, true)).toBe("newer");
    expect(relate(back, again, false)).toBe("older");
  });
});

describe("folder-sync merge", () => {
  const first = succeed(null, file("h1"));
  const second = succeed(first, file("h2", 2));
  const op = (ours: SyncEntry | null, remote: SyncEntry, roles = {}) =>
    decideMerge({ ours, remote, hadOurs: unsure, ...roles });

  test("takes what is new and newer, and nothing it has", () => {
    expect(op(null, first)).toEqual({ op: "download" });
    expect(op(null, gone(first))).toEqual({ op: "noop" });
    expect(op(first, first)).toEqual({ op: "noop", adopt: true });
    expect(op(first, second)).toEqual({ op: "download" });
    expect(op(second, first)).toEqual({ op: "offer" });
    expect(op(second, succeed(second, gone(second)))).toEqual({ op: "delete-local" });
  });

  test("two that each replaced the other's went apart, unless one is later", () => {
    const one = { ...file("one"), rev: 3, past: ["two"] };
    const two = { ...file("two"), rev: 3, past: ["one"] };
    expect([relate(one, two, unsure), relate(two, one, unsure)]).toEqual(["apart", "apart"]);
    const later = { ...two, rev: 4 };
    expect([relate(one, later, unsure), relate(later, one, unsure)]).toEqual(["newer", "older"]);
  });

  test("both stay when both changed, and both sides agree which has the name", () => {
    const other = succeed(first, file("other", 3));
    expect(op(second, other)).toEqual({ op: "conflict", remoteWins: true });
    expect(op(other, second)).toEqual({ op: "conflict", remoteWins: false });
    const tie = succeed(first, file("h9", 2));
    expect(op(second, tie)).toEqual({ op: "conflict", remoteWins: true });
    expect(op(tie, second)).toEqual({ op: "conflict", remoteWins: false });
    expect(winsName(entry({ path: "a", hash: "", type: "folder" }), file("z", 99))).toBe(true);
  });

  test("a change wins against a deletion, from either side", () => {
    const deleted = succeed(first, gone(first));
    expect(op(second, deleted)).toEqual({ op: "keep" });
    expect(op(deleted, second)).toEqual({ op: "download" });
  });

  test("a file and a folder of one name are never versions of each other", () => {
    const folder = entry({ path: "a.txt", hash: "", type: "folder" });
    const wasFile = { ...folder, rev: 9, past: ["h1"] };
    expect(op(first, gone(wasFile))).toEqual({ op: "keep" });
    expect(op(folder, { ...gone(second), rev: 9, past: ["folder"] })).toEqual({ op: "keep" });
    expect(op(first, wasFile)).toEqual({ op: "conflict", remoteWins: true });
    expect(op(folder, { ...second, rev: 9, past: ["folder"] })).toEqual({
      op: "conflict",
      remoteWins: false,
    });
  });

  test("a read-only computer mirrors and tells nothing", () => {
    const other = succeed(first, file("other", 1));
    expect(op(first, second, { remoteRole: "read-only" })).toEqual({ op: "noop" });
    const reader = { localRole: "read-only" };
    expect(op(first, second, reader)).toEqual({ op: "download" });
    expect(op(second, first, reader)).toEqual({ op: "noop" });
    expect(op(second, other, reader)).toEqual({ op: "conflict", remoteWins: true });
    expect(op(second, succeed(first, gone(first)), reader)).toEqual({ op: "noop" });
  });

  test("the disk makes the version", () => {
    const at = (hash: string) => ({ at: "there", type: "file", hash, size: 1, mtime: 5 }) as const;
    expect(localVersion("a.txt", null, at("h1"), "me", 9)).toMatchObject({ rev: 1, past: [] });
    expect(localVersion("a.txt", first, at("h1"), "me", 9)).toBe(first);
    expect(localVersion("a.txt", first, at("h2"), "me", 9)).toMatchObject({
      hash: "h2",
      peer: "me",
      rev: 2,
      past: ["h1"],
    });
    expect(localVersion("a.txt", null, { at: "gone" }, "me", 9)).toBeNull();
    expect(localVersion("a.txt", first, { at: "gone" }, "me", 9)).toMatchObject({
      deleted: true,
      deletedAt: 9,
      hash: "h1",
      rev: 2,
      past: ["h1"],
    });
  });

  test("many deletions: all, or half of the folder and twenty", () => {
    const limits = { many: 20, part: 0.5 };
    expect(manyDeleted(0, 0, limits)).toBe(false);
    expect(manyDeleted(1, 1, limits)).toBe(true);
    expect(manyDeleted(19, 20, limits)).toBe(false);
    expect(manyDeleted(20, 40, limits)).toBe(true);
    expect(manyDeleted(20, 41, limits)).toBe(false);
  });

  test("only a deletion that names what it deleted was asked about", () => {
    expect(hastyDeletion(succeed(first, gone(first)))).toBe(false);
    expect(hastyDeletion(gone(first))).toBe(true);
    expect(hastyDeletion(first)).toBe(false);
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
});
