// scripts/atlas/tiger/sources.ts
// Where a TIGER build reads its county archives: the Census archive itself
// (www2.census.gov, throttled, with an edge cache that keeps rejection pages
// for hours), the UChicago Data Mirror's R2 copy of it (uchicago.ts), or a
// local source mirror (`dir:<path>`, filled once by mirror.mjs; on this Mac
// `~/Library/Caches/pc/tiger-sources` for 1992/2000/2006 and the NAS,
// `NAS_MIRROR`, for the other years). Headless and dependency-free; the
// shell-outs (curl, unzip) live in archive.mjs.
//
// 1992, 2000 and 2006 keep their constructed archive paths (`ARCHIVES`), so
// their builds and manifests do not change. The other years mix the case
// and shape of their directory names (`TIGER2002/01_al/`, `02_AK/`,
// `TIGER1999/CT/`), so their paths come only from listings (`stateDirs`,
// `countyOf`); nothing constructs them.
//
// The mirror keeps each file under the path it has on the Census archive,
// below `<year>/`, beside `<year>/manifest.json`, which lists every file
// with its bytes, sha256, source URL and the date it was fetched. A build
// from the mirror lists counties from the manifest and checks every file's
// sha256 against it; a missing or different file fails the build.

import { parseCounties } from "./retry.ts";
import { shpFileOf } from "./shp-paths.ts";
import { isShpYear, SHP_YEARS, shpYear, type ShpYear } from "./shp-years.ts";
import { ALL_STATES, STATE_NAMES, stateAbbr } from "./states.ts";

/** The fixed-width (Record Type) releases: one archive per county. */
export type RtYear = 1990 | 1992 | 1999 | 2000 | 2001 | 2002 | 2003 | 2004 | 2005 | 2006;
/** Every TIGER release a mirror may hold: the RT releases and the shapefile years (shp-years.ts). */
export type SourceYear = RtYear | ShpYear;
/** The years whose archive paths are constructed (`ARCHIVES`), which the disc build reads. */
export type ConstructedYear = 1992 | 2000 | 2006;

/**
 * Each release's directory on the Census archive (and the UChicago mirror),
 * relative to `CENSUS_TIGER`. Only the years with a row are source years:
 * each shapefile year has its `SHP_YEARS` row's root.
 */
export const RELEASE_ROOT: Partial<Record<SourceYear, string>> = {
  1990: "TIGER1990/",
  1992: "TIGER1992/",
  1999: "TIGER1999/",
  2000: "tiger2k/",
  2001: "TIGER2001/",
  2002: "TIGER2002/",
  2003: "TIGER2003/",
  2004: "tiger2004se/",
  2005: "tiger2005se/",
  2006: "tiger2006se/",
  // Every shapefile year's root is its row's.
  ...Object.fromEntries(Object.values(SHP_YEARS).map((y) => [y.year, y.root])),
};

/** A release's root (`RELEASE_ROOT`); throws for a year with no row. */
export function releaseRoot(year: SourceYear): string {
  const r = RELEASE_ROOT[year];
  if (r === undefined) throw new Error(`TIGER ${String(year)} has no release root`);
  return r;
}

/** The years whose paths come only from listings (plan ruling 11). */
export const LISTED_YEARS: readonly SourceYear[] = [1990, 1999, 2001, 2002, 2003, 2004, 2005];

/** The NAS root of the mirror for the listed years (plan ruling 13). */
export const NAS_MIRROR = "/Volumes/mediaz/Data/GIS/tiger-sources";

/** The Census archive's TIGER root. */
export const CENSUS_TIGER = "https://www2.census.gov/geo/tiger/";

/**
 * Each year's archive paths, relative to `CENSUS_TIGER`:
 *   1992 → TIGER1992/<ss>/<ssccc>.zip, plus <ss>/OtherFiles.zip (TGR92S<ss>.NAM)
 *   2000 → tiger2k/<abbr>/tgr<ssccc>.zip
 *   2006 → tiger2006se/<ABBR>/TGR<ssccc>.ZIP
 */
