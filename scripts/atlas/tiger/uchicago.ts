// scripts/atlas/tiger/uchicago.ts
// The UChicago Data Mirror of the Census archive's `geo/tiger/` (as it stood
// in March 2025, byte for byte), served from a public Cloudflare R2 bucket,
// and the Census oracle that checks what came from it. Headless and
// dependency-free: the shell-outs (curl) live in archive.mjs and mirror.mjs,
// which hand these functions their fetches.
//
// The listing API (`UCHICAGO_LIST` + a prefix) answers JSON
// `{"files":[{"type":"directory"|"file","path":"tiger/…"}]}` for ONE level:
// a release root lists its state directories (`tiger/TIGER2002/09_ct/`,
// `tiger/TIGER1999/CT/`) and loose files, not the keys under them, and no
// entry carries a size. It returns at most `LISTING_CAP` entries and has no
// pagination, so a listing of exactly that many is refused as possibly
// truncated (a state directory holds at most ~260; a shapefile year's flat
// layer directory holds ~3,234 files, so it is listed by per-state prefixes,
// shp-paths.ts, and a prefix is not a directory: the answer's names are the
// rest of each path after the prefix). The files themselves
// come from `UCHICAGO_FILES` + the Census path. r2.dev rate-limits: past a
// few parallel requests it answers with a 17-byte body, which is retried
// with backoff; an HTML page where a ZIP was expected fails the fetch.
//
// The Census oracle fetches a sample of each year's files from the Census
// archive, one at a time with backoff, and compares sha256. A difference
// stops the year until a human looks; a Census that never answers leaves
// the sample unchecked, which is never read as a difference. A shapefile
// year's zip whose whole sha256 differs is compared again by its data
// members (`SHP_DATA_MEMBERS`): Census re-packaged every 2024 zip on
// 2025-06-27 with new metadata, so the outer zips differ while the
// .dbf/.shp/.shx/.prj/.cpg inside are byte-identical. A file that agrees
// only that way is recorded as such (`censusMatch: "members"`).

import { isShpYear } from "./shp-years.ts";
import {
  oracleSample,
  type ManifestFile,
  type OracleMismatch,
  type SourceManifest,
} from "./sources.ts";

export const UCHICAGO_LIST = "https://datamirror.lib.uchicago.edu/api/files?prefix=tiger/";
export const UCHICAGO_FILES = "https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/";
/** The most entries the listing API returns. */
export const LISTING_CAP = 1000;

/** A plain user agent for every request (no personal details). */
export const USER_AGENT = "pc-tiger-mirror/1 (one-time mirror of public Census TIGER/Line files)";

export interface ListingEntry {
  /** Relative to the listed prefix; a directory keeps its trailing slash. */
  name: string;
  /** The listing gives no sizes today; a `size` field is read if one appears. */
  bytes: number | null;
}

/**
 * The entries of one listing-API answer for `prefix` (which is relative to
 * `tiger/`, as is every path it names, e.g. `tiger/TIGER2002/09_ct/`).
 * Throws on anything that is not such an answer, and at `LISTING_CAP`
 * entries ("may be truncated").
 */
export function parseListing(json: string, prefix: string): ListingEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(`listing of ${prefix} is not JSON: ${JSON.stringify(json.slice(0, 120))}`);
  }
  const files = (data as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw new Error(`listing of ${prefix} has no files array`);
  if (files.length >= LISTING_CAP)
    throw new Error(
      `listing of ${prefix} may be truncated (${String(files.length)} entries, the API's cap)`,
    );
  return files.map((f: unknown) => {
    const e = f as { type?: unknown; path?: unknown; size?: unknown };
    if (typeof e.path !== "string" || !e.path.startsWith(prefix) || e.path === prefix)
      throw new Error(`listing of ${prefix}: entry ${JSON.stringify(f)} is not under it`);
    const name = e.path.slice(prefix.length);
    const dir = e.type === "directory";
    return {
      name: dir && !name.endsWith("/") ? `${name}/` : name,
      bytes: typeof e.size === "number" ? e.size : null,
    };
  });
}

