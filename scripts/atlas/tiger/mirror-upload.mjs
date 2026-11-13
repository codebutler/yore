// scripts/atlas/tiger/mirror-upload.mjs
// Fills the private TIGER source mirror (the R2 bucket `pc-sources`, never
// served publicly) from a local cache, so no build has to depend on the
// Census archive's throttled FTP again. Layout (sources.ts):
//
//   tiger/<year>/<path as on the Census archive>   e.g. tiger/2006/tiger2006se/CT/TGR09007.ZIP
//   tiger/<year>/manifest.json                     every file: path, bytes, sha256, source, fetched
//
// The cache is build-tiger-edition.mjs's `--cache` layout
// (<cache>/<year>/<ss>/<ssccc>.zip and, for 1992, <ss>/OtherFiles.zip).
// With --fetch, files the cache lacks are fetched from Census first (the
// tiger-source-mirror workflow does this). The manifest is merged with the
// one already in the mirror, so uploading some states keeps the others;
// a file already there with the same sha256 is not uploaded again; the
// manifest goes last.
//
//   bun scripts/atlas/tiger/mirror-upload.mjs --year 2006 --cache <dir> \
//     [--states all|09,44] [--fetch] [--remote r2:pc-sources | --dir <path>] [--dry-run]
//
// --remote takes an rclone remote (credentials as rclone reads them, e.g.
// RCLONE_CONFIG_R2_* in CI); --dir writes the same layout to a local
// directory (what `build-tiger-edition.mjs --source dir:<path>` reads).

// @ts-nocheck — build-time CLI (rclone / curl shell-outs).
import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { member, openArchive, semaphore, sha256File } from "./archive.mjs";
import {
  ARCHIVES,
  censusUrl,
  isSourceYear,
  manifestKey,
  mergeManifest,
  mirrorKey,
  MIRROR_REMOTE,
  namArchive,
  parseManifest,
} from "./sources.ts";
import { recordFileName } from "./reader.ts";
import { ALL_STATES, stateName } from "./states.ts";

const execFileP = promisify(execFile);

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i !== -1 && argv[i + 1] ? argv[i + 1] : d;
  };
  const year = Number(arg("--year"));
  const cache = arg("--cache", "");
  if (!isSourceYear(year) || !cache) {
    console.error(
      "usage: bun scripts/atlas/tiger/mirror-upload.mjs --year 1992|2000|2006 --cache <dir> [--states all|<fips,…>] [--fetch] [--remote r2:pc-sources | --dir <path>] [--dry-run]",
    );
    process.exit(2);
  }
  const statesArg = arg("--states", "all");
  const states = statesArg === "all" ? [...ALL_STATES] : statesArg.split(",");
  for (const st of states) stateName(st);
  const fetch = argv.includes("--fetch");
  const dry = argv.includes("--dry-run");
  const dir = arg("--dir", "");
  const remote = dir ? null : arg("--remote", process.env.ATLAS_MIRROR || MIRROR_REMOTE);
  const net = semaphore(Number(process.env.ATLAS_NET || 3));
  const log = (m) => console.log(m);
  const census = openArchive({ source: { kind: "census" }, year, net, log });
  const local = (st, name) => join(cache, String(year), st, name);

  // Every file of the chosen states: path on the archive → local file.
  const files = [];
  for (const st of states) {
    if (year === 1992) files.push({ st, path: namArchive(st), file: local(st, "OtherFiles.zip") });
    const counties = fetch
      ? await census.counties(st)
      : readdirSync(join(cache, String(year), st))
          .filter((f) => /^\d{5}\.zip$/.test(f))
          .map((f) => f.slice(0, 5))
          .sort();
    for (const c of counties)
      files.push({ st, c, path: ARCHIVES[year].county(st, c), file: local(st, `${c}.zip`) });
    log(`[${year}] ${st}: ${counties.length} counties`);
  }

  // Fetch what the cache lacks (checked as a build checks it), or require it.
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const f = files[next++];
      if (existsSync(f.file)) continue;
      if (!fetch) throw new Error(`${f.file} is missing (pass --fetch to fetch it)`);
      const need = f.c ? recordFileName("1", year, f.st, f.c.slice(2)) : `TGR92S${f.st}.NAM`;
      await census.get(f.path, f.file, async (z) => {
        if ((await member(z, need)) === undefined) throw new Error(`zip has no ${need}`);
      });
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));

  const add = files.map((f) => ({
    path: f.path,
    bytes: statSync(f.file).size,
    sha256: sha256File(f.file),
    source: censusUrl(f.path),
    fetched: statSync(f.file).mtime.toISOString().slice(0, 10),
  }));

  const target = (key) => (dir ? join(dir, key) : `${remote}/${key}`);
  let old = null;
  if (dir) {
    const p = target(manifestKey(year));
    if (existsSync(p)) old = parseManifest(readFileSync(p, "utf8"), year);
  } else {
    try {
      old = parseManifest(
        (await execFileP("rclone", ["cat", target(manifestKey(year))], { maxBuffer: 1 << 28 }))
          .stdout,
        year,
      );
    } catch {
      old = null; // a first upload: no manifest yet
    }
  }
  const had = new Map((old?.files ?? []).map((f) => [f.path, f.sha256]));
  const manifest = mergeManifest(year, old, add);

  let uploaded = 0;
  let bytes = 0;
  for (const [i, f] of files.entries()) {
    if (had.get(f.path) === add[i].sha256) continue;
    uploaded++;
    bytes += add[i].bytes;
    if (dry) continue;
    const to = target(mirrorKey(year, f.path));
    if (dir) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(f.file, to);
    } else
      await net(() =>
        execFileP("rclone", ["copyto", f.file, to, "--no-check-dest", "--s3-no-check-bucket"]),
      );
  }
  const json = JSON.stringify(manifest, null, 1) + "\n";
  if (!dry) {
    if (dir) {
      mkdirSync(dirname(target(manifestKey(year))), { recursive: true });
      writeFileSync(target(manifestKey(year)), json);
    } else {
      const tmp = join(cache, `manifest-${year}.json`);
      writeFileSync(tmp, json);
      await execFileP("rclone", [
        "copyto",
        tmp,
        target(manifestKey(year)),
        "--no-check-dest",
        "--s3-no-check-bucket",
      ]);
    }
  }
  log(
    `[${year}] ${dry ? "would upload" : "uploaded"} ${uploaded} of ${files.length} files (${Math.round(bytes / 1048576)} MB) to ${dir || remote}; manifest lists ${manifest.files.length}`,
  );
}

if (import.meta.main) await main();
