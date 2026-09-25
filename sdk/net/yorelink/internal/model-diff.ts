// Pure keyed-collection diffing for the model-backed collab bindings
// (Sheet cells, Slide cards/backgrounds). No imports — must load cleanly
// headless under `bun test`.
//
// The shared document is one or more Y.Maps, each holding plain-JSON units
// keyed by a stable id (cell ref, card id, …). On every local mutation a
// binding compares the current model's units against the last-pushed
// snapshot and writes only the changed/removed keys; the CRDT merges
// concurrent edits to *different* units, while same-unit edits are
// last-writer-wins (fine at cell/card granularity).

// A model unit is arbitrary plain-JSON content (cell value, card, …).
export type ModelUnit = unknown;
export type UnitMap = Record<string, ModelUnit>;
export type SnapshotMap = Record<string, string>;

// Deterministic JSON with sorted object keys, so re-ordering a unit's
// fields (e.g. {v,f} vs {f,v}) doesn't read as a change.
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

// Serialize a {key: value} unit map to {key: stableJSON} for cheap compares.
export function snapshotUnits(units: UnitMap): SnapshotMap {
  const snap: SnapshotMap = {};
  for (const k of Object.keys(units)) snap[k] = stableStringify(units[k]);
  return snap;
}

// Keys that were added/changed (set) or removed (del) between two snapshots.
export function diffSnapshots(prev: SnapshotMap, next: SnapshotMap) {
  const set: string[] = [];
  const del: string[] = [];
  for (const k of Object.keys(next)) {
    if (prev[k] !== next[k]) set.push(k);
  }
  for (const k of Object.keys(prev)) {
    if (!(k in next)) del.push(k);
  }
  return { set, del };
}

// Structural shape of a Y.Map-like object this module needs — passed in
// (not imported) so the module stays dependency-free/headless-testable.
// Matches both a real Yjs Y.Map and the test suite's fakeYMap.
interface YMapWritable {
  set(key: string, value: ModelUnit): void;
  delete(key: string): void;
  doc?: { transact: (fn: () => void, origin?: string) => void } | null;
}

interface YMapReadable {
  forEach(fn: (value: ModelUnit, key: string) => void): void;
}

// Push the changed units of `units` (a {key:value} map) into `ymap`,
// diffing against `prevSnap`. Returns the new snapshot to retain. The
// write runs in a 'local'-origin transaction so the binding's own observer
// can ignore it. `ymap` is passed in (not imported) to stay headless.
export function pushUnits(ymap: YMapWritable, prevSnap: SnapshotMap, units: UnitMap) {
  const curSnap = snapshotUnits(units);
  const { set, del } = diffSnapshots(prevSnap, curSnap);
  if (set.length || del.length) {
    const run = () => {
      for (const k of set) ymap.set(k, units[k]);
      for (const k of del) ymap.delete(k);
    };
    const doc = ymap.doc;
    if (doc && typeof doc.transact === "function") doc.transact(run, "local");
    else run();
  }
  return curSnap;
}

// Read a Y.Map back into a plain {key: value} object.
export function readUnits(ymap: YMapReadable): UnitMap {
  const out: UnitMap = {};
  ymap.forEach((v: ModelUnit, k: string) => {
    out[k] = v;
  });
  return out;
}
