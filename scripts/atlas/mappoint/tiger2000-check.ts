// Compare the 2001 product's level-9 road vertices to TIGER/Line 2000.
// Both windows are inside Middlesex County. Print aggregate measurements only.
import { connectivity } from "../nhpn/measure.ts";
import { assembleCounty } from "../tiger/county.ts";
import { ctFiles } from "../tiger/fixture.ts";
import { modernCells, type Bounds } from "./modern.ts";
import { toLonLat97 } from "./mad.ts";

const dir = process.argv[2];
if (!dir) throw new Error("usage: tiger2000-check.ts <directory containing USA_{CD,HD}.mad>");
const { chains } = assembleCounty(ctFiles(2000), 2000, "09", "007");
const normalize = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");
const windows: Record<string, Bounds> = {
  Middletown: [-72.68, 41.53, -72.63, 41.57],
  Essex: [-72.41, 41.33, -72.37, 41.37],
};
for (const [town, box] of Object.entries(windows)) {
  const mx = 111320 * Math.cos((((box[1] + box[3]) / 2) * Math.PI) / 180);
  const my = 110574;
  // Include a halo for both the unshifted measurement and the eastward control.
  const segments: [number, number, number, number, string][] = [];
  for (const c of chains) {
    if (!c.cfcc.startsWith("A")) continue;
    for (let i = 1; i < c.pts.length; i++) {
      const a = c.pts[i - 1],
        b = c.pts[i];
      if (!a || !b) throw new Error("missing TIGER point");
      const x = a[0] / 1e6,
        y = a[1] / 1e6,
        xx = b[0] / 1e6,
        yy = b[1] / 1e6;
      if (
        Math.max(x, xx) < box[0] - 0.01 ||
        Math.min(x, xx) > box[2] + 0.01 ||
        Math.max(y, yy) < box[1] - 0.01 ||
        Math.min(y, yy) > box[3] + 0.01
      )
        continue;
      segments.push([
        x * mx,
        y * my,
        (xx - x) * mx,
        (yy - y) * my,
        normalize(c.primary?.name ?? ""),
      ]);
    }
  }
  function nearest(x: number, y: number, name?: string) {
    let best = Infinity;
    for (const [a, b, dx, dy, street] of segments) {
      if (name !== undefined && name !== street) continue;
      const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, (x - a - t * dx) ** 2 + (y - b - t * dy) ** 2);
    }
    return Math.sqrt(best);
  }
  const distances: number[] = [],
    shifted: number[] = [];
  const links: { link: { line: [number, number][] } }[] = [];
  let named = 0,
    matched = 0,
    shiftedMatch = 0;
  for (const c of modernCells(dir, "USA", "0409", box, 0x1f46))
    for (const road of c.roads) {
      if (road.group === undefined) continue;
      const mid = 2 * Math.floor(road.xy.length / 4);
      const [lon, lat] = toLonLat97(c.place, road.xy[mid] ?? 0, road.xy[mid + 1] ?? 0);
      if (lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3]) {
        for (const label of road.labels) {
          if (Array.from(label.text).some((c) => c.charCodeAt(0) < 32)) continue;
          const name = normalize(label.text);
          if (!name) continue;
          named++;
          if (nearest(lon * mx, lat * my, name) <= 30) matched++;
          if (nearest(lon * mx + 100, lat * my, name) <= 30) shiftedMatch++;
        }
      }
      const line: [number, number][] = [];
      for (let i = 0; i < road.xy.length; i += 2) {
        const [x, y] = toLonLat97(c.place, road.xy[i] ?? 0, road.xy[i + 1] ?? 0);
        line.push([x, y]);
        if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
        distances.push(nearest(x * mx, y * my));
        shifted.push(nearest(x * mx + 100, y * my));
      }
      links.push({ link: { line } });
    }
  console.log(town, "endpoint connectivity in whole intersecting cells", connectivity(links));
  console.log(
    town,
    named,
    "label references,",
    matched,
    "same name within 30 m,",
    shiftedMatch,
    "after 100 m east",
  );
  for (const [sample, values] of [
    ["source", distances],
    ["100 m east", shifted],
  ] as const) {
    values.sort((a, b) => a - b);
    if (!values.length || !segments.length) throw new Error("empty comparison window");
    const median =
      ((values[Math.floor((values.length - 1) / 2)] ?? 0) +
        (values[Math.floor(values.length / 2)] ?? 0)) /
      2;
    console.log(
      town,
      sample,
      values.length,
      "vertices, median metres",
      median.toFixed(2),
      "within 5 m",
      values.filter((x) => x <= 5).length,
    );
  }
}
