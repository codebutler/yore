// scripts/atlas/tiger/mirror.mjs
// Fills (or refreshes) a local TIGER source mirror from the Census archive,
// once, so later builds read `--source dir:<root>` instead of the throttled
// Census FTP. Layout (sources.ts):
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
//   bun scripts/atlas/tiger/mirror.mjs --year 1992|2000|2006 [--states all|09,44] \
//     [--root ~/Library/Caches/pc/tiger-sources] [--seed <build --cache dir>]
//
// --seed copies files from a build's `--cache` layout
// (<cache>/<year>/<ss>/<ssccc>.zip, OtherFiles.zip) before fetching.
//
// (A mirror in R2 for CI is the planned follow-up; see
// .claude/rules/disc-packages.md.)

// A build-time CLI (curl / unzip shell-outs).
/** @import {ManifestFile} from "./sources.ts" */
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
import { member, openArchive, run, semaphore, sha256File } from "./archive.mjs";
import { recordFileName } from "./reader.ts";
import {
  ARCHIVES,
  censusUrl,
  checkAgainst,
  fetchWithFallback,
  isSourceYear,
  manifestKey,
  mergeManifest,
  mirrorKey,
  namArchive,
  parseManifest,
} from "./sources.ts";
import { ALL_STATES, stateName } from "./states.ts";

const POLITE = [
  "-fsSL",
  "--max-time",
  "300",
  "--retry",
  "8",
  "--retry-delay",
  "15",
  "-A",
  "pc-tiger-mirror/1 (one-time mirror of public Census TIGER/Line files)",
];

export const DEFAULT_ROOT = join(homedir(), "Library", "Caches", "pc", "tiger-sources");

async function main() {
  const argv = process.argv.slice(2);
  /** @param {string} k
   * @param {string} d */
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return argv[i + 1] && i !== -1 ? argv[i + 1] : d;
  };
  const year = Number(arg("--year", ""));
  if (!isSourceYear(year)) {
    console.error(
      "usage: bun scripts/atlas/tiger/mirror.mjs --year 1992|2000|2006 [--states all|<fips,…>] [--root <dir>] [--seed <cache dir>]",
    );
    process.exit(2);
  }
  const statesArg = arg("--states", "all");
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");
  for (const st of states) stateName(st);
  const root = arg("--root", DEFAULT_ROOT).replace(/^~(?=\/)/, homedir());
  const seed = arg("--seed", "");
  /** @param {string} m */
  const log = (m) => {
    console.log(m);
  };
  const net = semaphore(Number(process.env.ATLAS_NET || 3));
  const census = openArchive({ source: { kind: "census" }, year, net, log });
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

  // Every file of the chosen states, with the record it must hold.
  /** @type {{path: string, need: string, seed: string}[]} */
  const files = [];
  for (const st of states) {
    if (year === 1992)
      files.push({
        path: namArchive(st),
        need: `TGR92S${st}.NAM`,
        seed: join(st, "OtherFiles.zip"),
      });
    for (const c of await census.counties(st))
      files.push({
        path: ARCHIVES[year].county(st, c),
        need: recordFileName("1", year, st, c.slice(2)),
        seed: join(st, `${c}.zip`),
      });
    log(`[${String(year)}] ${st}: listed`);
  }
  log(`[${String(year)}] ${String(files.length)} files for ${String(states.length)} states`);

  let verified = 0;
  let fromWayback = 0;
  // archive.org: at most two requests at a time; curl's --retry backs off on
  // 429 and 503 (and other transient answers).
  const wayback = semaphore(2);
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
      if (!existsSync(file) && seed) {
        const from = join(seed, String(year), f.seed);
        if (existsSync(from)) {
          mkdirSync(dirname(file), { recursive: true });
          copyFileSync(from, file);
          // Keep the fetch date: the seed's mtime is when Census served it.
          const { atime, mtime } = statSync(from);
          utimesSync(file, atime, mtime);
        }
      }
      if (existsSync(file) && (await member(file, f.need)) === undefined) {
        log(`[${String(year)}] ${f.path}: no ${f.need}; fetching again`);
        rmSync(file, { force: true });
      }
      /** @type {{source: "census", url: string} | {source: "wayback", url: string, capture: string}} */
      let from = { source: "census", url: censusUrl(f.path) };
      if (!existsSync(file)) {
        const has = async () => existsSync(file) && (await member(file, f.need)) !== undefined;
        from = await fetchWithFallback(censusUrl(f.path), {
          census: () =>
            census.get(f.path, file, async (z) => {
              if ((await member(z, f.need)) === undefined) throw new Error(`zip has no ${f.need}`);
            }),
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
        });
        fetched++;
        if (from.source === "wayback") fromWayback++;
      }
      pending.push({
        path: f.path,
        bytes: statSync(file).size,
        sha256: sha256File(file),
        ...from,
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
    `[${String(year)}] mirror ${root}/${String(year)}: ${String(verified)} verified, ${String(added)} added (${String(fetched)} fetched: ${String(fetched - fromWayback)} from Census, ${String(fromWayback)} from the Wayback Machine); manifest lists ${String(manifest.files.length)} files`,
  );
}

if (import.meta.main) await main();
