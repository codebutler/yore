// scripts/atlas/mappoint/label-check.ts — measure the street-label link
// against open data, as a match rate.
//
//   bun scripts/atlas/mappoint/label-check.ts <dir> <prefix> <lcid> <lon> <lat> nwb <nwb.json> [radius]
//   bun scripts/atlas/mappoint/label-check.ts <dir> <prefix> <lcid> <lon> <lat> tiger <TGRsscccc base> [radius]
//
// For the level-9 cell holding (lon, lat): every GeoTag label group is
// tried against every geometry of the cell. A label's references are taken
// as part indices inside that geometry, and a reference matches when an
// open-data road of the same normalised name (NWB `sttNaam`, or TIGER's
// FENAME: MapPoint 2004+ US labels are base names) lies within `radius`
// metres (default 30) of the part's middle vertex. Prints, per group, the
// best geometry's object name, its match rate and the runner-up's.
import { openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import {
  cellAt,
  placeCell,
  readCodebook,
  readDirectory,
  readGeometryCell,
  readLabelCell,
  readLevels,
  readLookup,
  readObjectCell,
  readTypes,
  stream,
  toLonLat,
  type MadDirectory,
  type ObjectRow,
  type Part,
} from "./mad.ts";

const [dir, prefix, lcid, lonS, latS, source, sourcePath, radiusS] = process.argv.slice(2);
if (!dir || !prefix || !lcid || !lonS || !latS || !source || !sourcePath)
  throw new Error(
    "usage: label-check.ts <dir> <prefix> <lcid> <lon> <lat> nwb|tiger <path> [radius]",
  );
const R = Number(radiusS ?? 30);
const cdPath = join(dir, `${prefix}_CD.mad`);
const hd = readFileSync(join(dir, `${prefix}_HD.mad`));
const fd = openSync(cdPath, "r");
const rd = (o: number, n: number) => {
  const b = new Uint8Array(n);
  readSync(fd, b, 0, n, o);
  return b;
};
const hdd: MadDirectory = readDirectory(hd.subarray(0, 0x10000));
const cdd = readDirectory(rd(0, 0x10000));
const any = (n: string): Uint8Array => {
  const c = cdd.streams.find((x) => x.name === n);
  if (c) return rd(c.offset, c.size);
  const h = stream(hdd, n);
  return hd.subarray(h.offset, h.offset + h.size);
};
const types = readTypes(any("PDCAttribute"));
const levels = readLevels(any("GeoFaceScale"));
const level = levels[9];
if (!level) throw new Error("no level 9");
const cell = cellAt(level, Number(lonS), Number(latS));
const place = placeCell(levels, cell);
const gem = stream(cdd, "GeoGemGrid");
const gemBlock = readLookup(any("GeoGemLookup")).cells.get(cell);
if (!gemBlock) throw new Error(`no geometry in cell ${String(cell)}`);
const cell9 = readGeometryCell(
  readCodebook(rd(gem.offset, 0x40000)),
  types,
  rd(gem.offset + gemBlock.offset, gemBlock.size),
);
const tagGrid = any("GeoTag");
const tagBlock = readLookup(any("GeoTagLookup")).cells.get(cell);
if (!tagBlock) throw new Error(`no labels in cell ${String(cell)}`);
const groups = readLabelCell(
  readCodebook(tagGrid),
  tagGrid.subarray(tagBlock.offset, tagBlock.offset + tagBlock.size),
);
const objGrid = any(`GeoObjGrid${lcid}`);
const objLookup = readLookup(any(`GeoObjLookup${lcid}`));
const objCb = readCodebook(objGrid);
const objCache = new Map<number, ObjectRow[]>();
const objectName = (c: number, s: number): string => {
  let rows = objCache.get(c);
  if (!rows) {
    const b = objLookup.cells.get(c);
    rows = b ? readObjectCell(objCb, objGrid.subarray(b.offset, b.offset + b.size)) : [];
    objCache.set(c, rows);
  }
  return rows[s]?.name ?? "?";
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]/g, "");
const lat0 = (Number(latS) * Math.PI) / 180;
const mx = 111320 * Math.cos(lat0);
const my = 110574;
const G = 50;
const index = new Map<string, Array<[number, number, number, number, string]>>();
function addLine(pts: number[][], name: string) {
  const nm = norm(name);
  if (!nm) return;
  for (let i = 1; i < pts.length; i++) {
    const x0 = (pts[i - 1]?.[0] ?? 0) * mx;
    const y0 = (pts[i - 1]?.[1] ?? 0) * my;
    const x1 = (pts[i]?.[0] ?? 0) * mx;
    const y1 = (pts[i]?.[1] ?? 0) * my;
    for (let gx = Math.floor(Math.min(x0, x1) / G); gx <= Math.floor(Math.max(x0, x1) / G); gx++)
      for (
        let gy = Math.floor(Math.min(y0, y1) / G);
        gy <= Math.floor(Math.max(y0, y1) / G);
        gy++
      ) {
        const k = `${String(gx)},${String(gy)}`;
        const a = index.get(k) ?? [];
        a.push([x0, y0, x1, y1, nm]);
        index.set(k, a);
      }
  }
}
if (source === "nwb") {
  const j: unknown = JSON.parse(readFileSync(sourcePath, "utf8"));
  const feats =
    (
      j as {
        features?: Array<{
          properties?: { sttNaam?: string | null };
          geometry?: { coordinates?: number[][][] };
        }>;
      }
    ).features ?? [];
  for (const f of feats)
    for (const l of f.geometry?.coordinates ?? []) addLine(l, f.properties?.sttNaam ?? "");
} else if (source === "tiger") {
  // TIGER/Line RT1 + RT2 (fixed width): base name FENAME (cols 20–49),
  // CFCC (56–58), from/to points (191–228) and RT2 shape points.
  const rt1 = readFileSync(`${sourcePath}.RT1`, "latin1").split(/\r?\n/);
  const rt2 = readFileSync(`${sourcePath}.RT2`, "latin1").split(/\r?\n/);
  const shape = new Map<string, string[]>();
  for (const l of rt2) {
    if (l.length < 208) continue;
    const t = l.slice(5, 15).trim();
    const a = shape.get(t) ?? [];
    a[Number(l.slice(15, 18))] = l;
    shape.set(t, a);
  }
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
    addLine(pts, l.slice(19, 49));
  }
} else throw new Error(`unknown source ${source}`);

