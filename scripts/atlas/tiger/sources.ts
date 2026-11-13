// scripts/atlas/tiger/sources.ts
// Where a TIGER build reads its county archives: the Census archive itself
// (www2.census.gov, throttled), the private mirror (the R2 bucket
// `pc-sources`, never served publicly), or a local directory laid out like
// the mirror. Headless and dependency-free; the shell-outs (curl, rclone)
// live in archive.mjs.
//
// The mirror keeps each file under the path it has on the Census archive,
// below `tiger/<year>/`, beside `tiger/<year>/manifest.json`, which lists
// every file with its bytes, sha256, source URL and the date it was
// fetched. A build from the mirror lists counties from the manifest and
// checks every file's sha256 against it.

import { parseCounties } from "./retry.ts";
import { stateAbbr } from "./states.ts";

export type SourceYear = 1992 | 2000 | 2006;

/** The Census archive's TIGER root. */
export const CENSUS_TIGER = "https://www2.census.gov/geo/tiger/";

/** The mirror: an rclone remote path (`ATLAS_MIRROR` overrides it). */
export const MIRROR_REMOTE = "r2:pc-sources";

/**
 * Each year's archive paths, relative to `CENSUS_TIGER`:
 *   1992 → TIGER1992/<ss>/<ssccc>.zip, plus <ss>/OtherFiles.zip (TGR92S<ss>.NAM)
 *   2000 → tiger2k/<abbr>/tgr<ssccc>.zip
 *   2006 → tiger2006se/<ABBR>/TGR<ssccc>.ZIP
 */
export const ARCHIVES: Record<
  SourceYear,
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

/** 1992's per-state name file archive (holds TGR92S<ss>.NAM). */
export function namArchive(st: string): string {
  return `TIGER1992/${st}/OtherFiles.zip`;
}

export function isSourceYear(y: number): y is SourceYear {
  return y === 1992 || y === 2000 || y === 2006;
}

export function censusUrl(path: string): string {
  return CENSUS_TIGER + path;
}

/** A file's key in the mirror, below the remote. */
export function mirrorKey(year: SourceYear, path: string): string {
  return `tiger/${year}/${path}`;
}

export function manifestKey(year: SourceYear): string {
  return `tiger/${year}/manifest.json`;
}

export interface ManifestFile {
  /** The path on the Census archive, relative to `CENSUS_TIGER`. */
  path: string;
  bytes: number;
  sha256: string;
  /** The URL it was fetched from. */
  source: string;
  /** When it was fetched (ISO date). */
  fetched: string;
}

export interface SourceManifest {
  year: SourceYear;
  files: ManifestFile[];
}

/** `old` with `add`'s files in place of any of the same path, sorted by path. */
export function mergeManifest(
  year: SourceYear,
  old: SourceManifest | null,
  add: ManifestFile[],
): SourceManifest {
  if (old && old.year !== year) throw new Error(`manifest is for ${old.year}, not ${year}`);
  const byPath = new Map((old?.files ?? []).map((f) => [f.path, f]));
  for (const f of add) byPath.set(f.path, f);
  return {
    year,
    files: [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}

/** A manifest read from JSON, checked for shape. */
export function parseManifest(text: string, year: SourceYear): SourceManifest {
  const m = JSON.parse(text) as SourceManifest;
  if (m.year !== year || !Array.isArray(m.files))
    throw new Error(`not a ${year} TIGER source manifest`);
  for (const f of m.files)
    if (
      typeof f.path !== "string" ||
      typeof f.bytes !== "number" ||
      !/^[0-9a-f]{64}$/.test(f.sha256)
    )
      throw new Error(`manifest entry ${JSON.stringify(f)} is malformed`);
  return m;
}

/** The counties of state `st` the manifest holds (5-digit FIPS, sorted); throws on none. */
export function manifestCounties(m: SourceManifest, st: string): string[] {
  const dir = ARCHIVES[m.year].dir(st);
  const names = m.files.filter((f) => f.path.startsWith(dir)).map((f) => f.path.slice(dir.length));
  return parseCounties(names.join("\n"), st, `${m.year} ${st} in the source manifest`);
}

/** The manifest's entry for `path`; throws when it has none. */
export function manifestEntry(m: SourceManifest, path: string): ManifestFile {
  const f = m.files.find((x) => x.path === path);
  if (!f) throw new Error(`${path} is not in the ${m.year} source manifest`);
  return f;
}

/** Throws unless a file's bytes and sha256 are the manifest's. */
export function checkAgainst(f: ManifestFile, bytes: number, sha256: string): void {
  if (bytes !== f.bytes || sha256 !== f.sha256)
    throw new Error(
      `${f.path}: ${bytes} bytes, sha256 ${sha256}; the manifest says ${f.bytes} bytes, ${f.sha256}`,
    );
}

export type Source =
  | { kind: "census" }
  | { kind: "mirror"; remote: string }
  | { kind: "dir"; path: string };

/** `--source census|mirror|dir:<path>` (the mirror's remote from `ATLAS_MIRROR`, else `MIRROR_REMOTE`). */
export function parseSource(arg: string, mirrorRemote = MIRROR_REMOTE): Source {
  if (arg === "census") return { kind: "census" };
  if (arg === "mirror") return { kind: "mirror", remote: mirrorRemote };
  if (arg.startsWith("dir:") && arg.length > 4) return { kind: "dir", path: arg.slice(4) };
  throw new Error(`--source must be census, mirror or dir:<path>, not ${JSON.stringify(arg)}`);
}
