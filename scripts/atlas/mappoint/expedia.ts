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
import {
  emptyStats,
  type AssembledCounty,
  type SideRange,
  type TigerChain,
} from "../tiger/county.ts";
import { readShapefile } from "../shp/shapefile.ts";
import {
  MadError,
  inflateBlock97,
  placeCell,
  readDirectory,
  readDrawKinds,
  forEachStreetFindSub97,
  readStreetFindLookup97,
  readStreetFindRecords97,
  readGeometryCell97,
  readGeometryCell96,
  readLabelCell97,
  readLevels97,
  readLookup,
  readObjectCell97,
  readTables97,
  readTagDirType97,
  stream,
  toLonLat97,
  type AddressRun97,
  type MadDirectory,
  type ObjectRow97,
} from "./mad.ts";
import type { Locality } from "../../../apps/atlas/tiger/format.ts";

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
  if (c === "mexican and canadian motorways of the world") return "EXP-P";
  if (
    [
      "us highways of the world",
      "mexican and canadian other divided highways of the world",
    ].includes(c)
  )
    return "EXP-S";
  if (
    [
      "us state highways of the world",
      "mexican and canadian other undivided highways of the world",
    ].includes(c)
  )
    return "EXP-A";
  if (c === "us county roads of the world") return "EXP";
  throw new MadError(`unknown road category: ${JSON.stringify(name)}`);
}

/**
 * The house number `t` of the way along a range `from`→`to` (a piece cut
 * from the middle of a GeoStreetFind run), rounded, keeping the side's
 * parity when both ends share it.
 */
export function rangeAt(from: number, to: number, t: number): number {
  const x = from + (to - from) * t;
  const k = Math.round(x);
  if ((to - from) % 2 !== 0 || (k - from) % 2 === 0) return k;
  return x > k || k === Math.min(from, to) ? k + 1 : k - 1;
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
  /** Road parts kept (each one or more chains). */
  roadParts: number;
  /** Chains written: road parts split where GeoStreetFind's runs begin and end. */
  parts: number;
  named: number;
  /** Chains named only by GeoStreetFind (no label on their part). */
  namedByFind: number;
  /** Chains with a label and a GeoStreetFind run: whose label's base name a run shares, of all. */
  labelAgrees: number;
  labelAndFind: number;
  /** Chains with at least one address range, and ranges written. */
  addressed: number;
  ranges: number;
  /** GeoStreetFind runs that do not fit their part (the six source defects verify.ts names). */
  misfitRuns: number;
  /** Range sides left out because an end is negative (side 1 = side 0 − 1 with side 0 from 0). */
  negativeSides: number;
  /** Towns (state, place) the ranges name: places.json.gz's localities. */
  towns: number;
  /** Road parts whose middle vertex lies in no county (offshore, Canada, Mexico). */
  noState: number;
  byCode: Record<string, number>;
  categories: Record<string, number>;
}

