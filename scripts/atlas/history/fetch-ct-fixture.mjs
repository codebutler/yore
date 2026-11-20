// scripts/atlas/history/fetch-ct-fixture.mjs
// Regenerates test-fixtures/atlas-history/ct/ — the Connecticut clips of the
// history disc's sources — from the source mirror fetch.mjs fills. Each
// mirrored file's sha256 is checked against the mirror's manifest first, so
// a changed upstream file fails loudly instead of silently moving the tests'
// expected values.
//
//   bun scripts/atlas/history/fetch-ct-fixture.mjs [--mirror <root>]
//
// Writes:
//   canals.{shp,dbf,prj,cpg}     Atack canals, whole (155 rows)
//   rail.{shp,dbf,prj,cpg}       Atack railroads, STATENAM = "Connecticut"
//   steamboat.{shp,dbf,prj,cpg}  Atack steamboat rivers whose bbox meets CT's
//                                Albers bbox (from [-73.73, 40.98, -71.78, 42.05])
//   newberry.{shp,dbf,prj}       Newberry CT_Historical_Counties: every version
//                                that covers Middletown (MIDDLETOWN), the
//                                Middlesex seat — the colony, Hartford's and
//                                Middlesex's versions (21 of 140)
//   gnis-hist.txt.gz             GNIS 2021 historical features, STATE_ALPHA = CT
//   gnis-desc.txt.gz             GNIS feature descriptions for those ids
//   nhpn.{shp,dbf,prj}           NHPN v1995 links with STFIPS = 9
//   nhpn-t01.dbf                 their NHPN_T01 attribute rows
//   pr511.csv                    PR-511 (NBER roads1–3, no header): every CT
//                                record (state 9) in file order, then the five
//                                PA I-76 rows starting `6,1,760,4,42,10970`
//   routelog.csv                 NBER routelog: the header plus the CT rows
//
// Clipped tables copy the source's records byte for byte (clipDbf); clipped
// .shp files are rewritten with writeShp. Every clip is read back with the
// strict readers and compared row for row with the source rows it took, and
// any difference stops the run. Text clips keep each source line verbatim
// and are gzip -9 with no timestamp, so a rerun over the same mirror writes
// byte-identical files.
// The CSV clips are not gzipped: they are small, and kept with their CRLF
// line ends.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { albersForward, albersParams } from "../shp/albers.ts";
import { encodingFromCpg, readDbf } from "../shp/dbf.ts";
import { readShapefile } from "../shp/shapefile.ts";
import { clipDbf, writeShp } from "../shp/testing.ts";
import { sha256File } from "../tiger/archive.mjs";
import { DEFAULT_ROOT } from "./fetch.mjs";
import { HISTORY_SOURCES, mirrorPath } from "./sources.ts";
import { listZip, readMember } from "./zip.mjs";

/** @import {HistoryManifest, HistorySourceId} from "./sources.ts" */
/** @import {Shapefile} from "../shp/shapefile.ts" */

const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../test-fixtures/atlas-history/ct",
);
/** Middletown, Connecticut (lon, lat): the Newberry clip keeps every version that covers it. */
export const MIDDLETOWN = [-72.6506, 41.5623];
/** The first of the five PA I-76 rows kept in the PR-511 clip. */
const PA_I76 = "6,1,760,4,42,10970,";
/** CT's lon/lat box: west, south, east, north. */
export const CT_BOX = [-73.73, 40.98, -71.78, 42.05];

/** @param {string[]} argv */
function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--mirror") {
      const v = argv[++i];
      if (!v) throw new Error("--mirror needs a directory");
      root = v.startsWith("~/") ? join(homedir(), v.slice(2)) : v;
    } else throw new Error(`unknown argument ${String(a)}`);
  }
  return { root };
}

const latin1 = new TextDecoder("latin1");

/**
 * A mirrored source's zip path, after its sha256 matches the manifest.
 * @param {string} root
 * @param {HistoryManifest} manifest
 * @param {HistorySourceId} id
 */
