// scripts/atlas/history/fetch.mjs
// Fills the history disc's source mirror, once, so the build reads local
// files only. Layout (sources.ts):
//
//   <root>/history/<id>/<file name>     one file per source
//   <root>/history/manifest.json        id, path, url, bytes, sha256, fetched
//
//   bun scripts/atlas/history/fetch.mjs [--mirror <root>]
//
// The root defaults to ~/Library/Caches/pc/tiger-sources (the TIGER source
// mirror's). A root under /Volumes/<v>/ is refused, before anything is
// written, when /Volumes/<v> is not a mounted volume.
//
// Sequential: one request at a time, through curl with no retries of its
// own, as `HISTORY_USER_AGENT` (generic and true; not TIGER's mirror UA). A non-200 answer, a body that is HTML, or bytes that disagree with
// the source table stop the run with the source named; nothing is retried.
// nhpn-ds6 reads one member of a 437 MB archive with an HTTP range (206
// checked) and mirrors the inflated member. A file already present whose
// sha256 matches its manifest entry is not fetched again; one that does not
// match stops the run (the mirror is never silently rewritten).
//
// NBER's files come from their Wayback Machine captures (raw `id_` URLs,
// sources.ts); data.nber.org is never requested. archive.org requests are
// paced ARCHIVE_PAUSE_MS apart, and each entry records its capture.
//
// After fetching, newberry-us's shapefile is opened with the strict reader
// and its fields and CRS checked, so a changed upstream file fails here.
// Newberry's download page (its reuse statement) is saved beside its zip.

/** @import {HistoryManifest, HistoryManifestEntry, HistorySourceSpec} from "./sources.ts" */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readShapefile } from "../shp/shapefile.ts";
import { run, sha256File } from "../tiger/archive.mjs";
import { checkMirrorRoot } from "../tiger/sources.ts";
import {
  HISTORY_SOURCES,
  HISTORY_USER_AGENT,
  expectedBytes,
  extractMember,
  fetchUrl,
  finalUrlAllowed,
  memberRange,
  mirrorPath,
  refuseHtml,
} from "./sources.ts";
import { listZip, readMember } from "./zip.mjs";

export const DEFAULT_ROOT = join(homedir(), "Library", "Caches", "pc", "tiger-sources");
const NEWBERRY_PAGE = "https://publications.newberry.org/ahcb/downloads/";
/** The pause before each archive.org request after the first. */
const ARCHIVE_PAUSE_MS = 5000;

/**
 * GETs `url` into `file` (an HTTP range when given): the status, 0 when the
 * transfer failed. No retries. A redirect off the request's host throws.
 * @param {string} url
 * @param {string} file
 * @param {string} [range]
 */
async function curlGet(url, file, range) {
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const args = ["-sSL", "--proto-redir", "=https", "--max-time", "600", "-A", HISTORY_USER_AGENT];
  if (range) args.push("-r", range);
  args.push("-o", file, "-w", "%{http_code} %{url_effective}", url);
  const r = await run("download", "curl", args, { ok: () => true });
  if (r.code !== 0) return 0;
  const [code = "", final = ""] = r.stdout.trim().split(" ");
  if (!finalUrlAllowed(url, final)) {
    rmSync(file, { force: true });
    throw new Error(`refusing ${url}: it redirected to ${final}, off its own host`);
  }
  return Number(code) || 0;
}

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

/** @param {string} path @returns {HistoryManifest} */
function readManifest(path) {
  if (!existsSync(path)) return { entries: [], pages: [] };
  const m = /** @type {HistoryManifest} */ (JSON.parse(readFileSync(path, "utf8")));
  return { entries: m.entries, pages: m.pages };
}

/** @param {string} path @param {HistoryManifest} m */
function writeManifest(path, m) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + ".tmp", JSON.stringify(m, null, 2) + "\n");
  renameSync(path + ".tmp", path);
}

const today = () => new Date().toISOString().slice(0, 10);

/** @param {string} file */
function head(file) {
  return readFileSync(file).subarray(0, 512);
}

/**
 * Fetches one source into `file` (via a `.part`), checking status, HTML and bytes.
 * @param {HistorySourceSpec} spec
 * @param {string} file
 */
async function fetchSource(spec, file) {
  const part = file + ".part";
  if (spec.member) {
    const ranged = part + ".range";
    const status = await curlGet(spec.url, ranged, memberRange(spec.member));
    if (status !== 206)
      throw new Error(`${spec.id}: HTTP ${String(status)} for a ranged read (expected 206)`);
    refuseHtml(head(ranged), spec.id);
    writeFileSync(part, extractMember(readFileSync(ranged), spec.member, spec.id));
    rmSync(ranged, { force: true });
  } else {
    const url = fetchUrl(spec);
    const status = await curlGet(url, part);
    if (status !== 200) throw new Error(`${spec.id}: HTTP ${String(status)} ${url}`);
    refuseHtml(head(part), spec.id);
  }
  const size = statSync(part).size;
  const want = expectedBytes(spec);
  if (want !== null && size !== want)
    throw new Error(`${spec.id}: ${String(size)} bytes, expected ${String(want)}`);
  renameSync(part, file);
}

