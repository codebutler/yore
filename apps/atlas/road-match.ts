// road-match.ts — the road matcher (Time project): is this stretch of road,
// from one edition, the same road in another edition's data, and if it is,
// what changed (its name, its route number, its class)?
//
// No published disc stores TLIDs (a street disc's chain ids are its own,
// graph3.ts), so a road is matched by where it lies alone: a stretch is
// sampled every `stepMeters`, and a sample is COVERED when some chain of the
// other edition passes within `meters` of it heading the same way (within
// `bearingDeg`, either direction). The share of a stretch's samples that
// are covered decides whether it is there at all; the chain that covers a
// sample says what it is called there. Names and classes are never part of
// the match: a renamed street with the same geometry must still match, as
// Renamed (design 2026-11-22-atlas-time, rulings 1 and 2). The tolerances
// are a table by the pair of source families (`rulesFor`), measured on the
// Middlesex County, CT files (scripts/atlas/time/measure-matcher.ts).
//
// Coordinates are integer microdegrees, as tiles and chains carry them.
// Pure and headless: it runs in the route worker and in bun tests.

import type { Survey } from "./catalog.ts";
import { refOf } from "./itinerary.ts";
import type { RouteKind } from "./network.ts";
import { roadLabel } from "./shields.ts";
import { atIndex } from "./must.ts";
import type { TigerClass } from "./tiger/classes.ts";

/** A chain as the matcher reads it (a `TileChain` is one). */
export interface MatchChain {
  cls: TigerClass;
  /** `routeIdentities` of its names: route keys ("S9") or ["N:<folded name>"], or []. */
  identities: readonly string[];
  pts: readonly (readonly [number, number])[];
}

/** The tolerances one comparison uses. */
export interface MatchRules {
  /** A sample is covered by a chain within this distance, metres. */
  meters: number;
  /** …whose heading there is within this of the sample's, degrees (either direction). */
  bearingDeg: number;
  /** A chain is the same road when at least this share of it is covered. */
  share: number;
  /** Samples are this far apart, metres. */
  stepMeters: number;
  /** A covered or uncovered run of samples shorter than this is noise (smoothed), metres. */
  gapMeters: number;
}

/** The default tolerances (spec "Comparing years": 30 m along 80%). */
export const MATCH_RULES: MatchRules = {
  meters: 30,
  bearingDeg: 35,
  share: 0.8,
  stepMeters: 10,
  gapMeters: 120,
};

/**
 * Two editions that may lie on different surveys: in Middlesex County, CT
 * the same TLID moved 17 m at the median and 115 m at the 95th percentile
 * between the 2007 and 2009 files, and 30 m found 84.6% of them, 60 m 93.3%
 * (design 2026-11-22-atlas-time § Measured).
 */
export const ACROSS_SURVEYS: MatchRules = { ...MATCH_RULES, meters: 60 };

/**
 * Tolerances by the pair of surveys compared (order-free). A threshold that
 * depends on the pair is this table, never a branch on a year (spec
 * "Compare years and Drive the year").
 */
export const SURVEY_RULES: Readonly<Record<`${Survey}-${Survey}`, MatchRules>> = {
  "original-original": MATCH_RULES,
  "realigned-realigned": MATCH_RULES,
  "original-resurveyed": ACROSS_SURVEYS,
  "resurveyed-original": ACROSS_SURVEYS,
  "resurveyed-resurveyed": ACROSS_SURVEYS,
  "original-realigned": ACROSS_SURVEYS,
  "realigned-original": ACROSS_SURVEYS,
  "resurveyed-realigned": ACROSS_SURVEYS,
  "realigned-resurveyed": ACROSS_SURVEYS,
};

export function rulesFor(a: Survey, b: Survey): MatchRules {
  return SURVEY_RULES[`${a}-${b}`];
}

/** Whether two surveys may disagree about where a road lies (the Changes list says so). */
export function acrossSurveys(a: Survey, b: Survey): boolean {
  return rulesFor(a, b) !== MATCH_RULES;
}

/** Metres per microdegree of latitude. */
const M_PER_UDEG = 0.111_319_49;
/** The grid cell, microdegrees (about 45 m of latitude). */
const CELL = 400;

function cosLat(latMicro: number): number {
  return Math.cos((latMicro / 1e6) * (Math.PI / 180));
}

/** A segment's heading, degrees in [0, 180) (undirected), from local metres. */
function heading(dx: number, dy: number): number {
  const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  return ((a % 180) + 180) % 180;
}

/** The smaller angle between two undirected headings, degrees. */
export function headingDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 180;
  return d > 90 ? 180 - d : d;
}

