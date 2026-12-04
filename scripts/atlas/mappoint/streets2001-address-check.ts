// Check the US name/piece cursor to exhaustion, retaining the Middletown cell only.
import { assembleCounty } from "../tiger/county.ts";
import { ctFiles } from "../tiger/fixture.ts";
import { usAddresses } from "./us-addresses.ts";
import { modernCells, openModernStreams } from "./modern.ts";
import { toLonLat97 } from "./mad.ts";

const dir = process.argv[2];
if (!dir) throw new Error("usage: streets2001-address-check.ts <USA MAD directory>");
const [cell] = modernCells(dir, "USA", "0409", [-72.655, 41.55, -72.655, 41.55], 0x1f46);
if (!cell) throw new Error("Middletown cell missing");
const key = (object: number, sub: number, part: number) => [object, sub, part].join("/");
const normalize = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");
const roads = new Map(cell.roads.map((r) => [key(r.object, r.sub, r.index), r]));
const { chains } = assembleCounty(ctFiles(2000), 2000, "09", "007");
const byName = new Map<string, typeof chains>();
for (const c of chains) {
  if (!c.cfcc.startsWith("A") || !c.primary) continue;
  const name = normalize(c.primary.name);
  const list = byName.get(name) ?? [];
  list.push(c);
  byName.set(name, list);
}
type Point = [number, number];
const mx = 111320 * Math.cos((41.55 * Math.PI) / 180),
  my = 110574;
function closest(name: string, a: Point, b: Point) {
  const ux = (b[0] - a[0]) * mx,
    uy = (b[1] - a[1]) * my;
  if (!ux && !uy) return;
  let best = 30;
  let match: { chain: (typeof chains)[number]; forward: boolean } | undefined;
  for (const chain of byName.get(name) ?? []) {
    for (let i = 1; i < chain.pts.length; i++) {
      const p = chain.pts[i - 1],
        q = chain.pts[i];
      if (!p || !q) throw new Error("missing TIGER point");
      const dx = ((q[0] - p[0]) * mx) / 1e6,
        dy = ((q[1] - p[1]) * my) / 1e6;
      if (!dx && !dy) continue;
      const rx = ((a[0] + b[0]) / 2 - p[0] / 1e6) * mx,
        ry = ((a[1] + b[1]) / 2 - p[1] / 1e6) * my;
      const t = Math.min(1, Math.max(0, (rx * dx + ry * dy) / (dx * dx + dy * dy)));
      const distance = Math.hypot(rx - t * dx, ry - t * dy);
      if (distance < best) {
        best = distance;
        match = { chain, forward: ux * dx + uy * dy > 0 };
      }
    }
  }
  return match;
}
const index = usAddresses(openModernStreams(dir, "USA", 0x1f46));
const counts = {
  runs: 0,
  fit: 0,
  numbered: 0,
  labelMatch: 0,
  nextPartLabelMatch: 0,
  tigerMatch: 0,
  sides: 0,
  parityMatch: 0,
};
for (const { name, geometry, row } of index.runs((c) => c === cell.cell)) {
  counts.runs++;
  const g = index.country.geometries[geometry];
  if (!g) throw new Error("missing geometry");
  const r = roads.get(key(g.object, g.sub, row.part));
  if (!r || row.count < 2 || row.first + row.count > r.xy.length / 2) continue;
  counts.fit++;
  const base = normalize(name);
  if (r.labels.some((l) => normalize(l.text) === base)) counts.labelMatch++;
  const next = roads.get(key(g.object, g.sub, row.part + 1));
  if (next?.labels.some((l) => normalize(l.text) === base)) counts.nextPartLabelMatch++;
  if (!(row.a.from || row.a.to || row.b.from || row.b.to)) continue;
  counts.numbered++;
  const mid = row.first + Math.floor((row.count - 2) / 2);
  const point = (i: number): Point =>
    toLonLat97(cell.place, r.xy[2 * i] ?? 0, r.xy[2 * i + 1] ?? 0);
  const match = closest(base, point(mid), point(mid + 1));
  if (!match) continue;
  counts.tigerMatch++;
  for (const [side, range] of [
    [match.forward ? "L" : "R", row.a],
    [match.forward ? "R" : "L", row.b],
  ] as const) {
    if (!range.from || !range.to || range.from % 2 !== range.to % 2) continue;
    const aligned = match.chain.ranges.find((r) => r.side === side),
      other = match.chain.ranges.find((r) => r.side !== side);
    if (
      !aligned ||
      !other ||
      aligned.from % 2 !== aligned.to % 2 ||
      other.from % 2 !== other.to % 2 ||
      aligned.from % 2 === other.from % 2
    )
      continue;
    counts.sides++;
    if (range.from % 2 === aligned.from % 2) counts.parityMatch++;
  }
}
console.log(cell.cell, counts);
