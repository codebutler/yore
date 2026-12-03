// bun scripts/atlas/mappoint/nwb-address-check.ts <EUR MAD dir> <NWB GeoJSON> w s e n
// Input is PDOK's nwbwegen:wegvakken WFS GetFeature, in WGS84 lon/lat.
// Compare at the middle segment of each numbered run. Normalize NWB's
// left and right to the MapPoint vertex order using the segment dot product.
import { readFileSync } from "node:fs";
import { countryAddresses } from "./europe-address.ts";
import { modernCells, openModernStreams, type Bounds } from "./modern.ts";
import { toLonLat } from "./mad.ts";

type XY = [number, number];
type Pair = [number, number];
type Segment = { a: XY; b: XY; left: Pair; right: Pair };
interface NWB {
  properties: {
    sttNaam: string;
    eHnrLnks?: number;
    lHnrLnks?: number;
    eHnrRhts?: number;
    lHnrRhts?: number;
  };
  geometry: { type: "MultiLineString"; coordinates: XY[][] };
}
const [dir, file, ...coords] = process.argv.slice(2);
if (!dir || !file || coords.length !== 4)
  throw new Error("Expected EUR directory, NWB GeoJSON and w s e n");
const box = coords.map(Number) as Bounds;
const src = JSON.parse(readFileSync(file, "utf8")) as { features: NWB[]; numberMatched: number };
if (src.features.length !== src.numberMatched) throw new Error("Incomplete NWB sample");
const index = new Map<string, Segment[]>();
for (const f of src.features) {
  const p = f.properties,
    key = p.sttNaam.toLowerCase(),
    segs = index.get(key) ?? [];
  index.set(key, segs);
  for (const line of f.geometry.coordinates)
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i];
      if (a && b)
        segs.push({
          a,
          b,
          left: [p.eHnrLnks ?? 0, p.lHnrLnks ?? 0],
          right: [p.eHnrRhts ?? 0, p.lHnrRhts ?? 0],
        });
    }
}
const cells = new Map(
  [...modernCells(dir, "EUR", "0809", box)].map((c) => [
    c.cell,
    { place: c.place, roads: new Map(c.roads.map((r) => [[r.object, r.sub, r.index].join(), r])) },
  ]),
);
const stats = {
  numbered: 0,
  matched: 0,
  ranges: 0,
  overlap: 0,
  comparable: 0,
  parity: 0,
  discriminating: 0,
  correctSide: 0,
};
const mx = 111320 * Math.cos((box[1] * Math.PI) / 180),
  my = 110574;
for (const { cell, geometry, row } of countryAddresses(openModernStreams(dir, "EUR"), "00b0").runs(
  (c) => cells.has(c),
)) {
  if (!(row.left.from || row.left.to || row.right.from || row.right.to)) continue;
  const c = cells.get(cell),
    r = c?.roads.get([geometry.object, geometry.sub, row.part].join());
  if (!c || !r || row.count < 2 || row.first + row.count > r.xy.length / 2) continue;
  const i = 2 * (row.first + Math.floor((row.count - 1) / 2));
  const [x, y] = toLonLat(c.place, r.xy[i] ?? 0, r.xy[i + 1] ?? 0),
    [u, v] = toLonLat(c.place, r.xy[i + 2] ?? 0, r.xy[i + 3] ?? 0);
  const px = (x + u) / 2,
    py = (y + v) / 2,
    dx = (u - x) * mx,
    dy = (v - y) * my;
  if (px < box[0] || px >= box[2] || py < box[1] || py >= box[3] || (!dx && !dy)) continue;
  stats.numbered++;
  let best = 30,
    hit: Segment | undefined,
    forward = false;
  for (const label of r.labels)
    for (const s of index.get(label.text.toLowerCase()) ?? []) {
      const ex = (s.b[0] - s.a[0]) * mx,
        ey = (s.b[1] - s.a[1]) * my,
        vx = (px - s.a[0]) * mx,
        vy = (py - s.a[1]) * my;
      if (!ex && !ey) continue;
      const t = Math.max(0, Math.min(1, (vx * ex + vy * ey) / (ex * ex + ey * ey))),
        d = Math.hypot(vx - ex * t, vy - ey * t);
      if (d < best) {
        best = d;
        hit = s;
        forward = dx * ex + dy * ey > 0;
      }
    }
  if (!hit) continue;
  stats.matched++;
  for (const side of ["left", "right"] as const) {
    const left = (side === "left") === forward,
      actual = left ? hit.left : hit.right,
      opposite = left ? hit.right : hit.left;
    const { from, to } = row[side];
    if (!from || !to || !actual.every(Boolean)) continue;
    stats.ranges++;
    if (Math.min(from, to) <= Math.max(...actual) && Math.min(...actual) <= Math.max(from, to))
      stats.overlap++;
    if (from % 2 !== to % 2 || actual[0] % 2 !== actual[1] % 2) continue;
    stats.comparable++;
    const agrees = from % 2 === actual[0] % 2;
    if (agrees) stats.parity++;
    if (
      opposite.every(Boolean) &&
      opposite[0] % 2 === opposite[1] % 2 &&
      opposite[0] % 2 !== actual[0] % 2
    ) {
      stats.discriminating++;
      if (agrees) stats.correctSide++;
    }
  }
}
console.log(JSON.stringify({ sections: src.features.length, box, ...stats }));
