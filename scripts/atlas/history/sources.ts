// The history disc's sources: every file the build reads, where it comes
// from, and how many bytes it has. The mirror fetcher (fetch.mjs) downloads
// each one once into <root>/history/<id>/<file name> and records its sha256
// in <root>/history/manifest.json; the build reads the mirror only.
//
// NBER's four PR-511 files are listed by their original URL but never
// requested there: data.nber.org's robots.txt disallows automated access
// (`User-agent: * Disallow: /`, checked 2026-11-20). They are fetched once
// from the Wayback Machine's raw (`id_`) captures instead, by the owner's
// ruling (2026-11-20): archive.org is the serving host and permits it. Each
// row names its capture; the bytes are the original's, checked against the
// table.

import { inflateRawSync } from "node:zlib";

export type HistorySourceId =
  | "atack-rail"
  | "atack-canals"
  | "atack-steamboat"
  | "newberry-us"
  | "newberry-ct"
  | "gnis-hist"
  | "gnis-desc"
  | "nhpn-ds6"
  | "nber-roads1"
  | "nber-roads2"
  | "nber-roads3"
  | "nber-routelog";

export interface HistorySourceSpec {
  id: HistorySourceId;
  url: string;
  /** The body's bytes, or null for a file that changes upstream (its sha256 is recorded per fetch). */
  bytes: number | null;
  /** For a ranged read: the one zip member read out of a larger archive. */
  member?: { name: string; offset: number; compressed: number; inflated: number };
  /** A Wayback Machine capture (YYYYMMDDhhmmss) to fetch instead of `url`, whose host is never contacted. */
  wayback?: string;
}

/** The User-Agent of every history fetch: generic, and true to what they are. */
export const HISTORY_USER_AGENT = "YoreAtlasBuilder/1.0 (historic map data)";

const VU = "https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133";
const NEWBERRY = "https://publications.newberry.org/ahcb/downloads/gis";
const GNIS = "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames";
const NBER = "https://data.nber.org/transportation/HighwayData/data";

export const HISTORY_SOURCES: readonly HistorySourceSpec[] = [
  { id: "atack-rail", url: `${VU}/2024/09/RR1826-1911Modified103123.zip`, bytes: 16_333_253 },
  { id: "atack-canals", url: `${VU}/2017/03/19thC_Canals_March2017.zip`, bytes: 955_228 },
  {
    id: "atack-steamboat",
    url: `${VU}/2016/02/SteamboatNavigatedRiverContigUSAprojection.zip`,
    bytes: 4_801_640,
  },
  { id: "newberry-us", url: `${NEWBERRY}/US_AtlasHCB_Counties_Gen001.zip`, bytes: 53_391_588 },
  { id: "newberry-ct", url: `${NEWBERRY}/CT_AtlasHCB.zip`, bytes: 2_148_825 },
  {
    id: "gnis-hist",
    url: `${GNIS}/Archive/TopicalGazetteers/HIST_FEATURES.zip`,
    bytes: 5_106_950,
  },
  {
    id: "gnis-desc",
    url: `${GNIS}/Topical/FeatureDescriptionHistory_National_Text.zip`,
    bytes: null,
  },
  {
    id: "nhpn-ds6",
    url: "https://ntlrepository.blob.core.windows.net/lib/80000/80000/80085/NTAD_NHPN1.zip",
    bytes: 436_825_971,
    member: {
      name: "NTAD1996_SHP_Final_NHPN_1995.zip",
      offset: 64_985_659,
      compressed: 30_661_363,
      inflated: 30_916_351,
    },
  },
  { id: "nber-roads1", url: `${NBER}/roads1_final.csv`, bytes: 456_965, wayback: "20250501154307" },
  { id: "nber-roads2", url: `${NBER}/roads2_final.csv`, bytes: 456_929, wayback: "20250501154307" },
  { id: "nber-roads3", url: `${NBER}/roads3_final.csv`, bytes: 31_603, wayback: "20250501154309" },
  { id: "nber-routelog", url: `${NBER}/routelog.csv`, bytes: 13_233, wayback: "20250501154310" },
];

