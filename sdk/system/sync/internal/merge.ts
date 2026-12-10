// Pure merge decisions for folder-sync. Bun-tested; no I/O.

import { TOMBSTONE_TTL_MS, type ShareRole, type SyncEntry, type VectorClock } from "./protocol.ts";
import { conflictName, basename } from "./paths.ts";
import { propertyAt } from "../../../std/record.ts";

export type MergeOp =
  | { op: "noop" }
  | { op: "download"; remote: SyncEntry }
  | { op: "delete-local"; remote: SyncEntry }
  | { op: "conflict"; remote: SyncEntry; conflictBasename: string }
  | { op: "offer" }; // local has bytes peer may need; wait for need

export interface MergeInput {
  /** Last successfully synced state for this path (null if never synced). */
  synced: SyncEntry | null;
  /** Current on-disk hash; null if path missing. Folders use "". */
  diskHash: string | null;
  /** Current on-disk type; null if missing. */
  diskType: "file" | "folder" | null;
  remote: SyncEntry;
  /** Peer hostname for conflict filenames. */
  peerHostname: string;
  /** Local share's role (defaults to `"read-write"`). */
  localRole?: ShareRole;
  /** Remote peer's verified role (defaults to `"read-write"`). */
  remoteRole?: ShareRole;
}

export function decideMerge(input: MergeInput): MergeOp {
  const { synced, diskHash, diskType, remote, peerHostname, localRole, remoteRole } = input;
  // Never accept mutations from a read-only peer.
  if (remoteRole === "read-only") return { op: "noop" };

  const localExists = diskHash !== null && diskType !== null;
  const localDirty =
    localExists &&
    (synced == null || synced.hash !== diskHash || !!synced.deleted || synced.type !== diskType);

  if (remote.deleted) {
    if (!localExists) return { op: "noop" };
    // Unchanged since last sync → apply tombstone.
    if (synced && !synced.deleted && synced.hash === diskHash && synced.type === diskType) {
      return { op: "delete-local", remote };
    }
    // Local changed (or never synced) while peer deleted → keep local.
    if (localDirty || !synced) {
      return {
        op: "conflict",
        remote,
        conflictBasename: conflictName(basename(remote.path) || "file", peerHostname),
      };
    }
    return { op: "delete-local", remote };
  }

  if (!localExists) {
    return { op: "download", remote };
  }

  if (remote.type === "folder" && diskType === "folder") {
    return { op: "noop" };
  }

  if (remote.hash === diskHash && remote.type === diskType) {
    return { op: "noop" };
  }

  // We haven't changed since last sync → take peer's version.
  if (synced && !synced.deleted && synced.hash === diskHash && synced.type === diskType) {
    return { op: "download", remote };
  }

  // Peer matches what we last synced; we have local edits → they can need from us
  // unless this desktop joined as read-only (never offers local mutations back).
  if (synced && !synced.deleted && remote.hash === synced.hash && localDirty) {
    return localRole === "read-only" ? { op: "noop" } : { op: "offer" };
  }

  // Both diverged.
  if (remote.hash !== diskHash) {
    return {
      op: "conflict",
      remote,
      conflictBasename: conflictName(basename(remote.path) || "file", peerHostname),
    };
  }

  return { op: "noop" };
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
  /** Relative paths that must not be collected yet (e.g. startupBaseline). */
  protectedPaths?: { has(path: string): boolean };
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
 * Non-deleted entries and paths in `protectedPaths` are never collected.
 */
export function gcTombstones(input: TombstoneGcInput): TombstoneGcResult {
  const { synced, peerClocks, knownPeers, selfPubkey, now, protectedPaths } = input;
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
    if (!entry.deleted || protectedPaths?.has(path)) {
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
