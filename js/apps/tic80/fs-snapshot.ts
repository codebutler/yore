// Pure snapshot/diff helpers for the TIC-80 persist-dir mirror.
//
// The vendored tic80.js glue (modern emscripten) has no
// FS.trackingDelegate, so outbound change detection can't be
// event-driven like DOSBox's. Instead TIC-80 calls FS.syncfs(false)
// after every save — engine.js snapshots the persist dir on each sync
// and diffs against the previous snapshot to learn what changed.
//
// Leaf module: no DOM/FS imports, bun-tested. The FS walk is abstracted
// behind a tiny reader adapter so tests drive it with plain objects.

import { bytesEqual } from "../../wasm-fs/paths.ts";

export interface SnapshotChange {
  kind: "write" | "delete";
  path: string;
}

/** paths are persist-dir-relative ("" = the dir itself) */
export interface TreeReader {
  list(rel: string): { name: string; dir: boolean }[];
  read(rel: string): Uint8Array | null;
}

/**
 * Walk a directory tree into a flat Map of rel path → bytes.
 * `exclude` filters TOP-LEVEL names (engine-owned files like TIC-80's
 * config that must never reach the user's VFS folder). Unreadable
 * files are skipped.
 * @param {TreeReader} reader
 * @param {{ exclude?: Set<string> }} [opts]
 * @returns {Map<string, Uint8Array>}
 */
export function snapshotTree(
  reader: TreeReader,
  { exclude = new Set() }: { exclude?: Set<string> } = {},
): Map<string, Uint8Array> {
  const snap = new Map();
  const walk = (rel: string) => {
    for (const e of reader.list(rel)) {
      if (!rel && exclude.has(e.name)) continue;
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.dir) {
        walk(childRel);
      } else {
        const bytes = reader.read(childRel);
        if (bytes) snap.set(childRel, bytes);
      }
    }
  };
  walk("");
  return snap;
}

/**
 * Diff two snapshots into mirror-shaped changes: files added or with
 * different bytes → write; files gone → delete. (Renames inside TIC-80
 * surface as a write+delete pair — fine for the mirror.)
 * @param {Map<string, Uint8Array>} prev
 * @param {Map<string, Uint8Array>} next
 * @returns {SnapshotChange[]}
 */
export function diffSnapshots(
  prev: Map<string, Uint8Array>,
  next: Map<string, Uint8Array>,
): SnapshotChange[] {
  /** @type {SnapshotChange[]} */
  const changes: SnapshotChange[] = [];
  for (const [path, bytes] of next) {
    if (!bytesEqual(prev.get(path) ?? null, bytes)) changes.push({ kind: "write", path });
  }
  for (const path of prev.keys()) {
    if (!next.has(path)) changes.push({ kind: "delete", path });
  }
  return changes;
}
