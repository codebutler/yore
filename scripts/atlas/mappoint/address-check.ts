// scripts/atlas/mappoint/address-check.ts — measure Expedia Streets 98's
// address runs (GeoStreetFind, spec § 5.9) against TIGER/Line 1999.
//
//   bun scripts/atlas/mappoint/address-check.ts <dir with USS_CD.mad, USS_HD.mad> <tgrSSCCC.zip> [radius=30]
//
// For every run in a level-9 cell whose centre lies in the county's TIGER
// bounding box: the run's own vertices (`first`..`first + count - 1` of its
// part) are walked to their middle segment, and the nearest TIGER chain
// segment of the same base name (FENAME) within `radius` metres is its
// match. Relative to the run's vertex order, TIGER's left side is its left
// when the two segments point the same way, else its right. Prints:
//   - matches: runs with a same-name TIGER segment in range, of runs with numbers;
//   - side: how often side 0's parity is the TIGER left's and not the right's
//     (and the reverse), where TIGER's two sides differ in parity;
//   - overlap: how often each side's range overlaps the TIGER side it is
//     taken for, and runs whose numbers rise with the vertex order as
//     TIGER's do along the same direction.
// A session tool: it reads the owner's NAS data and prints, it writes nothing.
import { execFileSync } from "node:child_process";
import { openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import {
  placeCell,
  readDirectory,
  readDrawKinds,
  readGeometryCell97,
  readLevels97,
  readLookup,
  readStreetFindChunk97,
  readStreetFindLookup97,
  readTables97,
  stream,
  toLonLat97,
  type AddressRun97,
} from "./mad.ts";

const [dir, zip, radiusS] = process.argv.slice(2);
if (!dir || !zip) throw new Error("usage: address-check.ts <mad dir> <tgrSSCCC.zip> [radius]");
const R = Number(radiusS ?? 30);

// ---- TIGER 1999: RT1 (FENAME 20–49, FRADDL…TOADDR 59–102, end points) + RT2 shape.
const unzip = (pat: string) =>
  execFileSync("unzip", ["-p", zip, pat], { maxBuffer: 1 << 30 })
    .toString("latin1")
    .split(/\r?\n/);
const rt1 = unzip("*.RT1");
const rt2 = unzip("*.RT2");
const shape = new Map<string, string[]>();
for (const l of rt2) {
  if (l.length < 208) continue;
  const t = l.slice(5, 15).trim();
  const a = shape.get(t) ?? [];
  a[Number(l.slice(15, 18))] = l;
  shape.set(t, a);
}
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const num = (s: string): number | null => (/^\s*\d+\s*$/.test(s) ? Number(s) : null);
interface TChain {
  pts: number[][];
  l: [number, number] | null;
  r: [number, number] | null;
}
const chains: TChain[] = [];
const box = [Infinity, Infinity, -Infinity, -Infinity];
const segs = new Map<string, Array<[number, number, number, number, string, number]>>();
let lat0 = 0;
{
  const tmp: Array<[number[][], string, TChain]> = [];
  for (const l of rt1) {
    if (l.length < 228 || !l.slice(55, 58).startsWith("A")) continue;
    const pts: number[][] = [[Number(l.slice(190, 200)) / 1e6, Number(l.slice(200, 209)) / 1e6]];
    for (const r of shape.get(l.slice(5, 15).trim()) ?? []) {
      if (!r) continue;
      for (let k = 0; k < 10; k++) {
        const lo = Number(r.slice(18 + 19 * k, 28 + 19 * k));
        const la = Number(r.slice(28 + 19 * k, 37 + 19 * k));
        if (lo === 0 && la === 0) break;
        pts.push([lo / 1e6, la / 1e6]);
      }
    }
    pts.push([Number(l.slice(209, 219)) / 1e6, Number(l.slice(219, 228)) / 1e6]);
    const side = (a: string, b: string): [number, number] | null => {
      const x = num(a);
      const y = num(b);
      return x !== null && y !== null ? [x, y] : null;
    };
    const c: TChain = {
      pts,
      l: side(l.slice(58, 69), l.slice(69, 80)),
      r: side(l.slice(80, 91), l.slice(91, 102)),
    };
    for (const [x, y] of pts) {
      box[0] = Math.min(box[0] ?? 0, x ?? 0);
      box[1] = Math.min(box[1] ?? 0, y ?? 0);
      box[2] = Math.max(box[2] ?? 0, x ?? 0);
      box[3] = Math.max(box[3] ?? 0, y ?? 0);
    }
    tmp.push([pts, l.slice(19, 49), c]);
  }
  lat0 = (((box[1] ?? 0) + (box[3] ?? 0)) / 2) * (Math.PI / 180);
  for (const [, , c] of tmp) chains.push(c);
  const mx0 = 111320 * Math.cos(lat0);
  for (let ci = 0; ci < tmp.length; ci++) {
    const [pts, name] = tmp[ci] ?? [[], ""];
    const nm = norm(name);
    for (let i = 1; i < pts.length; i++) {
      const x0 = (pts[i - 1]?.[0] ?? 0) * mx0;
      const y0 = (pts[i - 1]?.[1] ?? 0) * 110574;
      const x1 = (pts[i]?.[0] ?? 0) * mx0;
      const y1 = (pts[i]?.[1] ?? 0) * 110574;
      for (
        let gx = Math.floor(Math.min(x0, x1) / 50);
        gx <= Math.floor(Math.max(x0, x1) / 50);
        gx++
      )
        for (
          let gy = Math.floor(Math.min(y0, y1) / 50);
          gy <= Math.floor(Math.max(y0, y1) / 50);
          gy++
        ) {
          const k = `${String(gx)},${String(gy)}`;
          const a = segs.get(k) ?? [];
          a.push([x0, y0, x1, y1, nm, ci]);
          segs.set(k, a);
        }
    }
  }
}
const mx = 111320 * Math.cos(lat0);
const my = 110574;

// ---- Expedia 98.
const hd = readFileSync(join(dir, "USS_HD.mad"));
const hdd = readDirectory(hd.subarray(0, 0x10000));
const H = (n: string) => {
  const s = stream(hdd, n);
  return hd.subarray(s.offset, s.offset + s.size);
};
const fd = openSync(join(dir, "USS_CD.mad"), "r");
const rd = (o: number, n: number) => {
  const b = new Uint8Array(n);
  let got = 0;
  while (got < n) got += readSync(fd, b, got, n - got, o + got);
  return b;
};
const cdd = readDirectory(rd(0, 0x10000));
const levels = readLevels97(H("GeoFaceScale"));
const l9 = levels[9];
if (!l9) throw new Error("no level 9");
const L = stream(cdd, "GeoStreetFindLookup");
const S = stream(cdd, "GeoStreetFind");
const lk = readStreetFindLookup97(rd(L.offset, L.size), S.size);
const sf = rd(S.offset, S.size);
const G = stream(cdd, "GeoGemGrid");
const gl = readLookup(H("GeoGemLookup"));
const kinds = readDrawKinds(H("GeoDraw"));
const tables = readTables97(rd(G.offset, 0x40000)).tables;

const inBox = new Map<number, boolean>();
const wanted = (cell: number) => {
  let w = inBox.get(cell);
  if (w === undefined) {
    const [lon, lat] = toLonLat97(placeCell(levels, cell), 512, 512);
    w =
      lon >= (box[0] ?? 0) && lon <= (box[2] ?? 0) && lat >= (box[1] ?? 0) && lat <= (box[3] ?? 0);
    inBox.set(cell, w);
  }
  return w;
};
const byCell = new Map<number, Array<{ r: AddressRun97; name: string }>>();
for (let i = 0; i < lk.streets.names.length; i++) {
  const o = lk.streets.offset[i] ?? 0;
  for (const r of readStreetFindChunk97(sf.subarray(o, o + (lk.streets.length[i] ?? 0)))) {
    if (r.cell < l9.first || r.cell > l9.last || !wanted(r.cell)) continue;
    const a = byCell.get(r.cell) ?? [];
    a.push({ r, name: lk.streets.names[i] ?? "" });
    byCell.set(r.cell, a);
  }
}

// Road parts no run covers: is the TIGER road nearest their middle vertex named?
let bare = 0;
let bareNear = 0;
let bareNamed = 0;
for (const [cell, b] of gl.cells) {
  if (cell < l9.first || !wanted(cell)) continue;
  const covered = new Set(
    (byCell.get(cell) ?? []).map(({ r }) => `${String(r.geometry)}/${String(r.part)}`),
  );
  const keys = new Map(lk.geometries.map((q, i) => [`${String(q.object)}/${String(q.sub)}`, i]));
  const place = placeCell(levels, cell);
  const g = readGeometryCell97(tables, kinds, rd(G.offset + b.offset, b.size));
  const seen = new Map<number, number>();
  for (const p of g.parts) {
    const gi = keys.get(`${String(p.object)}/${String(p.sub)}`);
    if (gi === undefined) continue;
    const pi = seen.get(gi) ?? 0;
    seen.set(gi, pi + 1);
    if (covered.has(`${String(gi)}/${String(pi)}`) || p.xy.length < 4) continue;
    const k = (p.xy.length >> 2) * 2;
    const [lon, lat] = toLonLat97(place, p.xy[k] ?? 0, p.xy[k + 1] ?? 0);
    const x = lon * mx;
    const y = lat * my;
    let bestD = R;
    let bestName: string | null = null;
    for (let gx = Math.floor((x - R) / 50); gx <= Math.floor((x + R) / 50); gx++)
      for (let gy = Math.floor((y - R) / 50); gy <= Math.floor((y + R) / 50); gy++)
        for (const [x0, y0, x1, y1, nm] of segs.get(`${String(gx)},${String(gy)}`) ?? []) {
          const vx = x1 - x0;
          const vy = y1 - y0;
          const t = Math.max(
            0,
            Math.min(1, ((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy || 1)),
          );
          const d = Math.hypot(x - x0 - t * vx, y - y0 - t * vy);
          if (d <= bestD) {
            bestD = d;
            bestName = nm;
          }
        }
    bare++;
    if (bestName === null) continue;
    bareNear++;
    if (bestName !== "") bareNamed++;
  }
}

let runs = 0;
let numbered = 0;
let inCounty = 0;
let matched = 0;
let rightN = 0;
let leftN = 0;
let sameWay = 0;
let sameWayN = 0;
let overlap = 0;
let overlapN = 0;
for (const [cell, list] of byCell) {
  const b = gl.cells.get(cell);
  if (!b) continue;
  const place = placeCell(levels, cell);
  const g = readGeometryCell97(tables, kinds, rd(G.offset + b.offset, b.size));
  const parts = new Map<string, Int32Array[]>();
  for (const p of g.parts) {
    const k = `${String(p.object)}/${String(p.sub)}`;
    const a = parts.get(k) ?? [];
    a.push(p.xy);
    parts.set(k, a);
  }
  for (const { r, name } of list) {
    runs++;
    if (!r.numbered) continue;
    numbered++;
    const geo = lk.geometries[r.geometry];
    const xy = geo ? parts.get(`${String(geo.object)}/${String(geo.sub)}`)?.[r.part] : undefined;
    if (!xy || r.first + r.count > xy.length / 2) continue;
    const pts: number[][] = [];
    for (let k = r.first; k < r.first + r.count; k++) {
      const [lon, lat] = toLonLat97(place, xy[2 * k] ?? 0, xy[2 * k + 1] ?? 0);
      pts.push([lon * mx, lat * my]);
    }
    // The run's middle segment, and its midpoint.
    const m = Math.max(0, (pts.length >> 1) - 1);
    const p0 = pts[m] ?? [0, 0];
    const p1 = pts[m + 1] ?? p0;
    const x = ((p0[0] ?? 0) + (p1[0] ?? 0)) / 2;
    const y = ((p0[1] ?? 0) + (p1[1] ?? 0)) / 2;
    const nm = norm(name);
    let best: [number, number, number, number, string, number] | null = null;
    let bestD = R;
    let any = false;
    for (let gx = Math.floor((x - R) / 50); gx <= Math.floor((x + R) / 50); gx++)
      for (let gy = Math.floor((y - R) / 50); gy <= Math.floor((y + R) / 50); gy++)
        for (const s of segs.get(`${String(gx)},${String(gy)}`) ?? []) {
          const [x0, y0, x1, y1] = s;
          const vx = x1 - x0;
          const vy = y1 - y0;
          const t = Math.max(
            0,
            Math.min(1, ((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy || 1)),
          );
          const d = Math.hypot(x - x0 - t * vx, y - y0 - t * vy);
          if (d > R) continue;
          if (s[4] !== "") any = true;
          if (s[4] === nm && d <= bestD) {
            bestD = d;
            best = s;
          }
        }
    if (!any) continue;
    inCounty++;
    if (!best) continue;
    matched++;
    const c = chains[best[5]];
    if (!c) continue;
    const same =
      ((p1[0] ?? 0) - (p0[0] ?? 0)) * (best[2] - best[0]) +
        ((p1[1] ?? 0) - (p0[1] ?? 0)) * (best[3] - best[1]) >=
      0;
    // TIGER's sides as seen along the run's vertex order.
    const left = same ? c.l : c.r;
    const right = same ? c.r : c.l;
    if (left && right && left[0] % 2 !== right[0] % 2) {
      if (r.a.from % 2 === right[0] % 2) rightN++;
      else leftN++;
    }
    // Side 0 taken as the right, side 1 as the left.
    const ov = (s: { from: number; to: number }, t: [number, number] | null) =>
      t !== null &&
      Math.min(s.from, s.to) <= Math.max(t[0], t[1]) &&
      Math.max(s.from, s.to) >= Math.min(t[0], t[1]);
    if (right || left) {
      overlapN++;
      if ((right && ov(r.a, right)) || (left && ov(r.b, left))) overlap++;
    }
    const t = right ?? left;
    if (t && t[0] !== t[1] && r.a.from !== r.a.to) {
      sameWayN++;
      const tRise = same ? t[1] > t[0] : t[0] > t[1];
      if (r.a.to > r.a.from === tRise) sameWay++;
    }
  }
}
const pc = (a: number, b: number) =>
  `${String(a)}/${String(b)} (${b ? ((100 * a) / b).toFixed(1) : "-"}%)`;
console.log(`${zip}: radius ${String(R)} m`);
console.log(`  runs in cells over the county ${String(runs)}, with numbers ${String(numbered)}`);
console.log(
  `  within ${String(R)} m of a named TIGER road ${String(inCounty)}; of a TIGER road of the same name ${pc(matched, inCounty)}`,
);
console.log(
  `  side 0 has the parity of the right side (vertex order) ${pc(rightN, rightN + leftN)}`,
);
console.log(`  numbers rise the same way as TIGER's ${pc(sameWay, sameWayN)}`);
console.log(`  a side's range overlaps TIGER's on that side ${pc(overlap, overlapN)}`);
console.log(
  `  road parts with no run ${String(bare)}; within ${String(R)} m of a TIGER road ${String(bareNear)}, which is named ${pc(bareNamed, bareNear)}`,
);
