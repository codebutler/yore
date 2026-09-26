// Pure merge decisions for folder-sync. Bun-tested; no I/O.

import type { SyncEntry } from "./protocol.ts";
import { conflictName, basename } from "./paths.ts";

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
}

export function decideMerge(input: MergeInput): MergeOp {
  const { synced, diskHash, diskType, remote, peerHostname } = input;
  const localExists = diskHash !== null && diskType !== null;
  const localDirty =
    localExists &&
    (synced == null ||
      synced.hash !== diskHash ||
      !!synced.deleted !== false ||
      synced.type !== diskType);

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

  // Peer matches what we last synced; we have local edits → they can need from us.
  if (synced && !synced.deleted && remote.hash === synced.hash && localDirty) {
    return { op: "offer" };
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
