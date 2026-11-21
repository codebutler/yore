// scripts/atlas/tiger/mirror.mjs
// Fills (or refreshes) a local TIGER source mirror, once, so later builds
// read `--source dir:<root>` instead of the throttled Census FTP. Files come
// from the UChicago mirror's R2 copy of the Census archive by default
// (`--from uchicago`; uchicago.ts), or from Census itself (`--from census`).
// Layout (sources.ts):
//
//   <root>/<year>/<path as on the Census archive>   e.g. 2006/tiger2006se/CT/TGR09007.ZIP
//   <root>/<year>/manifest.json                     every file: path, bytes, sha256, source, fetched
//
// Resumable and throttle-friendly: a file the manifest lists is verified by
// sha256 and never fetched again; a file present but not yet listed (an
// interrupted run, or one seeded with --seed) is listed once it reads as a
// county archive (it holds its RT1, or the state's NAM); only what is still
// missing is fetched, through the build's retrying Census fetch (at most
// ATLAS_NET connections); a file Census still fails after its retries comes
// from the newest valid Wayback Machine capture of the same URL (at most two
// requests to archive.org at a time), and the manifest says so (`source`,
// `capture`). The manifest is rewritten every 100 files and at
// the end, so an interrupted run keeps what it did. A listed file whose
// sha256 no longer matches fails the run: the mirror is never silently
// rewritten.
//
// Shapefile years (2007–2025: every year with a SHP_YEARS row) mirror the
// same way, with the same layout and manifest keys: per county its EDGES,
// FEATNAMES, ADDR and FACES archives (whole: the build reads only FACES's
// .dbf, but the manifest's sha256 is of the zip), per state its PLACE and COUSUB archives, and the national COUNTY
// archive (or, a year with none, each state's own COUNTY archive), every
// path from the listings (shp-paths.ts). A year whose row says UChicago lacks
// it (2025) comes from Census, one request at a time. A shapefile archive
// present but unlisted is listed once `unzip -l` shows its .dbf. The Census
// oracle compares a shapefile zip whose whole sha256 differs by its data
// members (.dbf, .shp, .shx, .prj, .cpg; uchicago.ts `sameDataMembers`):
// Census re-packaged every 2024 zip with new metadata, and a sample that
// agrees only that way carries `censusMatch: "members"` in the manifest.
//
//   bun scripts/atlas/tiger/mirror.mjs --year 1992|1999|2000|2002|2003|2005|2006|2007…2025 \
//     [--states all|09,44] [--from uchicago|census] [--oracle] \
//     [--mirror|--root <dir>] [--seed <build --cache dir>]
//
// The root defaults to ~/Library/Caches/pc/tiger-sources for 1992, 2000 and
// 2006 and to the NAS (`NAS_MIRROR`) for the listed years. A root under
// /Volumes/<v>/ is refused, before anything is written, when /Volumes/<v> is
// not a mounted volume.
//
// UChicago files are fetched at most 4 at a time; its 17-byte throttle body
// is retried with backoff, and an HTML page where a ZIP belongs fails the
// file (uchicago.ts); a file UChicago fails after its retries comes from
// Census (then the Wayback Machine), and the manifest records its real
// source. After a run that fetched anything from UChicago (or with
// --oracle) the Census oracle fetches a sample of the year's UChicago files
// from Census, one at a time, and compares sha256: a match sets the entry's
// `censusChecked`; a difference is recorded in the manifest's `oracle`
// record and prints STOP, and every run exits 1 while a recorded mismatch
// stands (the build refuses the year too); samples Census never served
// leave the run exiting 3 (unchecked, not different).
//
// After UCHICAGO_BREAKER_LIMIT (3) whole-file UChicago failures in a row
// the rest of the run goes straight to Census, and says so once. Exit codes
// (`mirrorExit`, uchicago.ts): 0 ok, 1 a recorded mismatch (STOP) or an
// unmounted root, 3 samples left unchecked. A state whose listing is empty,
// short, or names a county the release should not have
// (`checkStateCounties`, expected-counties.ts) fails the run with 1 before
// anything is fetched, naming the year, the state and the counties.
//
// --seed copies files from a build's `--cache` layout
// (<cache>/<year>/<ss>/<ssccc>.zip, OtherFiles.zip) before fetching.
//
// (A mirror in R2 for CI is the planned follow-up; see
// .claude/rules/disc-packages.md.)

