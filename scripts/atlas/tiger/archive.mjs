// scripts/atlas/tiger/archive.mjs
// Getting TIGER county archives onto local disk from one of three sources
// (sources.ts): the Census archive (curl, with retries past its edge cache),
// the UChicago mirror's R2 copy of it (uchicago.ts: at most 4 requests at a
// time, throttle bodies retried, HTML refused), or a local source mirror
// (read in place, every file checked against the mirror's manifest). Shared
// by build-tiger-edition.mjs and mirror.mjs. The fixed-width (RT) years open
// with `openArchive`; the shapefile years (shp-years.ts) with
// `openShpArchive`, which lists each state's layer files (shp-paths.ts) and
// fetches them through the same `get`.

// Build-time shell-outs (curl / unzip); the rules they follow live in
// sources.ts and retry.ts.
/** @import {StageClock} from "./disc.ts" */
/** @import {Source, SourceManifest, SourceYear} from "./sources.ts" */
/** @import {FetchedBody, OracleResult} from "./uchicago.ts" */
/** @import {ManifestFile} from "./sources.ts" */
/** @import {ShpCountyPaths, ShpStatePaths} from "./shp-paths.ts" */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkStateCounties } from "./expected-counties.ts";
import { fetchChecked, listCounties, parseCounties, retryUrl, withRetries } from "./retry.ts";
import {
  shpCountyListPath,
  shpCountyListPrefix,
  shpListPrefixes,
  shpStateFiles,
} from "./shp-paths.ts";
import { isShpYear, shpYear } from "./shp-years.ts";
import {
  ARCHIVES,
  censusUrl,
  checkAgainst,
  countyOf,
  isConstructedYear,
  manifestCountyPaths,
  manifestCounties,
  manifestEntry,
  manifestKey,
  mirrorKey,
  parseManifest,
  releaseRoot,
  stateDirs,
  UchicagoBreaker,
  listUchicagoFirst,
  uchicagoFirstFetcher,
} from "./sources.ts";
import {
  UCHICAGO_FILES,
  USER_AGENT,
  censusOracle,
  fetchZip,
  isDataMember,
  isZipHead,
  listPrefix,
  parseHtmlListing,
} from "./uchicago.ts";

/** curl to the Wayback Machine: patient, retrying its 429/503 answers. */
export const POLITE = [
  "-fsSL",
  "--max-time",
  "300",
  "--retry",
  "8",
  "--retry-delay",
  "15",
  "-A",
  USER_AGENT,
];

// Retry the throttle symptoms (timeouts, 5xx, 429, refused).
const CURL = [
  "-fsS",
  "--max-time",
  "120",
  "--retry",
  "12",
  "--retry-delay",
  "4",
  "--retry-connrefused",
];

/** A limit of `n` concurrent calls.
 * @param {number} n */
export function semaphore(n) {
  let active = 0;
  /** @type {(() => void)[]} */
  const waiters = [];
  /** @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>} */
  return async function withSlot(fn) {
    if (active >= n)
      await new Promise((r) => {
        waiters.push(() => {
          r(undefined);
        });
      });
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiters.shift()?.();
    }
  };
}