function near(lon: number, lat: number, name: string): boolean {
  const x = lon * mx;
  const y = lat * my;
  for (let gx = Math.floor((x - R) / G); gx <= Math.floor((x + R) / G); gx++)
    for (let gy = Math.floor((y - R) / G); gy <= Math.floor((y + R) / G); gy++)
      for (const [x0, y0, x1, y1, nm] of index.get(`${String(gx)},${String(gy)}`) ?? []) {
        if (nm !== name) continue;
        const vx = x1 - x0;
        const vy = y1 - y0;
        const t = Math.max(
          0,
          Math.min(1, ((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy || 1)),
        );
        if (Math.hypot(x - x0 - t * vx, y - y0 - t * vy) <= R) return true;
      }
  return false;
}

const byGeometry = new Map<number, Part[]>();
for (const p of cell9.parts) {
  const a = byGeometry.get(p.geometry) ?? [];
  a.push(p);
  byGeometry.set(p.geometry, a);
}
console.log(
  `cell ${String(cell)}: ${String(cell9.parts.length)} parts, ${String(groups.length)} label groups; radius ${String(R)} m`,
);
for (const g of groups) {
  // Labels holding codes below 0x20 are shields (route markers), not street names.
  const labels = g.labels.filter(
    (l) =>
      !Array.from({ length: l.text.length }, (_, i) => l.text.charCodeAt(i)).some((c) => c < 0x20),
  );
  if (!labels.length) continue;
  const scores = [...byGeometry.values()].map((parts) => {
    let hit = 0;
    let total = 0;
    for (const l of labels)
      for (const r of l.refs) {
        total++;
        const p = parts[r];
        if (!p) continue;
        const m = Math.floor(p.xy.length / 4);
        const [lo, la] = toLonLat(place, p.xy[2 * m] ?? 0, p.xy[2 * m + 1] ?? 0);
        if (near(lo, la, norm(l.text))) hit++;
      }
    const first = parts[0];
    return {
      name: first ? objectName(first.object, first.sub) : "?",
      rate: total ? hit / total : 0,
      total,
    };
  });
  scores.sort((a, b) => b.rate - a.rate);
  const [best, next] = scores;
  console.log(
    `  group ${String(g.group)}: ${String(labels.length)} labels, ${String(best?.total ?? 0)} refs → ${best?.name ?? "?"} ${((best?.rate ?? 0) * 100).toFixed(1)}%; runner-up ${((next?.rate ?? 0) * 100).toFixed(1)}%`,
  );
}
