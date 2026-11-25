/** Shapes of entities.json, years.json and findings/<id>.json. */

import type { RegionId, Status } from "./curation.ts";

export type { RegionId, Status };

export const RANGE = { from: 1980, to: 2007 } as const;

export interface Period {
  from: string;
  to: string | null;
  status: Status;
  of?: string;
}

export interface Entity {
  id: string;
  gwcode: number | null;
  iso2: string | null;
  iso3: string | null;
  isoNum: string | null;
  isoHistory: { iso3: string; from: string; to: string | null }[];
  wikidata: string | null;
  name: string;
  names: { name: string; from: string | null; to: string | null }[];
  local: { lang: string; name: string }[];
  langs: string[];
  region: RegionId;
  /** Status over time, clipped to 1980-01-01 at the earliest. */
  periods: Period[];
  /** First and last day the entity existed; null = before 1980 / still existing after 2007. */
  existence: { from: string | null; to: string | null };
  statusInRange: Status[];
  capitals: { name: string; from: string | null; to: string | null }[];
  predecessors: string[];
  successors: string[];
  /** CShapes 2.0 rows for this entity overlapping 1980–2007 (border or capital changes). */
  cshapes: { name: string; from: string; to: string; capital: string; areaKm2: number }[];
  datesSource: string;
  weight: number;
  notes: string | null;
}

export interface YearChange {
  date: string;
  entity: string;
  kind: "begins" | "ends" | "status" | "border" | "name";
  detail: string;
}

export interface Year {
  year: number;
  jan1: string[];
  dec31: string[];
  /** Every entity that existed on any day of the year. */
  any: string[];
  changes: YearChange[];
  counts: Record<"jan1" | "dec31" | "any", Record<Status | "total", number>>;
}

// ---------------------------------------------------------------- findings

export const CHECKLIST = [
  "global",
  "nma",
  "statistics",
  "historical-gis",
  "commercial",
  "archive",
  "academic",
] as const;
export type ChecklistKey = (typeof CHECKLIST)[number];

export const CHECKLIST_LABEL: Record<ChecklistKey, string> = {
  global: "Global sources (VMap0, Global Map, gROADS, CShapes, EuroGlobalMap, DIVA-GIS)",
  nma: "National mapping agency and its archived releases",
  statistics: "National statistics / census street files",
  "historical-gis": "Historical GIS projects",
  commercial: "Commercial CD-ROM / DVD maps and car-navigation discs",
  archive: "Internet Archive and abandonware",
  academic: "Academic data repositories",
};

export const DETAIL = ["street", "roads", "boundaries", "none"] as const;
export type Detail = (typeof DETAIL)[number] | "unknown";
export const AVAILABILITY = [
  "downloadable",
  "manual",
  "account",
  "local",
  "lost",
  "unknown",
] as const;
export type Availability = (typeof AVAILABILITY)[number];
export type Tri = "yes" | "no" | "unknown";

export interface SourceYears {
  from: number;
  to: number;
  /** content = the ground truth's date; release = publication date only; retro-filter = a later database cut back by date. */
  basis: "content" | "release" | "retro-filter" | "unknown";
}

export interface Source {
  id: string;
  name: string;
  publisher: string;
  type: "open" | "commercial" | "historical";
  category: ChecklistKey;
  /** Shared id for a multi-country source (VMap0 is `vmap0` in every file). */
  globalId?: string;
  years: SourceYears[];
  detail: Detail;
  extent: "national" | "partial";
  extentNote?: string;
  routing: Tri;
  names: Tri;
  addressRanges: Tri;
  format: string;
  datum: string | null;
  availability: {
    state: Availability;
    url: string | null;
    checked: string | null;
    /** How it was checked: HEAD, listing, catalogue record, range read, page read, none. */
    method: string;
  };
  licence: string | null;
  evidence: { url: string; note: string }[];
  languages: string[];
  verified: boolean;
  caveats?: string;
  origin: { kind: "seed"; ref: string } | { kind: "agent"; region: string; date: string };
}

export interface Search {
  id: string;
  date: string;
  where: string;
  query: string;
  language: string;
  category: ChecklistKey;
  result: "hit" | "none" | "blocked";
  sources?: string[];
  note?: string;
  /** Seeded from an earlier survey, or made by a regional agent. */
  origin: { kind: "seed"; ref: string } | { kind: "agent"; region: string };
}

export interface ManualItem {
  source: string;
  url: string;
  reason: "robots" | "bot-challenge" | "account" | "size" | "other";
  note: string;
}

export interface ChecklistResult {
  state: "found" | "none-found" | "not-searched";
  sources: string[];
  searches: string[];
  note?: string;
}

/**
 * A search that could not run, even after retries (robots, bot challenge, 403,
 * timeout, DNS, account). It may also stay in `searches` with result `blocked`
 * (most regions) or live only here (w-europe); either way it never counts
 * toward `complete`, which needs a non-blocked agent search in every category
 * and every listed language.
 */