export const ARCHIVES: Record<
  ConstructedYear,
  { dir(st: string): string; county(st: string, c: string): string }
> = {
  1992: {
    dir: (st) => `TIGER1992/${st}/`,
    county: (st, c) => `TIGER1992/${st}/${c}.zip`,
  },
  2000: {
    dir: (st) => `tiger2k/${stateAbbr(st).toLowerCase()}/`,
    county: (st, c) => `tiger2k/${stateAbbr(st).toLowerCase()}/tgr${c}.zip`,
  },
  2006: {
    dir: (st) => `tiger2006se/${stateAbbr(st)}/`,
    county: (st, c) => `tiger2006se/${stateAbbr(st)}/TGR${c}.ZIP`,
  },
};

/** 1990/1992's per-state name file archive (holds TGR90S<ss>.NAM / TGR92S<ss>.NAM). */
export function namArchive(st: string, year: 1990 | 1992 = 1992): string {
  return `TIGER${String(year)}/${st}/OtherFiles.zip`;
}

export function isSourceYear(y: number): y is SourceYear {
  return Object.hasOwn(RELEASE_ROOT, String(y));
}

/** Whether a source year is a fixed-width (RT) release, read by the RT readers. */
export function isRtYear(y: number): y is RtYear {
  return isSourceYear(y) && !isShpYear(y);
}

/** Whether a year's paths are constructed (and the disc build reads it). */
export function isConstructedYear(y: number): y is ConstructedYear {
  return y === 1992 || y === 2000 || y === 2006;
}

/**
 * The state directories of a release root's listing, by state FIPS: names
 * as listed, with their trailing slash. "09_ct/" and "09_CT/" are state 09,
 * "CT/" (1999) is `stateFips("CT")`; anything else (`metadata/`,
 * files) is ignored. Throws when a state has no directory.
 */
export function stateDirs(names: readonly string[], year: RtYear): Map<string, string> {
  const byAbbr = new Map(Object.keys(STATE_NAMES).map((st) => [stateAbbr(st), st]));
  const out = new Map<string, string>();
  for (const name of names) {
    const fips = /^(\d{2})_[A-Za-z]{2}\/$/.exec(name)?.[1];
    const abbr = /^([A-Za-z]{2})\/$/.exec(name)?.[1];
    const st = fips ?? (abbr ? byAbbr.get(abbr.toUpperCase()) : undefined);
    if (st !== undefined && Object.hasOwn(STATE_NAMES, st)) out.set(st, name);
  }
  for (const st of ALL_STATES)
    if (!out.has(st))
      throw new Error(`${releaseRoot(year)}: no directory for ${st} in the listing`);
  return out;
}

/** The county FIPS of a county archive's file name (`tgr09007.zip` → "09007"), or null. */
export function countyOf(name: string): string | null {
  return /^tgr(\d{5})\.zip$/i.exec(name)?.[1] ?? null;
}

/**
 * The paths the Census oracle checks: sorted, the fixtures' county's file
 * first when present, then the rest evenly spaced by index. At most `n`. For
 * an RT year that is 09007's archive (Middlesex CT); for a shapefile year
 * (`year`) it is the EDGES file of the county holding Haddam (its row's
 * `haddam`: 09007 before 2022, 09130 from then).
 */
export function oracleSample(paths: readonly string[], n = 10, year?: SourceYear): string[] {
  const sorted = [...paths].sort();
  const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const spec = year !== undefined && isShpYear(year) ? shpYear(year) : null;
  const first = spec
    ? sorted.find((p) => {
        const f = shpFileOf(spec, base(p));
        return f?.layer === "edges" && f.county === spec.haddam;
      })
    : sorted.find((p) => countyOf(base(p)) === "09007");
  const rest = sorted.filter((p) => p !== first);
  const out = first === undefined ? [] : [first];
  const want = Math.min(n, sorted.length) - out.length;
  for (let i = 0; i < want; i++) {
    const p = rest[Math.floor((i * rest.length) / want)];
    if (p !== undefined) out.push(p);
  }
  return out;
}

