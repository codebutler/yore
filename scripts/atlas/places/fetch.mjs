// scripts/atlas/places/fetch.mjs
// Fills the Places disc's source mirror, once, so the build reads local
// files only. Layout (sources.ts):
//
//   <root>/places/<id>/<file name>     one file per source
//   <root>/places/manifest.json        id, path, url, bytes, sha256, fetched
//
//   bun scripts/atlas/places/fetch.mjs [--mirror <root>]
//
// The root defaults to ~/Library/Caches/pc/tiger-sources (the TIGER source
// mirror's). Sequential: one request at a time, through curl with no
// retries, as PLACES_USER_AGENT. A non-200 answer, an HTML body or a byte
// count that disagrees with the source table stops the run with the source
// named. A file already present whose sha256 matches its manifest entry is
// not fetched again; one that does not match stops the run.
//
// NRHP comes from the NPS service's points and polygons layers in pages of
// NRHP_PAGE, ordered by OBJECTID, PAGE_PAUSE_MS apart; each layer's pages'
// features are joined into one file, and their number must equal the
// layer's own count.

/** @import {PlacesManifestEntry, PlacesSourceSpec} from "./sources.ts" */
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
import { run, sha256File } from "../tiger/archive.mjs";
import { checkMirrorRoot } from "../tiger/sources.ts";
import { NRHP_FIELDS } from "./nrhp.ts";
import {
  NRHP_PAGE,
  PLACES_SOURCES,
  PLACES_USER_AGENT,
  nrhpCountUrl,
  nrhpPageUrl,
  placesMirrorPath,
  refuseHtml,
} from "./sources.ts";

export const DEFAULT_ROOT = join(homedir(), "Library", "Caches", "pc", "tiger-sources");
const PAGE_PAUSE_MS = 1000;

/**
 * GETs `url` into `file`: the status, 0 when the transfer failed. No retries.
 * @param {string} url
 * @param {string} file
 */
async function curlGet(url, file) {
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const args = ["-sS", "--max-time", "1800", "-A", PLACES_USER_AGENT, "-o", file];
  args.push("-w", "%{http_code}", url);
  const r = await run("download", "curl", args, { ok: () => true });
  if (r.code !== 0) return 0;
  return Number(r.stdout.trim()) || 0;
}

/** @param {string} url @param {string} what */
async function getJson(url, what) {
  const tmp = join(process.env.TMPDIR ?? "/tmp", `places-${String(process.pid)}.json`);
  const status = await curlGet(url, tmp);
  if (status !== 200) throw new Error(`${what}: HTTP ${String(status)} ${url}`);
  const text = readFileSync(tmp, "utf8");
  rmSync(tmp, { force: true });
  /** @type {unknown} */
  const json = JSON.parse(text);
  if (typeof json !== "object" || json === null) throw new Error(`${what}: not a JSON object`);
  if ("error" in json) throw new Error(`${what}: ${JSON.stringify(json.error)}`);
  return /** @type {Record<string, unknown>} */ (json);
}

/** @param {0 | 1} layer @param {string} file @param {(line: string) => void} log */
async function fetchNrhp(layer, file, log) {
  const counted = await getJson(nrhpCountUrl(layer), "nrhp count");
  const count = counted["count"];
  if (typeof count !== "number") throw new Error("nrhp count: no count");
  /** @type {unknown[]} */
  const features = [];
  for (let offset = 0; ; offset += NRHP_PAGE) {
    if (offset > 0) await new Promise((r) => setTimeout(r, PAGE_PAUSE_MS));
    const page = await getJson(
      nrhpPageUrl(layer, offset, NRHP_FIELDS),
      `nrhp layer ${String(layer)} page ${String(offset)}`,
    );
    /** @type {unknown} */
    const listed = page["features"];
    if (!Array.isArray(listed)) throw new Error(`nrhp page ${String(offset)}: no features`);
    /** @type {unknown[]} */
    const got = listed;
    features.push(...got);
    log(`nrhp: ${String(features.length)} of ${String(count)}`);
    if (got.length < NRHP_PAGE) break;
  }
  if (features.length !== count)
    throw new Error(
      `nrhp: read ${String(features.length)} features, the layer counts ${String(count)}`,
    );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".part", JSON.stringify({ count, features }));
  renameSync(file + ".part", file);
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

/** @param {string} path @returns {{ entries: PlacesManifestEntry[] }} */
function readManifest(path) {
  if (!existsSync(path)) return { entries: [] };
  return /** @type {{ entries: PlacesManifestEntry[] }} */ (JSON.parse(readFileSync(path, "utf8")));
}

/** @param {string} path @param {{ entries: PlacesManifestEntry[] }} m */
function writeManifest(path, m) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + ".tmp", JSON.stringify(m, null, 2) + "\n");
  renameSync(path + ".tmp", path);
}

const today = () => new Date().toISOString().slice(0, 10);

/** @param {PlacesSourceSpec} spec @param {string} file @param {(line: string) => void} log */
async function fetchSource(spec, file, log) {
  if (spec.id === "nrhp") return fetchNrhp(0, file, log);
  if (spec.id === "nrhp-polygons") return fetchNrhp(1, file, log);
  const part = file + ".part";
  const status = await curlGet(spec.url, part);
  if (status !== 200) throw new Error(`${spec.id}: HTTP ${String(status)} ${spec.url}`);
  refuseHtml(readFileSync(part).subarray(0, 512), spec.id);
  const size = statSync(part).size;
  if (spec.bytes !== null && size !== spec.bytes)
    throw new Error(`${spec.id}: ${String(size)} bytes, expected ${String(spec.bytes)}`);
  renameSync(part, file);
}

/**
 * @param {{ root: string, log?: (line: string) => void }} opts
 */
export async function fetchPlacesMirror({ root, log = console.log }) {
  checkMirrorRoot(root, (p) => (existsSync(p) ? statSync(p).dev : null));
  const manifestPath = join(root, "places", "manifest.json");
  const manifest = readManifest(manifestPath);
  for (const spec of PLACES_SOURCES) {
    const rel = placesMirrorPath(spec);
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
    log(`${spec.id}: fetching ${spec.url}`);
    await fetchSource(spec, file, log);
    /** @type {PlacesManifestEntry} */
    const entry = {
      id: spec.id,
      path: rel,
      url: spec.url,
      bytes: statSync(file).size,
      sha256: sha256File(file),
      fetched: today(),
    };
    manifest.entries = [...manifest.entries.filter((e) => e.id !== spec.id), entry];
    writeManifest(manifestPath, manifest);
    log(`${spec.id}: ${String(entry.bytes)} bytes, sha256 ${entry.sha256}`);
  }
  return manifest;
}

if (import.meta.main) {
  try {
    await fetchPlacesMirror(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