export interface Problem {
  /** A map checklist key, or `directories` for a phone/business-directory search. */
  category: ChecklistKey | "directories";
  language?: string;
  host: string;
  query: string;
  error: string;
  /** One entry per attempt, oldest first: "2026-11-25T00:46Z HTTP 502". */
  attempts: string[];
}

export interface Findings {
  schema: 1;
  entity: string;
  status: "not-started" | "seeded" | "in-progress" | "complete";
  researchedBy: string[];
  updated: string;
  languagesSearched: string[];
  checklist: Record<ChecklistKey, ChecklistResult>;
  sources: Source[];
  searches: Search[];
  manual: ManualItem[];
  problems?: Problem[];
  /** Phone and business directories: a dimension of its own, outside the map checklist. */
  directories?: Directories;
  notes?: string;
}

// ---------------------------------------------------------------- directories

/**
 * Phone and business directories (1980–2007): CD-ROM phone books, online and
 * videotex directories (Minitel), business directories (Kompass, Yellow
 * Pages) and government business registers with addresses. They are not map
 * data, so they never colour the coverage matrix or settle a map checklist
 * category; they are a dimension of their own.
 *
 * Binding: residential directory CONTENTS are personal data. A residential or
 * mixed product is recorded (that it exists, its counts as published), but its
 * records are never fetched, printed, logged or stored. Catalogue records and
 * file listings only.
 */
export const DIRECTORY_MEDIUM = [
  "cd-rom",
  "dvd",
  "floppy",
  "online",
  "videotex",
  "data-file",
  "register",
] as const;
export type DirectoryMedium = (typeof DIRECTORY_MEDIUM)[number];
/** Which listings a product holds. `mixed` = business and residential together. */
export const DIRECTORY_LISTINGS = ["business", "residential", "mixed"] as const;
export type DirectoryListings = (typeof DIRECTORY_LISTINGS)[number];
/**
 * How far the data has been read: `decoded` (our reader reads the disc
 * itself), `text-export` (the product's own export is read), `partial`
 * (structure known, records not read), `not-decoded`, `not-applicable`
 * (an online service or a product nobody holds).
 */
export const DIRECTORY_DECODE = [
  "decoded",
  "text-export",
  "partial",
  "not-decoded",
  "not-applicable",
] as const;
export type DirectoryDecode = (typeof DIRECTORY_DECODE)[number];

export interface DirectoryRecords {
  total: number | null;
  business: number | null;
  residential: number | null;
  /** measured = counted by our reader; stated = the publisher or a catalogue says; estimated = derived. */
  basis: "measured" | "stated" | "estimated" | "unknown";
  note?: string;
}

export interface DirectoryFields {
  /** A business classification (SIC, NACE, Yellow Pages headings). */
  classification: Tri;
  /** Which classification, e.g. "SIC 1987, 6-digit Yellow Pages headings". */
  classificationNote?: string;
  geocodes: Tri;
  /** A postcode finer than the delivery area: ZIP+4, a full UK postcode. */
  finePostcode: Tri;
  houseNumbers: Tri;
  fax: Tri;
}

/** How a product's listings were placed on the map (counts of listings). */
export interface DirectoryGeocoding {
  scope: string;
  listings: number;
  interpolated: number;
  street: number;
  finePostcode: number;
  postcode: number;
  unmatched: number;
}

export interface DirectorySource {
  id: string;
  name: string;
  publisher: string;
  /** Shared id for a multi-country product (Infobel, Kompass Europe). */
  globalId?: string;
  medium: DirectoryMedium;
  listings: DirectoryListings;
  /** The edition year the publisher sold it as; null when unknown. */
  edition: number | null;
  /** The data's dates. basis as for map sources: release (the edition only) or content (compiled date documented). */
  years: SourceYears[];
  /** The data's compiled date when stated ("June 1997"). */
  vintage?: string;
  extent: "national" | "partial";
  extentNote?: string;
  records: DirectoryRecords;
  fields: DirectoryFields;
  format: string;
  decode: DirectoryDecode;
  decodeNote?: string;
  /** The listing years of the published `atlas-businesses` disc this product supplies; absent = not in Atlas. */
  atlasYears?: number[];
  geocoding?: DirectoryGeocoding[];
  availability: Source["availability"];
  licence: string | null;
  evidence: { url: string; note: string }[];
  languages: string[];
  verified: boolean;
  /** The id of the same product in this file's map `sources` (a map census row that predates this dimension). */
  sameAs?: string;
  caveats?: string;
  origin: Source["origin"];
}

export interface DirectorySearch {
  id: string;
  date: string;
  where: string;
  query: string;
  language: string;
  result: "hit" | "none" | "blocked";
  sources?: string[];
  note?: string;
  origin: Search["origin"];
}

export interface Directories {
  state: "found" | "none-found" | "not-searched";
  /** Directory product ids (found) and the searches behind the state. */
  products: DirectorySource[];
  searches: DirectorySearch[];
  manual: ManualItem[];
  /** Another entity whose directory covers this one (a dependency in its sovereign's national book). */
  coveredBy?: string[];
  researchedBy: string[];
  updated: string;
  note?: string;
}
