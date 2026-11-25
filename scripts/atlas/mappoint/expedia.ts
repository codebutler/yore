// scripts/atlas/mappoint/expedia.ts — the 1997 street disc's source:
// Microsoft Expedia Streets 98 (`USS_CD.mad`/`USS_HD.mad`, data June 1997),
// read with mad.ts and turned into TigerChains for TigerDiscBuild.
//
//   - Roads: every level-9 geometry part whose geometry's object is a
//     "{RESERVED}Anonymous Road - <category>" row of GeoObjGrid. Level 9
//     holds the full-detail roads; level 8's road parts are a coarser copy
//     and are left out.
//   - Class: the category name, by `expediaRoadCode` (EXP-P/S/A, EXP).
//   - Name: the GeoTag label whose reference lands on the part. A label's
//     group names its geometry through GeoTagDirType (spec § 5.3/5.5), and
//     the label's type and direction bytes index GeoTagDirType's words. A
//     part no label references is drawn unnamed.
//   - State: the 2020 Census county polygon holding the part's middle
//     vertex (`CountyStates`). Boundaries only: no other year's roads.
//
// Headless; reads whole streams into memory (about 300 MB).

import { readFileSync, openSync, readSync, closeSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import type { Feature } from "../../../apps/atlas/tiger/names.ts";
import type { AssembledCounty, CountyStats, TigerChain } from "../tiger/county.ts";
import { readShapefile } from "../shp/shapefile.ts";
import {
  MadError,
  inflateBlock97,
  placeCell,
  readDirectory,
  readDrawKinds,
  readGeometryCell97,
  readLabelCell97,
  readLevels97,
  readLookup,
  readObjectCell97,
  readTables97,
  readTagDirType97,
  stream,
  toLonLat97,
  type MadDirectory,
  type ObjectRow97,
} from "./mad.ts";

const ROAD = "{RESERVED}Anonymous Road - ";

/** Whether a label holds a code below 0x20 (a route shield). */
function hasControl(t: string): boolean {
  for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) < 0x20) return true;
  return false;
}

/**
 * The draw code of a road category (`EXPEDIA_DRAW_CODES`), from its name:
 * Interstates, turnpikes and any "primary road with limited access" draw as
 * P; other primary roads as S; "major road"s as A; minor and local roads as
 * the plain code. A name this table does not know throws.
 */
export function expediaRoadCode(name: string): string {
  if (!name.startsWith(ROAD)) throw new MadError(`not a road category: ${JSON.stringify(name)}`);
  const c = name.slice(ROAD.length).toLowerCase();
  if (c.includes("interstate") || c.includes("turnpike") || c.endsWith("with limited access"))
    return "EXP-P";
  if (c.endsWith("without limited access")) return "EXP-S";
  if (c.endsWith("major road")) return "EXP-A";
  if (c.endsWith("minor road") || c.includes("minor local roads") || c.includes("other roads"))
    return "EXP";
  throw new MadError(`unknown road category: ${JSON.stringify(name)}`);
}

/** A part's full name as the map writes it: words[prefix] name words[type] words[suffix]. */
export function labelFeature(
  words: readonly string[],
  l: { text: string; a: number; b: number },
): Feature {
  return {
    dirp: words[l.b >> 4] ?? "",
    name: l.text,
    type: words[l.a] ?? "",
    dirs: words[l.b & 15] ?? "",
  };
}

/** Point-in-county lookup over the Census county shapefile, by state FIPS. */
export class CountyStates {
  readonly #grid = new Map<number, number[]>();
  readonly #rings: Float64Array[][] = [];
  readonly #state: string[] = [];
  readonly #bbox: Float64Array[] = [];
  static readonly CELL = 0.25;

  constructor(base: string) {
    const f = readShapefile(
      {
        shp: readFileSync(`${base}.shp`),
        dbf: readFileSync(`${base}.dbf`),
        prj: readFileSync(`${base}.prj`, "latin1"),
        cpg: readFileSync(`${base}.cpg`, "latin1"),
      },
      { accept: [5], what: base },
    );
    if (f.crs.kind !== "geographic") throw new Error(`${base}: not geographic`);
    for (let i = 0; i < f.shapes.length; i++) {
      const st = f.table.row(i)["STATEFP"];
      if (typeof st !== "string") throw new Error(`${base}: row ${String(i)} has no STATEFP`);
      const parts = f.shapes[i]?.parts ?? [];
      const box = new Float64Array([Infinity, Infinity, -Infinity, -Infinity]);
      for (const p of parts)
        for (let k = 0; k < p.length; k += 2) {
          const x = p[k] ?? 0;
          const y = p[k + 1] ?? 0;
          box[0] = Math.min(box[0] ?? 0, x);
          box[1] = Math.min(box[1] ?? 0, y);
          box[2] = Math.max(box[2] ?? 0, x);
          box[3] = Math.max(box[3] ?? 0, y);
        }
      const id = this.#rings.push([...parts]) - 1;
      this.#state.push(st);
      this.#bbox.push(box);
      const C = CountyStates.CELL;
      for (let gx = Math.floor((box[0] ?? 0) / C); gx <= Math.floor((box[2] ?? 0) / C); gx++)
        for (let gy = Math.floor((box[1] ?? 0) / C); gy <= Math.floor((box[3] ?? 0) / C); gy++) {
          const k = gx * 4096 + gy;
          const a = this.#grid.get(k);
          if (a) a.push(id);
          else this.#grid.set(k, [id]);
        }
    }
  }