/** One mirrored file, as recorded in <root>/history/manifest.json. */
export interface HistoryManifestEntry {
  id: HistorySourceId;
  /** Below the mirror root: history/<id>/<file name>. */
  path: string;
  url: string;
  bytes: number;
  sha256: string;
  /** The fetch date, YYYY-MM-DD. */
  fetched: string;
  /** For a source fetched from the Wayback Machine: its capture (YYYYMMDDhhmmss); `url` is then the capture's. */
  capture?: string;
}

/** The mirror's manifest: one entry per fetched source, plus saved provenance pages. */
export interface HistoryManifest {
  entries: HistoryManifestEntry[];
  pages: { path: string; url: string; bytes: number; sha256: string; fetched: string }[];
}

/** The URL actually requested: the raw Wayback capture when the row names one, else `url`. */
export function fetchUrl(spec: HistorySourceSpec): string {
  return spec.wayback ? `https://web.archive.org/web/${spec.wayback}id_/${spec.url}` : spec.url;
}

/**
 * Whether a download that ended at `finalUrl` may be kept: the request's own
 * host, over https. A redirect anywhere else (an archive answer that points at
 * data.nber.org, say) is refused.
 */
export function finalUrlAllowed(requestUrl: string, finalUrl: string): boolean {
  try {
    const a = new URL(requestUrl);
    const b = new URL(finalUrl);
    return b.protocol === "https:" && b.host === a.host;
  } catch {
    return false;
  }
}

/** A source's file name in the mirror: the member it reads, else the URL's last segment. */
export function mirrorFileName(spec: HistorySourceSpec): string {
  return spec.member?.name ?? spec.url.slice(spec.url.lastIndexOf("/") + 1);
}

/** A source's path below the mirror root. */
export function mirrorPath(spec: HistorySourceSpec): string {
  return `history/${spec.id}/${mirrorFileName(spec)}`;
}

/** The bytes a source's mirrored file must have, or null when they are not pinned. */
export function expectedBytes(spec: HistorySourceSpec): number | null {
  return spec.member ? spec.member.inflated : spec.bytes;
}

/** The HTTP range (inclusive) that reads a member's local header and data. */
export function memberRange(member: NonNullable<HistorySourceSpec["member"]>): string {
  return `${String(member.offset)}-${String(member.offset + member.compressed + 4096)}`;
}

const LOCAL_HEADER = 0x04034b50;

/** The inflated member bytes from a ranged read that starts at its local header. */
export function extractMember(
  ranged: Uint8Array,
  member: NonNullable<HistorySourceSpec["member"]>,
  what: string,
): Uint8Array {
  if (ranged.length < 30) throw new Error(`${what}: ranged read too short for a local file header`);
  const dv = new DataView(ranged.buffer, ranged.byteOffset, ranged.byteLength);
  if (dv.getUint32(0, true) !== LOCAL_HEADER)
    throw new Error(`${what}: not a local file header at offset ${String(member.offset)}`);
  const method = dv.getUint16(8, true);
  const nameLength = dv.getUint16(26, true);
  const extraLength = dv.getUint16(28, true);
  const name = new TextDecoder("latin1").decode(ranged.subarray(30, 30 + nameLength));
  if (name !== member.name)
    throw new Error(`${what}: member ${JSON.stringify(name)}, expected ${member.name}`);
  const start = 30 + nameLength + extraLength;
  const end = start + member.compressed;
  if (end > ranged.length)
    throw new Error(
      `${what}: ranged read has ${String(ranged.length - start)} data bytes, ${member.name} needs ${String(member.compressed)}`,
    );
  const data = ranged.subarray(start, end);
  let out: Uint8Array;
  if (method === 8) out = inflateRawSync(data);
  else if (method === 0) out = data;
  else throw new Error(`${what}: ${member.name} uses compression method ${String(method)}`);
  if (out.length !== member.inflated)
    throw new Error(
      `${what}: ${member.name} inflated to ${String(out.length)} bytes, expected ${String(member.inflated)}`,
    );
  return out;
}

/** Throws when a body that should be a ZIP or CSV is HTML. */
export function refuseHtml(head: Uint8Array, what: string): void {
  const text = new TextDecoder("latin1").decode(head.subarray(0, 512)).trimStart();
  if (text.startsWith("<"))
    throw new Error(`${what}: the body is HTML, not data (${JSON.stringify(text.slice(0, 60))})`);
}
