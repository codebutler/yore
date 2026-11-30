// route-changes.ts — what changed between two years along a trip (design
// 2026-11-22-atlas-time): the trip routed on the map shown and on another
// year, each route's roads (route-runs.ts) matched against the other year's
// chains (road-match.ts), and the routes against each other. The answer is
// the Itinerary's Changes rows, in the shown route's order:
//
//   missing       a stretch one year's map has and the other's does not:
//                 "Not on the 1992 map" / "Gone from the 2006 map" (ruling 8)
//   renamed       the same road under another name (ruling 6)
//   renumbered    the same road under another route number
//   reclassified  the same road, now (or no longer) limited-access (ruling 7)
//   different     the routes part for a while with no change in the data
//                 (ruling 9): each way's miles, minutes and main road
//
// Pure and headless: the route worker runs it over the chains it reads
// along the two routes (`corridorTiles`).

import { atIndex } from "./must.ts";
import {
  ChainIndex,
  coverLine,
  lineMeters,
  runStretches,
  sampleLine,
  smooth,
  type MatchChain,
  type MatchRules,
  type NamedChain,
  type StatusStretch,
} from "./road-match.ts";
import type { RouteRun } from "./route-runs.ts";
import { tileOfMicro } from "./tiger/format.ts";

/** One year's side of a comparison. */
export interface ChangeSide {
  year: number;
  runs: readonly RouteRun[];
}

export type ChangeTone = "new" | "gone" | "changed" | "different";

export type ChangeKind = "missing" | "renamed" | "renumbered" | "reclassified" | "different";

export interface ChangeRow {
  kind: ChangeKind;
  /** "Not on the 1992 map", "Renamed", "Different way". */
  title: string;
  /** "CT 9 · 2.1 mi", "Main St → Martin Luther King Jr Blvd". */
  detail: string;
  /** Where along the shown route it stands, metres (rows are in this order). */
  at: number;
  /** Where it ends along the shown route, metres (≥ `at`). */
  to: number;
  /**
   * How the ribbon and the map tint it: a road only the newer map has, one
   * only the older map has, the same road changed, or a different way.
   */
  tone: ChangeTone;
  /** The stretch, lon/lat degrees, for the map's highlight. */
  path: [number, number][];
  /** Which route the stretch is on. */
  on: "shown" | "other";
}

export interface RouteChanges {
  shownYear: number;
  otherYear: number;
  rows: ChangeRow[];
  /** Only route divergences were compared on this trip. */
  waysOnly?: boolean;
  /** Ruling 5's caveat when the two maps lie on different surveys, else null. */
  note: string | null;
}

export interface CompareInput {
  shown: ChangeSide;
  other: ChangeSide;
  /** The shown year's routable chains along both routes. */
  shownChains: readonly NamedChain[];
  /** The other year's. */
  otherChains: readonly NamedChain[];
  rules: MatchRules;
  /** The two maps lie on different surveys (road-match.ts `acrossSurveys`). */
  across: boolean;
}

/** Routes part for at least this long before a Different way row, metres (ruling 9). */
export const DIVERGE_METERS = 250;

/** The shortest Reclassified row, metres. */
export const RECLASS_METERS = 400;

/**
 * Across surveys, a road matched on both sides of a gap shorter than this is
 * taken to be the same road through it: the re-survey moved it more than
 * the tolerance there (ruling 15). Measured on Middletown → New Haven, 1992
 * against 2020: I-91 "missing" in four 0.1–0.4 mi pieces, each flanked by
 * I-91 matched, with the 1992 route "missing" at the same place.
 */
export const FLANKED_METERS = 650;

/** A run's stretches, a short gap flanked by matches read as matched when `across`. */
function stretchesOf(list: StatusStretch[], across: boolean): StatusStretch[] {
  if (!across) return list;
  return list.map((st, i) => {
    const prev = list[i - 1];
    const next = list[i + 1];
    const flanked =
      st.status.kind === "missing" &&
      prev !== undefined &&
      next !== undefined &&
      prev.status.kind !== "missing" &&
      next.status.kind !== "missing" &&
      st.to - st.from < FLANKED_METERS;
    return flanked ? { ...st, status: { kind: "same" } } : st;
  });
}

const MI = 1609.344;

/** "2.1 mi", "0.3 mi". */
export function milesText(meters: number): string {
  return `${(meters / MI).toFixed(meters < 16 * MI ? 1 : 0)} mi`;
}

/** "7 min", "1 h 12 min". */
export function minutesText(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  return m < 60 ? `${String(m)} min` : `${String(Math.floor(m / 60))} h ${String(m % 60)} min`;
}

/** A road as a row names it. */
function roadName(r: { label: string }): string {
  return r.label || "an unnamed road";
}

