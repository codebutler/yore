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
  category: ChecklistKey;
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
  notes?: string;
}