// A build-time CLI (curl / unzip shell-outs).
/** @import {ManifestFile, UchicagoFirstFetch} from "./sources.ts" */
/** @import {MirrorOutcome} from "./uchicago.ts" */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  POLITE,
  listsMember,
  member,
  openArchive,
  openShpArchive,
  run,
  runCensusOracle,
  semaphore,
  sha256File,
} from "./archive.mjs";
import { recordFileName } from "./reader.ts";
import { shpDbfMember, shpStateCountyPath } from "./shp-paths.ts";
import { isShpYear, shpYear } from "./shp-years.ts";
import {
  NAS_MIRROR,
  censusUrl,
  checkAgainst,
  checkMirrorRoot,
  fetchUchicagoFirst,
  fetchWithFallback,
  UchicagoBreaker,
  isConstructedYear,
  isSourceYear,
  manifestKey,
  mergeManifest,
  mirrorKey,
  namArchive,
  parseManifest,
} from "./sources.ts";
import { ALL_STATES, stateName } from "./states.ts";
import { UCHICAGO_FILES, mirrorExit } from "./uchicago.ts";

export const DEFAULT_ROOT = join(homedir(), "Library", "Caches", "pc", "tiger-sources");

/** Prints the outcome's lines to stderr and exits with its code (`mirrorExit`).
 * @param {MirrorOutcome} o
 * @returns {never} */
function exit(o) {
  const { code, lines } = mirrorExit(o);
  for (const line of lines) console.error(line);
  process.exit(code);
}

