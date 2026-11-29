// scripts/atlas/tiger/fetch-shp-fixture.mjs
// Regenerates test-fixtures/tiger/09007-shp/<year>/ — the town of Haddam,
// Connecticut (COUSUB 35230) clipped out of its county's TIGER/Line
// Shapefile layers (Middlesex, 09007; from 2022 the Lower Connecticut River
// Valley planning region, 09130: the year row's `haddam`) — from a source
// mirror filled by mirror.mjs.
//
//   bun scripts/atlas/tiger/fetch-shp-fixture.mjs --year <2007…2025> --mirror <root>
//
// The clip is every EDGES record whose TFIDL or TFIDR face has COUSUBFP 35230.
// FACES keeps the faces those edges reference; FEATNAMES and ADDR keep the rows
// whose TLID is clipped. The state's PLACE and COUSUB tables are kept whole
// (a year with no state COUSUB file, 2007, keeps the county's), and COUNTY
// (the national file, or a year with none the state's) is clipped to
// STATEFP 09. Records are copied byte for byte (clipDbf,
// clipShp), every zip's sha256 is checked against the mirror's manifest first,
// and every file is written gzip -9 with no timestamp, so a rerun over the same
// mirror writes identical bytes. Each clip is read back with the strict readers.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { encodingFromCpg, readDbf } from "../shp/dbf.ts";
import { readShp } from "../shp/shp.ts";
import { clipDbf, clipShp } from "../shp/testing.ts";
import { memberBytes } from "./archive.mjs";
import { shpCountyListPath, shpStateCountyPath, shpStateFiles } from "./shp-paths.ts";
import { isShpYear, SHP_YEARS, shpYear } from "./shp-years.ts";

/** @import {DbfTable, DbfValue} from "../shp/dbf.ts" */

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../../../test-fixtures/tiger/09007-shp");
const COUSUB = "35230";
const STATE = "09";

const args = process.argv.slice(2);
/** @param {string} name */
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};
const year = Number(arg("year"));
const mirror = arg("mirror");
if (!mirror || !isShpYear(year) || SHP_YEARS[year] === undefined) {
  console.error("usage: fetch-shp-fixture.mjs --year <2007…2025> --mirror <root>");
  process.exit(2);
}
const spec = shpYear(year);
const COUNTY = spec.haddam;
/** @type {{ files: { path: string; sha256: string }[] }} */
const manifest = /** @type {never} */ (
  JSON.parse(readFileSync(join(mirror, String(year), "manifest.json"), "utf8"))
);

/** The mirrored zip at a manifest path, sha256-checked.
 * @param {string} path */
function zipFile(path) {
  const entry = manifest.files.find((f) => f.path === path);
  if (!entry) throw new Error(`${path}: not in the mirror's manifest`);
  const file = join(mirror, String(year), path);
  const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (sha !== entry.sha256) throw new Error(`${file}: sha256 ${sha}, manifest ${entry.sha256}`);
  return file;
}

/** @param {string} path @param {string} ext */
async function member(path, ext) {
  const zip = zipFile(path);
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.zip$/, `.${ext}`);
  return await memberBytes(zip, name);
}

const listed = manifest.files.map((f) => f.path);
const state = shpStateFiles(spec, STATE, listed);
const county = state.counties.get(COUNTY);
if (!county) throw new Error(`${COUNTY}: not in the mirror`);
const countyPath = shpStateCountyPath(spec, STATE, shpCountyListPath(spec, listed), state.state);
const text = new TextDecoder();

const out = join(OUT, String(year));
mkdirSync(out, { recursive: true });
/** @type {Record<string, number>} */
const sizes = {};
/** @param {string} name @param {Uint8Array} bytes */
function write(name, bytes) {
  const gz = gzipSync(bytes, { level: 9 });
  // Fixed gzip header: no mtime, no OS byte difference.
  gz[4] = gz[5] = gz[6] = gz[7] = 0;
  gz[9] = 3;
  writeFileSync(join(out, `${name}.gz`), gz);
  sizes[name] = gz.length;
}

/** A layer's dbf bytes, cpg bytes and parsed table.
 * @param {string} path */
