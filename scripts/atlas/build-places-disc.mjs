// scripts/atlas/build-places-disc.mjs
// Builds the "Atlas Places" overlay disc (pkgId atlas-places; spec
// docs/superpowers/specs/2026-11-22-atlas-places-design.md) from the source
// mirror places/fetch.mjs fills:
//
//   /meta.json                  gzip JSON: { format: "places", places: { file,
//                               elevation, classes, counts } }
//   /places/features.json.gz    GNIS 2021 features + NRHP sites, columnar
//   /places/elevation.bin       ETOPO1 1° cells ("ATE1")
//
// and beside the ISO, <iso>.json: the build report (sizes, sha256, counts,
// sources).
//
//   bun scripts/atlas/build-places-disc.mjs --mirror <root> [--states CT,RI] --out <iso>
//
// `--states` keeps those USPS codes only (the committed Connecticut fixture
// is `--states CT`). Deterministic: the same mirror gives the same bytes.

/** @import {ElevationCell, ParkRow, PlaceRow} from "../../apps/atlas/places/format.ts" */
/** @import {PlacesManifestEntry} from "./places/sources.ts" */
/** @import {NrhpFeature} from "./places/nrhp.ts" */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import {
  SAMPLES_PER_DEGREE,
  encodeElevation,
  encodeFeatures,
  encodeParks,
} from "../../apps/atlas/places/format.ts";
import { readStreetsIsoParks } from "./places/agf-parks.ts";
import { buildIso } from "../lib/iso-builder.ts";
import { sha256File } from "./tiger/archive.mjs";
import { listZip, readMember } from "./history/zip.mjs";
import { ETOPO1, EtopoWindow, checkHeader } from "./places/etopo.ts";
import { emptyGnisRead, readGnisFile } from "./places/gnis.ts";
import { readNrhp } from "./places/nrhp.ts";
import { joinPopulation, readGazetteer } from "./places/population.ts";
import { PLACES_SOURCES, placesMirrorPath } from "./places/sources.ts";

export const VOLUME_LABEL = "Atlas Places";
export const FEATURES_FILE = "places/features.json.gz";
export const ELEVATION_FILE = "places/elevation.bin";
export const PARKS_FILE = "places/parks.bin";

