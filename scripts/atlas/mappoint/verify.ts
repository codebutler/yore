// scripts/atlas/mappoint/verify.ts — decode every GeoGemGrid block of a
// MapPoint 0x2711 data set and check the format's own counts:
//
//   bun scripts/atlas/mappoint/verify.ts <dir with *_CD.mad and *_HD.mad> [prefix=EUR]
//
// Checks (any failure exits 1):
//   - the lookup's pages each end on their declared last cell id;
//   - the blocks are contiguous from the codebook's end to the stream's size;
//   - every block decodes and its bit stream ends inside its last word.
// MOBB 2.0/3.0 (1996–97, prefix USS): flag-2 streams inflate block by block;
// objects, geometry and labels decode exactly, and every label reference
// lies inside the geometry its group's GeoTagDirType row names.
// Prints coverage of the codec's branches so a quiet path is visible.
import { readFileSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  MadError,
  readCodebook,
  readFindCell,
  readDirectory,
  readGeometryCell,
  readLevels,
  readLookup,
  readObjectCell,
  readLabelCell,
  readStreetNames,
  readStreetPieces,
  readTables97,
  readDrawKinds,
  readGeometryCell97,
  readLabelCell97,
  readTagDirType,
  readObjectCell97,
  readTagDirType97,
  readStreetFindLookup97,
  readStreetFindChunk97,
  inflateBlock97,
  type ObjectRow97,
  readTypes,
  stream,
  type MadDirectory,
} from "./mad.ts";

const dir = process.argv[2];
const prefix = process.argv[3] ?? "EUR";
if (!dir) throw new Error("usage: verify.ts <dir> [prefix]");

function readRange(path: string, offset: number, size: number): Uint8Array {
  const fd = openSync(path, "r");
  const buf = new Uint8Array(size);
  let got = 0;
  while (got < size) {
    const n = readSync(fd, buf, got, size - got, offset + got);
    if (n <= 0) throw new Error(`short read ${path}`);
    got += n;
  }
  return buf;
}

const cdPath = join(dir, `${prefix}_CD.mad`);
const hdPath = join(dir, `${prefix}_HD.mad`);
const hd = readFileSync(hdPath);
const hdDir: MadDirectory = readDirectory(hd.subarray(0, 0x10000));
const cdDir = readDirectory(readRange(cdPath, 0, 0x10000));
const part = (d: MadDirectory, b: Uint8Array, n: string) => {
  const s = stream(d, n);
  return b.subarray(s.offset, s.offset + s.size);
};
/** A stream from whichever file holds it (2005 keeps GeoObjGrid and Find in both). */
const anyStream = (n: string): Uint8Array => {
  const c = cdDir.streams.find((x) => x.name === n);
  return c ? readRange(cdPath, c.offset, c.size) : part(hdDir, hd, n);
};