  /** The state FIPS of the county holding (lon, lat), or null (offshore, abroad). */
  stateAt(lon: number, lat: number): string | null {
    const C = CountyStates.CELL;
    for (const id of this.#grid.get(Math.floor(lon / C) * 4096 + Math.floor(lat / C)) ?? []) {
      const b = this.#bbox[id];
      if (!b || lon < (b[0] ?? 0) || lon > (b[2] ?? 0) || lat < (b[1] ?? 0) || lat > (b[3] ?? 0))
        continue;
      // Even-odd over every ring: holes and islands come out right.
      let inside = false;
      for (const r of this.#rings[id] ?? [])
        for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
          const xi = r[i] ?? 0;
          const yi = r[i + 1] ?? 0;
          const xj = r[j] ?? 0;
          const yj = r[j + 1] ?? 0;
          if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)
            inside = !inside;
        }
      if (inside) return this.#state[id] ?? null;
    }
    return null;
  }
}

export interface ExpediaStats {
  cells: number;
  parts: number;
  named: number;
  /** Road parts whose middle vertex lies in no county (offshore, Canada, Mexico). */
  noState: number;
  byCode: Record<string, number>;
  categories: Record<string, number>;
}

function emptyStats(): CountyStats {
  return {
    chains: 0,
    roads: 0,
    routable: 0,
    byCfcc: {},
    a0xRouted: 0,
    unparsedRouteLike: {},
    skippedRanges: 0,
    excludedSides: 0,
    undocumentedFlags: {},
    unnamedCodes: {},
    nameConflicts: {},
    quirks: {},
  };
}

/** One state's batch of chains, ready for `TigerDiscBuild.addAssembled(state, slot, assembled)`. */
export interface ExpediaBatch {
  state: string;
  slot: string;
  assembled: AssembledCounty;
}

/**
 * Reads Expedia 98 and hands its roads out in per-state batches of up to
 * `batch` chains. `keep(lon, lat)` and `state` limit the build to an area
 * or one state (a fixture).
 */
