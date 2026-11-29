// scripts/atlas/tiger/compare-pin.ts
// Compares a freshly built TIGER disc's `<iso>.json` (written by
// scripts/atlas/build-tiger-edition.mjs) with a committed pin
// (test-fixtures/tiger/pins/atlas-<year>-ct.json): the disc is unchanged when
// its `sha256`, `bytes`, `parts` and `counts` are equal. Everything else in the
// record — `peakRssMb`, `tools`, `pool`, the stage timings — varies from run to
// run or machine to machine and is never compared.
//
//   bun scripts/atlas/tiger/compare-pin.ts <built.iso.json> <pin.json>
//
// Prints `identical` and exits 0, or prints each differing key path
// (`parts.places: 7697 → 8554`) and exits 1.

import { readFileSync } from "node:fs";

/** The keys of a disc record that say what the disc holds. */
export const PINNED_KEYS = ["sha256", "bytes", "parts", "counts"] as const;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isObject = (v: Json | undefined): v is { [key: string]: Json } =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const show = (v: Json | undefined): string => (v === undefined ? "(absent)" : JSON.stringify(v));

function diffAt(path: string, a: Json | undefined, b: Json | undefined, out: string[]): void {
  if (isObject(a) && isObject(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort())
      diffAt(`${path}.${k}`, a[k], b[k], out);
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${show(b)} → ${show(a)}`);
}

/**
 * The key paths where `built` differs from `pin`, over {@link PINNED_KEYS}
 * only, each as `path: <pin value> → <built value>`. Empty when identical.
 */
export function comparePin(built: Json, pin: Json): string[] {
  const out: string[] = [];
  const a = isObject(built) ? built : {};
  const b = isObject(pin) ? pin : {};
  for (const k of PINNED_KEYS) diffAt(k, a[k], b[k], out);
  return out;
}

if (import.meta.main) {
  const [builtPath, pinPath] = process.argv.slice(2);
  if (!builtPath || !pinPath) {
    console.error("usage: bun scripts/atlas/tiger/compare-pin.ts <built.iso.json> <pin.json>");
    process.exit(2);
  }
  const read = (p: string): Json => JSON.parse(readFileSync(p, "utf8")) as Json;
  const diffs = comparePin(read(builtPath), read(pinPath));
  if (diffs.length === 0) {
    console.log("identical");
  } else {
    for (const d of diffs) console.log(d);
    process.exit(1);
  }
}
