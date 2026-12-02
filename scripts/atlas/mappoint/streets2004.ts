import { atIndex } from "../../../apps/atlas/must.ts";
// Adapter for the May 2004 GDT/NAVTEQ street data in Streets & Trips 2005.
import { modernCells, openModernStreams, type Bounds } from "./modern.ts";
import { readLevels, placeCell, toLonLat } from "./mad.ts";
import { usAddresses } from "./us-addresses.ts";
import { streetWriter, type CountyStates, type ExpediaBatch, type StreetRun } from "./expedia.ts";
import type { Feature } from "../../../apps/atlas/tiger/names.ts";

// Address rows arrive by name, while the map builder visits one cell at a time.
// Keep each cell's fields in a flat typed array instead of retaining 20M JS objects.
class CellRuns {
  words = new Int32Array(60);
  size = 0;
  append(row: number[]) {
    if (this.size + row.length > this.words.length) {
      const words = new Int32Array(this.words.length * 2);
      words.set(this.words);
      this.words = words;
    }
    this.words.set(row, this.size);
    this.size += row.length;
  }
}

export function readStreets2004(
  dir: string,
  counties: CountyStates,
  onBatch: (b: ExpediaBatch) => void,
  opts: { state?: string; keep?: (x: number, y: number) => boolean; bbox?: Bounds } = {},
) {
  const source = openModernStreams(dir, "USA");
  const index = usAddresses(source);
  const levels = readLevels(source("GeoFaceScale"));
  const cells = new Map<number, CellRuns>();
  const wanted = new Map<number, boolean>();
  const bbox = opts.bbox;
  function keepCell(cell: number) {
    if (!bbox) return true;
    let keep = wanted.get(cell);
    if (keep === undefined) {
      const p = placeCell(levels, cell),
        [x, y] = toLonLat(p, 0, 0),
        [u, v] = toLonLat(p, 1023, 1023);
      keep =
        Math.max(x, u) >= bbox[0] &&
        Math.min(x, u) <= bbox[2] &&
        Math.max(y, v) >= bbox[1] &&
        Math.min(y, v) <= bbox[3];
      wanted.set(cell, keep);
    }
    return keep;
  }
  const names: string[] = [];
  for (const { name, cell, geometry, row } of index.runs(keepCell)) {
    if (names.at(-1) !== name) names.push(name);
    let rows = cells.get(cell);
    if (!rows) {
      rows = new CellRuns();
      cells.set(cell, rows);
    }
    rows.append([
      geometry,
      row.part,
      row.first,
      row.count,
      names.length - 1,
      row.a.from,
      row.a.to,
      row.a.locality,
      row.b.from,
      row.b.to,
      row.b.locality,
      row.prefix,
      row.type,
      row.suffix,
    ]);
  }
  const writer = streetWriter(counties, onBatch, { ...opts, batch: 20000 }, index.country.places);
  const side = (from: number, to: number, id: number) => ({
    from,
    to,
    ...atIndex(index.country.localities, id),
  });
  for (const { cell, place, roads, words } of modernCells(dir, "USA", "0409", bbox)) {
    writer.stats.cells++;
    const rows = cells.get(cell);
    const byPart = new Map<string, StreetRun[]>();
    for (let i = 0; rows && i < rows.size; i += 14) {
      const w = rows.words,
        geo = atIndex(index.country.geometries, atIndex(w, i));
      const key = [geo.object, geo.sub, w[i + 1]].join("/");
      let runs = byPart.get(key);
      if (!runs) {
        runs = [];
        byPart.set(key, runs);
      }
      const left = side(atIndex(w, i + 5), atIndex(w, i + 6), atIndex(w, i + 7)),
        right = side(atIndex(w, i + 8), atIndex(w, i + 9), atIndex(w, i + 10));
      runs.push({
        first: atIndex(w, i + 2),
        count: atIndex(w, i + 3),
        feature: {
          name: atIndex(names, atIndex(w, i + 4)),
          type: atIndex(index.country.types, atIndex(w, i + 12)),
          dirp: atIndex(index.country.directions, atIndex(w, i + 11)),
          dirs: atIndex(index.country.directions, atIndex(w, i + 13)),
        },
        left,
        right,
        numbered: !!(left.from || left.to || right.from || right.to),
      });
    }
    cells.delete(cell);
    for (const road of roads) {
      if (/\b(?:ferry|rail|tram)/i.test(road.category)) continue;
      const label = road.labels.find((l) => !Array.from(l.text).some((c) => c.charCodeAt(0) < 32));
      const feature: Feature | null = label
        ? {
            name: label.text,
            type: words[label.type - 1] ?? "",
            dirp: words[label.prefix - 1] ?? "",
            dirs: words[label.suffix - 1] ?? "",
          }
        : null;
      const runs = byPart.get([road.object, road.sub, road.index].join("/")) ?? [];
      const code = /interstate|with limited access|motorway/i.test(road.category)
        ? "EXP-P"
        : /highway|primary road/i.test(road.category)
          ? "EXP-S"
          : /major road|ramp/i.test(road.category)
            ? "EXP-A"
            : "EXP";
      const pts: [number, number][] = [];
      for (let i = 0; i < road.xy.length; i += 2) {
        const [lon, lat] = toLonLat(place, atIndex(road.xy, i), atIndex(road.xy, i + 1));
        pts.push([Math.round(lon * 1e6), Math.round(lat * 1e6)]);
      }
      writer.part(pts, code, road.category, feature, runs);
    }
  }
  return writer.finish();
}
