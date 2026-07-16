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

// Deterministic JSON with sorted object keys, so re-ordering a unit's
// fields (e.g. {v,f} vs {f,v}) doesn't read as a change.
export function stableStringify(value: string | number | any[]) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

// Serialize a {key: value} unit map to {key: stableJSON} for cheap compares.
export function snapshotUnits(units: { [x: string]: any; cols?: any; rows?: any; images?: any; width?: any; height?: any; order?: any[]; A1?: { v: number; } | { v: number; } | { v: number; bold: boolean; } | { bold: boolean; v: number; } | { v: number; }; A2?: { v: number; } | { v: number; }; A3?: { v: number; }; A4?: { v: number; }; B2?: { v: number; }; }) {
  const snap = {};
  for (const k of Object.keys(units)) snap[k] = stableStringify(units[k]);
  return snap;
}

// Keys that were added/changed (set) or removed (del) between two snapshots.
export function diffSnapshots(prev: { [x: string]: any; }, next: { [x: string]: any; }) {
  const set = [];
  const del = [];
  for (const k of Object.keys(next)) {
    if (prev[k] !== next[k]) set.push(k);
  }
  for (const k of Object.keys(prev)) {
    if (!(k in next)) del.push(k);
  }
  return { set, del };
}

// Push the changed units of `units` (a {key:value} map) into `ymap`,
// diffing against `prevSnap`. Returns the new snapshot to retain. The
// write runs in a 'local'-origin transaction so the binding's own observer
// can ignore it. `ymap` is passed in (not imported) to stay headless.
export function pushUnits(ymap: { set: any; delete: any; forEach?: (fn: any) => void; _map?: Map<any, any>; doc?: any; }, prevSnap: {}, units: { [x: string]: any; A1?: { v: number; } | { v: number; } | { v: number; } | { v: number; } | { v: number; } | { v: number; }; B2?: { v: number; }; A2?: { v: number; } | { v: number; }; }) {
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
export function readUnits(ymap: any[]) {
  const out = {};
  ymap.forEach((v: any, k: string | number) => {
    out[k] = v;
  });
  return out;
}