/** One sample along a line: where, how far along (metres), and its heading. */
export interface Sample {
  lon: number;
  lat: number;
  along: number;
  heading: number;
}

/** Samples every `step` metres along `pts` (µdeg), the first at its start and the last at its end. */
export function sampleLine(pts: readonly (readonly [number, number])[], step: number): Sample[] {
  const out: Sample[] = [];
  if (pts.length === 0) return out;
  if (pts.length === 1) {
    const p = atIndex(pts, 0);
    return [{ lon: p[0], lat: p[1], along: 0, heading: 0 }];
  }
  let along = 0;
  let next = 0;
  let last: Sample | null = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = atIndex(pts, i);
    const b = atIndex(pts, i + 1);
    const k = cosLat((a[1] + b[1]) / 2) * M_PER_UDEG;
    const dx = (b[0] - a[0]) * k;
    const dy = (b[1] - a[1]) * M_PER_UDEG;
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    const h = heading(dx, dy);
    while (next <= along + len) {
      const t = (next - along) / len;
      last = {
        lon: a[0] + (b[0] - a[0]) * t,
        lat: a[1] + (b[1] - a[1]) * t,
        along: next,
        heading: h,
      };
      out.push(last);
      next += step;
    }
    along += len;
  }
  const end = atIndex(pts, pts.length - 1);
  if (!last || along - last.along > step / 4)
    out.push({ lon: end[0], lat: end[1], along, heading: last?.heading ?? 0 });
  return out;
}

/** The length of a µdeg line, metres. */
export function lineMeters(pts: readonly (readonly [number, number])[]): number {
  let m = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = atIndex(pts, i);
    const b = atIndex(pts, i + 1);
    const k = cosLat((a[1] + b[1]) / 2) * M_PER_UDEG;
    m += Math.hypot((b[0] - a[0]) * k, (b[1] - a[1]) * M_PER_UDEG);
  }
  return m;
}

/** A covered sample: which chain covers it, and how far it is. */
export interface Cover {
  chain: number;
  meters: number;
}

/**
 * A grid over chains' segments for nearest-chain queries. Every segment is
 * filed in each cell its bounding box touches (cells of `CELL` µdeg).
 */
export class ChainIndex {
  readonly chains: readonly MatchChain[];
  readonly #cells = new Map<number, number[]>();
  /** Per segment: chain, then the segment's two points (flat µdeg). */
  readonly #segChain: number[] = [];
  readonly #seg: number[] = [];