/** A side's runs laid end to end: each run's start along the route, metres. */
interface Laid {
  runs: readonly RouteRun[];
  starts: number[];
  lengths: number[];
  total: number;
}

function lay(runs: readonly RouteRun[]): Laid {
  const starts: number[] = [];
  const lengths: number[] = [];
  let at = 0;
  for (const r of runs) {
    starts.push(at);
    const m = lineMeters(r.pts);
    lengths.push(m);
    at += m;
  }
  return { runs, starts, lengths, total: at };
}

/** The part of a µdeg line from `from` to `to` metres along it, as degrees. */
export function slicePath(
  pts: readonly (readonly [number, number])[],
  from: number,
  to: number,
): [number, number][] {
  const out: [number, number][] = [];
  const deg = (p: readonly [number, number]): [number, number] => [p[0] / 1e6, p[1] / 1e6];
  let along = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = atIndex(pts, i);
    const b = atIndex(pts, i + 1);
    const len = lineMeters([a, b]);
    const s = along;
    const e = along + len;
    along = e;
    if (e < from || len === 0) continue;
    if (s > to) break;
    const at = (m: number): [number, number] => {
      const t = Math.max(0, Math.min(1, (m - s) / len));
      return [(a[0] + (b[0] - a[0]) * t) / 1e6, (a[1] + (b[1] - a[1]) * t) / 1e6];
    };
    if (out.length === 0) out.push(from > s ? at(from) : deg(a));
    out.push(to < e ? at(to) : deg(b));
  }
  return out;
}

/** The metres and seconds of a side between two places along it (runs pro rata). */
function spanCost(
  side: Laid,
  from: number,
  to: number,
): { meters: number; seconds: number; road: string } {
  let meters = 0;
  let seconds = 0;
  let best = "";
  let bestM = 0;
  for (let i = 0; i < side.runs.length; i++) {
    const s = atIndex(side.starts, i);
    const len = atIndex(side.lengths, i);
    const lo = Math.max(from, s);
    const hi = Math.min(to, s + len);
    if (hi <= lo || len === 0) continue;
    const r = atIndex(side.runs, i);
    const f = (hi - lo) / len;
    meters += r.meters * f;
    seconds += r.seconds * f;
    if (r.name && hi - lo > bestM) {
      bestM = hi - lo;
      best = roadName(r);
    }
  }
  return { meters, seconds, road: best };
}

/** The stretches of a side's line not within `rules` of the other route, at least DIVERGE_METERS long. */
function divergences(
  side: Laid,
  otherRoute: ChainIndex,
  rules: MatchRules,
): { from: number; to: number }[] {
  const raw: StatusStretch[] = [];
  for (let i = 0; i < side.runs.length; i++) {
    const r = atIndex(side.runs, i);
    const base = atIndex(side.starts, i);
    const { samples, covers } = coverLine(r.pts, otherRoute, { ...rules, bearingDeg: 90 });
    for (let k = 0; k < samples.length; k++) {
      const s = atIndex(samples, k);
      const kind = atIndex(covers, k) ? "same" : "missing";
      const last = raw[raw.length - 1];
      const at = base + s.along;
      if (last && last.status.kind === kind) last.to = at;
      else raw.push({ from: last ? last.to : at, to: at, status: { kind } });
    }
  }
  return smooth(raw, DIVERGE_METERS)
    .filter((s) => s.status.kind === "missing" && s.to - s.from >= DIVERGE_METERS)
    .map((s) => ({ from: s.from, to: s.to }));
}

/** The place `at` metres along a side, µdeg. */
function pointAt(side: Laid, at: number): [number, number] | null {
  for (let i = 0; i < side.runs.length; i++) {
    const s = atIndex(side.starts, i);
    const len = atIndex(side.lengths, i);
    if (at <= s + len || i === side.runs.length - 1) {
      const p = slicePath(atIndex(side.runs, i).pts, at - s, at - s)[0];
      return p ? [Math.round(p[0] * 1e6), Math.round(p[1] * 1e6)] : null;
    }
  }
  return null;
}

/** Where along the shown route a point is nearest, metres (samples every 50 m). */
function nearestAlong(
  shownSamples: { lon: number; lat: number; along: number }[],
  p: [number, number],
): number {
  let best = 0;
  let bestD = Infinity;
  for (const s of shownSamples) {
    const d = (s.lon - p[0]) ** 2 + (s.lat - p[1]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s.along;
    }
  }
  return best;
}

type Span = { on: "shown" | "other"; from: number; to: number };

