// Pure merge decisions for folder-sync. Bun-tested; no I/O.
//
// Two rules stand above the rest: what was changed here is never written over
// by what comes in, and a deletion never wins against a change. Which of two
// versions is the newer one is read from what each says it took the place of
// (`past`); a Yore that does not say it is believed only where nothing here
// can be lost.

import {
  PAST_MAX,
  TOMBSTONE_TTL_MS,
  type ShareRole,
  type SyncEntry,
  type VectorClock,
} from "./protocol.ts";
import { propertyAt } from "../../../std/record.ts";

/** What tells one version of a path from another: its content, or that it is gone. */
export function versionOf(entry: Pick<SyncEntry, "type" | "hash" | "deleted">): string {
  const content = entry.type === "folder" ? "folder" : entry.hash;
  return entry.deleted ? `-${content}` : content;
}

/** The versions `entry` took the place of. A deletion says what it deleted. */
function replaced(entry: SyncEntry): string[] {
  const past = entry.past ?? [];
  if (!entry.deleted) return past;
  const deleted = versionOf({ ...entry, deleted: false });
  return past.includes(deleted) ? past : [deleted, ...past];
}

function lineage(own: string, ...parts: string[][]): string[] {
  return Array.from(new Set(parts.flat()))
    .filter((version) => version !== own)
    .slice(0, PAST_MAX);
}

/** `next` as the version that takes the place of `prev`. */
export function succeed(prev: SyncEntry | null, next: SyncEntry): SyncEntry {
  const own = versionOf(next);
  return {
    ...next,
    rev: (prev ? (prev.rev ?? 1) : 0) + 1,
    past: prev ? lineage(own, [versionOf(prev)], replaced(prev)) : [],
  };
}

/** `entry` as it is kept here once `other` was seen beside it: whoever comes
 *  with `other` later is behind. */
export function including(entry: SyncEntry, other: SyncEntry | null): SyncEntry {
  if (!other) return entry;
  return {
    ...entry,
    past: lineage(versionOf(entry), replaced(entry), [versionOf(other)], replaced(other)),
  };
}

/** Whether a Yore that does not count versions made this deletion: it does
 *  not ask before many, nor look twice. */
export function hastyDeletion(entry: SyncEntry): boolean {
  return !!entry.deleted && !entry.past?.includes(versionOf({ ...entry, deleted: false }));
}

export type Relation = "same" | "newer" | "older" | "apart";

/** What `remote` is to `ours`. `hadOurs`: whoever made `remote` is known to
 *  have had `ours` before; only a Yore that does not count versions needs it. */
export function relate(ours: SyncEntry, remote: SyncEntry, hadOurs: boolean): Relation {
  const own = versionOf(ours);
  const theirs = versionOf(remote);
  if (own === theirs) return "same";
  const covers = replaced(remote).includes(own);
  const covered = replaced(ours).includes(theirs);
  // A Yore that does not count may have gone back to an earlier text, or have
  // deleted again what was taken back.
  const later = remote.rev === undefined && hadOurs && remote.mtime > ours.mtime;
  if (covers && covered) {
    if (later) return "newer";
    // Each was in the other's place once: the later one, and where neither is
    // later they went apart, or both would wait for the other for good.
    if (remote.rev === ours.rev) return "apart";
    return (remote.rev ?? 0) > (ours.rev ?? 0) ? "newer" : "older";
  }
  if (covers) return "newer";
  if (covered) return later ? "newer" : "older";
  if (remote.rev !== undefined || remote.deleted || ours.deleted) return "apart";
  return hadOurs ? "newer" : "apart";
}

/** Which of two versions made apart keeps the name. Every desktop comes to
 *  the same answer. */
export function winsName(a: SyncEntry, b: SyncEntry): boolean {
  if (a.type !== b.type) return a.type === "folder";
  if (a.mtime !== b.mtime) return a.mtime > b.mtime;
  return a.hash > b.hash;
}

export type MergeOp =
  /** Nothing to do; `adopt`: note that the peer has the same. */
  | { op: "noop"; adopt?: boolean }
  /** The peer is behind: it hears of ours. */
  | { op: "offer" }
  | { op: "download" }
  | { op: "delete-local" }
  /** Deleted there, changed here: ours stays, and everybody hears it. */
  | { op: "keep" }
  /** Changed on both: both stay. `remoteWins`: theirs gets the name. */
  | { op: "conflict"; remoteWins: boolean };

export interface MergeInput {
  /** What this desktop has now (`localVersion`); null: never had the path. */
  ours: SyncEntry | null;
  remote: SyncEntry;
  /** See `relate`. */
  hadOurs: boolean;
  /** Local share's role (defaults to `"read-write"`). */
  localRole?: ShareRole;
  /** Remote peer's verified role (defaults to `"read-write"`). */
  remoteRole?: ShareRole;
}