/** One state's batch of chains, ready for `TigerDiscBuild.addAssembled(state, slot, assembled)`. */
export interface ExpediaBatch {
  state: string;
  slot: string;
  assembled: AssembledCounty;
  /** Starting sequence within virtual `batch`-sized batches when `maxPending` flushes early. */
  overviewBaseSeq?: number;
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
  opts: {
    batch?: number;
    maxPending?: number;
    onOverviewOrder?: (order: { batchSize: number; rank: number[] }) => void;
    keep?: (lon: number, lat: number) => boolean;
    state?: string;
    version?: 2 | 3;
  } = {},
): ExpediaStats {
  const hd = readFileSync(`${dir}/USS_HD.mad`);
  const hdd: MadDirectory = readDirectory(hd.subarray(0, 0x10000));
  const fd = openSync(`${dir}/USS_CD.mad`, "r");
  try {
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
    const version = opts.version ?? 3;
    if (cdd.tag !== `MOBB - Version ${String(version)}.0` || hdd.tag !== cdd.tag)
      throw new MadError("MAD files do not match the requested edition");
    const levels = readLevels97(H("GeoFaceScale"));
    const kinds = readDrawKinds(H("GeoDraw"), version === 2 ? 31 : 41);
    const gemStream = stream(cdd, "GeoGemGrid");
    const tagStream = stream(cdd, "GeoTag");
    const objStream = stream(cdd, "GeoObjGrid");
    const readGemTables = (): Uint8Array => {
      let o = 0;
      const parts: Uint8Array[] = [];
      for (let i = 0; i < 4; i++) {
        const hdr = rd(gemStream.offset + o, 4);
        const size = new DataView(hdr.buffer, hdr.byteOffset, 4).getUint32(0, true);
        if (size > gemStream.size - o - 4)
          throw new MadError(`table ${String(i)} runs past its data`);
        parts.push(hdr, rd(gemStream.offset + o + 4, size));
        o += 4 + size;
      }
      return new Uint8Array(Buffer.concat(parts));
    };
    const tables = version === 2 ? [] : readTables97(readGemTables()).tables;
    const gl = readLookup(H("GeoGemLookup"));
    const tl = readLookup(H("GeoTagLookup"));
    const dirType = readTagDirType97(C("GeoTagDirType").data);
    const ol = readLookup(H("GeoObjLookup"));
    const sf = C("GeoStreetFind").data;
    const find = readStreetFindLookup97(C("GeoStreetFindLookup").data, sf.length, version);

    // GeoStreetFind is ordered by street; the build walks cells. Each street's
    // sub-chunks stand alone, so index them by cell (sorted) and read a cell's
    // runs when the walk reaches it.
    let nSub = 0;
    const chunkOf = (i: number) => {
      const o = find.streets.offset[i] ?? 0;
      return { o, data: sf.subarray(o, o + (find.streets.length[i] ?? 0)) };
    };
    for (let i = 0; i < find.streets.names.length; i++)
      forEachStreetFindSub97(chunkOf(i).data, () => nSub++);
    const subCell = new Int32Array(nSub);
    const subStreet = new Int32Array(nSub);
    const subStart = new Uint32Array(nSub);
    const subEnd = new Uint32Array(nSub);
    {
      let k = 0;
      for (let i = 0; i < find.streets.names.length; i++) {
        const { o, data } = chunkOf(i);
        forEachStreetFindSub97(data, (cell, start, end) => {
          subCell[k] = cell;
          subStreet[k] = i;
          subStart[k] = o + start;
          subEnd[k] = o + end;
          k++;
        });
      }
    }
    const subOrder = new Uint32Array(nSub);
    for (let k = 0; k < nSub; k++) subOrder[k] = k;
    subOrder.sort((x, y) => (subCell[x] ?? 0) - (subCell[y] ?? 0) || x - y);
    let subAt = 0;
    /** The runs of `cell` (cells must be asked for in ascending order), each with its street. */
    const runsOf = (cell: number): Array<AddressRun97 & { street: number }> => {
      while (subAt < nSub && (subCell[subOrder[subAt] ?? 0] ?? 0) < cell) subAt++;
      const out: Array<AddressRun97 & { street: number }> = [];
      while (subAt < nSub && subCell[subOrder[subAt] ?? 0] === cell) {
        const k = subOrder[subAt++] ?? 0;
        const street = subStreet[k] ?? 0;
        for (const r of readStreetFindRecords97(sf, subStart[k] ?? 0, subEnd[k] ?? 0, cell))
          out.push({ ...r, street });
      }
      return out;
    };
    const findIndex = new Map(
      find.geometries.map((g, i) => [`${String(g.object)}/${String(g.sub)}`, i]),
    );
    const runFeature = (r: AddressRun97 & { street: number }): Feature => ({
      dirp: find.dirs[r.prefix] ?? "",
      name: find.streets.names[r.street] ?? "",
      type: find.types[r.type] ?? "",
      dirs: find.dirs[r.suffix] ?? "",
    });
    const rowsCache = new Map<number, ObjectRow97[]>();
    const rowName = (o: number, s: number): string => {
      let r = rowsCache.get(o);
      if (r) {
        rowsCache.delete(o);
        rowsCache.set(o, r);
      } else {
        const b = ol.cells.get(o);
        r = b
          ? readObjectCell97(
              inflateBlock97(rd(objStream.offset + b.offset, b.size), inflate),
              version,
            )
          : [];
        if (rowsCache.size >= 64) {
          const oldest = rowsCache.keys().next().value;
          if (oldest !== undefined) rowsCache.delete(oldest);
        }
        rowsCache.set(o, r);
      }
      return (r[s]?.name ?? "").replace("{RESERVED} Anonymous Road - ", ROAD);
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

    const writer = streetWriter(counties, onBatch, opts, find.places);
    const stats = writer.stats;
    const cells = [...gl.cells.keys()]
      .filter((c) => c >= level9.first && c <= level9.last)
      .sort((a, b) => a - b);
    for (const cell of cells) {
      const b = gl.cells.get(cell);
      if (!b) continue;
      const place = placeCell(levels, cell);
      const data = rd(gemStream.offset + b.offset, b.size);
      const g =
        version === 2
          ? readGeometryCell96(kinds, inflateBlock97(data, inflate))
          : readGeometryCell97(tables, kinds, data);
      // The cell's labels: per geometry key, part index → feature.
      const names = new Map<string, Map<number, Feature>>();
      const tb = tl.cells.get(cell);
      if (tb)
        for (const grp of readLabelCell97(
          inflateBlock97(rd(tagStream.offset + tb.offset, tb.size), inflate),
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
      // The cell's address runs, by (geometry, part).
      const byPart = new Map<string, Array<AddressRun97 & { street: number }>>();
      for (const r of runsOf(cell)) {
        const k = `${String(r.geometry)}/${String(r.part)}`;
        const a = byPart.get(k);
        if (a) a.push(r);
        else byPart.set(k, [r]);
      }
      const index = new Map<string, number>();
      for (const p of g.parts) {
        const key = `${String(p.object)}/${String(p.sub)}`;
        const i = index.get(key) ?? 0;
        index.set(key, i + 1);
        const code = roadCode(p.object, p.sub);
        if (code === null) continue;
        const n = p.xy.length / 2;
        if (n < 2) continue;
        const verts: [number, number][] = [];
        for (let k = 0; k < n; k++) {
          const [lon, lat] = toLonLat97(place, p.xy[2 * k] ?? 0, p.xy[2 * k + 1] ?? 0);
          verts.push([Math.round(lon * 1e6), Math.round(lat * 1e6)]);
        }
        const label = names.get(key)?.get(i) ?? null;
        const fi = findIndex.get(key);
        const runs = (fi === undefined ? [] : (byPart.get(`${String(fi)}/${String(i)}`) ?? [])).map(
          (r) => ({ ...r, right: r.a, left: r.b, feature: runFeature(r) }),
        );
        writer.part(verts, code, rowName(p.object, p.sub).slice(ROAD.length), label, runs);
      }
    }
    return writer.finish();
  } finally {
    closeSync(fd);
  }
}

export interface StreetRun {
  first: number;
  count: number;
  numbered: boolean;
  feature: Feature;
  right: { from: number; to: number; place: number; zip: number };
  left: { from: number; to: number; place: number; zip: number };
}

export function streetWriter(
  counties: Pick<CountyStates, "stateAt">,
  onBatch: (b: ExpediaBatch) => void,
  opts: {
    batch?: number;
    maxPending?: number;
    onOverviewOrder?: (order: { batchSize: number; rank: number[] }) => void;
    keep?: (lon: number, lat: number) => boolean;
    state?: string;
  },
  places: string[],
) {
  const featureKey = (f: Feature) => `${f.dirp}|${f.name}|${f.type}|${f.dirs}`.toUpperCase();
  // Towns: each (state, place) the ranges name, with the middle of its chains.
  const towns = new Map<string, { lon: number; lat: number; n: number }>();

  const stats: ExpediaStats = {
    cells: 0,
    roadParts: 0,
    parts: 0,
    named: 0,
    namedByFind: 0,
    labelAgrees: 0,
    labelAndFind: 0,
    addressed: 0,
    ranges: 0,
    misfitRuns: 0,
    towns: 0,
    negativeSides: 0,
    noState: 0,
    byCode: {},
    categories: {},
  };
  const max = opts.batch ?? 200_000;
  const maxPending = opts.maxPending;
  const pending = new Map<string, TigerChain[]>();
  const vBatchId = new Map<string, number>();
  const vCount = new Map<string, number>();
  const vBaseOffset = new Map<string, number>();
  const vTailQueue = new Set<string>();
  const vRank: number[] = [];
  let nextVbId = 0;
  let nextFlushRank = 0;
  let totalPending = 0;
  let seq = 0;
  let tlid = 0;
  const flush = (state: string, closeVirtual: boolean) => {
    const chains = pending.get(state);
    const vbId = vBatchId.get(state);
    const baseOffset = vBaseOffset.get(state) ?? 0;
    if (chains?.length) {
      pending.delete(state);
      totalPending -= chains.length;
      vBaseOffset.set(state, baseOffset + chains.length);
      const s = emptyStats();
      s.chains = chains.length;
      s.roads = chains.length;
      for (const c of chains) s.byCfcc[c.cfcc] = (s.byCfcc[c.cfcc] ?? 0) + 1;
      onBatch({
        state,
        slot: `X${String(++seq).padStart(4, "0")}`,
        assembled: { chains, landmarks: [], localities: [], counties: {}, stats: s },
        ...(maxPending !== undefined && vbId !== undefined
          ? { overviewBaseSeq: vbId * max + baseOffset }
          : {}),
      });
    }
    if (closeVirtual) {
      if (vbId !== undefined) vRank[vbId] = nextFlushRank++;
      vTailQueue.delete(state);
      vCount.delete(state);
      vBatchId.delete(state);
      vBaseOffset.delete(state);
    }
  };

  function part(
    verts: [number, number][],
    code: string,
    category: string,
    label: Feature | null,
    all: StreetRun[],
  ) {
    const n = verts.length;
    let kept = false;
    const runs = all.filter((r) => {
      const ok = r.count >= 2 && r.first >= 0 && r.first + r.count <= n;
      if (!ok) stats.misfitRuns++;
      return ok;
    });
    // Pieces: the part split at every run's first and last vertex.
    const cuts = new Set<number>([0, n - 1]);
    for (const r of runs) {
      cuts.add(r.first);
      cuts.add(r.first + r.count - 1);
    }
    const at = [...cuts].sort((x, y) => x - y);
    for (let c = 0; c + 1 < at.length; c++) {
      const s0 = at[c] ?? 0;
      const s1 = at[c + 1] ?? 0;
      const pts: [number, number][] = [];
      for (let k = s0; k <= s1; k++) {
        const q = verts[k] ?? [0, 0];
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
      const cover = runs.filter((r) => r.first <= s0 && r.first + r.count - 1 >= s1);
      const primary = label ?? (cover[0] ? cover[0].feature : null);
      const alts: Feature[] = [];
      const seen = new Set(primary ? [featureKey(primary)] : []);
      for (const r of cover) {
        const f = r.feature;
        const k = featureKey(f);
        if (!seen.has(k)) {
          seen.add(k);
          alts.push(f);
        }
      }
      // Ranges: the runs of the primary's street (all of them when none is).
      const base = primary?.name.toUpperCase() ?? "";
      const own = cover.filter((r) => r.feature.name.toUpperCase() === base);
      if (label && cover.length) {
        stats.labelAndFind++;
        if (own.length) stats.labelAgrees++;
      }
      const ranges: SideRange[] = [];
      let skipped = 0;
      for (const r of own.length ? own : cover) {
        if (!r.numbered) continue;
        // Where a piece is part of a longer run, its numbers are the run's,
        // interpolated by distance along the run.
        const along = (k: number) => {
          let d = 0;
          for (let j = r.first; j < k; j++) {
            const a = verts[j] ?? [0, 0];
            const b = verts[j + 1] ?? a;
            d += Math.hypot((b[0] - a[0]) * Math.cos((a[1] / 1e6) * (Math.PI / 180)), b[1] - a[1]);
          }
          return d;
        };
        const whole = s0 === r.first && s1 === r.first + r.count - 1;
        const len = whole ? 1 : along(r.first + r.count - 1) || 1;
        const t0 = whole ? 0 : along(s0) / len;
        const t1 = whole ? 1 : along(s1) / len;

        for (const [side, sd, st] of [
          ["R", r.right, state],
          ["L", r.left, state],
        ] as const) {
          if (sd.from === 0 && sd.to === 0) continue;
          // A side one below a side starting at 0 (flags 0xc0) runs from −1: not a range.
          if (sd.from < 0 || sd.to < 0) {
            skipped++;
            continue;
          }
          const place = sd.place ? String(sd.place) : "";
          ranges.push({
            side,
            from: rangeAt(sd.from, sd.to, t0),
            to: rangeAt(sd.from, sd.to, t1),
            imputed: !whole,
            zip: sd.zip ? String(sd.zip).padStart(5, "0") : "",
            place,
            cousub: "",
          });
          if (place) {
            const tk = `${st}|${place}`;
            const t = towns.get(tk);
            if (t) {
              t.lon += mlon;
              t.lat += mlat;
              t.n++;
            } else towns.set(tk, { lon: mlon, lat: mlat, n: 1 });
          }
        }
      }
      const chain: TigerChain = {
        tlid: ++tlid,
        cfcc: code,
        cls: null,
        primary,
        alts,
        pts,
        stateL: state,
        stateR: state,
        ranges: [...ranges.filter((x) => x.side === "L"), ...ranges.filter((x) => x.side === "R")],
        skippedRanges: skipped,
        // Drawn only (no routing class), named and addressed.
        addressed: true,
      };
      stats.parts++;
      if (!kept) stats.roadParts++;
      kept = true;
      if (primary) stats.named++;
      if (!label && primary) stats.namedByFind++;
      if (ranges.length) stats.addressed++;
      stats.ranges += ranges.length;
      stats.negativeSides += skipped;
      stats.byCode[code] = (stats.byCode[code] ?? 0) + 1;
      const cat = category;
      stats.categories[cat] = (stats.categories[cat] ?? 0) + 1;
      const list = pending.get(state);
      if (list) list.push(chain);
      else pending.set(state, [chain]);
      totalPending++;
      const vc = (vCount.get(state) ?? 0) + 1;
      vCount.set(state, vc);
      if (vc === 1) {
        vBatchId.set(state, nextVbId++);
        vBaseOffset.set(state, 0);
        vTailQueue.add(state);
      }
      if (vc >= max) flush(state, true);
      else if (maxPending !== undefined && totalPending >= maxPending) {
        let bestState = state;
        let bestLen = pending.get(state)?.length ?? 0;
        for (const [ps, plist] of pending) {
          if (plist.length > bestLen) {
            bestLen = plist.length;
            bestState = ps;
          }
        }
        flush(bestState, false);
      }
    }
  }
  function finish() {
    for (const s of Array.from(vTailQueue)) flush(s, true);
    opts.onOverviewOrder?.({ batchSize: max, rank: vRank });
    // The towns, one batch per state: a town is its places-list name, at the
    // middle of the chains whose ranges name it.
    const byState = new Map<string, Locality[]>();
    for (const [k, t] of [...towns].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      const [state = "", code = ""] = k.split("|");
      const name = places[Number(code)] ?? "";
      if (!name) continue;
      const l: Locality = {
        kind: "place",
        state,
        county: "",
        code,
        name,
        lon: Math.round((t.lon / t.n) * 1e6) / 1e6,
        lat: Math.round((t.lat / t.n) * 1e6) / 1e6,
        roads: t.n,
      };
      const a = byState.get(state);
      if (a) a.push(l);
      else byState.set(state, [l]);
    }
    for (const [state, localities] of byState)
      onBatch({
        state,
        slot: `X${String(++seq).padStart(4, "0")}`,
        assembled: { chains: [], landmarks: [], localities, counties: {}, stats: emptyStats() },
      });
    stats.towns = [...byState.values()].reduce((n, l) => n + l.length, 0);
    return stats;
  }
  return { stats, part, finish };
}