/** The names a Census (Apache) directory page links to, below it; directories keep their slash. */
export function parseHtmlListing(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/href="([^"?#]+)"/gi)) {
    const name = m[1] ?? "";
    if (!name.startsWith("/") && !name.includes("://") && !name.startsWith("..")) out.add(name);
  }
  return [...out];
}

/** Whether a body starts like a ZIP archive ("PK\x03\x04"). */
export function isZipHead(head: Uint8Array): boolean {
  return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

/** Whether a body is r2.dev's 17-byte rate-limit answer. */
export function isThrottleBody(size: number): boolean {
  return size === 17;
}

/** What one fetch of a ZIP left behind. `status` 0 is a transport failure. */
export interface FetchedBody {
  status: number;
  size: number;
  /** The first bytes (at least four, when there are that many). */
  head: Uint8Array;
}

export interface ZipFetchOptions {
  tries?: number;
  baseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Fetches a ZIP from the UChicago mirror (`get`, which writes it to a
 * temporary file the caller keeps only when this resolves). A throttle — the
 * 17-byte body, HTTP 429 or 5xx, or a transport failure — is dropped and
 * retried after `baseMs` × 2ⁿ (15 s, 30 s, …), up to `tries` in all. Any
 * other answer that is not a ZIP fails at once: an HTML challenge with HTTP
 * 200 is not a file to keep or to retry into the mirror.
 */
export async function fetchZip(
  path: string,
  get: (attempt: number) => Promise<FetchedBody>,
  drop: () => void,
  opts: ZipFetchOptions = {},
): Promise<void> {
  const tries = opts.tries ?? 6;
  const base = opts.baseMs ?? 15000;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    const r = await get(attempt);
    if (r.status === 200 && !isThrottleBody(r.size) && isZipHead(r.head)) return;
    drop();
    const throttled =
      isThrottleBody(r.size) || r.status === 0 || r.status === 429 || r.status >= 500;
    if (!throttled) {
      if (r.status === 200) throw new Error(`${path}: not a ZIP (HTML challenge?)`);
      throw new Error(`${path}: HTTP ${String(r.status)}`);
    }
    if (attempt >= tries)
      throw new Error(
        `${path}: still throttled after ${String(tries)} tries (HTTP ${String(r.status)}, ${String(r.size)} bytes)`,
      );
    const wait = base * 2 ** (attempt - 1);
    opts.log?.(
      `retry: ${path} throttled (HTTP ${String(r.status)}, ${String(r.size)} bytes); waiting ${String(wait / 1000)}s`,
    );
    await sleep(wait);
  }
}

/**
 * One listing (`fetchText(url)` → the API's answer, or a throttle/transport
 * error), parsed. An answer that does not parse is retried with backoff; a
 * listing at the cap is not (asking again cannot make it whole).
 */
export async function listPrefix(
  prefix: string,
  fetchText: (url: string) => Promise<string>,
  opts: ZipFetchOptions = {},
): Promise<ListingEntry[]> {
  const tries = opts.tries ?? 6;
  const base = opts.baseMs ?? 15000;
  const sleep = opts.sleep ?? defaultSleep;
  const url = UCHICAGO_LIST + prefix;
  for (let attempt = 1; ; attempt++) {
    let error: Error;
    try {
      return parseListing(await fetchText(url), `tiger/${prefix}`);
    } catch (e) {
      error = e instanceof Error ? e : new Error(String(e));
      if (/may be truncated/.test(error.message) || attempt >= tries) throw error;
    }
    const wait = base * 2 ** (attempt - 1);
    opts.log?.(
      `retry: listing ${prefix} (${error.message.slice(0, 160)}); waiting ${String(wait / 1000)}s`,
    );
    await sleep(wait);
  }
}

// ----------------------------------------------------------- the Census oracle

/**
 * The members of a shapefile zip that hold its data, by extension. A
 * shapefile zip's other members (the `.xml` metadata, `.ea.iso.xml`) are
 * documentation Census rewrites without changing the map.
 */
export const SHP_DATA_MEMBERS: readonly string[] = [".dbf", ".shp", ".shx", ".prj", ".cpg"];

/** A shapefile zip's data members, member name → sha256. */
export type MemberHashes = Readonly<Record<string, string>>;

/** Whether a zip member name is a data member (`SHP_DATA_MEMBERS`, any case). */
export function isDataMember(name: string): boolean {
  const lower = name.toLowerCase();
  return SHP_DATA_MEMBERS.some((ext) => lower.endsWith(ext));
}

/**
 * Whether two shapefile zips hold the same data: the same data members by
 * name, each with the same sha256, and a `.dbf` among them. A member on one
 * side only is a difference (a `.cpg` absent from both, as in 2007–2014, is
 * not); a zip with no data members never matches.
 */
export function sameDataMembers(a: MemberHashes, b: MemberHashes): boolean {
  const names = Object.keys(a).filter(isDataMember).sort();
  const other = Object.keys(b).filter(isDataMember).sort();
  if (!names.some((n) => n.toLowerCase().endsWith(".dbf"))) return false;
  if (names.length !== other.length || names.some((n, i) => n !== other[i])) return false;
  return names.every((n) => a[n] === b[n]);
}

/** One Census fetch of a sample file: what came back, and its sha256 when it is a whole ZIP. */
export interface CensusSample extends FetchedBody {
  sha256: string;
  /** A shapefile year's ZIP: its data members (`SHP_DATA_MEMBERS`), or null when unread. */
  members?: MemberHashes | null;
}

export interface OracleOptions {
  /** Fetches `path` from the Census archive (`attempt` busts its edge cache). */
  census: (path: string, attempt: number) => Promise<CensusSample>;
  /** Today's ISO date. */
  today: string;
  /**
   * A shapefile year's UChicago copy of `f`: its data members, or null when
   * the copy cannot be had or is no longer the bytes the manifest lists.
   * Without it a zip whose whole sha256 differs is a difference.
   */
  copyMembers?: (f: ManifestFile) => Promise<MemberHashes | null>;
  tries?: number;
  baseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface OracleResult {
  /**
   * The manifest with `censusChecked` set on every sample Census agreed
   * with, and its `oracle` record: the count checked, every mismatch still
   * standing (a file found agreeing since is dropped), whether samples were
   * left unchecked, and today.
   */
  manifest: SourceManifest;
  /** The first sample Census disagreed with this run; the rest are not checked. */
  differs: OracleMismatch | null;
  /** Samples Census never served a ZIP for (unchecked, not different). */
  unchecked: string[];
  checked: number;
}

/**
 * Checks `oracleSample` of the manifest's UChicago files against the Census
 * archive, sequentially. A sample already `censusChecked` is skipped. Each
 * fetch is retried after `baseMs` × 2ⁿ (30 s, 60 s, …), up to `tries`, while
 * Census answers anything but a ZIP (a throttle page, a challenge, an
 * error). In a shapefile year a ZIP whose whole sha256 differs is compared
 * by its data members (`sameDataMembers`, the UChicago copy's from
 * `copyMembers`): equal, the sample agrees, recorded as `censusMatch:
 * "members"` with Census's whole-zip `censusSha256`. A ZIP that differs
 * otherwise ends the check: the manifest keeps the UChicago entry as
 * fetched, unchecked.
 */
export async function censusOracle(m: SourceManifest, o: OracleOptions): Promise<OracleResult> {
  const tries = o.tries ?? 5;
  const base = o.baseMs ?? 30000;
  const sleep = o.sleep ?? defaultSleep;
  const byPath = new Map(m.files.map((f) => [f.path, f]));
  const sample = oracleSample(
    m.files.filter((f) => f.source === "uchicago").map((f) => f.path),
    10,
    m.year,
  );
  const set = new Map<string, ManifestFile>();
  const unchecked: string[] = [];
  let differs: OracleResult["differs"] = null;
  for (const path of sample) {
    const f = byPath.get(path);
    if (!f || f.censusChecked) continue;
    let got: CensusSample | null = null;
    for (let attempt = 1; attempt <= tries; attempt++) {
      const r = await o.census(path, attempt);
      if (r.status === 200 && isZipHead(r.head)) {
        got = r;
        break;
      }
      if (attempt < tries) {
        const wait = base * 2 ** (attempt - 1);
        o.log?.(
          `oracle: ${path} from Census: HTTP ${String(r.status)}, ${String(r.size)} bytes, not a ZIP; waiting ${String(wait / 1000)}s`,
        );
        await sleep(wait);
      }
    }
    if (!got) {
      o.log?.(`oracle: ${path}: Census served no ZIP in ${String(tries)} tries; unchecked`);
      unchecked.push(path);
      continue;
    }
    if (got.sha256 === f.sha256) {
      set.set(path, { ...f, censusChecked: o.today });
      o.log?.(`oracle: ${path} matches Census`);
      continue;
    }
    const census = got.members;
    const copy = isShpYear(m.year) && census && o.copyMembers ? await o.copyMembers(f) : null;
    if (census && copy && sameDataMembers(copy, census)) {
      set.set(path, {
        ...f,
        censusChecked: o.today,
        censusMatch: "members",
        censusSha256: got.sha256,
      });
      o.log?.(
        `oracle: ${path} matches Census by its data members (${Object.keys(copy).sort().join(", ")}); the zips differ`,
      );
      continue;
    }
    differs = { path, uchicago: f.sha256, census: got.sha256 };
    break;
  }
  const files = m.files.map((f) => set.get(f.path) ?? f);
  const mismatched = (m.oracle?.mismatched ?? []).filter(
    (x) => !set.has(x.path) && x.path !== differs?.path,
  );
  if (differs) mismatched.push(differs);
  return {
    manifest: {
      year: m.year,
      files,
      oracle: {
        checked: files.filter((f) => f.censusChecked).length,
        mismatched,
        unchecked: unchecked.length > 0,
        at: o.today,
      },
    },
    differs,
    unchecked,
    checked: set.size,
  };
}

/**
 * Why a UChicago-first build's archives must not be published, from the
 * Census oracle over them (build-oracle.mjs), or null: Census disagreed with
 * a sample, or no sample was checked at all (none came from UChicago, or
 * Census served none of them) — a check that saw nothing proves nothing.
 */
export function publishRefusal(year: number, r: OracleResult): string | null {
  if (r.differs) return stopLine(year, r.differs);
  if (r.checked === 0)
    return `${String(year)}: no UChicago file was checked against Census (${String(r.unchecked.length)} samples Census did not serve); not publishing — retry, or build with source census`;
  return null;
}

/** The line a Census disagreement prints. */
export function stopLine(year: number, d: OracleMismatch): string {
  return `STOP: ${d.path} differs from Census (uchicago ${d.uchicago}, census ${d.census}); ${String(year)} is unchecked until a human looks.`;
}

/** What a mirror run ended with: a refused root, or the year's oracle standing. */
export type MirrorOutcome =
  | { kind: "unmounted"; message: string }
  | {
      kind: "ran";
      year: number;
      /** Every mismatch the manifest records (they stand until a human looks). */
      mismatched: readonly OracleMismatch[];
      /** This run's samples Census served no ZIP for. */
      unchecked: readonly string[];
    };

/**
 * mirror.mjs's exit code and the lines it prints to stderr: 1 for a
 * refused (unmounted) root, 1 with a STOP line per recorded mismatch (it
 * wins over unchecked samples), 3 when this run left samples unchecked,
 * 0 otherwise.
 */
export function mirrorExit(o: MirrorOutcome): { code: 0 | 1 | 3; lines: string[] } {
  if (o.kind === "unmounted") return { code: 1, lines: [o.message] };
  if (o.mismatched.length) return { code: 1, lines: o.mismatched.map((d) => stopLine(o.year, d)) };
  if (o.unchecked.length)
    return {
      code: 3,
      lines: [
        `UNCHECKED: Census served no ZIP for ${o.unchecked.join(", ")}; run again with --oracle later.`,
      ],
    };
  return { code: 0, lines: [] };
}