function differentWays(
  S: Laid,
  O: Laid,
  shownYear: number,
  otherYear: number,
  rules: MatchRules,
  missingSpans: Span[],
): ChangeRow[] {
  const rows: ChangeRow[] = [];
  // Where the routes part with nothing missing inside: a Different way row.
  const asChains = (L: Laid): MatchChain[] =>
    L.runs.map((r) => ({ cls: r.cls, identities: [], pts: r.pts }));
  const sDiv = divergences(S, new ChainIndex(asChains(O)), rules);
  const oDiv = divergences(O, new ChainIndex(asChains(S)), rules);
  const used = new Set<number>();
  const overlaps = (on: "shown" | "other", d: { from: number; to: number }) =>
    missingSpans.some((m) => m.on === on && m.from < d.to && m.to > d.from);
  for (const d of sDiv) {
    const start = pointAt(S, d.from);
    let pick = -1;
    let pickD = Infinity;
    oDiv.forEach((o, k) => {
      if (used.has(k) || !start) return;
      const p = pointAt(O, o.from);
      if (!p) return;
      const dist = (p[0] - start[0]) ** 2 + (p[1] - start[1]) ** 2;
      if (dist < pickD) {
        pickD = dist;
        pick = k;
      }
    });
    const o = pick >= 0 ? oDiv[pick] : undefined;
    if (pick >= 0) used.add(pick);
    if (overlaps("shown", d) || (o && overlaps("other", o))) continue;
    const here = spanCost(S, d.from, d.to);
    const there = o ? spanCost(O, o.from, o.to) : null;
    // Both ways on one road: its two carriageways, or another ramp. No row.
    if (there && here.road && here.road === there.road) continue;
    const way = (year: number, c: { meters: number; seconds: number; road: string }) =>
      `${String(year)}: ${milesText(c.meters)} · ${minutesText(c.seconds)}${c.road ? ` via ${c.road}` : ""}`;
    rows.push({
      kind: "different",
      title: "Different way",
      detail: there ? `${way(shownYear, here)}; ${way(otherYear, there)}` : way(shownYear, here),
      at: d.from,
      to: d.to,
      tone: "different",
      path: S.runs.flatMap((r, i) => {
        const s = atIndex(S.starts, i);
        const len = atIndex(S.lengths, i);
        return s + len < d.from || s > d.to ? [] : slicePath(r.pts, d.from - s, d.to - s);
      }),
      on: "shown",
    });
  }

  return rows;
}

/** On long trips compare the planned paths directly, without decoding either street corridor. */
export function longTripChanges(
  shown: ChangeSide,
  other: ChangeSide,
  rules: MatchRules,
): RouteChanges | null {
  const long = (s: ChangeSide) => s.runs.reduce((m, r) => m + r.meters, 0) > 150 * MI;
  if (!long(shown) && !long(other)) return null;
  return {
    shownYear: shown.year,
    otherYear: other.year,
    waysOnly: true,
    rows: differentWays(lay(shown.runs), lay(other.runs), shown.year, other.year, rules, []),
    note: "For trips over 150 mi, Changes shows where the two routes take different ways. Road names and survey geometry can differ between editions.",
  };
}

