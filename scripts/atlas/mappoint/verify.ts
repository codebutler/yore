// scripts/atlas/mappoint/verify.ts — decode every GeoGemGrid block of a
// MapPoint 0x2711 data set and check the format's own counts:
//
//   bun scripts/atlas/mappoint/verify.ts <dir with *_CD.mad and *_HD.mad> [prefix=EUR]
//
// Checks (any failure exits 1):
//   - the lookup's pages each end on their declared last cell id;
//   - the blocks are contiguous from the codebook's end to the stream's size;
//   - every block decodes and its bit stream ends inside its last word.
// Prints coverage of the codec's branches so a quiet path is visible.
import { readFileSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import {
  MadError,
  readCodebook,
  readFindCell,
  readDirectory,
  readGeometryCell,
  readLevels,
  readLookup,
  readObjectCell,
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
    for (const p of c.parts) {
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
for (const lcid of cdDir.streams
  .filter((s) => s.name.startsWith("GeoObjGrid"))
  .map((s) => s.name.slice(10))) {
  const og = stream(cdDir, `GeoObjGrid${lcid}`);
  const ob = readRange(cdPath, og.offset, og.size);
  const ol = readLookup(part(hdDir, hd, `GeoObjLookup${lcid}`));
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
  const fg = stream(cdDir, `Find Grid${lcid}`);
  const fb = readRange(cdPath, fg.offset, fg.size);
  const fn = stream(cdDir, `Find Ndx${lcid}`);
  const fl = readLookup(readRange(cdPath, fn.offset, fn.size));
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
if (fail) process.exit(1);
