// The Microsoft Europe adapter. Keep only boundary parts on scratch disk. Interior
// chains can go straight to the tile writer. A cell edge is a clipping line,
// not evidence of a junction: join only an unambiguous pair of compatible
// ends from different cells at the shared cell-edge coordinate.
import { addressSections, indexEuropeRanges } from "./europe-ranges.ts";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { modernCells, type Bounds, type ModernRoad, type ModernVersion } from "./modern.ts";
import { rowWidth97, modernProjection } from "./mad.ts";

type Point = [number, number];
type Draw = "P" | "S" | "A" | "L" | "O";
interface Road {
  district: string;
  draw: Draw;
  names: string[];
  points: Point[];
  namePoint?: Point;
  ranges?: ReturnType<typeof addressSections>[number]["ranges"];
}
export interface EuropeTown {
  district: string;
  name: string;
  point: Point;
}
export const fixtureBounds: Bounds = [4.84, 52.07, 5.15, 52.4];
function draw(r: ModernRoad): Draw {
  const category = r.category.toLowerCase();
  if (category === "european motorway" || category.includes("primary road with limited access"))
    return "P";
  if (
    /highway without limited access|secondary road with limited access|primary road without limited access/.test(
      category,
    )
  )
    return "S";
  if (category.includes("major road")) return "A";
  if (category === "street" || /minor road|roundabout/.test(category)) return "L";
  return "O";
}
function inside([x, y]: Point, b: Bounds) {
  return x >= b[0] && y >= b[1] && x < b[2] && y < b[3];
}

export function* europeRoads(
  dir: string,
  work: string,
  town: (t: EuropeTown) => void,
  bbox?: Bounds,
  addresses = true,
  version: ModernVersion = 0x2711,
): Generator<Road> {
  const project = modernProjection(version);
  const db = new Database(join(work, "seams.sqlite"));
  try {
    const addressRuns = addresses ? indexEuropeRanges(db, dir, bbox) : undefined;
    db.run(
      "CREATE TABLE road(id INTEGER PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE endpt(id INTEGER, side INTEGER, cell INTEGER, pos TEXT, attr TEXT)",
    );
    const save = db.prepare("INSERT INTO road VALUES (?,?)");
    const end = db.prepare("INSERT INTO endpt VALUES (?,?,?,?,?)");
    let id = 0;
    db.run("BEGIN");
    for (const { cell, place, roads, towns } of modernCells(dir, "EUR", "0809", bbox, version)) {
      // The source has no country key on the geometry. Partition the index
      // geographically to keep common street names in distant towns apart.
      const district = ([lon, lat]: Point) =>
        "N" + String(Math.floor(lat)) + (lon < 0 ? "W" : "E") + String(Math.floor(Math.abs(lon)));
      for (const t of towns)
        if (!bbox || inside(t.point, bbox)) town({ ...t, district: district(t.point) });
      for (const r of roads) {
        const points: Point[] = [];
        for (let i = 0; i < r.xy.length; i += 2)
          points.push(project(place, r.xy[i] ?? 0, r.xy[i + 1] ?? 0));
        const mid = points[Math.floor(points.length / 2)];
        if (!mid || (bbox && !inside(mid, bbox))) continue;
        const names = [
          ...new Set(
            r.labels
              .filter((l) => {
                for (let i = 0; i < l.text.length; i++) if (l.text.charCodeAt(i) < 32) return false;
                return true;
              })
              .map((l) => l.text.trim())
              .filter(Boolean),
          ),
        ];
        const row = { points, draw: draw(r), district: district(mid), names };
        const runs = addressRuns?.(cell, r) ?? [];
        if (runs.length && names.length) {
          for (const section of addressSections(points, runs))
            yield { ...row, ...section, namePoint: mid };
          continue;
        }
        const edges = [0, r.xy.length - 2].flatMap((i, side) => {
          const x = r.xy[i],
            y = r.xy[i + 1];
          const point = points[i / 2];
          if (!point) return [];
          const width = version === 0x1f46 ? rowWidth97(place, y ?? 0) : 1023;
          if (x !== 0 && x !== width && y !== 0 && y !== 1023) return [];
          const pos =
            version === 0x1f46 ? point.map((v) => v.toFixed(9)).join(",") : JSON.stringify(point);
          return [{ side, pos }];
        });
        if (!edges.length) {
          yield row;
          continue;
        }
        save.run(++id, JSON.stringify(row));
        const attr = JSON.stringify([r.category, r.type, row.names, row.district]);
        for (const { side, pos } of edges) end.run(id, side, cell, pos, attr);
      }
    }
    db.run(`COMMIT; CREATE INDEX pos_idx ON endpt(pos);
      CREATE TABLE link AS SELECT min(id*2+side) a,max(id*2+side) b FROM endpt GROUP BY pos
      HAVING count(*)=2 AND min(cell)<>max(cell) AND min(attr)=max(attr);
      CREATE UNIQUE INDEX link_a ON link(a); CREATE UNIQUE INDEX link_b ON link(b)`);
    const link = db.query<{ other: number }, [number, number]>(
      "SELECT b other FROM link WHERE a=? UNION ALL SELECT a other FROM link WHERE b=?",
    );
    const fetch = db.query<{ data: string }, [number]>("SELECT data FROM road WHERE id=?");
    const seen = new Uint8Array(id + 1);
    for (let start = 1; start <= id; start++) {
      if (seen[start]) continue;
      const first = fetch.get(start);
      if (!first) throw new Error("Missing boundary part");
      const row = JSON.parse(first.data) as Road;
      seen[start] = 1;
      const sides: Point[][] = [[], []];
      for (const side of [0, 1]) {
        let endpoint = start * 2 + side;
        for (;;) {
          const next = link.get(endpoint, endpoint)?.other;
          if (next === undefined) break;
          const rid = Math.floor(next / 2);
          if (seen[rid]) break;
          const raw = fetch.get(rid);
          if (!raw) throw new Error("Missing adjoining boundary part");
          seen[rid] = 1;
          const { points } = JSON.parse(raw.data) as Road;
          if (next % 2) points.reverse();
          const chain = sides[side];
          if (chain) for (const point of points.slice(1)) chain.push(point);
          endpoint = rid * 2 + (1 - (next % 2));
        }
      }
      row.points = (sides[0] ?? []).reverse().concat(row.points, sides[1] ?? []);
      yield row;
    }
  } finally {
    db.close();
  }
}
