// scripts/atlas/mappoint/nwb-check.ts — the external check of the decoded
// geometry: MapPoint's road vertices in a box against NWB (Nationaal
// Wegenbestand, Rijkswaterstaat) road sections fetched from PDOK's WFS in
// EPSG:4326, so no RD New conversion of ours is involved.
//
//   bun scripts/atlas/mappoint/nwb-check.ts <dir> <nwb.json> <lonMin> <latMin> <lonMax> <latMax>
//
// Reports, both ways, the distance from each vertex to the nearest segment
// of the other set (median, p90), and the mean signed offset of the
// MapPoint vertices that lie within 15 m of NWB (a datum or projection
// error shows as a systematic offset, or one that trends across the box).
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
} from "./mad.ts";

const [dir, nwbPath, a, b, c, d] = process.argv.slice(2);
if (!dir || !nwbPath || !a || !b || !c || !d)
  throw new Error("usage: nwb-check.ts <dir> <nwb.json> lonMin latMin lonMax latMax");
const [lonMin, latMin, lonMax, latMax] = [a, b, c, d].map(Number) as [
  number,
  number,
  number,
  number,
];

type Line = Array<[number, number]>;
const lat0 = ((latMin + latMax) / 2) * (Math.PI / 180);
const mx = 111320 * Math.cos(lat0);
const my = 110574;
const inBox = (lon: number, lat: number) =>
  lon >= lonMin && lon <= lonMax && lat >= latMin && lat <= latMax;

interface Feature {
  geometry: { type: string; coordinates: unknown };
}
function nwbLines(path: string): Line[] {
  const j: unknown = JSON.parse(readFileSync(path, "utf8"));
  const feats = (j as { features?: Feature[] }).features ?? [];
  const out: Line[] = [];
  for (const f of feats) {
    const g = f.geometry;
    const lines =
      g.type === "MultiLineString"
        ? (g.coordinates as number[][][])
        : g.type === "LineString"
          ? [g.coordinates as number[][]]
          : [];
    for (const l of lines) out.push(l.map((p) => [p[0] ?? 0, p[1] ?? 0]));
  }
  return out;
}

function mapPointLines(): Line[] {
  const hd = readFileSync(join(dir ?? "", "EUR_HD.mad"));
  const fd = openSync(join(dir ?? "", "EUR_CD.mad"), "r");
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
  const level = levels[9];
  if (!level) throw new Error("no level 9");
  const q = 90 / level.n;
  const cells = new Set<number>();
  for (let lon = lonMin; lon <= lonMax + q; lon += q / 2)
    for (let lat = latMin; lat <= latMax + q; lat += q / 2)
      cells.add(cellAt(level, Math.min(lon, lonMax), Math.min(lat, latMax)));
  const out: Line[] = [];
  for (const cell of cells) {
    const blk = lookup.cells.get(cell);
    if (!blk) continue;
    const place = placeCell(levels, cell);
    for (const p of readGeometryCell(cb, types, rd(gs.offset + blk.offset, blk.size)).parts) {
      const name = types[p.type]?.name ?? "";
      if (
        !types[p.type]?.flag ||
        !/^(Street|Arterial|Highway|Motorway|Minor Highway|Limited Access|Urban Motorway|Ramp)/.test(
          name,
        )
      )
        continue;
      const l: Line = [];
      for (let i = 0; i < p.xy.length; i += 2)
        l.push(project(place, p.xy[i] ?? 0, p.xy[i + 1] ?? 0));
      out.push(l);
    }
  }
  return out;
}

/** Segments in a uniform 25 m grid for nearest-segment queries. */
function index(lines: Line[]) {
  const G = 25;
  const cells = new Map<string, Array<[number, number, number, number]>>();
  for (const l of lines)
    for (let i = 1; i < l.length; i++) {
      const [x0, y0] = [(l[i - 1]?.[0] ?? 0) * mx, (l[i - 1]?.[1] ?? 0) * my];
      const [x1, y1] = [(l[i]?.[0] ?? 0) * mx, (l[i]?.[1] ?? 0) * my];
      for (let gx = Math.floor(Math.min(x0, x1) / G); gx <= Math.floor(Math.max(x0, x1) / G); gx++)
        for (
          let gy = Math.floor(Math.min(y0, y1) / G);
          gy <= Math.floor(Math.max(y0, y1) / G);
          gy++
        ) {
          const k = `${String(gx)},${String(gy)}`;
          const arr = cells.get(k) ?? [];
          arr.push([x0, y0, x1, y1]);
          cells.set(k, arr);
        }
    }
  return (lon: number, lat: number): { d: number; dx: number; dy: number } => {
    const x = lon * mx;
    const y = lat * my;
    let best = { d: Infinity, dx: 0, dy: 0 };
    for (let r = 0; r <= 8 && best.d > r * G - G; r++)
      for (let gx = Math.floor(x / G) - r; gx <= Math.floor(x / G) + r; gx++)
        for (let gy = Math.floor(y / G) - r; gy <= Math.floor(y / G) + r; gy++) {
          if (Math.max(Math.abs(gx - Math.floor(x / G)), Math.abs(gy - Math.floor(y / G))) !== r)
            continue;
          for (const [x0, y0, x1, y1] of cells.get(`${String(gx)},${String(gy)}`) ?? []) {
            const vx = x1 - x0;
            const vy = y1 - y0;
            const t = Math.max(
              0,
              Math.min(1, ((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy || 1)),
            );
            const px = x0 + t * vx;
            const py = y0 + t * vy;
            const dd = Math.hypot(x - px, y - py);
            if (dd < best.d) best = { d: dd, dx: x - px, dy: y - py };
          }
        }
    return best;
  };
}

const pct = (v: number[], p: number) => {
  const s = [...v].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? NaN;
};
const nwb = nwbLines(nwbPath);
const mp = mapPointLines();
const nearNwb = index(nwb);
const nearMp = index(mp);
const d1: number[] = [];
let sx = 0;
let sy = 0;
let sn = 0;
const halves = { w: [0, 0], e: [0, 0] };
for (const l of mp)
  for (const [lon, lat] of l) {
    if (!inBox(lon, lat)) continue;
    const r = nearNwb(lon, lat);
    d1.push(r.d);
    if (r.d < 15) {
      sx += r.dx;
      sy += r.dy;
      sn++;
      const h = lon < (lonMin + lonMax) / 2 ? halves.w : halves.e;
      h[0] = (h[0] ?? 0) + r.d;
      h[1] = (h[1] ?? 0) + 1;
    }
  }
const d2: number[] = [];
for (const l of nwb) for (const [lon, lat] of l) if (inBox(lon, lat)) d2.push(nearMp(lon, lat).d);
const f = (x: number) => x.toFixed(1);
console.log(
  `MapPoint road vertices → NWB: n=${String(d1.length)}, median ${f(pct(d1, 50))} m, p90 ${f(pct(d1, 90))} m, within 15 m ${((100 * sn) / d1.length).toFixed(1)}%`,
);
console.log(
  `NWB vertices → MapPoint roads: n=${String(d2.length)}, median ${f(pct(d2, 50))} m, p90 ${f(pct(d2, 90))} m`,
);
console.log(
  `mean signed offset of matched vertices (east, north): ${f(sx / sn)} m, ${f(sy / sn)} m; mean |d| west half ${f((halves.w[0] ?? 0) / (halves.w[1] ?? 1))} m, east half ${f((halves.e[0] ?? 0) / (halves.e[1] ?? 1))} m`,
);
