// Level-9 roads in the 0x1f46, 0x2329 and 0x2711 editions. GeoTag references count every part
// within (object, sub), including unnamed parts. Preserve that ordinal for
// consumers joining address runs from a separate stream.
import { join } from "node:path";
import {
  readDirectory,
  readLevels,
  readTypes,
  readCodebook,
  readLookup,
  readGeometryCell,
  readLabelCell,
  readObjectCell,
  readTagDirType,
  placeCell,
  toLonLat,
  modernProjection,
  type ObjectRow,
  type Part,
  type CellPlace,
  type LabelGroup,
} from "./mad.ts";

export type ModernVersion = 0x1f46 | 0x2329 | 0x2711;
export type Bounds = [number, number, number, number];
// These formats tile nominally in degrees. In 0x1f46 a row's last encoded x
// is ceil(1023 * cos(latitude)), which toLonLat97 maps to the far cell edge.
// Its radians-to-degrees arithmetic can round just beyond the nominal edge.
export function intersectsCell(place: CellPlace, bbox: Bounds, version: ModernVersion): boolean {
  const [x, y] = toLonLat(place, 0, 0);
  const [xx, yy] = toLonLat(place, 1023, 1023);
  const margin = version === 0x1f46 ? 1e-12 : 0; // degrees
  return (
    Math.min(x, xx) - margin <= bbox[2] &&
    Math.max(x, xx) + margin >= bbox[0] &&
    Math.min(y, yy) - margin <= bbox[3] &&
    Math.max(y, yy) + margin >= bbox[1]
  );
}

export interface ModernRoad extends Part {
  index: number;
  category: string;
  group: number | undefined;
  labels: LabelGroup["labels"];
}
export interface ModernCell {
  cell: number;
  place: CellPlace;
  words: string[];
  roads: ModernRoad[];
  towns: { name: string; point: [number, number] }[];
}

export function openModernStreams(dir: string, prefix: string, version: ModernVersion = 0x2711) {
  const files = ["CD", "HD"].map((suffix) => {
    const bytes = Bun.mmap(join(dir, prefix + "_" + suffix + ".mad"), { shared: false });
    const directory = readDirectory(bytes.subarray(0, 65536));
    if (directory.version !== version)
      throw new Error("Expected 0x" + version.toString(16) + " map data");
    return { bytes, directory };
  });
  return function stream(name: string) {
    for (const { bytes, directory } of files) {
      const s = directory.streams.find((s) => s.name === name);
      if (s) return bytes.subarray(s.offset, s.offset + s.size);
    }
    throw new Error("Missing stream " + name);
  };
}

export function* modernCells(
  dir: string,
  prefix: string,
  lcid: string,
  bbox?: Bounds,
  version: ModernVersion = 0x2711,
): Generator<ModernCell> {
  const stream = openModernStreams(dir, prefix, version);
  const project = modernProjection(version);
  function grid(name: string, index: string) {
    const bytes = stream(name);
    const lookup = readLookup(stream(index));
    return {
      lookup,
      book: readCodebook(bytes),
      block(cell: number) {
        const b = lookup.cells.get(cell);
        return b && bytes.subarray(b.offset, b.offset + b.size);
      },
    };
  }
  const geometry = grid("GeoGemGrid", "GeoGemLookup");
  const tags = grid("GeoTag", "GeoTagLookup");
  const objects = grid("GeoObjGrid" + lcid, "GeoObjLookup" + lcid);
  const levels = readLevels(stream("GeoFaceScale"));
  const types = readTypes(stream("PDCAttribute"));
  const { groups: table, words } = readTagDirType(stream("GeoTagDirType"));
  const key = (object: number, sub: number) => String(object) + "/" + String(sub);
  const groups = new Map(table.map((g, i) => [key(g.object, g.sub), i]));
  const cache = new Map<number, ObjectRow[]>();
  function objectName(cell: number, sub: number) {
    let rows = cache.get(cell);
    if (!rows) {
      const b = objects.block(cell);
      if (!b) throw new Error("Missing object cell " + String(cell));
      rows = readObjectCell(objects.book, b);
      const oldest = cache.keys().next();
      if (cache.size >= 512 && !oldest.done) cache.delete(oldest.value);
      cache.set(cell, rows);
    }
    const row = rows[sub];
    if (!row) throw new Error("Missing object " + key(cell, sub));
    return row.name;
  }
  for (const [cell] of geometry.lookup.cells) {
    const place = placeCell(levels, cell);
    if (place.level !== 9) continue;
    if (bbox && !intersectsCell(place, bbox, version)) continue;
    const block = geometry.block(cell);
    if (!block) throw new Error("Missing geometry block");
    const parts = readGeometryCell(geometry.book, types, block).parts;
    const tag = tags.block(cell);
    const labels = new Map<number, Map<number, LabelGroup["labels"]>>();
    for (const g of tag ? readLabelCell(tags.book, tag) : []) {
      const refs = labels.get(g.group) ?? new Map<number, LabelGroup["labels"]>();
      labels.set(g.group, refs);
      for (const l of g.labels)
        for (const r of l.refs) {
          const list = refs.get(r) ?? [];
          list.push(l);
          refs.set(r, list);
        }
    }
    const ordinals = new Map<string, number>();
    const roads: ModernRoad[] = [];
    const towns: ModernCell["towns"] = [];
    for (const p of parts) {
      const k = key(p.object, p.sub);
      const index = ordinals.get(k) ?? 0;
      ordinals.set(k, index + 1);
      const type = types[p.type];
      if (
        type?.flag === 0 &&
        /^(?:(?:Major |Minor )?city|Town) - |^Other place$/i.test(type.name)
      ) {
        towns.push({
          name: objectName(p.object, p.sub),
          point: project(place, p.xy[0] ?? 0, p.xy[1] ?? 0),
        });
      }
      if (p.xy.length < 4 || !type?.flag) continue;
      const category = objectName(p.object, p.sub);
      if (!groups.has(k) && !category.startsWith("{RESERVED}Anonymous Road")) continue;
      const group = groups.get(k);
      roads.push({
        ...p,
        index,
        category,
        group,
        labels: group === undefined ? [] : (labels.get(group)?.get(index) ?? []),
      });
    }
    yield { cell, place, roads, towns, words };
  }
}