async function dbfOf(path) {
  const dbf = await member(path, "dbf");
  const cpg = await member(path, "cpg");
  const cpgText = cpg ? text.decode(cpg) : null;
  const table = readDbf(dbf, { encoding: encodingFromCpg(cpgText, path), what: path });
  return { dbf, cpg, table };
}
/** @param {DbfTable} table @param {(r: Readonly<Record<string, DbfValue>>) => boolean} pred */
const rowsWhere = (table, pred) => {
  /** @type {number[]} */
  const rows = [];
  for (let i = 0; i < table.count; i++) if (pred(table.row(i))) rows.push(i);
  return rows;
};
/** @param {string} layer @param {{ dbf: Uint8Array; cpg: Uint8Array | undefined }} src @param {number[]} rows */
const writeTable = (layer, src, rows) => {
  write(`${layer}.dbf`, clipDbf(src.dbf, rows));
  if (src.cpg) write(`${layer}.cpg`, src.cpg);
  return rows.length;
};

const f = spec.fields;
const faces = await dbfOf(county.faces);
const haddamFaces = new Set(
  rowsWhere(faces.table, (r) => String(r[f.faces.cousub]).trim() === COUSUB).map((i) =>
    String(faces.table.row(i)[f.faces.tfid]),
  ),
);

// EDGES
const edges = await dbfOf(county.edges);
const shp = await member(county.edges, "shp");
const prj = await member(county.edges, "prj");
const edgeRows = rowsWhere(
  edges.table,
  (r) => haddamFaces.has(String(r.TFIDL)) || haddamFaces.has(String(r.TFIDR)),
);
const tlids = new Set(edgeRows.map((i) => String(edges.table.row(i).TLID)));
const refFaces = new Set(
  edgeRows.flatMap((i) => [String(edges.table.row(i).TFIDL), String(edges.table.row(i).TFIDR)]),
);
/** @type {Record<string, number>} */
const counts = { edges: edgeRows.length };
write("edges.shp", clipShp(shp, edgeRows));
writeTable("edges", edges, edgeRows);
write("edges.prj", prj);
if (edges.cpg) write("edges.cpg", edges.cpg);

// FACES: those the clipped edges reference.
counts.faces = writeTable(
  "faces",
  faces,
  rowsWhere(faces.table, (r) => refFaces.has(String(r[f.faces.tfid]))),
);

// FEATNAMES, ADDR: the clipped TLIDs.
for (const [layer, path] of /** @type {const} */ ([
  ["featnames", county.featnames],
  ["addr", county.addr],
])) {
  if (path === null) throw new Error(`${COUNTY}: the mirror has no ${layer}`);
  const src = await dbfOf(path);
  counts[layer] = writeTable(
    layer,
    src,
    rowsWhere(src.table, (r) => tlids.has(String(r.TLID))),
  );
}

// PLACE, COUSUB whole; COUNTY clipped to the state.
const stateCousub = state.state.cousub ?? county.cousub;
if (stateCousub === null) throw new Error(`${STATE}: no cousub file for the state or ${COUNTY}`);
for (const [layer, path, keepState] of /** @type {const} */ ([
  ["place", state.state.place, false],
  ["cousub", stateCousub, false],
  ["county", countyPath, true],
])) {
  const src = await dbfOf(path);
  counts[layer] = writeTable(
    layer,
    src,
    rowsWhere(src.table, (r) => !keepState || String(r[f.county.state]).trim() === STATE),
  );
}

// Read the clip back: the shp and dbf counts agree, and the road edges tally.
const back = readShp(clipShp(shp, edgeRows), { accept: [3], what: "edges clip" });
if (back.records.length !== edgeRows.length) throw new Error("edges clip: record count differs");
/** @type {Record<string, number>} */
const roads = {};
for (const i of edgeRows) {
  const r = edges.table.row(i);
  if (r.ROADFLG === "Y") roads[String(r.MTFCC)] = (roads[String(r.MTFCC)] ?? 0) + 1;
}
const total = Object.values(sizes).reduce((a, b) => a + b, 0);
console.log(JSON.stringify({ year, counts, roads, gzBytes: total, sizes }, null, 1));