function sourceZip(root, manifest, id) {
  const spec = HISTORY_SOURCES.find((s) => s.id === id);
  const entry = manifest.entries.find((e) => e.id === id);
  if (!spec || !entry) throw new Error(`${id}: not in the mirror's manifest (run fetch.mjs)`);
  const file = join(root, mirrorPath(spec));
  if (!existsSync(file)) throw new Error(`${id}: ${file} missing`);
  const sha = sha256File(file);
  if (sha !== entry.sha256)
    throw new Error(`${id}: ${file} sha256 ${sha} differs from the manifest's ${entry.sha256}`);
  return file;
}

/**
 * One shapefile's raw member bytes out of a zip, found by its .shp's stem.
 * @param {string} zip
 * @param {(name: string) => boolean} pick  which .shp
 */
async function shapefileMembers(zip, pick) {
  const names = (await listZip(zip)).filter((n) => !n.startsWith("__MACOSX/"));
  const shps = names.filter((n) => n.toLowerCase().endsWith(".shp") && pick(n));
  if (shps.length !== 1)
    throw new Error(`${zip}: expected one .shp, found ${JSON.stringify(shps)}`);
  const stem = (shps[0] ?? "").slice(0, -4);
  /** @param {string} ext */
  const find = (ext) => names.find((n) => n.toLowerCase() === `${stem}.${ext}`.toLowerCase());
  /** @param {string} ext @returns {Promise<Uint8Array | null>} */
  const read = async (ext) => {
    const n = find(ext);
    return n ? await readMember(zip, n) : null;
  };
  const shp = await read("shp");
  const dbf = await read("dbf");
  const prj = await read("prj");
  if (!shp || !dbf || !prj) throw new Error(`${zip}: ${stem} lacks its .shp, .dbf or .prj`);
  return { stem, shp, dbf, prj, cpg: await read("cpg") };
}

/**
 * @param {{ shp: Uint8Array, dbf: Uint8Array, prj: Uint8Array, cpg: Uint8Array | null }} m
 * @param {string} what
 * @returns {Shapefile}
 */
function open(m, what) {
  return readShapefile(
    { shp: m.shp, dbf: m.dbf, prj: latin1.decode(m.prj), cpg: m.cpg ? latin1.decode(m.cpg) : null },
    { accept: [3, 5], what },
  );
}

/** @param {string} name @param {Uint8Array | string} bytes */
function write(name, bytes) {
  writeFileSync(join(OUT, name), bytes);
}

/**
 * Writes a clipped shapefile (`rows` of the source) and checks it reads back
 * equal: same CRS, fields, shapes and every row's values.
 * @param {string} name
 * @param {{ shp: Uint8Array, dbf: Uint8Array, prj: Uint8Array, cpg: Uint8Array | null }} m
 * @param {Shapefile} src
 * @param {number[]} rows
 */
function writeClip(name, m, src, rows) {
  const shp = writeShp(
    src.type,
    rows.map((r) => {
      const s = src.shapes[r];
      if (!s) throw new Error(`${name}: no shape ${String(r)}`);
      return s;
    }),
  );
  const dbf = clipDbf(m.dbf, rows);
  write(`${name}.shp`, shp);
  write(`${name}.dbf`, dbf);
  write(`${name}.prj`, m.prj);
  if (m.cpg) write(`${name}.cpg`, m.cpg);
  const back = open({ shp, dbf, prj: m.prj, cpg: m.cpg }, `ct/${name}`);
  if (JSON.stringify(back.crs) !== JSON.stringify(src.crs)) throw new Error(`${name}: CRS changed`);
  if (JSON.stringify(back.table.fields) !== JSON.stringify(src.table.fields))
    throw new Error(`${name}: fields changed`);
  rows.forEach((r, i) => {
    if (JSON.stringify(back.table.row(i)) !== JSON.stringify(src.table.row(r)))
      throw new Error(`${name}: row ${String(i)} differs from source row ${String(r)}`);
    const a = back.shapes[i]?.parts ?? [];
    const b = src.shapes[r]?.parts ?? [];
    if (a.length !== b.length || a.some((p, k) => !sameArray(p, b[k])))
      throw new Error(`${name}: shape ${String(i)} differs from source shape ${String(r)}`);
  });
  return rows.length;
}

