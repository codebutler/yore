// Version-history policy — the pure half of the VFS version store
// (issue #59). user-fs.js calls these at write time; keeping them here
// (no IDB, no DOM) keeps the policy bun-testable headless.
//
// Model: every content-changing overwrite of an existing userFS record
// snapshots the *prior* record into the `versions` IDB store. These
// helpers decide (a) whether a write counts as a content change,
// (b) how big a snapshot's payload is, and (c) which versions to drop
// at prune time.

// Fields that constitute a record's *content* (vs metadata like name,
// parentId, icon, x/y, originalPath — none of which warrant a version).
// `target` counts for aliases; `mime` rides along with byte payloads.
const CONTENT_FIELDS = ["body", "blob", "file", "target", "mime"];

// True when any content field differs between the prior and next record.
// Strings/primitives compare by value; Blobs by identity — patch flows
// spread the existing record, so an untouched blob is the same object.
// (Exact-compare beats hashing here: no async, no false "unchanged".)
// The slice of a record the policy inspects — structural (not the full
// VfsEntry) so this module stays a dependency-free bun-testable leaf.
type RecordLike = { [key: string]: unknown } | null | undefined;

export function contentChanged(prev: RecordLike, next: RecordLike) {
  for (const k of CONTENT_FIELDS) {
    const a = prev ? prev[k] : undefined;
    const b = next ? next[k] : undefined;
    if (a === b) continue;
    if (a == null && b == null) continue;
    return true;
  }
  return false;
}

// Approximate byte size of a record's content payload. Inline bodies
// (notes, Paint data: URLs) are ASCII-dominated strings, so length is
// close enough; blobs report exactly.
export function payloadSize(record: RecordLike) {
  if (!record) return 0;
  const blob = record.blob as { size?: unknown } | null | undefined;
  if (blob && typeof blob.size === "number") return blob.size;
  if (typeof record.body === "string") return record.body.length;
  return 0;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Default per-record budget for total version bytes — keeps a heavy
// Paint session from drifting IDB upward unbounded.
export const DEFAULT_BYTE_BUDGET = 20 * 1024 * 1024;

// Time-bucketed retention (Time Machine style): keep every version from
// the last hour, one per hour-bucket for the last day, one per
// day-bucket beyond that. Within a bucket the *oldest* version is kept
// (stable — the keeper never changes as newer versions join the bucket).
// The newest version overall is always kept. After bucketing, the
// oldest survivors are dropped while the per-record byte budget is
// exceeded (never the newest).
//
// `versions` is [{ vid, ts, size }] in any order; returns the vids to
// delete. Pure — `nowTs` is injected so tests control the clock.
export type VersionMeta = { vid: number; ts: number; size?: number };
export function pruneVersions(
  versions: VersionMeta[],
  nowTs: number,
  { byteBudget = DEFAULT_BYTE_BUDGET } = {},
) {
  if (!versions || versions.length === 0) return [];
  // Oldest first; vid (autoIncrement) breaks same-ts ties in insert order.
  const sorted = versions.slice().sort((a, b) => a.ts - b.ts || a.vid - b.vid);
  const keep = new Set<number>();
  const seenBuckets = new Set<string>();
  for (const v of sorted) {
    const age = nowTs - v.ts;
    if (age < HOUR) {
      keep.add(v.vid);
      continue;
    }
    const bucket = age < DAY ? "h" + Math.floor(v.ts / HOUR) : "d" + Math.floor(v.ts / DAY);
    if (!seenBuckets.has(bucket)) {
      seenBuckets.add(bucket);
      keep.add(v.vid);
    }
  }
  const newest = sorted[sorted.length - 1];
  keep.add(newest.vid);
  // Byte budget: shed oldest kept versions until under budget.
  const kept = sorted.filter((v) => keep.has(v.vid));
  let total = kept.reduce((sum, v) => sum + (v.size || 0), 0);
  for (const v of kept) {
    if (total <= byteBudget) break;
    if (v.vid === newest.vid) break;
    keep.delete(v.vid);
    total -= v.size || 0;
  }
  return sorted.filter((v) => !keep.has(v.vid)).map((v) => v.vid);
}
