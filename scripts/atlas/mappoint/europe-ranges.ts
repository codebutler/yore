// Names are in dictionary order and the map is drawn in cell order. Index
// numbered runs on scratch disk so the whole-Europe build can stream both.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { rangeAt } from "./expedia.ts";
import { countryAddresses } from "./europe-address.ts";
import { readDirectory, readLevels, placeCell, toLonLat } from "./mad.ts";
import { openModernStreams, type Bounds, type ModernRoad } from "./modern.ts";

type Point = [number, number];
interface Range {
  from: number;
  to: number;
  side: "L" | "R";
  place: string;
  zip: string;
  imputed?: boolean;
}
interface StoredRange extends Range {
  first: number;
  last: number;
}
export function indexEuropeRanges(db: Database, dir: string, bbox?: Bounds) {
  const source = openModernStreams(dir, "EUR");
  const levels = readLevels(source("GeoFaceScale"));
  const wanted = new Map<number, boolean>();
  function keep(cell: number) {
    if (!bbox) return true;
    let w = wanted.get(cell);
    if (w === undefined) {
      const p = placeCell(levels, cell),
        [x, y] = toLonLat(p, 0, 0),
        [u, v] = toLonLat(p, 1023, 1023);
      w =
        Math.max(x, u) >= bbox[0] &&
        Math.min(x, u) <= bbox[2] &&
        Math.max(y, v) >= bbox[1] &&
        Math.min(y, v) <= bbox[3];
      wanted.set(cell, w);
    }
    return w;
  }
  db.run(
    "CREATE TABLE ranges(cell INTEGER,obj INTEGER,sub INTEGER,part INTEGER,first INTEGER,last INTEGER,side TEXT,lo INTEGER,hi INTEGER,place TEXT,zip TEXT)",
  );
  const put = db.prepare("INSERT INTO ranges VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const directory = readDirectory(Bun.mmap(join(dir, "EUR_CD.mad")).subarray(0, 65536));
  for (const { name } of directory.streams) {
    if (!name.startsWith("GeoStCountryData")) continue;
    const index = countryAddresses(source, name.slice(-4));
    db.transaction(() => {
      for (const { cell, geometry, row } of index.runs(keep)) {
        for (const side of ["L", "R"] as const) {
          const r = side === "L" ? row.left : row.right;
          if (!(r.from || r.to) || r.from < 0 || r.to < 0) continue;
          const place = index.towns[r.town],
            zip = index.postcodes[r.postcode];
          if (place === undefined || zip === undefined)
            throw new Error("Missing European street locality in " + name);
          put.run(
            cell,
            geometry.object,
            geometry.sub,
            row.part,
            row.first,
            row.first + row.count - 1,
            side,
            r.from,
            r.to,
            place,
            zip,
          );
        }
      }
    })();
  }
  db.run("CREATE INDEX range_cell ON ranges(cell,obj,sub,part)");
  const select = db.query<StoredRange, [number, number, number, number]>(
    "SELECT DISTINCT first,last,side,lo AS 'from',hi AS 'to',place,zip FROM ranges WHERE cell=? AND obj=? AND sub=? AND part=? ORDER BY first,last,side,lo,hi,place,zip",
  );
  return (cell: number, road: ModernRoad) => select.all(cell, road.object, road.sub, road.index);
}

/** Every emitted line retains the source vertex order so L/R remain valid.
 * Include unnumbered gaps at either end and between address runs. */
export function addressSections(points: Point[], runs: StoredRange[]) {
  const valid = runs.filter((r) => r.first >= 0 && r.first < r.last && r.last < points.length);
  const cuts = [
    ...new Set([0, points.length - 1, ...valid.flatMap((r) => [r.first, r.last])]),
  ].sort((a, b) => a - b);
  const sections = [];
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1] ?? 0,
      b = cuts[i] ?? 0;
    const ranges: Range[] = [];
    for (const r of valid) {
      if (r.first > a || r.last < b) continue;
      let from = r.from,
        to = r.to;
      const imputed = r.first !== a || r.last !== b;
      if (imputed) {
        let atA = 0,
          atB = 0,
          length = 0;
        for (let j = r.first; j < r.last; j++) {
          const p = points[j],
            q = points[j + 1];
          if (!p || !q) throw new Error("Address interval outside road");
          length += Math.hypot((p[0] - q[0]) * Math.cos((p[1] * Math.PI) / 180), p[1] - q[1]);
          if (j < a) atA = length;
          if (j < b) atB = length;
        }
        from = rangeAt(r.from, r.to, atA / (length || 1));
        to = rangeAt(r.from, r.to, atB / (length || 1));
      }
      ranges.push({ from, to, side: r.side, place: r.place, zip: r.zip, imputed });
    }
    sections.push({ points: points.slice(a, b + 1), ranges });
  }
  return sections;
}