/** @param {Float64Array} a @param {Float64Array | undefined} b */
function sameArray(a, b) {
  return !!b && a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Every row index of `t` for which `keep(row)`. @param {Shapefile["table"]} t @param {(row: Readonly<Record<string, unknown>>) => boolean} keep */
function rowsWhere(t, keep) {
  /** @type {number[]} */
  const out = [];
  for (let i = 0; i < t.count; i++) if (keep(t.row(i))) out.push(i);
  return out;
}

/** Text lines with their line endings, the first (header) kept by the caller. @param {Uint8Array} bytes */
function lines(bytes) {
  // Buffer's "latin1" maps bytes 1:1; TextDecoder("latin1") is windows-1252.
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  return text.split(/(?<=\n)/);
}

/** A text clip as latin-1 bytes (the source's bytes, line for line), gzip -9. @param {string} name @param {string[]} kept */
function writeTextGz(name, kept) {
  const bytes = Buffer.from(kept.join(""), "latin1");
  const gz = gzipSync(bytes, { level: 9 });
  if (Buffer.compare(gunzipSync(gz), bytes) !== 0)
    throw new Error(`${name}: gzip round trip differs`);
  write(name, gz);
}

/** @param {{ root: string, log?: (line: string) => void }} opts */
export async function writeCtFixture({ root, log = console.log }) {
  const manifest = /** @type {HistoryManifest} */ (
    JSON.parse(readFileSync(join(root, "history", "manifest.json"), "utf8"))
  );
  mkdirSync(OUT, { recursive: true });

  // Canals: the whole file, byte for byte.
  {
    const m = await shapefileMembers(sourceZip(root, manifest, "atack-canals"), () => true);
    const sf = open(m, "canals");
    write("canals.shp", m.shp);
    write("canals.dbf", m.dbf);
    write("canals.prj", m.prj);
    if (m.cpg) write("canals.cpg", m.cpg);
    log(`canals: ${String(sf.table.count)} rows (whole)`);
  }

  // Railroads: STATENAM = Connecticut.
  {
    const m = await shapefileMembers(sourceZip(root, manifest, "atack-rail"), () => true);
    const sf = open(m, "rail");
    const n = writeClip(
      "rail",
      m,
      sf,
      rowsWhere(sf.table, (r) => r["STATENAM"] === "Connecticut"),
    );
    log(`rail: ${String(n)} of ${String(sf.table.count)} rows`);
  }

  // Steamboat rivers: bbox meets CT's Albers bbox.
  {
    const m = await shapefileMembers(sourceZip(root, manifest, "atack-steamboat"), () => true);
    const sf = open(m, "steamboat");
    if (sf.crs.kind !== "albers") throw new Error("steamboat: expected an Albers .prj");
    const box = albersBox(albersParams(sf.crs), CT_BOX);
    /** @type {number[]} */
    const rows = [];
    sf.shapes.forEach((s, i) => {
      const b = partsBox(s.parts);
      if (b && b[0] <= box[2] && b[2] >= box[0] && b[1] <= box[3] && b[3] >= box[1]) rows.push(i);
    });
    const n = writeClip("steamboat", m, sf, rows);
    log(`steamboat: ${String(n)} of ${String(sf.table.count)} rows`);
  }

  // Newberry: the CT state file's versions that cover Middletown.
  {
    const m = await shapefileMembers(sourceZip(root, manifest, "newberry-ct"), (n) =>
      n.endsWith("/CT_Historical_Counties.shp"),
    );
    const sf = open(m, "newberry");
    const [x = 0, y = 0] = MIDDLETOWN;
    /** @type {number[]} */
    const rows = [];
    sf.shapes.forEach((s, i) => {
      if (inPolygon(s.parts, x, y)) rows.push(i);
    });
    const n = writeClip("newberry", m, sf, rows);
    log(`newberry: ${String(n)} of ${String(sf.table.count)} rows (versions covering Middletown)`);
  }

  // GNIS 2021 historical features: STATE_ALPHA = CT.
  /** @type {Set<string>} */
  const ctIds = new Set();
  {
    const zip = sourceZip(root, manifest, "gnis-hist");
    const txt = (await listZip(zip)).filter((n) => n.toLowerCase().endsWith(".txt"));
    if (txt.length !== 1)
      throw new Error(`gnis-hist: expected one .txt, found ${JSON.stringify(txt)}`);
    const all = lines(await readMember(zip, txt[0] ?? ""));
    const header = (all[0] ?? "")
      .replace(/^ï»¿/, "")
      .trimEnd()
      .split("|");
    const id = header.indexOf("FEATURE_ID");
    const st = header.indexOf("STATE_ALPHA");
    if (id < 0 || st < 0) throw new Error("gnis-hist: no FEATURE_ID or STATE_ALPHA column");
    const kept = all.slice(1).filter((l) => l.split("|")[st] === "CT");
    for (const l of kept) ctIds.add(l.split("|")[id] ?? "");
    writeTextGz("gnis-hist.txt.gz", [all[0] ?? "", ...kept]);
    log(`gnis-hist: ${String(kept.length)} of ${String(all.length - 1)} rows`);
  }

  // GNIS feature descriptions: the rows for those ids.
  {
    const zip = sourceZip(root, manifest, "gnis-desc");
    const txt = (await listZip(zip)).filter((n) => n.toLowerCase().endsWith(".txt"));
    if (txt.length !== 1)
      throw new Error(`gnis-desc: expected one .txt, found ${JSON.stringify(txt)}`);
    const all = lines(await readMember(zip, txt[0] ?? ""));
    const header = (all[0] ?? "")
      .replace(/^ï»¿/, "")
      .trimEnd()
      .split("|");
    const id = header.indexOf("feature_id");
    if (id < 0) throw new Error("gnis-desc: no feature_id column");
    const kept = all.slice(1).filter((l) => ctIds.has(l.split("|")[id] ?? ""));
    writeTextGz("gnis-desc.txt.gz", [all[0] ?? "", ...kept]);
    log(`gnis-desc: ${String(kept.length)} of ${String(all.length - 1)} rows`);
  }

  // NHPN v1995: the links with STFIPS = 9 (in NHPN_T01), joined on ID = LINKID.
  {
    const zip = sourceZip(root, manifest, "nhpn-ds6");
    const m = await shapefileMembers(zip, (n) => n.endsWith("/NHPN_1996.shp"));
    const sf = open(m, "nhpn");
    const t01Name = (await listZip(zip)).find((n) => n.toUpperCase().endsWith("/NHPN_T01.DBF"));
    if (!t01Name) throw new Error("nhpn-ds6: no NHPN_T01.DBF");
    const t01Bytes = await readMember(zip, t01Name);
    const t01 = readDbf(t01Bytes, {
      encoding: encodingFromCpg(null, "nhpn-t01"),
      what: "NHPN_T01.DBF",
    });
    const t01Rows = rowsWhere(t01, (r) => r["STFIPS"] === 9);
    const ids = new Set(t01Rows.map((r) => t01.row(r)["LINKID"]));
    const rows = rowsWhere(sf.table, (r) => ids.has(r["ID"]));
    if (rows.length !== t01Rows.length)
      throw new Error(
        `nhpn: ${String(t01Rows.length)} CT links in T01 but ${String(rows.length)} shapes`,
      );
    writeClip("nhpn", m, sf, rows);
    const t01Clip = clipDbf(t01Bytes, t01Rows);
    const back = readDbf(t01Clip, { encoding: "latin1", what: "ct/nhpn-t01.dbf" });
    t01Rows.forEach((r, i) => {
      if (JSON.stringify(back.row(i)) !== JSON.stringify(t01.row(r)))
        throw new Error(`nhpn-t01: row ${String(i)} differs from source row ${String(r)}`);
    });
    write("nhpn-t01.dbf", t01Clip);
    log(`nhpn: ${String(rows.length)} of ${String(sf.table.count)} links`);
  }

  // PR-511: CT records from roads1–3, then the five PA I-76 rows.
  {
    /** @type {string[]} */
    const ct = [];
    /** @type {string[]} */
    let pa = [];
    for (const id of /** @type {const} */ (["nber-roads1", "nber-roads2", "nber-roads3"])) {
      const all = lines(readFileSync(sourceZip(root, manifest, id)));
      for (const l of all) if (l.split(",")[4] === "9") ct.push(l);
      const at = all.findIndex((l) => l.startsWith(PA_I76));
      if (at >= 0) pa = all.slice(at, at + 5);
    }
    if (pa.length !== 5 || pa.some((l) => !/^\d+,\d+,760,\d+,42,/.test(l)))
      throw new Error(`pr511: expected five PA I-76 rows from ${PA_I76}, got ${String(pa.length)}`);
    write("pr511.csv", Buffer.from([...ct, ...pa].join(""), "latin1"));
    log(`pr511: ${String(ct.length)} CT rows + ${String(pa.length)} PA I-76 rows`);
  }

  // Routelog: the header plus the CT rows.
  {
    const all = lines(readFileSync(sourceZip(root, manifest, "nber-routelog")));
    const header = all[0] ?? "";
    if (!header.startsWith("statenm,")) throw new Error("routelog: no statenm header");
    const kept = all.slice(1).filter((l) => l.startsWith("CT,"));
    write("routelog.csv", Buffer.from([header, ...kept].join(""), "latin1"));
    log(`routelog: ${String(kept.length)} CT rows`);
  }

  let total = 0;
  for (const f of [
    "canals.shp",
    "canals.dbf",
    "canals.prj",
    "canals.cpg",
    "rail.shp",
    "rail.dbf",
    "rail.prj",
    "rail.cpg",
    "steamboat.shp",
    "steamboat.dbf",
    "steamboat.prj",
    "steamboat.cpg",
    "newberry.shp",
    "newberry.dbf",
    "newberry.prj",
    "gnis-hist.txt.gz",
    "gnis-desc.txt.gz",
    "nhpn.shp",
    "nhpn.dbf",
    "nhpn.prj",
    "nhpn-t01.dbf",
    "pr511.csv",
    "routelog.csv",
  ])
    total += statSync(join(OUT, f)).size;
  log(`${OUT}: ${String(total)} bytes`);
}

/**
 * The Albers bbox of a lon/lat box: the box's edges sampled every 0.01°
 * (a parallel is an arc in Albers, so its extremes need not be at corners).
 * @param {ReturnType<typeof albersParams>} p
 * @param {number[]} box
 */
export function albersBox(p, box) {
  const [w = 0, s = 0, e = 0, n = 0] = box;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  /** @param {number} lon @param {number} lat */
  const add = (lon, lat) => {
    const [x, y] = albersForward(p, lon, lat);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  };
  const steps = 200;
  for (let i = 0; i <= steps; i++) {
    const lon = w + ((e - w) * i) / steps;
    const lat = s + ((n - s) * i) / steps;
    add(lon, s);
    add(lon, n);
    add(w, lat);
    add(e, lat);
  }
  return [x0, y0, x1, y1];
}

/**
 * Whether (x, y) is inside a polygon record: even-odd over every ring, so a
 * hole counts out.
 * @param {readonly Float64Array[]} parts
 * @param {number} x
 * @param {number} y
 */
export function inPolygon(parts, x, y) {
  let inside = false;
  for (const p of parts)
    for (let i = 0, j = p.length - 2; i + 1 < p.length; j = i, i += 2) {
      const xi = p[i] ?? 0;
      const yi = p[i + 1] ?? 0;
      const xj = p[j] ?? 0;
      const yj = p[j + 1] ?? 0;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/** @param {readonly Float64Array[]} parts @returns {number[] | null} */
function partsBox(parts) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of parts)
    for (let i = 0; i + 1 < p.length; i += 2) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

if (import.meta.main) {
  try {
    await writeCtFixture(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