/** The Changes between the shown route and the other year's (see the header). */
export function compareRoutes(input: CompareInput): RouteChanges {
  const { shown, other, rules } = input;
  const S = lay(shown.runs);
  const O = lay(other.runs);
  const newer = shown.year > other.year ? shown.year : other.year;
  const older = shown.year > other.year ? other.year : shown.year;
  const otherIndex = new ChainIndex(input.otherChains);
  const shownIndex = new ChainIndex(input.shownChains);
  const rows: ChangeRow[] = [];

  // Samples of the shown route, to place the other route's rows along it.
  const shownSamples: { lon: number; lat: number; along: number }[] = [];
  S.runs.forEach((r, i) => {
    for (const s of sampleLine(r.pts, 50))
      shownSamples.push({ lon: s.lon, lat: s.lat, along: atIndex(S.starts, i) + s.along });
  });

  /** "Not on the 1992 map" when the stretch is on the newer map only, else "Gone from …". */
  const missingTitle = (presentYear: number, absentYear: number) =>
    presentYear > absentYear
      ? `Not on the ${String(absentYear)} map`
      : `Gone from the ${String(absentYear)} map`;

  // The shown route's roads against the other year's chains.
  const missingSpans: Span[] = [];
  S.runs.forEach((run, i) => {
    const base = atIndex(S.starts, i);
    const list = runStretches(run, otherIndex, rules, input.otherChains, {
      index: shownIndex,
      chains: input.shownChains,
    });
    for (const st of stretchesOf(list, input.across)) {
      if (st.status.kind === "same" || st.to - st.from < rules.gapMeters) continue;
      const path = slicePath(run.pts, st.from, st.to);
      const at = base + st.from;
      const here = roadName(run);
      const meters = run.meters * ((st.to - st.from) / Math.max(1, atIndex(S.lengths, i)));
      const status = st.status;
      if (status.kind === "missing") {
        missingSpans.push({ on: "shown", from: at, to: base + st.to });
        rows.push({
          kind: "missing",
          title: missingTitle(shown.year, other.year),
          detail: `${here} · ${milesText(meters)}`,
          at,
          to: base + st.to,
          tone: shown.year > other.year ? "new" : "gone",
          path,
          on: "shown",
        });
        continue;
      }
      if (status.kind === "reclassified") {
        // A freeway is gained or lost over miles; a short flip is a junction's coding.
        if (st.to - st.from < RECLASS_METERS) continue;
        const nowA1 = (shown.year === newer ? run.cls : status.to) === "A1";
        rows.push({
          kind: "reclassified",
          title: "Reclassified",
          detail: `${here}: limited-access on the ${String(nowA1 ? newer : older)} map, not on the ${String(nowA1 ? older : newer)} map · ${milesText(meters)}`,
          at,
          to: base + st.to,
          tone: "changed",
          path,
          on: "shown",
        });
        continue;
      }
      const [from, to] = shown.year === newer ? [status.to, here] : [here, status.to];
      rows.push({
        kind: status.kind,
        title: status.kind === "renamed" ? "Renamed" : "Renumbered",
        detail: `${from} → ${to}`,
        at,
        to: base + st.to,
        tone: "changed",
        path,
        on: "shown",
      });
    }
  });

  // The other route's roads against the shown year's chains: only what the
  // shown map lacks (a rename on a shared road is already a row above).
  O.runs.forEach((run, i) => {
    const base = atIndex(O.starts, i);
    const list = runStretches(run, shownIndex, rules, input.shownChains);
    for (const st of stretchesOf(list, input.across)) {
      if (st.status.kind !== "missing" || st.to - st.from < rules.gapMeters) continue;
      const path = slicePath(run.pts, st.from, st.to);
      const first = path[0];
      const last = path[path.length - 1];
      const along = (p: [number, number] | undefined) =>
        p ? nearestAlong(shownSamples, [Math.round(p[0] * 1e6), Math.round(p[1] * 1e6)]) : 0;
      const a = along(first);
      const b = along(last);
      missingSpans.push({ on: "other", from: base + st.from, to: base + st.to });
      const meters = run.meters * ((st.to - st.from) / Math.max(1, atIndex(O.lengths, i)));
      rows.push({
        kind: "missing",
        title: missingTitle(other.year, shown.year),
        detail: `${roadName(run)} · ${milesText(meters)} (the ${String(other.year)} way)`,
        at: Math.min(a, b),
        to: Math.max(a, b),
        tone: other.year > shown.year ? "new" : "gone",
        path,
        on: "other",
      });
    }
  });

  rows.push(...differentWays(S, O, shown.year, other.year, rules, missingSpans));
  rows.sort((a, b) => a.at - b.at);
  // One row for a road missing across several of its runs.
  const merged: ChangeRow[] = [];
  for (const r of rows) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.kind === r.kind &&
      last.title === r.title &&
      last.detail === r.detail &&
      last.on === r.on
    ) {
      last.path = [...last.path, ...r.path];
      last.to = Math.max(last.to, r.to);
      continue;
    }
    merged.push(r);
  }
  return {
    shownYear: shown.year,
    otherYear: other.year,
    rows: merged,
    note: input.across
      ? `The ${String(older)} and ${String(newer)} maps were surveyed differently: a road may lie up to ${String(rules.meters)} m apart, so a row may be the survey rather than the road.`
      : null,
  };
}

/**
 * The tiles whose chains the matcher needs along these routes: each sample's
 * tile (every 50 m), and a neighbour when the sample lies within `padMeters`
 * of its edge, so a chain just over the line is not missed.
 */
export function corridorTiles(
  routes: readonly (readonly RouteRun[])[],
  padMeters: number,
): [number, number][] {
  const out = new Map<string, [number, number]>();
  const add = (lon: number, lat: number) => {
    const t = tileOfMicro(Math.round(lon), Math.round(lat));
    out.set(`${String(t[0])},${String(t[1])}`, t);
  };
  const dLat = padMeters / 0.111_319_49;
  for (const runs of routes)
    for (const r of runs)
      for (const s of sampleLine(r.pts, 50)) {
        const dLon = dLat / Math.cos((s.lat / 1e6) * (Math.PI / 180));
        add(s.lon, s.lat);
        add(s.lon + dLon, s.lat);
        add(s.lon - dLon, s.lat);
        add(s.lon, s.lat + dLat);
        add(s.lon, s.lat - dLat);
      }
  return [...out.values()];
}