/** The volume a path under `/Volumes/<v>/` sits on ("mediaz"), or null for any other path. */
export function volumeOf(root: string): string | null {
  return /^\/Volumes\/([^/]+)(?:\/|$)/.exec(root)?.[1] ?? null;
}

/**
 * Throws unless a mirror root's volume is mounted: a root under
 * `/Volumes/<v>/` needs `/Volumes/<v>` to exist on a device other than the
 * boot volume's (an unmounted share leaves an empty local directory, or
 * nothing). `dev(path)` is the path's device, or null when it is missing.
 */
export function checkMirrorRoot(root: string, dev: (path: string) => number | null): void {
  const v = volumeOf(root);
  if (v === null) return;
  const at = dev(`/Volumes/${v}`);
  if (at === null || at === dev("/"))
    throw new Error(`${root}: /Volumes/${v} is not a mounted volume; refusing to write the mirror`);
}

export function censusUrl(path: string): string {
  return CENSUS_TIGER + path;
}

/** A file's place in the mirror, below its root. */
export function mirrorKey(year: SourceYear, path: string): string {
  return `${String(year)}/${path}`;
}

export function manifestKey(year: SourceYear): string {
  return `${String(year)}/manifest.json`;
}

export interface ManifestFile {
  /** The path on the Census archive, relative to `CENSUS_TIGER`. */
  path: string;
  bytes: number;
  sha256: string;
  /** Where the bytes came from: the Census archive, the UChicago mirror, Wayback Machine, or openICPSR 158022. */
  source: "census" | "uchicago" | "wayback" | "openicpsr";
  /** The URL fetched. */
  url: string;
  /** The Wayback capture's timestamp (YYYYMMDDhhmmss), for `source: "wayback"`. */
  capture?: string;
  /** When it was fetched (ISO date). */
  fetched: string;
  /** When the Census oracle found the same sha256 on the Census archive (ISO date). */
  censusChecked?: string;
  /**
   * How the oracle's check agreed, when not by the whole file: "members"
   * means a shapefile zip whose outer zip differs from Census's but whose
   * data members (.dbf, .shp, .shx, .prj, .cpg) are byte-identical
   * (uchicago.ts `sameDataMembers`; Census re-packaged 2024's zips).
   */
  censusMatch?: "members";
  /** With `censusMatch`: the sha256 of the zip Census served. */
  censusSha256?: string;
}

/** A file the Census oracle found different from the UChicago copy. */
export interface OracleMismatch {
  path: string;
  /** The mirror's (UChicago's) sha256. */
  uchicago: string;
  /** Census's sha256. */
  census: string;
}

/** The Census oracle's standing verdict on a year, kept in its manifest. */
export interface OracleRecord {
  /** How many of the year's files carry `censusChecked`. */
  checked: number;
  /** Files Census disagreed with, until a run finds them agreeing. */
  mismatched: OracleMismatch[];
  /** Whether the last run left samples Census never served. */
  unchecked: boolean;
  /** When the oracle last ran (ISO date). */
  at: string;
}

export interface SourceManifest {
  year: SourceYear;
  files: ManifestFile[];
  /** Present once the Census oracle has run for the year. */
  oracle?: OracleRecord;
}

/**
 * Why a year's mirror must not be built from, or null: a recorded Census
 * mismatch, or (for a year with UChicago files) no file Census has checked.
 * The disc build applies this to every mirror (`--source dir:`) build.
 */
export function oracleRefusal(m: SourceManifest): string | null {
  const bad = m.oracle?.mismatched ?? [];
  if (bad.length)
    return `${String(m.year)}: ${bad.map((b) => b.path).join(", ")} differ from Census; unchecked until a human looks`;
  if (m.files.some((f) => f.source === "uchicago") && !m.files.some((f) => f.censusChecked))
    return `${String(m.year)}: no file has been checked against Census (run mirror.mjs --oracle)`;
  return null;
}