export function decideMerge({ ours, remote, hadOurs, localRole, remoteRole }: MergeInput): MergeOp {
  // Never accept mutations from a read-only peer.
  if (remoteRole === "read-only") return { op: "noop" };
  if (!ours) return remote.deleted ? { op: "noop" } : { op: "download" };
  const relation = relate(ours, remote, hadOurs);
  if (ours.type !== remote.type && !ours.deleted && relation !== "older") {
    // A file and a folder of one name are never versions of each other.
    if (remote.deleted) return { op: localRole === "read-only" ? "noop" : "keep" };
    return { op: "conflict", remoteWins: !winsName(ours, remote) };
  }
  switch (relation) {
    case "same":
      return { op: "noop", adopt: true };
    case "older":
      return localRole === "read-only" ? { op: "noop" } : { op: "offer" };
    case "newer":
      return { op: remote.deleted ? "delete-local" : "download" };
    case "apart":
      if (remote.deleted)
        return ours.deleted
          ? { op: "noop", adopt: true }
          : { op: localRole === "read-only" ? "noop" : "keep" };
      if (ours.deleted) return { op: "download" };
      // A read-only desktop mirrors: what was changed there steps aside.
      return {
        op: "conflict",
        remoteWins: localRole === "read-only" || !winsName(ours, remote),
      };
  }
}

/** What is at a path of the disk. */
export type DiskState =
  | { at: "there"; type: "file" | "folder"; hash: string; size: number; mtime: number }
  | { at: "gone" };

/** The version this desktop has: what was last noted of it, and what
 *  happened to it on the disk since. */
export function localVersion(
  path: string,
  noted: SyncEntry | null,
  disk: DiskState,
  me: string,
  now: number,
): SyncEntry | null {
  if (disk.at === "gone") {
    if (!noted || noted.deleted) return noted;
    const { blobRef: _, ...last } = noted;
    return succeed(noted, { ...last, deleted: true, deletedAt: now, mtime: now, peer: me, seq: 0 });
  }
  const { type, hash, size, mtime } = disk;
  if (noted && !noted.deleted && versionOf(noted) === versionOf({ type, hash })) return noted;
  return succeed(noted, { path, type, hash, size, mtime, peer: me, seq: 0 });
}

/** Whether so many of the `known` files went at once that the user is asked. */
export function manyDeleted(
  gone: number,
  known: number,
  limits: { many: number; part: number },
): boolean {
  if (!known || !gone) return false;
  return gone === known || (gone >= limits.many && gone >= known * limits.part);
}

/** Merge two vector clocks (component-wise max). */
export function mergeClocks(
  a: Record<string, number>,
  b: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = Math.max(out[k] || 0, v || 0);
  }
  return out;
}

/** True if `a` is dominated by / equal to `b` (every key in a ≤ b). */
export function clockLte(a: Record<string, number>, b: Record<string, number>): boolean {
  for (const [k, v] of Object.entries(a)) {
    if ((b[k] || 0) < v) return false;
  }
  return true;
}

export interface TombstoneGcInput {
  /** Current synced manifest entries (keyed by relative path). */
  synced: Readonly<Record<string, SyncEntry>>;
  /** Last acknowledged vector clock per known remote peer pubkey. */
  peerClocks: Readonly<Record<string, VectorClock>>;
  /** Additional known remote peer pubkeys (e.g. from vectorClock, creatorPubkey, or live room). */
  knownPeers?: Iterable<string>;
  /** Local peer pubkey, excluded from the remote peer ack set. */
  selfPubkey?: string;
  /** Current wall-clock timestamp in ms. */
  now: number;
  /** Tombstone TTL in ms (defaults to TOMBSTONE_TTL_MS = 30 days). */
  ttlMs?: number;
}

export interface TombstoneGcResult {
  /** Remaining manifest entries after removing collected tombstones. */
  synced: Record<string, SyncEntry>;
  /** Relative paths of tombstones removed by this GC pass. */
  removed: string[];
}

/**
 * Garbage-collect tombstones from a share's manifest once either:
 * 1. Every known remote peer has acknowledged at least the tombstone's `(peer, seq)`
 *    (requires at least one known remote peer and `seq > 0`), or
 * 2. The tombstone has exceeded `ttlMs` (default 30 days) since deletion.
 *
 * Non-deleted entries are never collected.
 */
export function gcTombstones(input: TombstoneGcInput): TombstoneGcResult {
  const { synced, peerClocks, knownPeers, selfPubkey, now } = input;
  const ttlMs = input.ttlMs ?? TOMBSTONE_TTL_MS;

  const remotePeers = new Set<string>(Object.keys(peerClocks));
  if (knownPeers) {
    for (const peer of knownPeers) {
      if (peer) remotePeers.add(peer);
    }
  }
  if (selfPubkey) remotePeers.delete(selfPubkey);

  const next: Record<string, SyncEntry> = {};
  const removed: string[] = [];

  for (const [path, entry] of Object.entries(synced)) {
    if (!entry.deleted) {
      next[path] = entry;
      continue;
    }

    const deletedAt = entry.deletedAt ?? entry.mtime;
    const expiredByTtl = deletedAt > 0 && now - deletedAt >= ttlMs;

    let ackedByAll = false;
    if (!expiredByTtl && remotePeers.size > 0 && entry.seq > 0 && entry.peer) {
      ackedByAll = true;
      for (const peer of remotePeers) {
        const clock = propertyAt(peerClocks, peer);
        const seen = clock ? (propertyAt(clock, entry.peer) ?? 0) : 0;
        if (seen < entry.seq) {
          ackedByAll = false;
          break;
        }
      }
    }

    if (expiredByTtl || ackedByAll) {
      removed.push(path);
    } else {
      next[path] = entry;
    }
  }

  return { synced: next, removed };
}
