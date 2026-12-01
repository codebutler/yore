// scripts/atlas/build-history-disc.mjs
// Builds the "Atlas History" overlay disc (pkgId atlas-history): Atack's
// railroads, canals and steamboat rivers, Newberry's historic county lines,
// Interstates by year (PR-511 placed on NHPN v1995) and GNIS former places.
// It is never routable: no graph, no Directions text.
//
//   bun scripts/atlas/build-history-disc.mjs --fixture ct --out test-fixtures/atlas-history-ct.iso
//   bun scripts/atlas/build-history-disc.mjs --mirror <root> --out <iso>
//
// --fixture ct reads the committed Connecticut clips (test-fixtures/atlas-history/ct);
// --mirror reads the source mirror fetch.mjs fills (<root>/history/...), each
// file checked against the mirror's manifest first. The damaged Newberry
// Gen001 zip is read only through zip.mjs. WGS84 (Gen001, NHPN) is read as
// NAD83 (spec, Datum).
//
// Disc layout:
//   /meta.json               gzip JSON: { format: "history", history: { file,
//                            places, layers, railYears, interstateYears } }
//   /history.bin             ATH1 (apps/atlas/history/format.ts)
//   /history/places.json.gz  gzip JSON array of FormerPlace
// and beside the ISO, <iso>.json: the build report (sizes, sha256, counts,
// every unplaced Interstate segment, the steamboat quirks applied, degenerate
// parts skipped per layer, features the encoder refused, and the sources).
//
// Memory: every source's bytes are read first (async), then each layer is
// parsed, streamed row by row into the encoder and let go before the next.
// Nothing is written until the whole disc is built; a source the readers
// refuse (an unknown shape type, projection, .cpg or field) stops the build
// with the file named and leaves no file behind. Deterministic: the same
// sources give the same bytes (fixed deflate level, xorriso's pinned dates,
// no clock time or absolute path in the report).
//
// Nothing here publishes: the registry row stays unpublished (bytes 0).

/** @import {HistoryFeature, HistoryLayer} from "../../apps/atlas/history/format.ts" */
/** @import {HistoryManifest, HistoryManifestEntry, HistorySourceId} from "./history/sources.ts" */
/** @import {PartStats, SteamboatStats} from "./history/atack.ts" */
/** @import {CountyStats} from "./history/newberry.ts" */
/** @import {Unplaced} from "./history/interstates.ts" */
/** @import {ShapeType} from "./shp/shp.ts" */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, gunzipSync, gzipSync } from "node:zlib";
import {
  HISTORY_FILE,
  HISTORY_LAYERS,
  NEVER,
  encodeHistory,
  historyFeatureProblem,
} from "../../apps/atlas/history/format.ts";
import { buildIso } from "../lib/iso-builder.ts";
import { collectGarbage } from "./tiger/disc.ts";
import { encodingFromCpg, readDbf } from "./shp/dbf.ts";
import { readShapefile } from "./shp/shapefile.ts";
import { canalFeatures, railroadFeatures, steamboatFeatures } from "./history/atack.ts";
import { chainLines } from "./history/chain.ts";
import { formerPlaces } from "./history/gnis.ts";
import { matchInterstates } from "./history/interstates.ts";
import { countyFeatures } from "./history/newberry.ts";
import { nhpnLinks } from "./history/nhpn.ts";
import { parsePr511, parseRouteLog } from "./history/pr511.ts";
import { HISTORY_SOURCES, fetchUrl } from "./history/sources.ts";
import { listZip, readMember, shapefileMembers, verifiedSource } from "./history/zip.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../..");
export const VOLUME_LABEL = "Atlas History";
export const PLACES_FILE = "history/places.json.gz";
/** The committed CT clips. */
export const CT_FIXTURE_DIR = join(REPO, "test-fixtures/atlas-history/ct");
/** The day the CT clips' sources were fetched (test-fixtures/atlas-history/ct/SOURCES.md). */
const CT_FETCHED = "2026-11-20";

