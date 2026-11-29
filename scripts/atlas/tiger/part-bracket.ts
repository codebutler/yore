// scripts/atlas/tiger/part-bracket.ts
// A street-format disc's parts against the compact-disc spec's national
// brackets (docs/superpowers/specs/2026-11-18-atlas-compact-disc-design.md,
// "Results per state, and national"), and its whole size against a 650 MB
// CD-ROM. Phase 4 runs it on each national build's `<iso>.json` before a
// publish request.
//
//   bun scripts/atlas/tiger/part-bracket.ts <iso.json>
//
// Units: the spec's tables are decimal megabytes (CT 1992's address "6.07 MB"
// is 6,074,819 bytes), so parts are reported in MB = 10^6 bytes. The CD is
// 650 MiB, `CD_BYTES` = 681,574,400 bytes (681.57 MB). Geometry is
// `parts.streets − parts.streetsNames` (streets.bin less its names blocks),
// names `parts.streetsNames`. The total is the ISO's `bytes`, not a sum of
// parts (the ISO adds meta.json, directories and padding). Exits 1 when the
// ISO is over the CD.

import { readFileSync } from "node:fs";
import type { Json } from "./compare-pin.ts";

/** A 650 MiB CD-ROM, bytes. */
export const CD_BYTES = 681_574_400;

const MB = 1e6;

export type BracketPart = "geometry" | "names" | "address" | "graph" | "lines";
export type BracketYear = 1992 | 2000 | 2006;

/** The spec's national brackets per edition, MB (10^6 bytes), [low, high]. */
export const SPEC_BRACKETS: Record<BracketYear, Record<BracketPart, [number, number]>> = {
  1992: {
    geometry: [215, 330],
    names: [27, 77],
    address: [82, 86],
    graph: [54, 71],
    lines: [12, 51],
  },
  2000: {
    geometry: [230, 355],
    names: [29, 83],
    address: [162, 168],
    graph: [13, 16],
    lines: [3, 11],
  },
  2006: {
    geometry: [400, 450],
    names: [35, 103],
    address: [187, 195],
    graph: [15, 20],
    lines: [4, 14],
  },
};

const PARTS: BracketPart[] = ["geometry", "names", "address", "graph", "lines"];

const isObject = (v: Json | undefined): v is { [key: string]: Json } =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function num(v: Json | undefined, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new Error(`part bracket: ${what} is not a number`);
  return v;
}

const mb = (bytes: number): string => (bytes / MB).toFixed(2);

/**
 * One line per part — its measured size against the spec's estimated
 * bracket (an extrapolation from three states, not a measured target), marked `below`,
 * `within` or `ABOVE` — then the ISO's size against `CD_BYTES` with the
 * margin (`fits` or `OVER`).
 */
export function bracketReport(record: Json): string[] {
  if (!isObject(record)) throw new Error("part bracket: the record is not an object");
  const year = num(record.year, "year");
  const brackets = SPEC_BRACKETS[year as BracketYear] as
    | Record<BracketPart, [number, number]>
    | undefined;
  if (!brackets) throw new Error(`part bracket: no spec bracket for ${String(year)}`);
  const parts = record.parts;
  if (!isObject(parts)) throw new Error("part bracket: the record has no parts");
  const p = (k: string): number => num(parts[k], `parts.${k}`);
  if (parts.streets === undefined)
    throw new Error("part bracket: parts has no streets (not a street-format record)");
  const bytes: Record<BracketPart, number> = {
    geometry: p("streets") - p("streetsNames"),
    names: p("streetsNames"),
    address: p("address"),
    graph: p("graph"),
    lines: p("lines"),
  };
  const out: string[] = [];
  for (const k of PARTS) {
    const [lo, hi] = brackets[k];
    const v = bytes[k] / MB;
    const mark = v < lo ? "below" : v > hi ? "ABOVE" : "within";
    out.push(
      `${k.padEnd(9)} ${mb(bytes[k]).padStart(9)} MB  spec est. ${String(lo)}–${String(hi)} MB  ${mark}`,
    );
  }
  const other = p("places") + p("highways");
  out.push(`${"other".padEnd(9)} ${mb(other).padStart(9)} MB  (places + highways)`);
  const total = num(record.bytes, "bytes");
  const margin = CD_BYTES - total;
  out.push(
    `${"total".padEnd(9)} ${mb(total).padStart(9)} MB  CD ${mb(CD_BYTES)} MB  ${
      margin >= 0 ? `fits, margin ${mb(margin)} MB` : `OVER by ${mb(-margin)} MB`
    }`,
  );
  return out;
}

if (import.meta.main) {
  const [path] = process.argv.slice(2);
  if (!path) {
    console.error("usage: bun scripts/atlas/tiger/part-bracket.ts <iso.json>");
    process.exit(2);
  }
  const record = JSON.parse(readFileSync(path, "utf8")) as Json;
  const lines = bracketReport(record);
  for (const l of lines) console.log(l);
  if (num(isObject(record) ? record.bytes : undefined, "bytes") > CD_BYTES) process.exit(1);
}