  constructor(chains: readonly MatchChain[]) {
    this.chains = chains;
    for (let c = 0; c < chains.length; c++) {
      const pts = atIndex(chains, c).pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = atIndex(pts, i);
        const b = atIndex(pts, i + 1);
        const s = this.#segChain.length;
        this.#segChain.push(c);
        this.#seg.push(a[0], a[1], b[0], b[1]);
        const x0 = Math.floor(Math.min(a[0], b[0]) / CELL);
        const x1 = Math.floor(Math.max(a[0], b[0]) / CELL);
        const y0 = Math.floor(Math.min(a[1], b[1]) / CELL);
        const y1 = Math.floor(Math.max(a[1], b[1]) / CELL);
        // A long diagonal segment: only the cells along it (with a cell of slack).
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            if (x1 - x0 > 2 && y1 - y0 > 2 && !nearCellLine(a, b, x, y)) continue;
            const key = cellKey(x, y);
            const list = this.#cells.get(key);
            if (list) list.push(s);
            else this.#cells.set(key, [s]);
          }
      }
    }
  }

  /** The nearest chain within `maxMeters` of (lon, lat) whose segment there heads within `maxDeg` of `h`. */
  nearest(lon: number, lat: number, h: number, maxMeters: number, maxDeg: number): Cover | null {
    const k = cosLat(lat) * M_PER_UDEG;
    const rx = Math.ceil(maxMeters / k / CELL);
    const ry = Math.ceil(maxMeters / M_PER_UDEG / CELL);
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    let best: Cover | null = null;
    const seen = new Set<number>();
    for (let y = cy - ry; y <= cy + ry; y++)
      for (let x = cx - rx; x <= cx + rx; x++) {
        const list = this.#cells.get(cellKey(x, y));
        if (!list) continue;
        for (const s of list) {
          if (seen.has(s)) continue;
          seen.add(s);
          const ax = (atIndex(this.#seg, 4 * s) - lon) * k;
          const ay = (atIndex(this.#seg, 4 * s + 1) - lat) * M_PER_UDEG;
          const bx = (atIndex(this.#seg, 4 * s + 2) - lon) * k;
          const by = (atIndex(this.#seg, 4 * s + 3) - lat) * M_PER_UDEG;
          const dx = bx - ax;
          const dy = by - ay;
          const len2 = dx * dx + dy * dy;
          if (len2 === 0) continue;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
          const d = Math.hypot(ax + t * dx, ay + t * dy);
          if (d > maxMeters || (best && d >= best.meters)) continue;
          if (headingDiff(heading(dx, dy), h) > maxDeg) continue;
          best = { chain: atIndex(this.#segChain, s), meters: d };
        }
      }
    return best;
  }
}

function cellKey(x: number, y: number): number {
  // Cells span ±(180e6 / 400) = ±450,000: two 21-bit halves fit a double exactly.
  return (x + 1_048_576) * 2_097_152 + (y + 1_048_576);
}

/** Whether segment a→b passes within about a cell of cell (x, y)'s centre. */
function nearCellLine(
  a: readonly [number, number],
  b: readonly [number, number],
  x: number,
  y: number,
): boolean {
  const px = (x + 0.5) * CELL - a[0];
  const py = (y + 0.5) * CELL - a[1];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
  return Math.hypot(px - t * dx, py - t * dy) <= CELL * 1.5;
}

/** Each sample of `pts` with the chain covering it, or null (rules' metres and heading). */
export function coverLine(
  pts: readonly (readonly [number, number])[],
  index: ChainIndex,
  rules: MatchRules,
): { samples: Sample[]; covers: (Cover | null)[] } {
  const samples = sampleLine(pts, rules.stepMeters);
  const covers = samples.map((s) =>
    index.nearest(s.lon, s.lat, s.heading, rules.meters, rules.bearingDeg),
  );
  return { samples, covers };
}

/** A chain's match in another edition: the covered share, and the chain covering most of it. */
export interface ChainMatch {
  share: number;
  /** The chain covering the most samples, or null when none is covered. */
  chain: number | null;
  /** True when `share` reaches the rules' share: the same road. */
  same: boolean;
}

/** Whether `chain` is a road of the indexed edition (see the header). */
export function matchChain(chain: MatchChain, index: ChainIndex, rules: MatchRules): ChainMatch {
  const { covers } = coverLine(chain.pts, index, rules);
  if (covers.length === 0) return { share: 0, chain: null, same: false };
  const count = new Map<number, number>();
  let covered = 0;
  for (const c of covers) {
    if (!c) continue;
    covered++;
    count.set(c.chain, (count.get(c.chain) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestN = 0;
  for (const [c, n] of count)
    if (n > bestN) {
      best = c;
      bestN = n;
    }
  const share = covered / covers.length;
  return { share, chain: best, same: share >= rules.share };
}

// ---------------------------------------------------------------- changes

/** What a stretch of road is in the other edition. */
export type StretchStatus =
  | { kind: "missing" }
  | { kind: "same" }
  | { kind: "renamed"; to: string }
  | { kind: "renumbered"; to: string }
  | { kind: "reclassified"; to: TigerClass };

/** A road as a route drives it: its line and what it is called (`RouteRun`). */
export interface RunRoad {
  /** µdeg. */
  pts: readonly (readonly [number, number])[];
  cls: TigerClass;
  /** The one identity it is shown as (`roadIdentity`): "S9", "N:MAIN ST", or absent. */
  identity?: string;
}

/** A chain of an edition with the names it is shown by (a `TileChain`'s `road`). */
export interface NamedChain extends MatchChain {
  road: { name: string; alt?: string; lvl?: RouteKind };
}

/**
 * How a Changes row names a road, as a sign prints it: "SR 9", "I-95",
 * "Chester Bowles Hwy (SR 9)", "Main St"; "" for an unnamed road.
 */
export function shownName(road: { name: string; alt?: string; lvl?: RouteKind }): string {
  const ref = refOf({
    name: road.name,
    ...(road.alt ? { alt: road.alt } : {}),
    lvl: road.lvl ?? "O",
  });
  const sign = roadLabel(ref);
  return ref.number && road.name && road.name !== ref.number ? `${road.name} (${sign})` : sign;
}

const isRoute = (id: string): boolean => !id.startsWith("N:");

/**
 * A name as Renamed compares it: an identity without its spaces and its
 * "No 1" suffixes. 1992 files "Schoolhouse Road" and "Ingham Hill Rd No 1"
 * where 2006 files "School House Rd" and "Ingham Hill Rd" (measured: the
 * most common renames of shared TLIDs were spellings of one name).
 */
export function nameKey(identity: string): string {
  return identity.replace(/\bNO \d+\b/g, "").replace(/\s+/g, "");
}

/**
 * One sample's status: what the covering chain says about the run's road.
 * `own` is every identity the run's own edition files the road under there
 * (its covering chain's), when known: a road filed under CT 17 and CT 66 in
 * one year and CT 66 in the other kept a route, so it is not renumbered.
 */
export function sampleStatus(
  run: RunRoad,
  chain: NamedChain | null,
  own?: readonly string[],
): StretchStatus {
  if (!chain) return { kind: "missing" };
  const id = run.identity;
  const ids = chain.identities;
  const mine = own && own.length > 0 ? own : id ? [id] : [];
  if (mine.length > 0 && ids.length > 0) {
    const theirs = new Set(ids.map(nameKey));
    if (!mine.some((x) => theirs.has(nameKey(x)))) {
      if (mine.some(isRoute) || ids.some(isRoute))
        return { kind: "renumbered", to: shownName(chain.road) };
      return { kind: "renamed", to: shownName(chain.road) };
    }
  }
  // Only a road that became, or stopped being, limited-access: A2/A3/A4
  // drift between releases is coding (1,103 of 7,782 shared TLIDs changed
  // class 1992 → 2006, nearly all A2 ↔ A3 ↔ A4).
  if ((run.cls === "A1") !== (chain.cls === "A1") && run.cls !== "ramp" && chain.cls !== "ramp")
    return { kind: "reclassified", to: chain.cls };
  return { kind: "same" };
}

/** A stretch of a run with one status, metres along the run. */
export interface StatusStretch {
  from: number;
  to: number;
  status: StretchStatus;
}

const statusKey = (s: StretchStatus): string =>
  s.kind === "missing" || s.kind === "same" ? s.kind : `${s.kind}:${s.to}`;

/**
 * A run's stretches by status against the indexed edition. Stretches
 * shorter than the rules' `gapMeters` join a neighbour (the longer), so a
 * crossing street's few samples or a re-surveyed bend never make a row.
 */
export function runStretches(
  run: RunRoad,
  index: ChainIndex,
  rules: MatchRules,
  chains: readonly NamedChain[],
  own?: { index: ChainIndex; chains: readonly NamedChain[] },
): StatusStretch[] {
  const { samples, covers } = coverLine(run.pts, index, rules);
  if (samples.length === 0) return [];
  const raw: StatusStretch[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s = atIndex(samples, i);
    const c = atIndex(covers, i);
    // The run's own edition's chain here: the run lies on it, so 15 m finds it.
    const mine = own && c ? own.index.nearest(s.lon, s.lat, s.heading, 15, rules.bearingDeg) : null;
    const status = sampleStatus(
      run,
      c ? atIndex(chains, c.chain) : null,
      mine && own ? atIndex(own.chains, mine.chain).identities : undefined,
    );
    const from = i === 0 ? 0 : (atIndex(samples, i - 1).along + s.along) / 2;
    const to = i === samples.length - 1 ? s.along : (s.along + atIndex(samples, i + 1).along) / 2;
    const last = raw[raw.length - 1];
    if (last && statusKey(last.status) === statusKey(status)) last.to = to;
    else raw.push({ from, to, status });
  }
  return smooth(raw, rules.gapMeters);
}

/** Folds stretches shorter than `gap` into their longer neighbour, shortest first. */
export function smooth(list: StatusStretch[], gap: number): StatusStretch[] {
  const out = list.map((s) => ({ ...s }));
  for (;;) {
    let k = -1;
    for (let i = 0; i < out.length; i++) {
      const s = atIndex(out, i);
      if (
        s.to - s.from < gap &&
        out.length > 1 &&
        (k < 0 || s.to - s.from < atIndex(out, k).to - atIndex(out, k).from)
      )
        k = i;
    }
    if (k < 0) break;
    const s = atIndex(out, k);
    const prev = out[k - 1];
    const next = out[k + 1];
    const into =
      prev && next ? (prev.to - prev.from >= next.to - next.from ? prev : next) : (prev ?? next);
    if (!into) break;
    into.from = Math.min(into.from, s.from);
    into.to = Math.max(into.to, s.to);
    out.splice(k, 1);
    // Neighbours that now agree become one.
    for (let i = out.length - 1; i > 0; i--) {
      const a = atIndex(out, i - 1);
      const b = atIndex(out, i);
      if (statusKey(a.status) === statusKey(b.status)) {
        a.to = b.to;
        out.splice(i, 1);
      }
    }
  }
  return out;
}
