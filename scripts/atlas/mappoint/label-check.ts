// scripts/atlas/mappoint/label-check.ts — measure the street-label link
// against open data, as a match rate.
//
//   bun scripts/atlas/mappoint/label-check.ts <dir> <prefix> <lcid> <lon> <lat> nwb <nwb.json> [radius]
//   bun scripts/atlas/mappoint/label-check.ts <dir> <prefix> <lcid> <lon> <lat> tiger <TGRsscccc base> [radius]
//
// For Automap 1996 use prefix USS and lcid -, with tiger or tiger94 <Atlas 1994 ISO>.
// For the level-9 cell holding (lon, lat): each GeoTag label group's
// references are part indices inside the geometry GeoTagDirType names for
// the group, (object, sub). A reference matches when an open-data road of
// the same normalised name (NWB `sttNaam`, or TIGER's FENAME: MapPoint 2004+
// US labels are base names) lies within `radius` metres (default 30) of the
// part's middle vertex. Prints, per group, that geometry's object name and
// match rate, and as a control the best rate any other geometry of the cell
// gives the same references.
import { openSync, readFileSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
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
  readTagDirType,
  readTypes,
  stream,
  toLonLat,
  readLevels97,
  readDrawKinds,
  readGeometryCell96,
  readObjectCell97,
  readTagDirType97,
  readLabelCell97,
  toLonLat97,
  type MadDirectory,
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
const automap = cdd.tag === "MOBB - Version 2.0";
const levels = (automap ? readLevels97 : readLevels)(any("GeoFaceScale"));
const level = levels[9];
if (!level) throw new Error("no level 9");
const cell = cellAt(level, Number(lonS), Number(latS));
const place = placeCell(levels, cell);
const gem = stream(cdd, "GeoGemGrid");
const gemBlock = readLookup(any("GeoGemLookup")).cells.get(cell);
if (!gemBlock) throw new Error(`no geometry in cell ${String(cell)}`);
const bytes = rd(gem.offset + gemBlock.offset, gemBlock.size);
const unpack = (b: Uint8Array) => (b.length > 0x8000 ? b : inflateRawSync(b));
const cell9 = automap
  ? readGeometryCell96(readDrawKinds(any("GeoDraw"), 31), unpack(bytes))
  : readGeometryCell(readCodebook(rd(gem.offset, 0x40000)), readTypes(any("PDCAttribute")), bytes);
const tagGrid = any("GeoTag");
const tagBlock = readLookup(any("GeoTagLookup")).cells.get(cell);
if (!tagBlock) throw new Error(`no labels in cell ${String(cell)}`);
const tags = tagGrid.subarray(tagBlock.offset, tagBlock.offset + tagBlock.size);
const groups = automap ? readLabelCell97(unpack(tags)) : readLabelCell(readCodebook(tagGrid), tags);
const suffix = automap ? "" : lcid;
const objGrid = any(`GeoObjGrid${suffix}`);
const objLookup = readLookup(any(`GeoObjLookup${suffix}`));
const objCb = automap ? undefined : readCodebook(objGrid);
const objCache = new Map<number, { name: string }[]>();
const objectName = (c: number, s: number) => {
  let rows = objCache.get(c);
  if (!rows) {
    const b = objLookup.cells.get(c);
    if (!b) return "?";
    const bytes = objGrid.subarray(b.offset, b.offset + b.size);
    rows = objCb ? readObjectCell(objCb, bytes) : readObjectCell97(unpack(bytes), 2);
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
} else if (source === "tiger94") {
  const { tigerFilesFromIso } = await import("../tiger/iso-files.ts");
  const { openStreetStore } = await import("../../../apps/atlas/tiger/streets.ts");
  const files = await tigerFilesFromIso(readFileSync(sourcePath));
  const store = await openStreetStore(files.streets, files.classes);
  // Include nearby home tiles on every side of the control cell (US level 9).
  for (
    let tx = Math.floor(Number(lonS) / 0.05) - 6;
    tx <= Math.floor(Number(lonS) / 0.05) + 6;
    tx++
  ) {
    for (
      let ty = Math.floor(Number(latS) / 0.05) - 4;
      ty <= Math.floor(Number(latS) / 0.05) + 4;
      ty++
    ) {
      const tile = store.find(tx, ty);
      if (tile < 0) continue;
      const g = await store.geometry(tile);
      const names = await store.names(tile);
      for (const [i, name] of names.primary.entries()) {
        if (!name) continue;
        const pts: number[][] = [];
        for (let k = g.starts[i] ?? 0; k < (g.starts[i + 1] ?? 0); k++)
          pts.push([(g.coords[2 * k] ?? 0) / 1e6, (g.coords[2 * k + 1] ?? 0) / 1e6]);
        addLine(pts, name.name);
      }
    }
  }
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

const table = (automap ? readTagDirType97 : readTagDirType)(any("GeoTagDirType")).groups;
const byGeometry = new Map<string, Part[]>();
for (const p of cell9.parts) {
  const k = `${String(p.object)}/${String(p.sub)}`;
  const a = byGeometry.get(k) ?? [];
  a.push(p);
  byGeometry.set(k, a);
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
  const score = (parts: Part[]) => {
    let hit = 0;
    let total = 0;
    for (const l of labels)
      for (const r of l.refs) {
        total++;
        const p = parts[r];
        if (!p) continue;
        const m = Math.floor(p.xy.length / 4);
        const [lo, la] = (automap ? toLonLat97 : toLonLat)(
          place,
          p.xy[2 * m] ?? 0,
          p.xy[2 * m + 1] ?? 0,
        );
        if (near(lo, la, norm(l.text))) hit++;
      }
    return { rate: total ? hit / total : 0, total };
  };
  const t = table[g.group];
  if (!t) throw new Error(`label group ${String(g.group)} is past GeoTagDirType's table`);
  const key = `${String(t.object)}/${String(t.sub)}`;
  const own = score(byGeometry.get(key) ?? []);
  let other = 0;
  for (const [k, parts] of byGeometry) if (k !== key) other = Math.max(other, score(parts).rate);
  console.log(
    `  group ${String(g.group)} → ${key} ${objectName(t.object, t.sub)}: ${String(labels.length)} labels, ${String(own.total)} refs, ${(own.rate * 100).toFixed(1)}%; best other geometry ${(other * 100).toFixed(1)}%`,
  );
}
