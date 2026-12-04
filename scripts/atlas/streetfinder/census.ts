// Independent street-name and geometry control against a period Census county.
// bun census.ts <ANA_CA stem or MNT file> <directory with TGR06059.RT1 and RT2> <1999|2002> [county FIPS] [exact Etak primary label] [Census CFCC prefix, default A]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readRecords } from "../tiger/reader.ts";
import { readMap, readMnt, type Vertex } from "./read.ts";

const [metro, county, vintage, fips = "06059", controlLabel, cfcc = "A"] = process.argv.slice(2);
const year = Number(vintage);
if (!metro || !county || (year !== 1999 && year !== 2002))
  throw new Error("Expected metro stem, county directory and year");
if (!/^\d{5}$/.test(fips)) throw new Error("Expected five-digit county FIPS");
if (!/^[A-Z][0-9]{0,2}$/.test(cfcc)) throw new Error("Expected Census CFCC prefix");
const stem = join(county, "TGR" + fips + ".RT");
const shapes = readRecords(readFileSync(stem + "2", "latin1"), "2", year, stem + "2");
const intermediate = new Map<number, [number, number][]>();
for (const s of shapes.sort((a, b) => a.seq - b.seq)) {
  const points = intermediate.get(s.tlid) ?? [];
  points.push(...s.pts);
  intermediate.set(s.tlid, points);
}
const features = new Map<string, [number, number][][]>();
for (const r of readRecords(readFileSync(stem + "1", "latin1"), "1", year, stem + "1")) {
  if (!r.cfcc.startsWith(cfcc) || !r.name) continue;
  const name = [r.dirp, r.name, r.type, r.dirs].filter(Boolean).join(" ").toUpperCase();
  const rows = features.get(name) ?? [];
  rows.push([r.from, ...(intermediate.get(r.tlid) ?? []), r.to]);
  features.set(name, rows);
}
const distances: number[] = [];
let named = 0;
const compare: Vertex = (label, lon, lat) => {
  if (
    !label.trim() ||
    (controlLabel && label.trim().toUpperCase() !== controlLabel.trim().toUpperCase())
  )
    return;
  named++;
  const lines = features.get(label.trim().toUpperCase());
  if (!lines) return;
  let best = Infinity;
  const east = 111195 * Math.cos((lat * Math.PI) / 180);
  for (const line of lines) {
    let a = line[0];
    for (const b of line.slice(1)) {
      if (!a) throw new Error("Missing start");
      const x = (a[0] / 1e6 - lon) * east,
        y = (a[1] / 1e6 - lat) * 111195;
      const dx = ((b[0] - a[0]) * east) / 1e6,
        dy = ((b[1] - a[1]) * 111195) / 1e6;
      const length2 = dx * dx + dy * dy;
      const t = length2 ? Math.max(0, Math.min(1, -(x * dx + y * dy) / length2)) : 0;
      best = Math.min(best, Math.hypot(x + t * dx, y + t * dy));
      a = b;
    }
  }
  distances.push(best);
};
if (metro.toLowerCase().endsWith(".mnt")) readMnt(readFileSync(metro), compare);
else readMap(readFileSync(metro + ".MAP"), readFileSync(metro + ".ANN"), compare);

distances.sort((a, b) => a - b);
console.log({
  year,
  fips,
  controlLabel,
  cfcc,
  named,
  matched: distances.length,
  within100m: distances.filter((d) => d <= 100).length,
  p50: distances[Math.floor(distances.length * 0.5)] ?? null,
  p90: distances[Math.floor(distances.length * 0.9)] ?? null,
});
