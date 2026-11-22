// scripts/atlas/businesses/measure-layout.ts — spec ruling 3's measurement:
// the tile bytes of one disc holding every year (each business once, with
// its years) against one disc per year (each year's businesses on their
// own), from state.ts's output.
//
//   bun scripts/atlas/businesses/measure-layout.ts --work <dir> [--states CT]

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync, gunzipSync } from "node:zlib";
import {
  BASE_DEG,
  BUSINESS_YEARS,
  encodeTile,
  type BusinessRow,
} from "../../../apps/atlas/businesses/format.ts";
import { cutTiles, rowOf } from "../build-businesses-disc.ts";
import type { EntryRow } from "./state.ts";

const args = process.argv.slice(2);
const at = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const work = at("--work") ?? "";
const states = (
  at("--states")?.split(",") ??
  readdirSync(join(work, "out"))
    .filter((f) => f.endsWith(".jsonl.gz"))
    .map((f) => f.slice(0, 2))
).sort();
const rows: BusinessRow[] = [];
for (const st of states)
  for (const line of gunzipSync(readFileSync(join(work, "out", `${st}.jsonl.gz`)))
    .toString("utf8")
    .split("\n"))
    if (line) rows.push(rowOf(st, JSON.parse(line) as EntryRow));

function bytes(list: BusinessRow[]): number {
  const side = BASE_DEG * 1e5;
  const cells = new Map<string, BusinessRow[]>();
  for (const r of list) {
    const k = `${String(Math.floor(r.lon / side))},${String(Math.floor(r.lat / side))}`;
    let c = cells.get(k);
    if (!c) cells.set(k, (c = []));
    c.push(r);
  }
  let n = 0;
  for (const [k, c] of cells) {
    const [tx = 0, ty = 0] = k.split(",").map(Number);
    for (const t of cutTiles(c, 0, tx, ty)) {
      t.rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      n += deflateRawSync(JSON.stringify(encodeTile(t.rows, states)), { level: 9 }).length + 17;
    }
  }
  return n;
}
const combined = bytes(rows);
const perYear: Record<string, number> = {};
for (const [i, y] of BUSINESS_YEARS.entries())
  perYear[String(y)] = bytes(
    rows.filter((r) => (r.years >> i) & 1).map((r) => ({ ...r, years: 1 << i })),
  );
const sum = Object.values(perYear).reduce((a, b) => a + b, 0);
console.log(
  JSON.stringify(
    {
      states: states.length,
      entries: rows.length,
      combined,
      perYear,
      perYearTotal: sum,
      ratio: Number((sum / combined).toFixed(2)),
    },
    null,
    1,
  ),
);