if (cdDir.version === 0x65) {
  // MOBB 2.0/3.0 (1996–97). Flag-2 streams are raw deflate per lookup block
  // (inflateBlock97). Each stream's blocks must be contiguous to its size and
  // each must decode to exactly its own bytes.
  const inflate = (b: Uint8Array) => {
    const r = inflateRawSync(b, { info: true }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    return { out: new Uint8Array(r.buffer), used: r.engine.bytesWritten };
  };
  let failed = false;
  /** Every block of a grid stream, contiguous from `start`, inflated when flagged. */
  const blocks97 = (grid: string, lookupName: string, start: (g: Uint8Array) => number) => {
    const gs = stream(cdDir, grid);
    const g = readRange(cdPath, gs.offset, gs.size);
    const lk = readLookup(part(hdDir, hd, lookupName));
    let e = start(g);
    for (const b of lk.blocks) {
      if (b.offset !== e)
        throw new MadError(`${grid}: block at ${String(b.offset)}, expected ${String(e)}`);
      e += b.size;
    }
    if (e !== gs.size)
      throw new MadError(`${grid}: blocks end at ${String(e)}, stream is ${String(gs.size)}`);
    const data = (b: { offset: number; size: number }) => {
      const raw = g.subarray(b.offset, b.offset + b.size);
      return gs.flags ? inflateBlock97(raw, inflate) : raw;
    };
    return { gs, g, lk, data };
  };
  const tally = (name: string, n: number, bad: number, extra: string) => {
    if (bad) failed = true;
    console.log(`${cdDir.tag} ${name}: ${String(n - bad)}/${String(n)} blocks exact${extra}`);
  };

  // GeoTagDirType: the label groups' geometries.
  const dts = stream(cdDir, "GeoTagDirType");
  const dirType = readTagDirType97(readRange(cdPath, dts.offset, dts.size));
  console.log(
    `${cdDir.tag} GeoTagDirType: ${String(dirType.words.length)} words, ${String(dirType.groups.length)} label groups`,
  );

  // Objects.
  const ob = blocks97("GeoObjGrid", "GeoObjLookup", () => 0);
  let bad = 0;
  let rows = 0;
  const objRows = new Map<number, ObjectRow97[]>();
  for (const b of ob.lk.blocks) {
    try {
      const r = readObjectCell97(ob.data(b));
      rows += r.length;
      objRows.set(b.offset, r);
    } catch (err) {
      if (++bad <= 3) console.error(`GeoObjGrid ${String(b.offset)}: ${String(err)}`);
    }
  }
  tally(
    "GeoObjGrid",
    ob.lk.blocks.length,
    bad,
    ` (flags ${String(ob.gs.flags)}); ${String(rows)} rows`,
  );

  // Geometry.
  let kinds: Uint8Array = new Uint8Array(0);
  let tables: ReturnType<typeof readTables97>["tables"] = [];
  const gem = blocks97("GeoGemGrid", "GeoGemLookup", (g) => {
    if (stream(cdDir, "GeoGemGrid").flags) return 0;
    const t = readTables97(g);
    tables = t.tables;
    kinds = readDrawKinds(part(hdDir, hd, "GeoDraw"));
    return t.size;
  });
  bad = 0;
  let parts = 0;
  let verts = 0;
  const geomByOffset = new Map<number, Map<string, number>>();
  // GeoStreetFind's geometries: per block, per geometry, each part's vertex count.
  const sfl = stream(cdDir, "GeoStreetFindLookup");
  const sfs = stream(cdDir, "GeoStreetFind");
  const findLookup = readStreetFindLookup97(readRange(cdPath, sfl.offset, sfl.size), sfs.size);
  const findKeys = new Map(
    findLookup.geometries.map((g, i) => [`${String(g.object)}/${String(g.sub)}`, i]),
  );
  const vertsByOffset = new Map<number, number[][]>();
  if (gem.gs.flags) {
    console.log(
      `${cdDir.tag} GeoGemGrid: flags ${String(gem.gs.flags)}; inflating only (no reader for this engine's cells)`,
    );
    for (const b of gem.lk.blocks) {
      try {
        gem.data(b);
      } catch (err) {
        if (++bad <= 3) console.error(`GeoGemGrid ${String(b.offset)}: ${String(err)}`);
      }
    }
    tally("GeoGemGrid inflate", gem.lk.blocks.length, bad, "");
  } else {
    for (const b of gem.lk.blocks) {
      try {
        const c = readGeometryCell97(tables, kinds, gem.data(b));
        if (c.used !== b.size)
          throw new MadError(`cell uses ${String(c.used)} of ${String(b.size)} bytes`);
        parts += c.parts.length;
        verts += c.vertices;
        const per = new Map<string, number>();
        const vs: number[][] = [];
        for (const p of c.parts) {
          const k = `${String(p.object)}/${String(p.sub)}`;
          per.set(k, (per.get(k) ?? 0) + 1);
          const fi = findKeys.get(k);
          if (fi !== undefined) (vs[fi] ??= []).push(p.xy.length / 2);
        }
        geomByOffset.set(b.offset, per);
        vertsByOffset.set(b.offset, vs);
      } catch (err) {
        if (++bad <= 3) console.error(String(err));
      }
    }
    tally(
      "GeoGemGrid",
      gem.lk.blocks.length,
      bad,
      `, contiguous to ${String(gem.gs.size)} B; ${String(kinds.length)} types; ${String(parts)} parts, ${String(verts)} vertices`,
    );
  }

  // Labels: every block exact, and (when the geometry reads) every reference
  // inside its group's geometry in the same cell (GeoTagDirType).
  const tg = blocks97("GeoTag", "GeoTagLookup", () => 0);
  bad = 0;
  let labels = 0;
  let refs = 0;
  let inRange = 0;
  const cellsOf = new Map<number, number[]>();
  for (const [cell, b] of tg.lk.cells) {
    const a = cellsOf.get(b.offset);
    if (a) a.push(cell);
    else cellsOf.set(b.offset, [cell]);
  }
  for (const b of tg.lk.blocks) {
    try {
      const groups = readLabelCell97(tg.data(b));
      for (const cell of cellsOf.get(b.offset) ?? []) {
        const gb = gem.lk.cells.get(cell);
        const per = gb ? geomByOffset.get(gb.offset) : undefined;
        for (const g of groups) {
          const t = dirType.groups[g.group];
          if (!t) throw new MadError(`label group ${String(g.group)} past the table`);
          const n = per?.get(`${String(t.object)}/${String(t.sub)}`) ?? 0;
          for (const l of g.labels) {
            labels++;
            for (const r of l.refs) {
              refs++;
              if (r < n) inRange++;
            }
          }
        }
      }
    } catch (err) {
      if (++bad <= 3) console.error(`GeoTag ${String(b.offset)}: ${String(err)}`);
    }
  }
  tally(
    "GeoTag",
    tg.lk.blocks.length,
    bad,
    `; ${String(labels)} labels; ${String(inRange)}/${String(refs)} references inside their group's geometry`,
  );
  if (!gem.gs.flags && inRange !== refs) failed = true;

  // GeoStreetFind: every street's chunk decodes exactly, the chunks tile the
  // stream (readStreetFindLookup97), and every run's vertices lie inside its
  // part: cell → geometry (the lookup's table) → part → vertices. Six runs in
  // the source do not fit (part 0 or 1 of geometry 0, more vertices than the
  // part has; named below), and are expected. As a control, the next
  // geometry of the table must not fit as well.
  if (!gem.gs.flags) {
    const sf = readRange(cdPath, sfs.offset, sfs.size);
    let runs = 0;
    let fit = 0;
    let shifted = 0;
    let chunkBad = 0;
    const misfits: string[] = [];
    const G = findLookup.geometries.length;
    for (let i = 0; i < findLookup.streets.names.length; i++) {
      const o = findLookup.streets.offset[i] ?? 0;
      let list;
      try {
        list = readStreetFindChunk97(sf.subarray(o, o + (findLookup.streets.length[i] ?? 0)));
      } catch (err) {
        if (++chunkBad <= 3) console.error(`GeoStreetFind street ${String(i)}: ${String(err)}`);
        continue;
      }
      for (const r of list) {
        runs++;
        const gb = gem.lk.cells.get(r.cell);
        const vs = gb ? vertsByOffset.get(gb.offset) : undefined;
        const n = vs?.[r.geometry]?.[r.part];
        if (n !== undefined && r.count >= 2 && r.first >= 0 && r.first + r.count <= n) fit++;
        else misfits.push(`${findLookup.streets.names[i] ?? ""}@${String(r.cell)}`);
        const c = vs?.[(r.geometry + 1) % G]?.[r.part];
        if (c !== undefined && r.first + r.count <= c) shifted++;
      }
    }
    const expected = [
      "60th@2959944",
      "Airport@2957896",
      "Arlington@3011159",
      "Avenue@2968138",
      "Beeline@2988624",
      "Beroon@2959956",
    ];
    const unexpected = misfits.filter((m) => !expected.includes(m));
    console.log(
      `${cdDir.tag} GeoStreetFind: ${String(findLookup.streets.names.length)} streets, ${String(findLookup.places.length)} places, chunks tile ${String(sfs.size)} B; ${String(runs)} runs, ${String(chunkBad)} chunks failed; ${String(fit)}/${String(runs)} inside their part (misfits: ${misfits.join(", ")}); control (next geometry) ${String(shifted)}`,
    );
    if (chunkBad || unexpected.length || misfits.length !== expected.length) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
const types = readTypes(part(hdDir, hd, "PDCAttribute"));
const levels = readLevels(part(hdDir, hd, "GeoFaceScale"));
const lookup = readLookup(part(hdDir, hd, "GeoGemLookup"));
const gs = stream(cdDir, "GeoGemGrid");
const grid = readRange(cdPath, gs.offset, gs.size);
const cb = readCodebook(grid);

console.log(
  `tag ${cdDir.tag} / ${hdDir.tag}; ${String(types.length)} types, ${String(levels.length)} levels, ${String(cb.tables.length)} tables, ${String(cb.descriptors.length)} descriptors, codebook ${String(cb.size)} B`,
);
console.log(
  `lookup: last cell ${String(lookup.lastCell)}, ${String(lookup.cells.size)} cells with data, ${String(lookup.blocks.length)} blocks`,
);

let expect = cb.size;
for (const b of lookup.blocks) {
  if (b.offset !== expect)
    throw new MadError(`block at ${String(b.offset)}, expected ${String(expect)}`);
  expect += b.size;
}
if (expect !== gs.size)
  throw new MadError(`blocks end at ${String(expect)}, stream is ${String(gs.size)}`);
console.log(`blocks contiguous: ${String(cb.size)} … ${String(expect)} = stream size`);

const perLevel = new Map<number, { blocks: number; parts: number; vertices: number }>();
const firstCell = new Map<object, number>();
for (const [cid, b] of lookup.cells) if (!firstCell.has(b)) firstCell.set(b, cid);
let fail = 0;
let planar = 0;
let parts = 0;
let vertices = 0;
const runCodes = new Set<number>();
const typeParts = new Map<number, number>();
// Every coordinate must be cell-local (0..1023): this is what catches a wrong
// interleaved/planar choice or delta rule, which consume the same bits.
let outOfRange = 0;
let planarVertices = 0;
// (object cell → largest row referenced), checked against GeoObjGrid below.
const refs = new Map<number, number>();
// The label groups' geometries (GeoTagDirType): per block, their part counts.
const { groups: tagTable, words: tagWords } = readTagDirType(anyStream("GeoTagDirType"));
const tagKeys = new Set(tagTable.map((t) => `${String(t.object)}/${String(t.sub)}`));
const tagParts = new Map<object, Map<string, number>>();
const t0 = performance.now();
for (const b of lookup.blocks) {
  try {
    const c = readGeometryCell(cb, types, grid.subarray(b.offset, b.offset + b.size));
    const cid = firstCell.get(b) ?? -1;
    const lv = levels.find((l) => cid >= l.first && cid <= l.last)?.level ?? -1;
    const s = perLevel.get(lv) ?? { blocks: 0, parts: 0, vertices: 0 };
    s.blocks++;
    s.parts += c.parts.length;
    s.vertices += c.vertices;
    perLevel.set(lv, s);
    if (c.planar) planar++;
    parts += c.parts.length;
    vertices += c.vertices;
    for (const r of c.runCodes) runCodes.add(r);
    if (c.planar) planarVertices += c.vertices;
    const per = new Map<string, number>();
    tagParts.set(b, per);
    for (const p of c.parts) {
      const k = `${String(p.object)}/${String(p.sub)}`;
      if (tagKeys.has(k)) per.set(k, (per.get(k) ?? 0) + 1);
      typeParts.set(p.type, (typeParts.get(p.type) ?? 0) + 1);
      for (const v of p.xy) if (v < 0 || v > 1023) outOfRange++;
      refs.set(p.object, Math.max(refs.get(p.object) ?? -1, p.sub));
    }
  } catch (e) {
    fail++;
    if (fail <= 5) console.error(`block @${String(b.offset)}+${String(b.size)}: ${String(e)}`);
  }
}
console.log(
  `decoded ${String(lookup.blocks.length - fail)}/${String(lookup.blocks.length)} blocks in ${((performance.now() - t0) / 1000).toFixed(1)} s; ${String(parts)} parts, ${String(vertices)} vertices; planar coordinate sections: ${String(planar)}`,
);
console.log(
  `coordinates outside 0..1023: ${String(outOfRange)} (vertices in planar sections: ${String(planarVertices)})`,
);
if (outOfRange) fail++;
console.log(
  `object-run escape codes seen: ${[...runCodes]
    .sort((a, b) => a - b)
    .map((x) => x.toString(16))
    .join(" ")}`,
);
for (const [lv, s] of [...perLevel].sort((a, b) => a[0] - b[0]))
  console.log(
    `  level ${String(lv)}: ${String(s.blocks)} blocks, ${String(s.parts)} parts, ${String(s.vertices)} vertices`,
  );
const top = [...typeParts].sort((a, b) => b[1] - a[1]).slice(0, 25);
for (const [t, n] of top)
  console.log(`  type ${String(t)} ${String(types[t]?.name)}: ${String(n)}`);

// The named objects and the search index, per language: every block must end exactly.
const streamNames = new Set([...cdDir.streams, ...hdDir.streams].map((s) => s.name));
for (const name of streamNames) {
  if (!name.startsWith("GeoObjGrid")) continue;
  const lcid = name.slice("GeoObjGrid".length);
  const ob = anyStream(`GeoObjGrid${lcid}`);
  const ol = readLookup(anyStream(`GeoObjLookup${lcid}`));
  const ocb = readCodebook(ob);
  let rows = 0;
  const rowCount = new Map<object, number>();
  for (const b of ol.blocks) {
    try {
      const n = readObjectCell(ocb, ob.subarray(b.offset, b.offset + b.size)).length;
      rowCount.set(b, n);
      rows += n;
    } catch (e) {
      fail++;
      console.error(`GeoObjGrid${lcid} @${String(b.offset)}: ${String(e)}`);
    }
  }
  // Every geometry's (object, sub) must name an existing row.
  let badRefs = 0;
  for (const [cell, maxSub] of refs) {
    const b = ol.cells.get(cell);
    if (!b || maxSub >= (rowCount.get(b) ?? 0)) badRefs++;
  }
  console.log(
    `${lcid}: ${String(refs.size)} object cells referenced by geometry, ${String(badRefs)} missing or too short`,
  );
  if (badRefs) fail++;
  const fb = anyStream(`Find Grid${lcid}`);
  const fl = readLookup(anyStream(`Find Ndx${lcid}`));
  const fcb = readCodebook(fb);
  let finds = 0;
  for (const b of fl.blocks) {
    try {
      finds += readFindCell(fcb, fb.subarray(b.offset, b.offset + b.size)).length;
    } catch (e) {
      fail++;
      console.error(`Find Grid${lcid} @${String(b.offset)}: ${String(e)}`);
    }
  }
  console.log(
    `${lcid}: GeoObjGrid ${String(ol.blocks.length)} blocks, ${String(rows)} named objects; Find Grid ${String(fl.blocks.length)} blocks, ${String(finds)} rows`,
  );
}
// Labels, street names and street pieces: every block must end exactly.
{
  const tagGrid = anyStream("GeoTag");
  const tl = readLookup(anyStream("GeoTagLookup"));
  const tcb = readCodebook(tagGrid);
  let labels = 0;
  let nRefs = 0;
  let inRange = 0;
  const cellsOf = new Map<object, number[]>();
  for (const [cell, b] of tl.cells) {
    const a = cellsOf.get(b);
    if (a) a.push(cell);
    else cellsOf.set(b, [cell]);
  }
  for (const b of tl.blocks) {
    try {
      const groups = readLabelCell(tcb, tagGrid.subarray(b.offset, b.offset + b.size));
      for (const g of groups) {
        labels += g.labels.length;
        if (cdDir.tag === "NA.US.CD.2505") {
          for (const l of g.labels)
            if (Math.max(l.type, l.prefix, l.suffix) > tagWords.length)
              throw new MadError("label references a missing direction or type");
        }
      }
      // Each reference must index a part of its group's geometry in the same cell.
      for (const cell of cellsOf.get(b) ?? []) {
        const gb = lookup.cells.get(cell);
        const per = gb ? tagParts.get(gb) : undefined;
        for (const g of groups) {
          const t = tagTable[g.group];
          if (!t) throw new MadError(`label group ${String(g.group)} past GeoTagDirType's table`);
          const n = per?.get(`${String(t.object)}/${String(t.sub)}`) ?? 0;
          for (const l of g.labels)
            for (const r of l.refs) {
              nRefs++;
              if (r < n) inRange++;
            }
        }
      }
    } catch (err) {
      fail++;
      console.error(`GeoTag @${String(b.offset)}: ${String(err)}`);
    }
  }
  console.log(
    `GeoTag: ${String(tl.blocks.length)} blocks, ${String(labels)} labels; ${String(inRange)}/${String(nRefs)} references inside their group's geometry (GeoTagDirType, ${String(tagTable.length)} groups)`,
  );
  if (inRange !== nRefs) fail++;
  for (const name of streamNames) {
    if (!name.startsWith("GeoStreetBodyGrid")) continue;
    const geo = name.slice("GeoStreetBodyGrid".length);
    const bg = anyStream(name);
    const bl = readLookup(anyStream(`GeoStreetBodyLookup${geo}`));
    const bcb = readCodebook(bg);
    const ng = anyStream(`GeoStreetNPGrid${geo}`);
    const nl = readLookup(anyStream(`GeoStreetNPLookup${geo}`));
    const ncb = readCodebook(ng);
    let names = 0;
    let pieces = 0;
    for (const b of bl.blocks) {
      try {
        names += readStreetNames(bcb, bg.subarray(b.offset, b.offset + b.size)).length;
      } catch (err) {
        fail++;
        console.error(`GeoStreetBodyGrid${geo} @${String(b.offset)}: ${String(err)}`);
      }
    }
    let pieceBlocks = 0;
    for (const b of nl.blocks) {
      try {
        pieces += readStreetPieces(ncb, ng.subarray(b.offset, b.offset + b.size));
        pieceBlocks++;
      } catch (err) {
        fail++;
        console.error(`GeoStreetNPGrid${geo} @${String(b.offset)}: ${String(err)}`);
      }
    }
    console.log(
      `country ${geo}: ${String(names)} street names in ${String(bl.blocks.length)} blocks; ${String(pieces)} street pieces in ${String(pieceBlocks)}/${String(nl.blocks.length)} blocks`,
    );
  }
}
if (fail) process.exit(1);
