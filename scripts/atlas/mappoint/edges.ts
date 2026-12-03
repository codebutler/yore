// scripts/atlas/mappoint/edges.ts — the in-format check of the projection:
// line parts that a cell clipped end on its edge (x or y = 0 or 1023), and
// the part continuing in the neighbouring cell must start at the very same
// lon/lat. Counts, over a box, the edge endpoints that meet one in a
// neighbour exactly (to 1e-9°), so 1023 vs 1024 and the plane mirroring are
// decided by the data.
//
//   bun scripts/atlas/mappoint/edges.ts <dir> <lonMin> <latMin> <lonMax> <latMax> [level=9]
import { readFileSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import {
  cellAt,
  placeCell,
  readCodebook,
  readDirectory,
  readGeometryCell,
  readLevels,
  readLookup,
  readTypes,
  stream,
  modernProjection,
  rowWidth97,
} from "./mad.ts";

const [dir, a, b, c, d, lvArg] = process.argv.slice(2);
if (!dir || !a || !b || !c || !d)
  throw new Error("usage: edges.ts <dir> lonMin latMin lonMax latMax [level]");
const [lonMin, latMin, lonMax, latMax] = [a, b, c, d].map(Number) as [
  number,
  number,
  number,
  number,
];
const hd = readFileSync(join(dir, "EUR_HD.mad"));
const fd = openSync(join(dir, "EUR_CD.mad"), "r");
const rd = (o: number, n: number) => {
  const buf = new Uint8Array(n);
  readSync(fd, buf, 0, n, o);
  return buf;
};
const hdd = readDirectory(hd.subarray(0, 0x10000));
const project = modernProjection(hdd.version);
const sub = (n: string) => {
  const s = stream(hdd, n);
  return hd.subarray(s.offset, s.offset + s.size);
};
const types = readTypes(sub("PDCAttribute"));
const levels = readLevels(sub("GeoFaceScale"));
const lookup = readLookup(sub("GeoGemLookup"));
const gs = stream(readDirectory(rd(0, 0x10000)), "GeoGemGrid");
const cb = readCodebook(rd(gs.offset, 0x40000));
const level = levels[Number(lvArg ?? 9)];
if (!level) throw new Error("no such level");

const q = 90 / level.n;
const cells = new Set<number>();
for (let lon = lonMin; lon <= lonMax + q; lon += q / 2)
  for (let lat = latMin; lat <= latMax + q; lat += q / 2)
    cells.add(cellAt(level, Math.min(lon, lonMax), Math.min(lat, latMax)));

const key = (lon: number, lat: number) => `${lon.toFixed(9)},${lat.toFixed(9)}`;
const ends = new Map<string, Set<number>>(); // endpoint → cells it occurs in
const edgeEnds: Array<{ k: string; cell: number }> = [];
let parts = 0;
let planarCells = 0;
for (const cell of cells) {
  const blk = lookup.cells.get(cell);
  if (!blk) continue;
  const place = placeCell(levels, cell);
  const g = readGeometryCell(cb, types, rd(gs.offset + blk.offset, blk.size));
  if (g.planar) planarCells++;
  for (const p of g.parts) {
    if (!types[p.type]?.flag || p.xy.length < 4) continue;
    if (!/Street|Arterial|Highway|Motorway|Limited|Ramp|Track/.test(types[p.type]?.name ?? ""))
      continue;
    parts++;
    const n = p.xy.length / 2;
    for (const i of [0, n - 1]) {
      const x = p.xy[2 * i] ?? 0;
      const y = p.xy[2 * i + 1] ?? 0;
      const [lon, lat] = project(place, x, y);
      const k = key(lon, lat);
      const s = ends.get(k) ?? new Set<number>();
      s.add(cell);
      ends.set(k, s);
      const width = hdd.version === 0x1f46 ? rowWidth97(place, y) : 1023;
      if (x === 0 || x === width || y === 0 || y === 1023) edgeEnds.push({ k, cell });
    }
  }
}
let met = 0;
let seam = 0;
let seamMet = 0;
for (const e of edgeEnds) {
  const across = [...(ends.get(e.k) ?? [])].some((c2) => c2 !== e.cell);
  if (across) met++;
  // Lon 0 is where plane 0 meets mirrored plane 2 (and 180, planes 1 and 3).
  if (e.k.startsWith("0.000000000,") || e.k.startsWith("-0.000000000,")) {
    seam++;
    if (across) seamMet++;
  }
}
if (seam)
  console.log(`on the 0° seam: ${String(seam)} endpoints, ${String(seamMet)} meet across it`);
console.log(
  `level ${String(level.level)}: ${String(cells.size)} cells (${String(planarCells)} with planar coordinates), ${String(parts)} road parts, ${String(edgeEnds.length)} endpoints on a cell edge, ${String(met)} meet a part in a neighbouring cell exactly (${((100 * met) / Math.max(1, edgeEnds.length)).toFixed(2)}%)`,
);