/** @param {string} path */
export function sha256File(path) {
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  const buf = new Uint8Array(1 << 22);
  try {
    for (let pos = 0; ; ) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

/** Where child processes' times go (a disc.ts `StageClock`), or null.
 * @type {StageClock | null} */
let clock = null;
/** @param {StageClock | null} c */
export function setStageClock(c) {
  clock = c;
}

/**
 * Bun's resource usage is typed as numbers, but Bun 1.4 returns the child's
 * CPU time as a bigint (microseconds), which cannot be divided by a number.
 * @param {number | bigint} v
 * @returns {number}
 */
function toNumber(v) {
  return typeof v === "bigint" ? Number(v) : v;
}

/**
 * Runs a child process; its wall time, CPU time and peak RSS go to the stage
 * clock under `stage`. Resolves `{ code, stdout, bytes }`: stdout as latin-1
 * text, or with `binary` as raw bytes (`stdout` is then empty); rejects on a
 * nonzero exit unless `ok` accepts the code.
 * @param {string} stage
 * @param {string} cmd
 * @param {string[]} args
 * @param {{cwd?: string, ok?: (code: number) => boolean, binary?: boolean}} [opts]
 * @returns {Promise<{code: number, stdout: string, bytes: Uint8Array}>}
 */
export async function run(
  stage,
  cmd,
  args,
  { cwd, ok = (code) => code === 0, binary = false } = {},
) {
  const w = performance.now();
  const p = Bun.spawn([cmd, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).arrayBuffer(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  const u = p.resourceUsage();
  if (clock) {
    clock.add(stage, performance.now() - w, 0, u ? toNumber(u.cpuTime.total) / 1000 : 0);
    const peak = u ? Math.round(toNumber(u.maxRSS) / 1048576) : 0;
    const t = clock.stages[stage];
    if (t) t.childPeakRssMb = Math.max(t.childPeakRssMb ?? 0, peak);
  }
  if (!ok(code))
    throw new Error(
      `${cmd} ${args.join(" ").slice(0, 200)} exited ${String(code)}: ${err.slice(0, 500)}`,
    );
  if (binary) return { code, stdout: "", bytes: new Uint8Array(out) };
  return { code, stdout: new TextDecoder("latin1").decode(out), bytes: new Uint8Array(0) };
}

/** The first four bytes of a file (fewer when it is shorter).
 * @param {string} file */
function headOf(file) {
  const fd = openSync(file, "r");
  try {
    const head = new Uint8Array(4);
    return head.subarray(0, readSync(fd, head, 0, 4, 0));
  } finally {
    closeSync(fd);
  }
}

/**
 * Fetches a URL into `file` with no retries of curl's own (the callers pace
 * them): `{ status, size, head }`, status 0 when the transfer failed.
 * @param {string} url
 * @param {string} file
 * @returns {Promise<FetchedBody>}
 */
export async function curlTo(url, file) {
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const r = await run(
    "download",
    "curl",
    ["-sSL", "--max-time", "300", "-A", USER_AGENT, "-o", file, "-w", "%{http_code}", url],
    { ok: () => true },
  );
  const status = r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
  if (!existsSync(file)) return { status, size: 0, head: new Uint8Array(0) };
  return { status, size: statSync(file).size, head: headOf(file) };
}

/**
 * A shapefile zip's data members (uchicago.ts `SHP_DATA_MEMBERS`), member
 * name → sha256, each read with `unzip -p`. Null when the zip lists none.
 * @param {string} zip
 * @returns {Promise<Record<string, string> | null>}
 */
export async function zipDataMembers(zip) {
  const listed = await run("unzip", "unzip", ["-Z1", zip]);
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of listed.stdout.split("\n").filter(isDataMember)) {
    const bytes = await memberBytes(zip, name);
    out[name] = createHash("sha256")
      .update(bytes ?? new Uint8Array(0))
      .digest("hex");
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The Census oracle (uchicago.ts `censusOracle`) over a manifest's UChicago
 * files: each sample fetched from Census one at a time into a scratch
 * directory that is removed afterwards. Shared by mirror.mjs and
 * build-oracle.mjs. In a shapefile year a sample whose whole zip differs is
 * compared by its data members, the UChicago copy's from `copy`: it puts
 * the copy at a path (the mirror's own file, or a fresh download into the
 * scratch file it is given) and answers that path, or null. A copy whose
 * sha256 is not the manifest's is no copy (the sample then differs).
 * @param {SourceManifest} manifest
 * @param {(line: string) => void} log
 * @param {(f: ManifestFile, scratchFile: string) => Promise<string | null>} [copy]
 * @returns {Promise<OracleResult>}
 */
export async function runCensusOracle(manifest, log, copy) {
  const scratch = mkdtempSync(join(tmpdir(), "tiger-oracle-"));
  const shp = isShpYear(manifest.year);
  try {
    return await censusOracle(manifest, {
      census: async (path, attempt) => {
        const tmp = join(scratch, "sample.zip");
        const got = await curlTo(retryUrl(censusUrl(path), attempt), tmp);
        const sha256 = got.size ? sha256File(tmp) : "";
        const zip = got.status === 200 && isZipHead(got.head);
        const members = shp && zip ? await zipDataMembers(tmp) : null;
        rmSync(tmp, { force: true });
        return { ...got, sha256, members };
      },
      ...(copy
        ? {
            copyMembers: async (/** @type {ManifestFile} */ f) => {
              const tmp = join(scratch, "copy.zip");
              try {
                const at = await copy(f, tmp);
                if (at === null || !existsSync(at)) return null;
                if (sha256File(at) !== f.sha256) {
                  log(`oracle: ${f.path}: the UChicago copy is not the bytes the manifest lists`);
                  return null;
                }
                return await zipDataMembers(at);
              } finally {
                rmSync(tmp, { force: true });
              }
            },
          }
        : {}),
      today: new Date().toISOString().slice(0, 10),
      log,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The message of a thrown value.
 * @param {unknown} e */
const messageOf = (e) => (e instanceof Error ? e.message : String(e));

/** One zip member as latin-1 text, or undefined when the zip has none (unzip exit 11).
 * @param {string} zip
 * @param {string} name */
export async function member(zip, name) {
  const r = await run("unzip", "unzip", ["-p", "-C", zip, name], {
    ok: (code) => code === 0 || code === 11,
  }).catch((/** @type {unknown} */ e) => {
    throw new Error(`unzip ${zip} ${name}: ${messageOf(e)}`);
  });
  return r.code === 11 || !r.stdout.length ? undefined : r.stdout;
}

/** One zip member's raw bytes (`unzip -p`), or undefined when the zip has none (unzip exit 11).
 * @param {string} zip
 * @param {string} name
 * @returns {Promise<Uint8Array | undefined>} */
export async function memberBytes(zip, name) {
  const r = await run("unzip", "unzip", ["-p", "-C", zip, name], {
    ok: (code) => code === 0 || code === 11,
    binary: true,
  }).catch((/** @type {unknown} */ e) => {
    throw new Error(`unzip ${zip} ${name}: ${messageOf(e)}`);
  });
  return r.code === 11 || !r.bytes.length ? undefined : r.bytes;
}

/** Whether a zip's directory names a member (`unzip -l`), without reading it.
 * @param {string} zip
 * @param {string} name */
export async function listsMember(zip, name) {
  const r = await run("unzip", "unzip", ["-l", "-C", zip, name], {
    ok: (code) => code === 0 || code === 11,
  }).catch((/** @type {unknown} */ e) => {
    throw new Error(`unzip -l ${zip} ${name}: ${messageOf(e)}`);
  });
  return r.code === 0;
}

/**
 * The archive of one year from one source.
 *   source  { kind: "census" } | { kind: "uchicago" } | { kind: "dir", path }
 *   year    a SourceYear
 *   net     a semaphore for network calls
 *   log     progress lines
 * @param {{source: Source, year: SourceYear, net: ReturnType<typeof semaphore>, log: (line: string) => void}} opts
 */
export function openArchive({ source, year, net, log }) {
  /** @param {string} what */
  const retryLog =
    (what) =>
    /** @param {number} attempt
     * @param {number} wait
     * @param {Error} e */
    (attempt, wait, e) => {
      log(
        `retry: ${what} attempt ${String(attempt)} failed (${e.message.slice(0, 200)}); waiting ${String(wait / 1000)}s`,
      );
    };
  /** @type {SourceManifest | null} */
  let manifest = null;
  // UChicago's r2.dev rate-limits: never more than 4 requests at a time.
  const uc = semaphore(4);
  const constructed = isConstructedYear(year);
  /** A listed year's county archives per state, county FIPS → path.
   * @type {Map<string, Map<string, string>>} */
  const listedPaths = new Map();
  /** @type {Promise<Map<string, string>> | null} */
  let rootDirs = null;

  /** The UChicago listing of a prefix below `tiger/`, as entry names.
   * @param {string} prefix */
  async function ucList(prefix) {
    const entries = await uc(() =>
      listPrefix(
        prefix,
        async (url) =>
          (await run("download", "curl", ["-fsSL", "--max-time", "120", "-A", USER_AGENT, url]))
            .stdout,
        { log },
      ),
    );
    return entries.map((e) => e.name);
  }
  /** The Census archive's listing of a directory, as entry names (retried while it lists nothing).
   * @param {string} path */
  async function censusList(path) {
    const url = censusUrl(path);
    return withRetries(
      async (attempt) => {
        const html = (await net(() => run("download", "curl", [...CURL, retryUrl(url, attempt)])))
          .stdout;
        const names = parseHtmlListing(html);
        if (!names.length) throw new Error(`${url} lists nothing`);
        return names;
      },
      { onRetry: retryLog(`${String(year)} ${path} listing`), maxMs: 300000 },
    );
  }
  /** A directory listing from the network source.
   * @param {string} path */
  const listDir = (path) => (source.kind === "uchicago" ? ucList(path) : censusList(path));
  /** Census directory pages already fetched this run, by path.
   * @type {Map<string, Promise<string[]>>} */
  const censusPages = new Map();
  /**
   * Every path (below `tiger/`) under a listing prefix, which may end inside
   * a file name (`EDGES/tl_2010_09`). UChicago lists the prefix itself;
   * Census cannot, so its directory page is fetched once a run and filtered.
   * @param {string} prefix
   * @returns {Promise<string[]>}
   */
  async function listPaths(prefix) {
    if (source.kind === "uchicago") return (await ucList(prefix)).map((n) => prefix + n);
    if (source.kind === "dir") throw new Error("a source mirror lists from its manifest");
    const dir = prefix.slice(0, prefix.lastIndexOf("/") + 1);
    const rest = prefix.slice(dir.length);
    let page = censusPages.get(dir);
    if (!page) {
      page = censusList(dir);
      censusPages.set(dir, page);
    }
    return (await page).filter((n) => n.startsWith(rest)).map((n) => dir + n);
  }

  /** The mirror's manifest (null from the network). */
  function loadManifest() {
    if (source.kind !== "dir" || manifest) return manifest;
    manifest = parseManifest(readFileSync(join(source.path, manifestKey(year)), "utf8"), year);
    return manifest;
  }
  /** The mirror's manifest, which a directory source must have. */
  function mirrorManifest() {
    const m = loadManifest();
    if (!m) throw new Error("the source mirror has no manifest");
    return m;
  }

  /** Every county of a state (5-digit FIPS, sorted). An empty or short
   * state (or one with a county the release should not have) throws,
   * naming the counties (`checkStateCounties`), whatever the source.
   * @param {string} st
   * @returns {Promise<string[]>} */
  async function counties(st) {
    if (isShpYear(year))
      throw new Error(`${String(year)} is a shapefile year: open it with openShpArchive`);
    const found = await listedCounties(st);
    checkStateCounties(year, st, found, countySourceName());
    return found;
  }
  /** What a state's county list was read from, for the short-state error. */
  function countySourceName() {
    if (source.kind === "dir") return `the source mirror's manifest (${source.path})`;
    return source.kind === "uchicago" ? "the UChicago listing" : "the Census listing";
  }
  /** @param {string} st
   * @returns {Promise<string[]>} */
  async function listedCounties(st) {
    if (source.kind === "dir") {
      if (!constructed) listedPaths.set(st, manifestCountyPaths(mirrorManifest(), st));
      return manifestCounties(mirrorManifest(), st);
    }
    if (!constructed) {
      // Listed years: the release root's state directories, then the
      // state's directory; every path is the listing's own.
      rootDirs ??= listDir(releaseRoot(year)).then((names) => stateDirs(names, year));
      const stateDir = (await rootDirs).get(st);
      if (stateDir === undefined) throw new Error(`${String(year)}: no directory for ${st}`);
      const dir = releaseRoot(year) + stateDir;
      /** @type {[string, string][]} */
      const found = [];
      for (const name of await listDir(dir)) {
        const c = countyOf(name);
        if (c?.startsWith(st)) found.push([c, dir + name]);
      }
      if (!found.length) throw new Error(`${String(year)} ${st}: ${dir} lists no counties`);
      found.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      listedPaths.set(st, new Map(found));
      return found.map(([c]) => c);
    }
    if (source.kind === "uchicago") {
      const dir = ARCHIVES[year].dir(st);
      return parseCounties(
        (await ucList(dir)).join("\n"),
        st,
        `${String(year)} ${st} at UChicago ${dir}`,
      );
    }
    const url = censusUrl(ARCHIVES[year].dir(st));
    return listCounties(
      async (attempt) =>
        (await net(() => run("download", "curl", [...CURL, retryUrl(url, attempt)]))).stdout,
      st,
      `${String(year)} ${st} at ${url}`,
      { onRetry: retryLog(`${String(year)} ${st} listing`) },
    );
  }

  /** The archive path of a county (constructed, or as listed by `counties`).
   * @param {string} st
   * @param {string} c */
  function path(st, c) {
    if (constructed) return ARCHIVES[year].county(st, c);
    const p = listedPaths.get(st)?.get(c);
    if (p === undefined)
      throw new Error(`${String(year)} ${c}: not listed (list ${st}'s counties first)`);
    return p;
  }

  /** @param {string} path
   * @param {string} file
   * @param {number} attempt */
  async function download(path, file, attempt) {
    if (existsSync(file)) return file;
    mkdirSync(dirname(file), { recursive: true });
    await net(() =>
      run("download", "curl", [...CURL, "-o", `${file}.part`, retryUrl(censusUrl(path), attempt)]),
    );
    renameSync(`${file}.part`, file);
    return file;
  }

  /**
   * A local copy (kept at `file`) of archive file `path` that passes
   * `check`. From Census a copy that fails is dropped and fetched again;
   * after the tries the error names the file. From a mirror the file is
   * read in place, and a file missing or different from the manifest fails.
   * @param {string} path
   * @param {string} file
   * @param {(got: string) => Promise<void>} check
   * @returns {Promise<string>}
   */
  async function get(path, file, check) {
    if (source.kind === "dir") {
      const at = join(source.path, mirrorKey(year, path));
      if (!existsSync(at)) throw new Error(`${at} is missing from the source mirror`);
      const entry = manifestEntry(mirrorManifest(), path);
      const verify = () => {
        checkAgainst(entry, statSync(at).size, sha256File(at));
      };
      if (clock) clock.time("mirror read (sha256 verify)", verify);
      else verify();
      await check(at);
      return at;
    }
    if (source.kind === "uchicago") {
      if (!existsSync(file)) {
        const part = `${file}.part`;
        await uc(() =>
          fetchZip(
            path,
            () => curlTo(UCHICAGO_FILES + path, part),
            () => {
              rmSync(part, { force: true });
            },
            { log },
          ),
        );
        renameSync(part, file);
      }
      try {
        await check(file);
      } catch (e) {
        // A byte-for-byte mirror will not serve it differently next time.
        rmSync(file, { force: true });
        throw new Error(`${String(year)} ${path} from UChicago: ${messageOf(e)}`);
      }
      return file;
    }
    return fetchChecked(
      (attempt) => download(path, file, attempt),
      check,
      (got) => {
        rmSync(got, { force: true });
      },
      { tries: 6, onRetry: retryLog(`${String(year)} ${path}`) },
    ).catch((/** @type {unknown} */ e) => {
      throw new Error(`${String(year)} ${path}: unreadable after 6 tries: ${messageOf(e)}`);
    });
  }

  /** Whether `get` returns the source's own file (a directory), which must not be deleted. */
  const inPlace = source.kind === "dir";
  return { counties, path, get, inPlace, manifest: loadManifest, list: listPaths };
}

/**
 * The archive of one shapefile year (shp-years.ts) from one source: each
 * state's county layer files and state files from its listing (shp-paths.ts;
 * a mirror's from its manifest), the national COUNTY file, and `get`, the
 * same fetch-and-check as `openArchive`'s.
 * @param {{source: Source, year: SourceYear, net: ReturnType<typeof semaphore>, log: (line: string) => void}} opts
 */
export function openShpArchive({ source, year, net, log }) {
  const spec = shpYear(year);
  const base = openArchive({ source, year, net, log });
  /** Each listed state's files.
   * @type {Map<string, {counties: Map<string, ShpCountyPaths>, state: ShpStatePaths}>} */
  const states = new Map();
  /** The mirror's paths (a directory source lists from its manifest). */
  function manifestPaths() {
    const m = base.manifest();
    if (!m) throw new Error("the source mirror has no manifest");
    return m.files.map((f) => f.path);
  }
  /** @param {string} st */
  async function listState(st) {
    if (source.kind === "dir") return shpStateFiles(spec, st, manifestPaths());
    /** @type {string[]} */
    const listed = [];
    for (let p = shpListPrefixes(spec, st); p.length; p = shpListPrefixes(spec, st, listed)) {
      const got = (await Promise.all(p.map((x) => base.list(x)))).flat();
      if (!got.length) throw new Error(`${String(year)} ${st}: ${p.join(", ")} list nothing`);
      listed.push(...got);
    }
    return shpStateFiles(spec, st, listed);
  }
  /** What a state's county list was read from, for the short-state error. */
  function where() {
    if (source.kind === "dir") return `the source mirror's manifest (${source.path})`;
    return source.kind === "uchicago" ? "the UChicago listing" : "the Census listing";
  }
  /** A listed state's files; throws when `counties(st)` has not run.
   * @param {string} st */
  function listed(st) {
    const f = states.get(st);
    if (!f) throw new Error(`${String(year)} ${st}: not listed (list its counties first)`);
    return f;
  }
  return {
    /** Every county of a state (5-digit FIPS, sorted) with EDGES; an empty,
     * short or unexpected state throws (`checkStateCounties`).
     * @param {string} st
     * @returns {Promise<string[]>} */
    async counties(st) {
      const files = await listState(st);
      const found = [...files.counties.keys()];
      checkStateCounties(year, st, found, where());
      states.set(st, files);
      return found;
    },
    /** A county's layer files.
     * @param {string} st
     * @param {string} c
     * @returns {ShpCountyPaths} */
    layers(st, c) {
      const l = listed(st).counties.get(c);
      if (!l) throw new Error(`${String(year)} ${c}: not in ${st}'s listing`);
      return l;
    },
    /** A state's PLACE and COUSUB files.
     * @param {string} st
     * @returns {ShpStatePaths} */
    state: (st) => listed(st).state,
    /** The national COUNTY file's path, or null when the year has none
     * (each state's own then stands in: `shpStateCountyPath`).
     * @returns {Promise<string | null>} */
    async countyFile() {
      const paths =
        source.kind === "dir" ? manifestPaths() : await base.list(shpCountyListPrefix(spec));
      return shpCountyListPath(spec, paths);
    },
    get: base.get,
    inPlace: base.inPlace,
    manifest: base.manifest,
  };
}

/**
 * The fetch half of a UChicago-first run: each file from UChicago, and a
 * file it fails after its retries from Census, then the Wayback Machine
 * (`fetchUchicagoFirst`), under one breaker for the run. `files` lists every
 * file fetched, as a source manifest's entries; `tally` counts them by where
 * they really came from.
 * @param {{get: ReturnType<typeof openArchive>["get"]}} uc
 * @param {{get: ReturnType<typeof openArchive>["get"]}} census
 * @param {UchicagoBreaker} breaker
 * @param {(line: string) => void} log
 */
function uchicagoFirstGet(uc, census, breaker, log) {
  /** @type {ManifestFile[]} */
  const files = [];
  const fetchOne = uchicagoFirstFetcher(breaker);
  // archive.org: at most two requests at a time.
  const wayback = semaphore(2);
  /** @param {string} path
   * @param {string} file
   * @param {(got: string) => Promise<void>} check
   * @returns {Promise<string>} */
  async function get(path, file, check) {
    const got = await fetchOne(UCHICAGO_FILES + path, censusUrl(path), {
      uchicago: () => uc.get(path, file, check).then(() => {}),
      census: () => census.get(path, file, check).then(() => {}),
      text: async (u) => (await wayback(() => run("wayback", "curl", [...POLITE, u]))).stdout,
      file: async (u) => {
        mkdirSync(dirname(file), { recursive: true });
        await wayback(() => run("wayback", "curl", [...POLITE, "-o", file, u]));
      },
      valid: async () =>
        existsSync(file) &&
        (await check(file).then(
          () => true,
          () => false,
        )),
      drop: () => {
        rmSync(file, { force: true });
      },
      log,
    });
    files.push({
      path,
      bytes: statSync(file).size,
      sha256: sha256File(file),
      source: got.source,
      url: got.url,
      ...(got.source === "wayback" ? { capture: got.capture } : {}),
      fetched: new Date().toISOString().slice(0, 10),
    });
    return file;
  }
  return { get, files, tally: fetchOne.tally };
}

/**
 * A UChicago-first archive for a build (`--source uchicago`): counties and
 * paths from the UChicago listing, or from the Census listing when UChicago's
 * fails after its retries (`listUchicagoFirst`); each file from UChicago, and
 * a file it fails after its retries from Census, then the Wayback Machine
 * (`fetchUchicagoFirst`), with one breaker for the run, listings included.
 * `tally` counts each file by where it really came from.
 * @param {{year: SourceYear, net: ReturnType<typeof semaphore>, log: (line: string) => void}} opts
 */
export function openUchicagoFirst({ year, net, log }) {
  const uc = openArchive({ source: { kind: "uchicago" }, year, net, log });
  const census = openArchive({ source: { kind: "census" }, year, net, log });
  const breaker = new UchicagoBreaker();
  const fetched = uchicagoFirstGet(uc, census, breaker, log);
  /** The archive whose listing named each state's counties (and so their paths).
   * @type {Map<string, typeof uc>} */
  const listedBy = new Map();
  /** @param {string} st */
  async function counties(st) {
    const got = await listUchicagoFirst(
      st,
      { uchicago: () => uc.counties(st), census: () => census.counties(st), log },
      breaker,
    );
    listedBy.set(st, got.from === "uchicago" ? uc : census);
    return got.counties;
  }
  return {
    counties,
    /** @param {string} st
     * @param {string} c */
    path: (st, c) => (listedBy.get(st) ?? uc).path(st, c),
    get: fetched.get,
    inPlace: false,
    manifest: () => null,
    tally: fetched.tally,
    /** Every file the run read, as a source manifest's entries: what
     * build-oracle.mjs checks against Census before a publish. */
    files: fetched.files,
  };
}

/**
 * `openUchicagoFirst` for a shapefile year: each state's layer files from
 * the UChicago listing, or from the Census listing when UChicago's fails
 * after its retries (the paths below `tiger/` are the same on both), the
 * national COUNTY file likewise, and each file UChicago first, then Census,
 * then the Wayback Machine, under one breaker. The same face as
 * `openShpArchive`, plus `tally` and `files`.
 * @param {{year: SourceYear, net: ReturnType<typeof semaphore>, log: (line: string) => void}} opts
 */
export function openShpUchicagoFirst({ year, net, log }) {
  const uc = openShpArchive({ source: { kind: "uchicago" }, year, net, log });
  const census = openShpArchive({ source: { kind: "census" }, year, net, log });
  const breaker = new UchicagoBreaker();
  const fetched = uchicagoFirstGet(uc, census, breaker, log);
  /** @type {Map<string, typeof uc>} */
  const listedBy = new Map();
  /** @param {string} st */
  const by = (st) => listedBy.get(st) ?? uc;
  return {
    /** @param {string} st */
    async counties(st) {
      const got = await listUchicagoFirst(
        st,
        { uchicago: () => uc.counties(st), census: () => census.counties(st), log },
        breaker,
      );
      listedBy.set(st, got.from === "uchicago" ? uc : census);
      return got.counties;
    },
    /** @param {string} st
     * @param {string} c */
    layers: (st, c) => by(st).layers(st, c),
    /** @param {string} st */
    state: (st) => by(st).state(st),
    /** @returns {Promise<string | null>} */
    async countyFile() {
      if (!breaker.open) {
        try {
          const p = await uc.countyFile();
          breaker.success();
          return p;
        } catch (e) {
          log(
            `the UChicago county listing failed (${messageOf(e).slice(0, 200)}); listing from Census`,
          );
          breaker.failure();
        }
      }
      return census.countyFile();
    },
    get: fetched.get,
    inPlace: false,
    manifest: () => null,
    tally: fetched.tally,
    files: fetched.files,
  };
}