/** `old` with `add`'s files in place of any of the same path, sorted by path. */
export function mergeManifest(
  year: SourceYear,
  old: SourceManifest | null,
  add: ManifestFile[],
): SourceManifest {
  if (old && old.year !== year)
    throw new Error(`manifest is for ${String(old.year)}, not ${String(year)}`);
  const byPath = new Map((old?.files ?? []).map((f) => [f.path, f]));
  for (const f of add) byPath.set(f.path, f);
  return {
    year,
    files: [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    ...(old?.oracle ? { oracle: old.oracle } : {}),
  };
}

/** A manifest read from JSON, checked for shape. */
export function parseManifest(text: string, year: SourceYear): SourceManifest {
  const m = JSON.parse(text) as SourceManifest;
  if (m.year !== year || !Array.isArray(m.files))
    throw new Error(`not a ${String(year)} TIGER source manifest`);
  const o = m.oracle;
  if (
    o !== undefined &&
    (typeof o.checked !== "number" ||
      !Array.isArray(o.mismatched) ||
      typeof o.unchecked !== "boolean" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(o.at) ||
      o.mismatched.some(
        (x) =>
          typeof x.path !== "string" ||
          !/^[0-9a-f]{64}$/.test(x.uchicago) ||
          !/^[0-9a-f]{64}$/.test(x.census),
      ))
  )
    throw new Error(`manifest oracle record ${JSON.stringify(o)} is malformed`);
  for (const f of m.files)
    if (
      typeof f.path !== "string" ||
      typeof f.bytes !== "number" ||
      !/^[0-9a-f]{64}$/.test(f.sha256) ||
      !["census", "uchicago", "wayback", "openicpsr"].includes(f.source) ||
      (f.source === "wayback" && !/^\d{14}$/.test(f.capture ?? "")) ||
      (f.censusChecked !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(f.censusChecked)) ||
      (f.censusMatch !== undefined &&
        (!["members"].includes(f.censusMatch) ||
          f.censusChecked === undefined ||
          !/^[0-9a-f]{64}$/.test(f.censusSha256 ?? ""))) ||
      (f.censusMatch === undefined && f.censusSha256 !== undefined)
    )
      throw new Error(`manifest entry ${JSON.stringify(f)} is malformed`);
  return m;
}

/** The counties of state `st` the manifest holds (5-digit FIPS, sorted); throws on none. */
export function manifestCounties(m: SourceManifest, st: string): string[] {
  if (!isConstructedYear(m.year)) return [...manifestCountyPaths(m, st).keys()];
  const dir = ARCHIVES[m.year].dir(st);
  const names = m.files.filter((f) => f.path.startsWith(dir)).map((f) => f.path.slice(dir.length));
  return parseCounties(names.join("\n"), st, `${String(m.year)} ${st} in the source manifest`);
}

/**
 * A listed year's county archives of state `st` in the manifest, county
 * FIPS → path, sorted; throws on none. The paths are the listed ones.
 */
export function manifestCountyPaths(m: SourceManifest, st: string): Map<string, string> {
  const out: [string, string][] = [];
  for (const f of m.files) {
    const c = countyOf(f.path.slice(f.path.lastIndexOf("/") + 1));
    if (c?.startsWith(st)) out.push([c, f.path]);
  }
  if (!out.length) throw new Error(`${String(m.year)} ${st} in the source manifest: no counties`);
  return new Map(out.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** The manifest's entry for `path`; throws when it has none. */
export function manifestEntry(m: SourceManifest, path: string): ManifestFile {
  const f = m.files.find((x) => x.path === path);
  if (!f) throw new Error(`${path} is not in the ${String(m.year)} source manifest`);
  return f;
}

/** Throws unless a file's bytes and sha256 are the manifest's. */
export function checkAgainst(f: ManifestFile, bytes: number, sha256: string): void {
  if (bytes !== f.bytes || sha256 !== f.sha256)
    throw new Error(
      `${f.path}: ${String(bytes)} bytes, sha256 ${sha256}; the manifest says ${String(f.bytes)} bytes, ${f.sha256}`,
    );
}

export type Source = { kind: "census" } | { kind: "uchicago" } | { kind: "dir"; path: string };

/** `--source census|uchicago|dir:<path>` (a leading `~/` in the path is `home`). */
export function parseSource(arg: string, home = ""): Source {
  if (arg === "census") return { kind: "census" };
  if (arg === "uchicago") return { kind: "uchicago" };
  if (arg.startsWith("dir:") && arg.length > 4) {
    const path = arg.slice(4);
    return { kind: "dir", path: home && path.startsWith("~/") ? home + path.slice(1) : path };
  }
  throw new Error(`--source must be uchicago, census or dir:<path>, not ${JSON.stringify(arg)}`);
}

/**
 * A build's source from its flags: `--mirror <root>` is `--source
 * dir:<root>` (the two together are refused); neither is the Census archive.
 */
export function sourceFromArgs(args: { source?: string; mirror?: string }, home = ""): Source {
  if (args.mirror !== undefined && args.source !== undefined)
    throw new Error("--mirror and --source both name a source; pass one");
  if (args.mirror !== undefined) return parseSource(`dir:${args.mirror}`, home);
  return parseSource(args.source ?? "census", home);
}

// ------------------------------------------------------------ Wayback fallback

/** The Wayback CDX query for every 200 capture of a URL. */
export function cdxUrl(url: string): string {
  return `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(url)}&filter=statuscode:200&fl=timestamp,length`;
}

/** A capture's original bytes (`id_`, not the replay page). */
export function captureUrl(timestamp: string, url: string): string {
  return `https://web.archive.org/web/${timestamp}id_/${url}`;
}

/** The CDX answer's capture timestamps, newest first. */
export function parseCdx(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const ts = line.trim().split(/\s+/)[0] ?? "";
    if (/^\d{14}$/.test(ts)) out.push(ts);
  }
  return [...new Set(out)].sort().reverse();
}

export interface FallbackFetch {
  /** Fetches from Census into the file, with its own retries; throws when they run out. */
  census(): Promise<void>;
  /** The text at a URL (the CDX query). */
  text(url: string): Promise<string>;
  /** Fetches a URL into the file. */
  file(url: string): Promise<void>;
  /** Whether the file holds what it must (a zip with its RT1 or NAM). */
  valid(): Promise<boolean>;
  /** Removes the file. */
  drop(): void;
  log?(msg: string): void;
}

/**
 * Census first; when its retries run out, the newest Wayback capture whose
 * bytes are valid, older ones in turn. Throws when nothing valid is found.
 */
export async function fetchWithFallback(
  url: string,
  f: FallbackFetch,
): Promise<
  { source: "census"; url: string } | { source: "wayback"; url: string; capture: string }
> {
  let censusError: unknown;
  try {
    await f.census();
    if (await f.valid()) return { source: "census", url };
    f.drop();
    censusError = new Error("not a valid archive");
  } catch (e) {
    censusError = e;
    f.drop();
  }
  const captures = parseCdx(await f.text(cdxUrl(url)));
  for (const ts of captures) {
    const at = captureUrl(ts, url);
    try {
      await f.file(at);
      if (await f.valid()) {
        f.log?.(`${url}: from the Wayback capture ${ts}`);
        return { source: "wayback", url: at, capture: ts };
      }
      f.log?.(`${url}: Wayback capture ${ts} is not a valid archive; trying an older one`);
    } catch (e) {
      f.log?.(
        `${url}: Wayback capture ${ts} failed (${(e instanceof Error ? e.message : String(e)).slice(0, 120)})`,
      );
    }
    f.drop();
  }
  throw new Error(
    `${url}: Census failed (${(censusError instanceof Error ? censusError.message : String(censusError)).slice(0, 200)}) and no Wayback capture of ${String(captures.length)} is valid`,
  );
}

/** Whole-file UChicago failures in a row after which a run stops asking it. */
export const UCHICAGO_BREAKER_LIMIT = 3;

/**
 * Stops a run asking UChicago once it has failed `limit` whole files in a
 * row (each after its own retries: ~8 minutes of backoff when r2.dev
 * throttles), so the rest of the run goes straight to Census. A success
 * resets the count; once open it stays open for the run.
 */
export class UchicagoBreaker {
  #fails = 0;
  #open = false;
  constructor(readonly limit = UCHICAGO_BREAKER_LIMIT) {}
  get open(): boolean {
    return this.#open;
  }
  success(): void {
    if (!this.#open) this.#fails = 0;
  }
  /** Records a whole-file failure; true for the one that opens the breaker. */
  failure(): boolean {
    if (this.#open) return false;
    if (++this.#fails < this.limit) return false;
    this.#open = true;
    return true;
  }
}

export interface UchicagoFirstFetch extends FallbackFetch {
  /** Fetches from the UChicago mirror into the file, with its own retries; throws when they run out. */
  uchicago(): Promise<void>;
}

/**
 * UChicago first; a file it fails (after its retries) comes from Census,
 * then the Wayback Machine (`fetchWithFallback`), and says where it really
 * came from. With a `breaker`, every file after it opens skips UChicago.
 */
export async function fetchUchicagoFirst(
  ucUrl: string,
  url: string,
  f: UchicagoFirstFetch,
  breaker?: UchicagoBreaker,
): Promise<
  | { source: "uchicago" | "census"; url: string }
  | { source: "wayback"; url: string; capture: string }
> {
  if (!breaker?.open) {
    try {
      await f.uchicago();
      breaker?.success();
      return { source: "uchicago", url: ucUrl };
    } catch (e) {
      f.drop();
      f.log?.(
        `${ucUrl}: UChicago failed (${(e instanceof Error ? e.message : String(e)).slice(0, 200)}); trying Census`,
      );
      if (breaker?.failure())
        f.log?.(
          `UChicago failed ${String(breaker.limit)} files in a row; the rest of this run comes from Census`,
        );
    }
  }
  return fetchWithFallback(url, f);
}

/** Where each file of a UChicago-first run really came from. */
export interface SourceTally {
  uchicago: number;
  census: number;
  wayback: number;
}

/**
 * `fetchUchicagoFirst` with one breaker for the run, counting each file by
 * where it really came from (`tally`, recorded in a build's `<iso>.json`).
 */
export function uchicagoFirstFetcher(breaker = new UchicagoBreaker()): ((
  ucUrl: string,
  url: string,
  f: UchicagoFirstFetch,
) => ReturnType<typeof fetchUchicagoFirst>) & {
  tally: SourceTally;
} {
  const tally: SourceTally = { uchicago: 0, census: 0, wayback: 0 };
  const fetchOne = async (ucUrl: string, url: string, f: UchicagoFirstFetch) => {
    const got = await fetchUchicagoFirst(ucUrl, url, f, breaker);
    tally[got.source]++;
    return got;
  };
  return Object.assign(fetchOne, { tally });
}

/** Where a UChicago-first run lists a state's counties from. */
export interface UchicagoFirstListing {
  /** The state's counties from the UChicago listing, with its own retries; throws when they run out. */
  uchicago(): Promise<string[]>;
  /** The same from the Census listing. */
  census(): Promise<string[]>;
  log?: (line: string) => void;
}

/**
 * A state's counties for a UChicago-first run: the UChicago listing, and
 * when it fails after its retries (or the run's breaker is open), the Census
 * listing, under the same breaker as the run's files. Says which listing
 * answered, so the run takes each county's archive path from it.
 */
export async function listUchicagoFirst(
  st: string,
  f: UchicagoFirstListing,
  breaker: UchicagoBreaker,
): Promise<{ counties: string[]; from: "uchicago" | "census" }> {
  if (!breaker.open) {
    try {
      const counties = await f.uchicago();
      breaker.success();
      return { counties, from: "uchicago" };
    } catch (e) {
      f.log?.(
        `${st}: the UChicago listing failed (${(e instanceof Error ? e.message : String(e)).slice(0, 200)}); listing from Census`,
      );
      if (breaker.failure())
        f.log?.(
          `UChicago failed ${String(breaker.limit)} times in a row; the rest of this run comes from Census`,
        );
    }
  }
  return { counties: await f.census(), from: "census" };
}
