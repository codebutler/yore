// scripts/atlas/tiger/digest.ts
// A short Markdown summary of a TIGER disc's `<iso>.json` (written by
// scripts/atlas/build-tiger-edition.mjs) for a CI job summary: size, sha256,
// parts, counts, peak RSS, wall time and the stage timings. The whole record
// is ~1 MB (per-key tallies such as `unparsedRouteLike`); a map-valued count
// is summarised as its number of keys and the sum of its values.
//
//   bun scripts/atlas/tiger/digest.ts data/atlas/_dist/atlas-2006.iso.json [wallSeconds]

import { readFileSync } from "node:fs";

/** The fields of `<iso>.json` the digest reads. */
export interface DiscRecord {
  year: number;
  bytes: number;
  sha256: string;
  parts: Record<string, number>;
  counts: Record<string, unknown>;
  peakRssMb: number;
  /** A street disc's chosen size levers (every shapefile year's): its Douglas-Peucker tolerance. */
  levers?: { dpMeters: number };
  stages: Record<string, { wallMs: number; cores?: number; childPeakRssMb?: number }>;
}

const MB = 1048576;
const mb = (n: number): string => `${(n / MB).toFixed(1)} MB`;
const thousands = (n: number): string => n.toLocaleString("en-US");

function countCell(v: unknown): string {
  if (typeof v === "number") return thousands(v);
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const values = Object.values(v);
    const sum = values.every((x) => typeof x === "number")
      ? `, total ${thousands(values.reduce((a: number, b) => a + b, 0))}`
      : "";
    return `${String(values.length)} keys${sum}`;
  }
  return JSON.stringify(v);
}

/** The digest's Markdown lines. `wallSeconds` is the build step's own wall time. */
export function digestLines(r: DiscRecord, wallSeconds?: number): string[] {
  const out = [
    `| ${String(r.year)} | |`,
    "|---|---|",
    `| ISO | ${mb(r.bytes)} (${thousands(r.bytes)} B) |`,
    `| sha256 | \`${r.sha256}\` |`,
    `| peak RSS (Bun) | ${thousands(r.peakRssMb)} MB |`,
  ];
  if (r.levers) out.push(`| Douglas-Peucker | ${String(r.levers.dpMeters)} m |`);
  if (wallSeconds !== undefined) out.push(`| wall | ${thousands(wallSeconds)} s |`);
  out.push("", "| Part | Size |", "|---|---|");
  for (const [k, v] of Object.entries(r.parts)) out.push(`| ${k} | ${mb(v)} |`);
  out.push("", "| Count | Value |", "|---|---|");
  for (const [k, v] of Object.entries(r.counts)) out.push(`| ${k} | ${countCell(v)} |`);
  out.push("", "| Stage | Wall | Cores | Child peak RSS |", "|---|---|---|---|");
  for (const [k, s] of Object.entries(r.stages))
    out.push(
      `| ${k} | ${(s.wallMs / 1000).toFixed(1)} s | ${String(s.cores ?? "")} | ${
        s.childPeakRssMb !== undefined ? `${thousands(s.childPeakRssMb)} MB` : ""
      } |`,
    );
  return out;
}

if (import.meta.main) {
  const [path, wall] = process.argv.slice(2);
  if (!path) {
    console.error("usage: bun scripts/atlas/tiger/digest.ts <iso>.json [wallSeconds]");
    process.exit(2);
  }
  const record = JSON.parse(readFileSync(path, "utf8")) as DiscRecord;
  console.log(digestLines(record, wall === undefined ? undefined : Number(wall)).join("\n"));
}
