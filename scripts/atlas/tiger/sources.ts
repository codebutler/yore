// scripts/atlas/tiger/sources.ts
// Where a TIGER build reads its county archives: the Census archive itself
// (www2.census.gov, throttled, with an edge cache that keeps rejection pages
// for hours) or a local source mirror (`dir:<path>`, filled once by
// mirror.mjs; on this Mac `~/Library/Caches/pc/tiger-sources`). Headless and
// dependency-free; the shell-outs (curl, unzip) live in archive.mjs.
//
// The mirror keeps each file under the path it has on the Census archive,
// below `<year>/`, beside `<year>/manifest.json`, which lists every file
// with its bytes, sha256, source URL and the date it was fetched. A build
// from the mirror lists counties from the manifest and checks every file's
// sha256 against it; a missing or different file fails the build.

import { parseCounties } from "./retry.ts";
import { stateAbbr } from "./states.ts";

export type SourceYear = 1992 | 2000 | 2006;

/** The Census archive's TIGER root. */
export const CENSUS_TIGER = "https://www2.census.gov/geo/tiger/";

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
  /** Where the bytes came from: the Census archive, or a Wayback Machine capture of it. */
  source: "census" | "wayback";
  /** The URL fetched. */
  url: string;
  /** The Wayback capture's timestamp (YYYYMMDDhhmmss), for `source: "wayback"`. */
  capture?: string;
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
  if (old && old.year !== year)
    throw new Error(`manifest is for ${String(old.year)}, not ${String(year)}`);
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
    throw new Error(`not a ${String(year)} TIGER source manifest`);
  for (const f of m.files)
    if (
      typeof f.path !== "string" ||
      typeof f.bytes !== "number" ||
      !/^[0-9a-f]{64}$/.test(f.sha256) ||
      ((f.source as string) !== "census" && f.source !== "wayback") ||
      (f.source === "wayback" && !/^\d{14}$/.test(f.capture ?? ""))
    )
      throw new Error(`manifest entry ${JSON.stringify(f)} is malformed`);
  return m;
}

/** The counties of state `st` the manifest holds (5-digit FIPS, sorted); throws on none. */
export function manifestCounties(m: SourceManifest, st: string): string[] {
  const dir = ARCHIVES[m.year].dir(st);
  const names = m.files.filter((f) => f.path.startsWith(dir)).map((f) => f.path.slice(dir.length));
  return parseCounties(names.join("\n"), st, `${String(m.year)} ${st} in the source manifest`);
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

export type Source = { kind: "census" } | { kind: "dir"; path: string };

/** `--source census|dir:<path>` (a leading `~/` in the path is `home`). */
export function parseSource(arg: string, home = ""): Source {
  if (arg === "census") return { kind: "census" };
  if (arg.startsWith("dir:") && arg.length > 4) {
    const path = arg.slice(4);
    return { kind: "dir", path: home && path.startsWith("~/") ? home + path.slice(1) : path };
  }
  throw new Error(`--source must be census or dir:<path>, not ${JSON.stringify(arg)}`);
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