/** @param {Uint8Array} b */
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
/** @param {Uint8Array} b */
const gzip = (b) => new Uint8Array(gzipSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const deflate = (b) => new Uint8Array(deflateRawSync(b, { level: 9 }));

/**
 * The 1° cells holding any row, sorted (south, then west).
 * @param {readonly PlaceRow[]} rows
 * @returns {[number, number][]}
 */
export function cellsOf(rows) {
  const keys = new Set();
  /** @type {[number, number][]} */
  const out = [];
  for (const r of rows) {
    const w = Math.floor(r.lon);
    const s = Math.floor(r.lat);
    const k = `${String(w)},${String(s)}`;
    if (keys.has(k)) continue;
    keys.add(k);
    out.push([w, s]);
  }
  return out.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/**
 * The disc from its parts: pure, so two builds of the same parts are the same bytes.
 * @param {{ rows: PlaceRow[], cells: ElevationCell[], counts: Record<string, unknown>, parks?: ParkRow[] }} parts
 */
export function assemblePlaces(parts) {
  const columns = encodeFeatures(parts.rows);
  const features = gzip(new TextEncoder().encode(JSON.stringify(columns)));
  const elevation = encodeElevation(parts.cells, SAMPLES_PER_DEGREE, deflate);
  const parks = parts.parks?.length ? encodeParks(parts.parks, deflate) : null;
  const meta = {
    format: "places",
    places: {
      file: FEATURES_FILE,
      elevation: ELEVATION_FILE,
      features: columns.id.length,
      cells: parts.cells.length,
      ...(parks && parts.parks ? { parks: PARKS_FILE, parkCount: parts.parks.length } : {}),
    },
  };
  const iso = buildIso({
    volumeLabel: VOLUME_LABEL,
    files: {
      "/meta.json": gzip(new TextEncoder().encode(JSON.stringify(meta))),
      [`/${FEATURES_FILE}`]: features,
      [`/${ELEVATION_FILE}`]: elevation,
      ...(parks ? { [`/${PARKS_FILE}`]: parks } : {}),
    },
    joliet: true,
    rockRidge: true,
  });
  return {
    iso,
    parts: {
      [FEATURES_FILE]: features.length,
      [ELEVATION_FILE]: elevation.length,
      ...(parks ? { [PARKS_FILE]: parks.length } : {}),
    },
  };
}

/** @param {string} root @param {{ entries: PlacesManifestEntry[] }} manifest @param {string} id */
function verified(root, manifest, id) {
  const spec = PLACES_SOURCES.find((s) => s.id === id);
  const entry = manifest.entries.find((e) => e.id === id);
  if (!spec || !entry)
    throw new Error(`${id}: not in the mirror's manifest (run places/fetch.mjs)`);
  const file = join(root, placesMirrorPath(spec));
  if (!existsSync(file)) throw new Error(`${id}: ${file} missing`);
  const sha = sha256File(file);
  if (sha !== entry.sha256)
    throw new Error(`${id}: ${file} sha256 ${sha} differs from the manifest's ${entry.sha256}`);
  return { file, entry };
}

/**
 * Streams the ETOPO1 grid out of its zip into the wanted cells.
 * @param {string} zip @param {[number, number][]} cells
 */
async function cutElevation(zip, cells) {
  const names = await listZip(zip);
  const bin = names.find((n) => n.endsWith(".bin"));
  const hdr = names.find((n) => n.endsWith(".hdr"));
  if (!bin || !hdr) throw new Error(`etopo1: ${zip} lacks its .bin or .hdr`);
  checkHeader(new TextDecoder().decode(await readMember(zip, hdr)), ETOPO1);
  const win = new EtopoWindow(cells, ETOPO1);
  const p = Bun.spawn(["unzip", "-p", zip, bin], { stdout: "pipe", stderr: "pipe" });
  for await (const chunk of p.stdout) win.push(chunk);
  const code = await p.exited;
  if (code !== 0) throw new Error(`etopo1: unzip -p exited ${String(code)}`);
  return win.finish();
}

/**
 * @param {{ mirror: string, out: string, states?: string[], parksIso?: string, log?: (line: string) => void }} opts
 */
export async function buildPlacesDisc(opts) {
  const log = opts.log ?? (() => {});
  const root = opts.mirror;
  const manifestPath = join(root, "places", "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`${manifestPath} missing (run places/fetch.mjs)`);
  const manifest = /** @type {{ entries: PlacesManifestEntry[] }} */ (
    JSON.parse(readFileSync(manifestPath, "utf8"))
  );
  const keep = opts.states ? new Set(opts.states) : null;

  // GNIS 2021: one file per state ("CT_Features_20210825.txt").
  const gnisZip = verified(root, manifest, "gnis-2021");
  const gnis = emptyGnisRead();
  const members = (await listZip(gnisZip.file)).filter((n) =>
    /^[A-Z]{2}_Features_\d{8}\.txt$/.test(n),
  );
  if (members.length === 0) throw new Error("gnis-2021: no state files in the zip");
  for (const name of members.sort()) {
    if (keep && !keep.has(name.slice(0, 2))) continue;
    readGnisFile(
      new TextDecoder("utf-8", { fatal: true }).decode(await readMember(gnisZip.file, name)),
      name,
      gnis,
      keep ?? undefined,
    );
  }
  log(
    `gnis: ${String(gnis.read)} rows read, ${String(gnis.rows.length)} kept, ${String(gnis.noCoords)} without coordinates`,
  );

  // The 2010 gazetteer is Latin-1 ("Cañon City" is 0xF1).
  const gazZip = verified(root, manifest, "gaz-places-2010");
  const gazText = new TextDecoder("latin1").decode(
    await readMember(gazZip.file, "Gaz_places_national.txt"),
  );
  const gaz = readGazetteer(gazText).filter((g) => !keep || keep.has(g.state));
  const pop = joinPopulation(gnis.rows, gaz);
  log(`population: ${String(pop.joined)} of ${String(pop.gazetteer)} gazetteer places joined`);

  /** @param {"nrhp" | "nrhp-polygons"} id @returns {NrhpFeature[]} */
  const nrhpLayer = (id) =>
    /** @type {{ features: NrhpFeature[] }} */ (
      JSON.parse(readFileSync(verified(root, manifest, id).file, "utf8"))
    ).features;
  // Points first: a property mapped both ways keeps its point.
  const nrhp = readNrhp([...nrhpLayer("nrhp"), ...nrhpLayer("nrhp-polygons")], keep ?? undefined);
  log(`nrhp: ${String(nrhp.rows.length)} sites of ${String(nrhp.read)}`);

  const rows = [...gnis.rows, ...nrhp.rows];
  const cellList = cellsOf(rows);
  log(`elevation: ${String(cellList.length)} cells`);
  const cells = await cutElevation(verified(root, manifest, "etopo1").file, cellList);
  const parkRows = opts.parksIso ? readStreetsIsoParks(opts.parksIso, opts.states) : null;
  if (parkRows) log(`parks: ${String(parkRows.length)}`);

  const counts = {
    gnisRead: gnis.read,
    gnisNoCoords: gnis.noCoords,
    gnisDuplicate: gnis.duplicate,
    gnisOtherState: gnis.otherState,
    kept: { ...gnis.kept, "Historic site": nrhp.rows.length },
    population: pop,
    nrhp: {
      read: nrhp.read,
      removed: nrhp.removed,
      duplicate: nrhp.duplicate,
      noCoords: nrhp.noCoords,
      otherState: nrhp.otherState,
      noYear: nrhp.noYear,
    },
    cells: cells.length,
    ...(parkRows ? { parks: parkRows.length } : {}),
  };
  const { iso, parts } = assemblePlaces({
    rows,
    cells,
    counts,
    ...(parkRows ? { parks: parkRows } : {}),
  });
  const report = {
    bytes: iso.length,
    sha256: sha256(iso),
    parts,
    states: opts.states ?? "all",
    counts,
    sources: manifest.entries.map((e) => ({
      id: e.id,
      url: e.url,
      bytes: e.bytes,
      sha256: e.sha256,
      fetched: e.fetched,
    })),
  };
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
  /** @type {{ mirror?: string, out?: string, states?: string[], parksIso?: string }} */
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === "--mirror") {
      if (!v) throw new Error("--mirror needs a directory");
      o.mirror = v.startsWith("~/") ? join(homedir(), v.slice(2)) : v;
      i++;
    } else if (a === "--out") {
      if (!v) throw new Error("--out needs a path");
      o.out = v;
      i++;
    } else if (a === "--states") {
      if (!v || !/^[A-Z]{2}(,[A-Z]{2})*$/.test(v))
        throw new Error("--states takes USPS codes, CT,RI");
      o.states = v.split(",");
      i++;
    } else if (a === "--parks-iso") {
      const v = argv[i + 1];
      if (!v) throw new Error("--parks-iso requires a path");
      o.parksIso = v;
      i++;
    } else throw new Error(`unknown argument ${String(a)}`);
  }
  if (!o.mirror) throw new Error("--mirror <root> is required");
  if (!o.out) throw new Error("--out <iso> is required");
  return {
    mirror: o.mirror,
    out: o.out,
    ...(o.states ? { states: o.states } : {}),
    ...(o.parksIso ? { parksIso: o.parksIso } : {}),
  };
}

if (import.meta.main) {
  try {
    const t0 = performance.now();
    const r = await buildPlacesDisc({
      ...parseArgs(process.argv.slice(2)),
      log: (line) => {
        console.error(line);
      },
    });
    console.log(
      `${String(r.bytes)} bytes, sha256 ${r.sha256}\n${JSON.stringify(r.parts)}\n${JSON.stringify(r.counts.kept)}\n` +
        `${((performance.now() - t0) / 1000).toFixed(1)} s, peak RSS ${String(Math.round(process.resourceUsage().maxRSS / 1024))} MB`,
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