export function readExpedia(
  dir: string,
  counties: CountyStates,
  onBatch: (b: ExpediaBatch) => void,
  opts: { batch?: number; keep?: (lon: number, lat: number) => boolean; state?: string } = {},
): ExpediaStats {
  const hd = readFileSync(`${dir}/USS_HD.mad`);
  const hdd: MadDirectory = readDirectory(hd.subarray(0, 0x10000));
  const fd = openSync(`${dir}/USS_CD.mad`, "r");
  const rd = (o: number, n: number): Uint8Array => {
    const b = new Uint8Array(n);
    let got = 0;
    while (got < n) {
      const k = readSync(fd, b, got, n - got, o + got);
      if (k <= 0) throw new Error("short read");
      got += k;
    }
    return b;
  };
  const cdd = readDirectory(rd(0, 0x10000));
  const H = (n: string) => {
    const s = stream(hdd, n);
    return hd.subarray(s.offset, s.offset + s.size);
  };
  const C = (n: string) => {
    const s = stream(cdd, n);
    return { data: rd(s.offset, s.size), flags: s.flags };
  };
  const inflate = (b: Uint8Array) => {
    const r = inflateRawSync(b, { info: true }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    return { out: new Uint8Array(r.buffer), used: r.engine.bytesWritten };
  };
  const levels = readLevels97(H("GeoFaceScale"));
  const kinds = readDrawKinds(H("GeoDraw"));
  const gem = C("GeoGemGrid").data;
  const tables = readTables97(gem).tables;
  const gl = readLookup(H("GeoGemLookup"));
  const tag = C("GeoTag").data;
  const tl = readLookup(H("GeoTagLookup"));
  const dirType = readTagDirType97(C("GeoTagDirType").data);
  const obj = C("GeoObjGrid").data;
  const ol = readLookup(H("GeoObjLookup"));
  closeSync(fd);

  const rowsCache = new Map<number, ObjectRow97[]>();
  const rowName = (o: number, s: number): string => {
    let r = rowsCache.get(o);
    if (!r) {
      const b = ol.cells.get(o);
      r = b
        ? readObjectCell97(inflateBlock97(obj.subarray(b.offset, b.offset + b.size), inflate))
        : [];
      rowsCache.set(o, r);
    }
    return r[s]?.name ?? "";
  };
  const codeOf = new Map<string, string | null>();
  const roadCode = (o: number, s: number): string | null => {
    const k = `${String(o)}/${String(s)}`;
    let c = codeOf.get(k);
    if (c === undefined) {
      const n = rowName(o, s);
      c = n.startsWith(ROAD) ? expediaRoadCode(n) : null;
      codeOf.set(k, c);
    }
    return c;
  };
  const level9 = levels[9];
  if (!level9) throw new MadError("no level 9");

  const stats: ExpediaStats = {
    cells: 0,
    parts: 0,
    named: 0,
    noState: 0,
    byCode: {},
    categories: {},
  };
  const max = opts.batch ?? 200_000;
  const pending = new Map<string, TigerChain[]>();
  let seq = 0;
  let tlid = 0;
  const flush = (state: string) => {
    const chains = pending.get(state);
    if (!chains?.length) return;
    pending.delete(state);
    const s = emptyStats();
    s.chains = chains.length;
    s.roads = chains.length;
    for (const c of chains) s.byCfcc[c.cfcc] = (s.byCfcc[c.cfcc] ?? 0) + 1;
    onBatch({
      state,
      slot: `X${String(++seq).padStart(4, "0")}`,
      assembled: { chains, landmarks: [], localities: [], counties: {}, stats: s },
    });
  };

  const cells = [...gl.cells.keys()]
    .filter((c) => c >= level9.first && c <= level9.last)
    .sort((a, b) => a - b);
  for (const cell of cells) {
    const b = gl.cells.get(cell);
    if (!b) continue;
    const place = placeCell(levels, cell);
    const g = readGeometryCell97(tables, kinds, gem.subarray(b.offset, b.offset + b.size));
    // The cell's labels: per geometry key, part index → feature.
    const names = new Map<string, Map<number, Feature>>();
    const tb = tl.cells.get(cell);
    if (tb)
      for (const grp of readLabelCell97(
        inflateBlock97(tag.subarray(tb.offset, tb.offset + tb.size), inflate),
      )) {
        const t = dirType.groups[grp.group];
        if (!t) throw new MadError(`label group ${String(grp.group)} past GeoTagDirType`);
        const key = `${String(t.object)}/${String(t.sub)}`;
        let m = names.get(key);
        if (!m) names.set(key, (m = new Map<number, Feature>()));
        for (const l of grp.labels) {
          // Route shields carry control codes; they name a route, not the street.
          if (hasControl(l.text)) continue;
          const f = labelFeature(dirType.words, l);
          for (const r of l.refs) if (!m.has(r)) m.set(r, f);
        }
      }
    stats.cells++;
    const index = new Map<string, number>();
    for (const p of g.parts) {
      const key = `${String(p.object)}/${String(p.sub)}`;
      const i = index.get(key) ?? 0;
      index.set(key, i + 1);
      const code = roadCode(p.object, p.sub);
      if (code === null) continue;
      const n = p.xy.length / 2;
      if (n < 2) continue;
      const pts: [number, number][] = [];
      for (let k = 0; k < n; k++) {
        const [lon, lat] = toLonLat97(place, p.xy[2 * k] ?? 0, p.xy[2 * k + 1] ?? 0);
        const q: [number, number] = [Math.round(lon * 1e6), Math.round(lat * 1e6)];
        const last = pts[pts.length - 1];
        if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
      }
      if (pts.length < 2) continue;
      const mid = pts[pts.length >> 1] ?? pts[0] ?? [0, 0];
      const mlon = mid[0] / 1e6;
      const mlat = mid[1] / 1e6;
      if (opts.keep && !opts.keep(mlon, mlat)) continue;
      const state = counties.stateAt(mlon, mlat);
      if (state === null) {
        stats.noState++;
        continue;
      }
      if (opts.state !== undefined && state !== opts.state) continue;
      const primary = names.get(key)?.get(i) ?? null;
      const chain: TigerChain = {
        tlid: ++tlid,
        cfcc: code,
        cls: null,
        primary,
        alts: [],
        pts,
        stateL: state,
        stateR: state,
        ranges: [],
        skippedRanges: 0,
        // Drawn only (no routing class) and named; no address ranges.
        addressed: true,
      };
      stats.parts++;
      if (primary) stats.named++;
      stats.byCode[code] = (stats.byCode[code] ?? 0) + 1;
      const cat = rowName(p.object, p.sub).slice(ROAD.length);
      stats.categories[cat] = (stats.categories[cat] ?? 0) + 1;
      const list = pending.get(state);
      if (list) list.push(chain);
      else pending.set(state, [chain]);
      if ((pending.get(state)?.length ?? 0) >= max) flush(state);
    }
  }
  for (const s of Array.from(pending.keys())) flush(s);
  return stats;
}