/** @param {Uint8Array} b */
const gzip = (b) => new Uint8Array(gzipSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const deflate = (b) => new Uint8Array(deflateRawSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const latin1 = new TextDecoder("latin1");
/** GNIS text is UTF-8 (an invalid byte stops the build); its BOM is kept for formerPlaces to strip. */
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
/** Buffer's latin1 maps bytes 1:1 (TextDecoder's is windows-1252). @param {Uint8Array} b */
const bytesText = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1");

/**
 * @typedef {{ shp: Uint8Array, dbf: Uint8Array, prj: string, cpg: string | null }} ShapefileFiles
 * @typedef {{
 *   rail: ShapefileFiles | null,
 *   canal: ShapefileFiles | null,
 *   steamboat: ShapefileFiles | null,
 *   county: ShapefileFiles | null,
 *   nhpn: ShapefileFiles | null,
 *   t01: Uint8Array | null,
 *   pr511: { name: string, text: string }[],
 *   routelog: string,
 *   gnisHist: string,
 *   gnisDesc: string | null,
 *   sources: HistoryManifestEntry[],
 * }} Raw
 */

/** @param {HistorySourceId} id */
function spec(id) {
  const s = HISTORY_SOURCES.find((x) => x.id === id);
  if (!s) throw new Error(`no source ${id}`);
  return s;
}

/**
 * The CT clips, read off `dir`. Each clip file is listed as a source with the
 * id and URL it was cut from, and its own bytes and sha256.
 * @param {string} dir
 * @returns {Raw}
 */
function readFixture(dir) {
  /** @type {HistoryManifestEntry[]} */
  const sources = [];
  /** @param {string} name @param {HistorySourceId[]} ids */
  const file = (name, ids) => {
    const path = join(dir, name);
    const bytes = new Uint8Array(readFileSync(path));
    for (const id of ids) {
      const s = spec(id);
      sources.push({
        id,
        path: relative(REPO, path).split("\\").join("/"),
        url: fetchUrl(s),
        bytes: bytes.length,
        sha256: sha256(bytes),
        fetched: CT_FETCHED,
        ...(s.wayback ? { capture: s.wayback } : {}),
      });
    }
    return bytes;
  };
  /** @param {string} stem @param {HistorySourceId} id @returns {ShapefileFiles} */
  const shapefile = (stem, id) => ({
    shp: file(`${stem}.shp`, [id]),
    dbf: file(`${stem}.dbf`, [id]),
    prj: latin1.decode(file(`${stem}.prj`, [id])),
    cpg: existsSync(join(dir, `${stem}.cpg`)) ? latin1.decode(file(`${stem}.cpg`, [id])) : null,
  });
  return {
    rail: shapefile("rail", "atack-rail"),
    canal: shapefile("canals", "atack-canals"),
    steamboat: shapefile("steamboat", "atack-steamboat"),
    county: shapefile("newberry", "newberry-ct"),
    nhpn: shapefile("nhpn", "nhpn-ds6"),
    t01: file("nhpn-t01.dbf", ["nhpn-ds6"]),
    pr511: [
      {
        name: "pr511.csv",
        text: bytesText(file("pr511.csv", ["nber-roads1", "nber-roads2", "nber-roads3"])),
      },
    ],
    routelog: bytesText(file("routelog.csv", ["nber-routelog"])),
    gnisHist: utf8.decode(gunzipSync(file("gnis-hist.txt.gz", ["gnis-hist"]))),
    gnisDesc: utf8.decode(gunzipSync(file("gnis-desc.txt.gz", ["gnis-desc"]))),
    sources,
  };
}

/** @param {Awaited<ReturnType<typeof shapefileMembers>>} m @returns {ShapefileFiles} */
const toFiles = (m) => ({
  shp: m.shp,
  dbf: m.dbf,
  prj: latin1.decode(m.prj),
  cpg: m.cpg ? latin1.decode(m.cpg) : null,
});

/** A zip's one `.txt` member, as text. @param {string} zip @param {string} what */
async function oneText(zip, what) {
  const txt = (await listZip(zip)).filter((n) => n.toLowerCase().endsWith(".txt"));
  if (txt.length !== 1) throw new Error(`${what}: expected one .txt, found ${JSON.stringify(txt)}`);
  return utf8.decode(await readMember(zip, txt[0] ?? ""));
}

/**
 * The national sources off the mirror, each checked against its manifest entry.
 * @param {string} root
 * @returns {Promise<Raw>}
 */
async function readMirror(root) {
  const manifestPath = join(root, "history", "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`${manifestPath} missing (run fetch.mjs)`);
  const manifest = /** @type {HistoryManifest} */ (JSON.parse(readFileSync(manifestPath, "utf8")));
  /** @type {HistorySourceId[]} */
  const used = [];
  /** @param {HistorySourceId} id */
  const src = (id) => {
    used.push(id);
    return verifiedSource(root, manifest, id);
  };
  const all = () => true;
  const rail = toFiles(await shapefileMembers(src("atack-rail"), all));
  const canal = toFiles(await shapefileMembers(src("atack-canals"), all));
  const steamboat = toFiles(await shapefileMembers(src("atack-steamboat"), all));
  const county = toFiles(await shapefileMembers(src("newberry-us"), all));
  const nhpnZip = src("nhpn-ds6");
  const nhpn = toFiles(await shapefileMembers(nhpnZip, (n) => n.endsWith("/NHPN_1996.shp")));
  const t01Name = (await listZip(nhpnZip)).find((n) => n.toUpperCase().endsWith("/NHPN_T01.DBF"));
  if (!t01Name) throw new Error("nhpn-ds6: no NHPN_T01.DBF");
  const t01 = await readMember(nhpnZip, t01Name);
  /** @type {{ name: string, text: string }[]} */
  const pr511 = [];
  for (const id of /** @type {const} */ (["nber-roads1", "nber-roads2", "nber-roads3"])) {
    const path = src(id);
    pr511.push({ name: path.slice(path.lastIndexOf("/") + 1), text: readFileSync(path, "latin1") });
  }
  const routelog = readFileSync(src("nber-routelog"), "latin1");
  const gnisHist = await oneText(src("gnis-hist"), "gnis-hist");
  const gnisDesc = await oneText(src("gnis-desc"), "gnis-desc");
  const order = HISTORY_SOURCES.map((s) => s.id);
  const sources = manifest.entries
    .filter((e) => used.includes(e.id))
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return {
    rail,
    canal,
    steamboat,
    county,
    nhpn,
    t01,
    pr511,
    routelog,
    gnisHist,
    gnisDesc,
    sources,
  };
}

/** Hundredths of a mile summed exactly, reported in miles. @param {number} h */
const miles = (h) => h / 100;

/**
 * Builds the disc and its report from `raw`, letting go of each source once
 * it is encoded.
 * @param {Raw} raw
 * @param {(line: string) => void} log
 */
function assemble(raw, log) {
  // A full collection at each stage, as the TIGER build does: Bun collects
  // lazily, so a layer's dropped arrays would still count in the next one's
  // memory (national build: peak RSS 2.4 GB without, 1.7 GB with).
  /** @param {string} what */
  const stage = (what) => {
    collectGarbage();
    const mb = (/** @type {number} */ n) => String(Math.round(n / 2 ** 20));
    const m = process.memoryUsage();
    log(`${what} (rss ${mb(m.rss)} MB, heap ${mb(m.heapUsed)} MB)`);
  };
  /** Features each reader gave, and the lines encoded (refused ones left out, Atack's joined). */
  /** @type {Record<HistoryLayer, number>} */
  const read = { rail: 0, canal: 0, steamboat: 0, county: 0, interstate: 0 };
  /** @type {Record<HistoryLayer, number>} */
  const features = { rail: 0, canal: 0, steamboat: 0, county: 0, interstate: 0 };
  /** @type {PartStats} */
  const railStats = { degenerate: 0 };
  /** @type {PartStats} */
  const canalStats = { degenerate: 0 };
  /** @type {SteamboatStats} */
  const steamboatStats = { degenerate: 0, quirks: [] };
  /** @type {CountyStats} */
  const countyStats = { degenerate: 0, noJan1: 0, versions: 0 };
  /** @type {{ layer: HistoryLayer, from: number | null, until: number | null, building: number | null, at: [number, number] | null, problem: string }[]} */
  const refused = [];
  /** The first and last year of the lines encoded, per layer the meta names. */
  /** @type {{ rail: [number, number] | null, interstate: [number, number] | null }} */
  const years = { rail: null, interstate: null };

  /**
   * @param {ShapefileFiles | null} files
   * @param {ShapeType} type
   * @param {string} what
   */
  const open = (files, type, what) => {
    if (!files) throw new Error(`${what}: read twice`);
    return readShapefile(files, { accept: [type], what });
  };
  /** @param {[number, number] | null} r @param {number} y @returns {[number, number]} */
  const widen = (r, y) => (r ? [Math.min(r[0], y), Math.max(r[1], y)] : [y, y]);

  /**
   * The features the encoder can hold, each source feature counted in
   * `read` and each it would refuse listed in `refused` (before any joining,
   * so both count the sources' own lines).
   * @param {Iterable<HistoryFeature>} src
   * @returns {Generator<HistoryFeature>}
   */
  function* valid(src) {
    for (const f of src) {
      read[f.layer]++;
      const problem = historyFeatureProblem(f);
      if (problem !== null) {
        const p = f.line[0];
        refused.push({
          layer: f.layer,
          from: f.from,
          until: f.until,
          building: f.building,
          at: p ? [p[0] / 1e6, p[1] / 1e6] : null,
          problem: problem.replace(/^:\s*/, "").trim(),
        });
        continue;
      }
      yield f;
    }
  }

  /** `src` as encoded: counted in `features`, its years widening the meta's. @param {Iterable<HistoryFeature>} src */
  function* encoded(src) {
    for (const f of src) {
      features[f.layer]++;
      if (f.layer === "rail" && f.from !== null) years.rail = widen(years.rail, f.from);
      if (f.layer === "interstate" && f.from !== null && f.from !== NEVER)
        years.interstate = widen(years.interstate, f.from);
      yield f;
    }
  }

  // The Interstates first, so NHPN's bytes go before the big layers are
  // parsed: NHPN links joined to their T01 rows, PR-511 placed on them.
  stage("nhpn");
  const nhpn = open(raw.nhpn, 3, "nhpn");
  raw.nhpn = null;
  if (!raw.t01) throw new Error("NHPN_T01.DBF: read twice");
  const t01 = readDbf(raw.t01, {
    encoding: encodingFromCpg(null, "NHPN_T01"),
    what: "NHPN_T01.DBF",
  });
  raw.t01 = null;
  const pr = parsePr511(raw.pr511);
  const ix = matchInterstates(nhpnLinks(nhpn, t01), pr.segments, parseRouteLog(raw.routelog));

  // Then one layer at a time: parse, stream, let go. Atack's pieces that
  // meet end to end with the same years are joined (history/chain.ts): the
  // national railroads are 84,609 pieces, and the map draws each one.
  function* all() {
    stage("rail");
    let s = open(raw.rail, 3, "rail");
    raw.rail = null;
    yield* encoded(chainLines([...valid(railroadFeatures(s, railStats))]));
    stage("canal");
    s = open(raw.canal, 3, "canal");
    raw.canal = null;
    yield* encoded(chainLines([...valid(canalFeatures(s, canalStats))]));
    stage("steamboat");
    s = open(raw.steamboat, 3, "steamboat");
    raw.steamboat = null;
    yield* encoded(chainLines([...valid(steamboatFeatures(s, steamboatStats))]));
    stage("county");
    s = open(raw.county, 5, "county");
    raw.county = null;
    yield* encoded(valid(countyFeatures(s, countyStats)));
    stage("interstate");
    yield* encoded(valid(ix.features));
  }

  const bin = encodeHistory(all(), deflate);
  const railYears = years.rail;
  const interstateYears = years.interstate;
  if (!railYears) throw new Error("rail: no railroad lines (railYears unknown)");
  if (!interstateYears)
    throw new Error("interstate: no opened Interstate segment (interstateYears unknown)");

  stage("history.bin encoded; places");
  const gnis = formerPlaces(raw.gnisHist, raw.gnisDesc);
  const places = gzip(new TextEncoder().encode(JSON.stringify(gnis.places)));

  const meta = {
    format: "history",
    history: {
      file: HISTORY_FILE,
      places: PLACES_FILE,
      layers: HISTORY_LAYERS.filter((layer) => layer !== "station" && layer !== "shinkansen"),
      railYears,
      interstateYears,
    },
  };
  stage("iso");
  const iso = buildIso({
    volumeLabel: VOLUME_LABEL,
    files: {
      "/meta.json": gzip(new TextEncoder().encode(JSON.stringify(meta))),
      [`/${HISTORY_FILE}`]: bin,
      [`/${PLACES_FILE}`]: places,
    },
    joliet: true,
    rockRidge: true,
  });

  // The Interstate match, as Task 6 reported it: miles are PR-511's own
  // (hundredths summed exactly); the share is the miles placed with an
  // opening year over every segment's miles, unparsed ones included.
  const unplacedSet = new Set(ix.unplaced.map((u) => u.segment));
  let totalH = 0;
  let placedH = 0;
  let placedYearH = 0;
  let placedSegments = 0;
  for (const s of pr.segments) {
    totalH += s.lengthHundredths;
    if (unplacedSet.has(s)) continue;
    placedSegments++;
    placedH += s.lengthHundredths;
    if (s.open !== null) placedYearH += s.lengthHundredths;
  }
  /** @type {Record<Unplaced["reason"], { segments: number, miles: number }>} */
  const byReason = {
    mileage: { segments: 0, miles: 0 },
    ring: { segments: 0, miles: 0 },
    "no geometry": { segments: 0, miles: 0 },
    "past end": { segments: 0, miles: 0 },
    "route code": { segments: 0, miles: 0 },
  };
  /** @type {Record<string, number>} */
  const reasonH = {};
  for (const u of ix.unplaced) {
    byReason[u.reason].segments++;
    reasonH[u.reason] = (reasonH[u.reason] ?? 0) + u.segment.lengthHundredths;
  }
  for (const [k, v] of Object.entries(byReason)) v.miles = miles(reasonH[k] ?? 0);

  const report = {
    bytes: iso.length,
    sha256: sha256(iso),
    parts: { [HISTORY_FILE]: bin.length, places: places.length },
    // rail, canal and steamboat count the lines their readers gave (one per
    // part); `onDisc` counts the lines encoded: the rest are in `refused`,
    // and Atack's pieces that meet end to end with the same years are
    // joined into one line (history/chain.ts).
    // interstatePlaced and interstateUnplaced count PR-511 segments.
    counts: {
      rail: read.rail,
      canal: read.canal,
      steamboat: read.steamboat,
      countyVersions: countyStats.versions,
      countyNoJan1: countyStats.noJan1,
      interstatePlaced: placedSegments,
      interstateUnplaced: ix.unplaced.length,
      places: gnis.places.length,
      placesNoCoords: gnis.noCoords,
    },
    onDisc: features,
    unplaced: ix.unplaced.map((u) => ({
      state: u.segment.state,
      route: u.segment.route,
      start: miles(u.segment.startHundredths),
      reason: u.reason,
    })),
    steamboatQuirks: steamboatStats.quirks,
    degenerateParts: {
      rail: railStats.degenerate,
      canal: canalStats.degenerate,
      steamboat: steamboatStats.degenerate,
      county: countyStats.degenerate,
    },
    refused,
    gnis: { rows: gnis.rows, noCoords: gnis.noCoords, described: gnis.described },
    interstates: {
      segments: pr.segments.length,
      miles: miles(totalH),
      placedSegments,
      placedMiles: miles(placedH),
      placedWithYearMiles: miles(placedYearH),
      sharePlacedWithYear: totalH > 0 ? Math.round((placedYearH / totalH) * 10000) / 10000 : 0,
      byReason,
      routes: ix.routes.length,
      routesPlaced: ix.routes.filter((r) => r.placed).length,
      repeated: pr.repeated,
      malformed: pr.malformed,
      badDates: pr.badDates,
    },
    sources: raw.sources,
  };
  return { iso, report };
}

/**
 * Builds the history disc and writes `<out>` and `<out>.json`, both only once
 * the whole disc is built. Returns the report.
 * @param {{ fixture?: "ct", fixtureDir?: string, mirror?: string, out: string, log?: (line: string) => void }} opts
 */
export async function buildHistoryDisc(opts) {
  if (!!opts.mirror === !!(opts.fixture || opts.fixtureDir))
    throw new Error("give either --fixture ct or --mirror <root>");
  const raw = opts.mirror
    ? await readMirror(opts.mirror)
    : readFixture(opts.fixtureDir ?? CT_FIXTURE_DIR);
  const { iso, report } = assemble(raw, opts.log ?? (() => {}));
  const json = opts.out + ".json";
  writeFileSync(opts.out + ".tmp", iso);
  writeFileSync(json + ".tmp", JSON.stringify(report, null, 2) + "\n");
  try {
    renameSync(json + ".tmp", json);
    renameSync(opts.out + ".tmp", opts.out);
  } catch (e) {
    rmSync(opts.out + ".tmp", { force: true });
    rmSync(json + ".tmp", { force: true });
    throw e;
  }
  return report;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ fixture?: "ct", mirror?: string, out?: string }} */
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === "--fixture") {
      if (v !== "ct") throw new Error("--fixture takes ct");
      o.fixture = v;
      i++;
    } else if (a === "--mirror") {
      if (!v) throw new Error("--mirror needs a directory");
      o.mirror = v.startsWith("~/") ? join(homedir(), v.slice(2)) : v;
      i++;
    } else if (a === "--out") {
      if (!v) throw new Error("--out needs a path");
      o.out = v;
      i++;
    } else throw new Error(`unknown argument ${String(a)}`);
  }
  if (!o.out) throw new Error("--out <iso> is required");
  return { ...o, out: o.out };
}

if (import.meta.main) {
  try {
    const t0 = performance.now();
    const r = await buildHistoryDisc({
      ...parseArgs(process.argv.slice(2)),
      log: (line) => {
        console.error(line);
      },
    });
    const c = r.counts;
    console.log(
      `${String(r.bytes)} bytes, sha256 ${r.sha256}\n` +
        `rail ${String(c.rail)}, canal ${String(c.canal)}, steamboat ${String(c.steamboat)}, ` +
        `county versions ${String(c.countyVersions)} (${String(c.countyNoJan1)} span no 1 January), ` +
        `Interstate segments placed ${String(c.interstatePlaced)}, unplaced ${String(c.interstateUnplaced)} ` +
        `(${(r.interstates.sharePlacedWithYear * 100).toFixed(2)}% of miles placed with a year), ` +
        `places ${String(c.places)} (${String(c.placesNoCoords)} without coordinates), ` +
        `refused ${String(r.refused.length)}\n` +
        `${((performance.now() - t0) / 1000).toFixed(1)} s, peak RSS ${String(Math.round(process.resourceUsage().maxRSS / 1024))} MB`,
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