async function main() {
  const argv = process.argv.slice(2);
  /** @param {string} k
   * @param {string} d */
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return argv[i + 1] && i !== -1 ? argv[i + 1] : d;
  };
  const year = Number(arg("--year", ""));
  // A shapefile year read from Census alone (its row says so: 2025)
  // comes from Census by default, and refuses --from uchicago.
  const ucHas = !isShpYear(year) || shpYear(year).uchicago;
  const from = arg("--from", ucHas ? "uchicago" : "census");
  if (!isSourceYear(year) || (from !== "uchicago" && from !== "census")) {
    console.error(
      "usage: bun scripts/atlas/tiger/mirror.mjs --year 1992|1999|2000|2002|2003|2005|2006|2007…2025 [--states all|<fips,…>] [--from uchicago|census] [--oracle] [--mirror|--root <dir>] [--seed <cache dir>]",
    );
    process.exit(2);
  }
  if (from === "uchicago" && !ucHas) {
    console.error(
      `${String(year)} is read from Census alone (shp-years.ts: its row has uchicago false); use --from census`,
    );
    process.exit(2);
  }
  const constructed = isConstructedYear(year);
  const statesArg = arg("--states", "all");
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");
  for (const st of states) stateName(st);
  const root = arg("--mirror", arg("--root", constructed ? DEFAULT_ROOT : NAS_MIRROR)).replace(
    /^~(?=\/)/,
    homedir(),
  );
  // Before anything is written or fetched: an unmounted share leaves an
  // empty local /Volumes/<v> (or none), and a mirror written there is lost.
  try {
    checkMirrorRoot(root, (p) => (existsSync(p) ? statSync(p).dev : null));
  } catch (e) {
    exit({ kind: "unmounted", message: e instanceof Error ? e.message : String(e) });
  }
  const seed = arg("--seed", "");
  /** @param {string} m */
  const log = (m) => {
    console.log(m);
  };
  // Census alone for a year UChicago lacks: one request at a time.
  const net = semaphore(Number(process.env.ATLAS_NET || (ucHas ? 3 : 1)));
  const census = openArchive({ source: { kind: "census" }, year, net, log });
  const uchicago = openArchive({ source: { kind: "uchicago" }, year, net, log });
  const lister = from === "uchicago" ? uchicago : census;
  const shp = isShpYear(year);
  /** @param {string} path */
  const at = (path) => join(root, mirrorKey(year, path));

  const mPath = join(root, manifestKey(year));
  let manifest = existsSync(mPath)
    ? parseManifest(readFileSync(mPath, "utf8"), year)
    : mergeManifest(year, null, []);
  const save = () => {
    mkdirSync(dirname(mPath), { recursive: true });
    writeFileSync(`${mPath}.part`, JSON.stringify(manifest, null, 1) + "\n");
    // rename is atomic: a reader never sees half a manifest.
    renameSync(`${mPath}.part`, mPath);
  };
  const listed = () => new Map(manifest.files.map((f) => [f.path, f]));

  // Every file of the chosen states, with the member it must hold.
  /** @type {{path: string, need: string, seed: string}[]} */
  const files = [];
  // A shapefile archive holds its .dbf (listed, not read); an RT archive its
  // RT1 (or the state's NAM), read.
  /** @param {string} z
   * @param {string} need */
  const holds = async (z, need) =>
    shp ? listsMember(z, need) : (await member(z, need)) !== undefined;
  if (shp) {
    const shpLister = openShpArchive({ source: { kind: from }, year, net, log });
    /** @param {string} path */
    const add = (path) => {
      files.push({ path, need: shpDbfMember(path), seed: "" });
    };
    // The national COUNTY file, or (a year with none) each state's own.
    const national = await shpLister.countyFile();
    if (national !== null) add(national);
    for (const st of states) {
      for (const c of await shpLister.counties(st)) {
        const l = shpLister.layers(st, c);
        for (const p of [l.edges, l.featnames, l.addr, l.faces, l.cousub]) if (p !== null) add(p);
      }
      const s = shpLister.state(st);
      add(s.place);
      if (s.cousub !== null) add(s.cousub);
      if (national === null) add(shpStateCountyPath(shpYear(year), st, null, s));
      log(`[${String(year)}] ${st}: listed`);
    }
  }
  for (const st of shp ? [] : states) {
    if (year === 1992)
      files.push({
        path: namArchive(st),
        need: `TGR92S${st}.NAM`,
        seed: join(st, "OtherFiles.zip"),
      });
    for (const c of await lister.counties(st))
      files.push({
        path: lister.path(st, c),
        // A listed year has no layout yet (layouts.ts), so its RT1 is named
        // here; `member` matches it in any case.
        need: constructed ? recordFileName("1", year, st, c.slice(2)) : `TGR${c}.RT1`,
        seed: join(st, `${c}.zip`),
      });
    log(`[${String(year)}] ${st}: listed`);
  }
  log(`[${String(year)}] ${String(files.length)} files for ${String(states.length)} states`);

  let verified = 0;
  let fromWayback = 0;
  let fromUchicago = 0;
  // archive.org: at most two requests at a time; curl's --retry backs off on
  // 429 and 503 (and other transient answers).
  const wayback = semaphore(2);
  // After UCHICAGO_BREAKER_LIMIT whole-file UChicago failures in a row the
  // rest of the run asks Census directly (logged once).
  const breaker = new UchicagoBreaker();
  let added = 0;
  let fetched = 0;
  /** @type {ManifestFile[]} */
  let pending = [];
  const flush = () => {
    if (pending.length) manifest = mergeManifest(year, manifest, pending);
    pending = [];
    save();
  };
  const have = listed();
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const f = files[next++];
      if (!f) break;
      const file = at(f.path);
      const entry = have.get(f.path);
      if (entry && existsSync(file)) {
        checkAgainst(entry, statSync(file).size, sha256File(file)); // throws on a change
        verified++;
        continue;
      }
      let seeded = false;
      if (!existsSync(file) && seed && f.seed) {
        const src = join(seed, String(year), f.seed);
        if (existsSync(src)) {
          seeded = true;
          mkdirSync(dirname(file), { recursive: true });
          copyFileSync(src, file);
          // Keep the fetch date: the seed's mtime is when Census served it.
          const { atime, mtime } = statSync(src);
          utimesSync(file, atime, mtime);
        }
      }
      if (existsSync(file) && !(await holds(file, f.need))) {
        log(`[${String(year)}] ${f.path}: no ${f.need}; fetching again`);
        rmSync(file, { force: true });
      }
      /** @type {{source: "census" | "uchicago", url: string} | {source: "wayback", url: string, capture: string}} */
      // A file present but unlisted (an interrupted run) came from where
      // this run reads; a seeded one came from Census.
      let origin =
        from === "uchicago" && !seeded
          ? { source: "uchicago", url: UCHICAGO_FILES + f.path }
          : { source: "census", url: censusUrl(f.path) };
      /** @param {string} z */
      const holdsNeed = async (z) => {
        if (!(await holds(z, f.need))) throw new Error(`zip has no ${f.need}`);
      };
      if (!existsSync(file)) {
        const has = async () => existsSync(file) && (await holds(file, f.need));
        // UChicago first (with --from uchicago); a file it fails after its
        // retries comes from Census, then the Wayback Machine.
        /** @type {UchicagoFirstFetch} */
        const chain = {
          uchicago: () => uchicago.get(f.path, file, holdsNeed).then(() => {}),
          census: () => census.get(f.path, file, holdsNeed),
          text: async (u) => (await wayback(() => run("wayback", "curl", [...POLITE, u]))).stdout,
          file: async (u) => {
            mkdirSync(dirname(file), { recursive: true });
            await wayback(() => run("wayback", "curl", [...POLITE, "-o", file, u]));
          },
          valid: has,
          drop: () => {
            rmSync(file, { force: true });
          },
          log,
        };
        origin =
          from === "uchicago"
            ? await fetchUchicagoFirst(UCHICAGO_FILES + f.path, censusUrl(f.path), chain, breaker)
            : await fetchWithFallback(censusUrl(f.path), chain);
        fetched++;
        if (origin.source === "wayback") fromWayback++;
        if (origin.source === "uchicago") fromUchicago++;
      }
      pending.push({
        path: f.path,
        bytes: statSync(file).size,
        sha256: sha256File(file),
        ...origin,
        fetched: statSync(file).mtime.toISOString().slice(0, 10),
      });
      added++;
      if (pending.length >= 100) flush();
      if ((verified + added) % 300 === 0)
        log(
          `[${String(year)}] ${String(verified + added)}/${String(files.length)} (${String(fetched)} fetched)`,
        );
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, worker));
  } finally {
    flush();
  }
  log(
    `[${String(year)}] mirror ${root}/${String(year)}: ${String(verified)} verified, ${String(added)} added (${String(fetched)} fetched: ${String(fromUchicago)} from UChicago, ${String(fetched - fromUchicago - fromWayback)} from Census, ${String(fromWayback)} from the Wayback Machine); manifest lists ${String(manifest.files.length)} files`,
  );

  /** @type {string[]} */
  let unchecked = [];
  if (fromUchicago > 0 || argv.includes("--oracle")) {
    // The Census oracle: a sample of the UChicago files, fetched from Census
    // one at a time into a scratch directory (never the mirror). Its verdict
    // is kept in the manifest (`oracle`).
    // A shapefile zip Census re-packaged is compared by its data members,
    // the mirror's own copy's (archive.mjs `runCensusOracle`).
    const result = await runCensusOracle(manifest, log, (f) => Promise.resolve(at(f.path)));
    manifest = result.manifest;
    save();
    log(
      `[${String(year)}] oracle: ${String(result.checked)} matched Census this run; ${String(manifest.oracle?.checked ?? 0)} checked in all; ${String(result.unchecked.length)} unchecked`,
    );
    unchecked = result.unchecked;
  }
  // A recorded mismatch fails every run until a human resolves it (1);
  // samples Census never served leave the run unchecked (3).
  exit({ kind: "ran", year, mismatched: manifest.oracle?.mismatched ?? [], unchecked });
}

if (import.meta.main) await main();