/**
 * Opens newberry-us's shapefile with the strict reader: Polygons, the four
 * fields Task 4 reads, and a geographic CRS. Throws on any surprise.
 *
 * The plan expected NAD83, but Gen001's .prj is GCS_WGS_1984 (checked
 * 2026-11-20; the CT_AtlasHCB state file is NAD83). WGS84 is accepted as
 * NAD83 under the spec's Datum rule, exactly as NHPN's is; anything else
 * (projected, NAD27) stops the run.
 * @param {string} zip
 * @param {(line: string) => void} log
 */
export async function checkNewberry(zip, log) {
  const names = await listZip(zip);
  const shp = names.filter((n) => n.toLowerCase().endsWith(".shp"));
  if (shp.length !== 1)
    throw new Error(`newberry-us: expected one .shp, found ${JSON.stringify(shp)}`);
  const stem = (shp[0] ?? "").slice(0, -4);
  /** @param {string} ext */
  const find = (ext) => names.find((n) => n.toLowerCase() === `${stem}.${ext}`.toLowerCase());
  const dbfName = find("dbf");
  const prjName = find("prj");
  if (!dbfName || !prjName) throw new Error(`newberry-us: ${stem} lacks its .dbf or .prj`);
  const cpgName = find("cpg");
  const sf = readShapefile(
    {
      shp: await readMember(zip, `${stem}.shp`),
      dbf: await readMember(zip, dbfName),
      prj: new TextDecoder("latin1").decode(await readMember(zip, prjName)),
      cpg: cpgName ? new TextDecoder("latin1").decode(await readMember(zip, cpgName)) : null,
    },
    { accept: [5], what: `newberry-us ${stem}` },
  );
  const fields = sf.table.fields.map((f) => f.name);
  for (const want of ["NAME", "FIPS", "START_DATE", "END_DATE"])
    if (!fields.includes(want)) throw new Error(`newberry-us: missing field ${want}`);
  // parsePrj already refuses any datum but NAD83 and WGS84.
  if (sf.crs.kind !== "geographic")
    throw new Error(`newberry-us: CRS ${JSON.stringify(sf.crs)}, expected geographic NAD83`);
  log(
    `newberry-us: ${stem}: ${String(sf.table.count)} polygons, fields ${fields.join(" ")}, geographic ${sf.crs.datum}${sf.crs.datum === "WGS84" ? " (accepted as NAD83)" : ""}`,
  );
}

/**
 * @param {{ root: string, log?: (line: string) => void }} opts
 * @returns {Promise<HistoryManifest>}
 */
export async function fetchMirror({ root, log = console.log }) {
  checkMirrorRoot(root, (p) => (existsSync(p) ? statSync(p).dev : null));
  const manifestPath = join(root, "history", "manifest.json");
  const manifest = readManifest(manifestPath);
  let archiveRequests = 0;
  for (const spec of HISTORY_SOURCES) {
    const rel = mirrorPath(spec);
    const file = join(root, rel);
    const listed = manifest.entries.find((e) => e.id === spec.id);
    if (listed && existsSync(file)) {
      const sha = sha256File(file);
      if (sha !== listed.sha256)
        throw new Error(
          `${spec.id}: ${file} sha256 ${sha} differs from the manifest's ${listed.sha256}`,
        );
      log(`${spec.id}: present, sha256 matches`);
      continue;
    }
    if (spec.wayback && archiveRequests++ > 0)
      await new Promise((r) => setTimeout(r, ARCHIVE_PAUSE_MS));
    log(`${spec.id}: fetching ${fetchUrl(spec)}`);
    await fetchSource(spec, file);
    /** @type {HistoryManifestEntry} */
    const entry = {
      id: spec.id,
      path: rel,
      url: fetchUrl(spec),
      bytes: statSync(file).size,
      sha256: sha256File(file),
      fetched: today(),
      ...(spec.wayback ? { capture: spec.wayback } : {}),
    };
    manifest.entries = [...manifest.entries.filter((e) => e.id !== spec.id), entry];
    writeManifest(manifestPath, manifest);
    log(`${spec.id}: ${String(entry.bytes)} bytes, sha256 ${entry.sha256}`);
  }

  const newberry = HISTORY_SOURCES.find((s) => s.id === "newberry-us");
  if (!newberry) throw new Error("no newberry-us source");
  await checkNewberry(join(root, mirrorPath(newberry)), log);

  // Saved once: a later run keeps the first copy.
  if (!manifest.pages.some((p) => p.path.startsWith("history/newberry-us/download-page-"))) {
    const pageRel = `history/newberry-us/download-page-${today()}.html`;
    const pageFile = join(root, pageRel);
    const status = await curlGet(NEWBERRY_PAGE, pageFile);
    if (status !== 200) throw new Error(`newberry download page: HTTP ${String(status)}`);
    manifest.pages.push({
      path: pageRel,
      url: NEWBERRY_PAGE,
      bytes: statSync(pageFile).size,
      sha256: sha256File(pageFile),
      fetched: today(),
    });
    writeManifest(manifestPath, manifest);
    log(`newberry-us: saved ${pageRel}`);
  }
  log(`${String(manifest.entries.length)} manifest entries in ${manifestPath}`);
  return manifest;
}

if (import.meta.main) {
  try {
    await fetchMirror(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
