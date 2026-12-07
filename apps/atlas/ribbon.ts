// The strip ribbon's layout (spec § "Itinerary panel", Strip ribbon): the
// route straightened into a vertical motor-club strip map. Pure and headless
// (bun-tested in ribbon.test.ts); the panel (panels/ribbon.ts) runs it on the
// page, where clicks are hit-tested, and posts the result to its painter
// worker (ribbon-worker.ts), which only draws.
//
// What the ribbon shows, top to bottom in route order:
// - **stops** — the start (the first depart row's stop), each "stop" row and
//   the arrival, lettered A, B, C… (a round trip's return is A again);
// - **state lines** — each "state" row, at its mileage;
// - **shields** — where the road changes (and at the start), for roads that
//   have a shield;
// - **junctions** — a turn (bear, turn, sharp, exit, merge) onto a different
//   road: a branch off the band labelled "→ I-25 S Denver" (road, heading,
//   toward);
// - **towns** — the itinerary's `passes` (towns within 10 km of the route),
//   except one within STOP_TOWN_MILES of a stop (the stop names it);
// - **passes and summits** — with the Places disc, the gaps and the highest
//   summits near the route (places/model.ts profileOf), labelled with their
//   heights beside the elevation profile.
//
// The vertical scale is distance, compressed where nothing happens:
// - The base scale is `(height − padding) / miles`, but never less than
//   MIN_SCALE px a mile — a long trip is taller than the panel and scrolls.
// - Items are walked in mileage order (equal miles: stop, state, junction,
//   shield, town). Each item's gap from the item before is its base-scale
//   distance clamped to [MIN_GAP, MAX_GAP]: a stretch of nothing longer than
//   MAX_GAP (60 px) is drawn 60 px, and no two items' labels touch.
// - A town (and a pass or summit) is the item that gives way: one whose base-scale distance to
//   the item before or to the next non-town item is under TOWN_ROOM (6 px)
//   is dropped; one with that much room is kept and pushed to MIN_GAP
//   like any other item.
// - A shield at the same mileage as a junction rides the band beside the
//   junction's label (same y); it carries no label column of its own.
// So y is strictly increasing in item order and never decreasing in miles.

import { atIndex, must } from "./must.ts";
import type { Compass8, Itinerary, RoadRef, Step } from "./itinerary.ts";
import { stopLetter } from "./directions-model.ts";
import { roadLabel, shieldSpec } from "./shields.ts";

export const MI = 1609.344;
/** The elevation profile column's width when present, px. */
export const PROFILE_W = 36;
/** Space above the first item and below the last. */
export const PAD = 18;
/** The least gap between two items (a label's height plus air). */
export const MIN_GAP = 20;
/** The most a gap between two items is ever drawn. */
export const MAX_GAP = 60;
/** The least base scale, pixels a mile. */
export const MIN_SCALE = 0.5;
/** The least base-scale room a town needs on either side to be shown (6 px
 *  keeps Reno, 12 mi past the Nevada line at 0.5 px a mile). */
export const TOWN_ROOM = 6;
/** A town this close to a stop is the stop. */
const STOP_TOWN_MILES = 3;

export type RibbonKind = "stop" | "town" | "state" | "shield" | "junction" | "pass" | "summit";

export type RibbonItem = {
  y: number;
  kind: RibbonKind;
  /** The text beside the band (a shield's: its number, drawn inside it). */
  label: string;
  miles: number;
  /** The itinerary step a click on the item selects. */
  step: number;
  /** A stop's letter and colour: the start green, the end red, between amber. */
  letter?: string;
  tone?: "start" | "mid" | "end";
  /** A shield's road kind ("I", "US", "S"). */
  road?: RoadRef["kind"];
};

const ORDER: Record<RibbonKind, number> = {
  stop: 0,
  state: 1,
  junction: 2,
  shield: 3,
  town: 4,
  pass: 5,
  summit: 6,
};
/** The items that give way when there is no room for them. */
const yields = (k: RibbonKind) => k === "town" || k === "pass" || k === "summit";

/** A labelled gap or summit beside the route (places/model.ts ProfileLabel). */
export interface RibbonMark {
  miles: number;
  name: string;
  ft: number;
  kind: "pass" | "summit";
}
const TURNS = new Set(["bear", "turn", "sharp", "exit", "merge"]);

/** The stop rows' letters by step index: the first depart row (the start)
 *  is A, each stop and the arrival the next letter; a round trip's return
 *  is A again. */
export function stopLetters(it: Itinerary): Map<number, string> {
  const out = new Map<number, string>();
  const rows = it.steps
    .map((s, i) => ({ s, i }))
    .filter(
      ({ s, i }) => (i === 0 && s.kind === "depart") || s.kind === "stop" || s.kind === "arrive",
    );
  rows.forEach(({ s, i }, n) => {
    const back = it.roundTrip && s.kind === "arrive" && n === rows.length - 1 && n > 0;
    out.set(i, back ? "A" : stopLetter(n));
  });
  return out;
}

const roadKey = (r: RoadRef) => `${r.kind}|${r.name}`;
const city = (near: string | undefined) => (near ?? "").replace(/,.*$/, "");

/** The step that owns `miles`: the driving row whose stretch covers it, else
 *  the last row reached by then. */
export function stepAtMiles(it: Itinerary, miles: number): number {
  const m = miles * MI;
  let last = 0;
  for (let i = 0; i < it.steps.length; i++) {
    const s = atIndex(it.steps, i);
    if (s.totalMeters > m + 1e-6) break;
    if (s.legMeters > 0 && m < s.totalMeters + s.legMeters) return i;
    last = i;
  }
  return last;
}

interface Candidate {
  kind: RibbonKind;
  label: string;
  miles: number;
  step: number;
  letter?: string;
  tone?: "start" | "mid" | "end";
  road?: RoadRef["kind"];
}

function candidates(it: Itinerary, marks: readonly RibbonMark[] = []): Candidate[] {
  const out: Candidate[] = [];
  const letters = stopLetters(it);
  const stopRows = [...letters.keys()];
  stopRows.forEach((i, n) => {
    const s = atIndex(it.steps, i);
    out.push({
      kind: "stop",
      label: city(s.near),
      miles: s.totalMeters / MI,
      step: i,
      letter: must(letters.get(i), "letters.get(i)"),
      tone: n === 0 ? "start" : n === stopRows.length - 1 ? "end" : "mid",
    });
  });
  let prev: RoadRef | undefined;
  it.steps.forEach((s: Step, i) => {
    if (s.kind === "state" && s.state)
      out.push({ kind: "state", label: s.state, miles: s.totalMeters / MI, step: i });
    if (s.kind === "ferry") {
      // A crossing is its own item, beside the band like a junction.
      const toward = s.toward ? ` ${city(s.toward)}` : "";
      out.push({
        kind: "junction",
        label: `→ Ferry ${s.heading}${toward}`,
        miles: s.totalMeters / MI,
        step: i,
      });
      prev = undefined;
      return;
    }
    if (!s.road) return;
    if (prev && roadKey(prev) === roadKey(s.road)) return;
    const miles = s.totalMeters / MI;
    if (prev && TURNS.has(s.kind)) {
      const heading: Compass8 = s.heading;
      const toward = s.toward ? ` ${city(s.toward)}` : "";
      out.push({
        kind: "junction",
        label: `→ ${roadLabel(s.road)} ${heading}${toward}`,
        miles,
        step: i,
      });
    }
    const spec = shieldSpec(s.road);
    if (spec) out.push({ kind: "shield", label: spec.label, miles, step: i, road: s.road.kind });
    prev = s.road;
  });
  const stopMiles = out.filter((c) => c.kind === "stop").map((c) => c.miles);
  for (const p of it.passes) {
    const miles = p.meters / MI;
    if (stopMiles.some((m) => Math.abs(m - miles) < STOP_TOWN_MILES)) continue;
    out.push({ kind: "town", label: p.name, miles, step: stepAtMiles(it, miles) });
  }
  for (const m of marks)
    out.push({
      kind: m.kind,
      label: `${m.name} · ${m.ft.toLocaleString("en-US")} ft`,
      miles: m.miles,
      step: stepAtMiles(it, m.miles),
    });
  return out.sort((a, b) => a.miles - b.miles || ORDER[a.kind] - ORDER[b.kind]);
}

/** Lays the itinerary out down a ribbon at least `height` px tall (see the
 *  header for every rule). */
export function layoutRibbon(
  it: Itinerary,
  height: number,
  marks: readonly RibbonMark[] = [],
): RibbonItem[] {
  const all = candidates(it, marks);
  if (!all.length) return [];
  const total = Math.max(it.meters / MI, must(all.at(-1), "all.at(-1)").miles, 1e-9);
  return place(all, 0, total, height);
}

/** Lays candidates out from `startMiles` over `spanMiles` (the header's rules). */
function place(
  all: readonly Candidate[],
  startMiles: number,
  spanMiles: number,
  height: number,
): RibbonItem[] {
  const scale = Math.max(MIN_SCALE, (height - 2 * PAD) / Math.max(spanMiles, 1e-9));
  const out: RibbonItem[] = [];
  let prevMiles = startMiles;
  let prevY = PAD;
  for (let i = 0; i < all.length; i++) {
    const c = atIndex(all, i);
    const last = out.at(-1);
    if (c.kind === "shield" && last?.kind === "junction" && last.miles === c.miles) {
      out.push({ ...c, y: last.y });
      continue;
    }
    const lin = (c.miles - prevMiles) * scale;
    if (yields(c.kind)) {
      if (last && lin < TOWN_ROOM) continue;
      const next = all.slice(i + 1).find((n) => !yields(n.kind));
      if (next && (next.miles - c.miles) * scale < TOWN_ROOM) continue;
    }
    const y = last
      ? prevY + Math.max(MIN_GAP, Math.min(MAX_GAP, lin))
      : PAD + Math.min(MAX_GAP, lin);
    out.push({ ...c, y });
    prevMiles = c.miles;
    prevY = y;
  }
  return out;
}

/**
 * One strip page's ribbon (Print Trip…, booklet.ts): the items of steps
 * [fromStep, toStep) laid out down exactly `height` px, from the first step's
 * mileage. Letters, tones and mileages are the whole trip's. Laid out by the
 * same rules as `layoutRibbon`; when that runs past the page, towns give way
 * (the least room first) until it fits, and a page still too full is
 * squeezed onto it (its labels may then touch).
 */
export function layoutRibbonRange(
  it: Itinerary,
  fromStep: number,
  toStep: number,
  height: number,
  marks: readonly RibbonMark[] = [],
): RibbonItem[] {
  const first = it.steps[fromStep];
  if (!first || toStep <= fromStep) return [];
  const all = candidates(it, marks).filter((c) => c.step >= fromStep && c.step < toStep);
  if (!all.length) return [];
  const start = first.totalMeters / MI;
  const lastStep = must(
    it.steps[Math.min(toStep, it.steps.length) - 1],
    "it.steps[Math.min(toStep, it.steps.length) - 1]",
  );
  const end = Math.max(
    (lastStep.totalMeters + lastStep.legMeters) / MI,
    toStep < it.steps.length
      ? must(it.steps[toStep], "it.steps[toStep]").totalMeters / MI
      : it.meters / MI,
    must(all.at(-1), "all.at(-1)").miles,
  );
  const bottom = height - PAD;
  let kept = all.slice();
  let items = place(kept, start, end - start, height);
  // Towns (and passes/summits) give way, the most crowded first.
  while ((items.at(-1)?.y ?? 0) > bottom) {
    const towns = kept
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => yields(c.kind))
      .map(({ c, i }) => {
        const prev = kept[i - 1]?.miles ?? start;
        const next = kept[i + 1]?.miles ?? end;
        return { i, room: Math.min(c.miles - prev, next - c.miles) };
      });
    if (!towns.length) break;
    const worst = towns.reduce((a, b) => (b.room < a.room ? b : a));
    kept = kept.filter((_, i) => i !== worst.i);
    items = place(kept, start, end - start, height);
  }
  const lastY = items.at(-1)?.y ?? 0;
  if (lastY > bottom) {
    const k = (bottom - PAD) / (lastY - PAD);
    items = items.map((item) => ({ ...item, y: PAD + (item.y - PAD) * k }));
  }
  return items;
}

/** The ribbon's drawn height: its items and padding, at least `height`. */
export function ribbonHeight(items: readonly RibbonItem[], height: number): number {
  return Math.max(height, (items.at(-1)?.y ?? 0) + PAD);
}

interface Anchor {
  miles: number;
  top: number;
  bottom: number;
}

/** The items' (miles, y) points, equal miles merged into one span. */
function anchors(items: readonly RibbonItem[]): Anchor[] {
  const out: Anchor[] = [{ miles: 0, top: PAD, bottom: PAD }];
  for (const it of items) {
    const a = must(out.at(-1), "out.at(-1)");
    if (it.miles === a.miles) a.bottom = Math.max(a.bottom, it.y);
    else out.push({ miles: it.miles, top: it.y, bottom: it.y });
  }
  return out;
}

function anchorsRange(
  items: readonly RibbonItem[],
  startMiles: number,
  endMiles: number,
  bottomY: number,
): Anchor[] {
  const out: Anchor[] = [{ miles: startMiles, top: PAD, bottom: PAD }];
  for (const it of items) {
    if (it.miles < startMiles - 1e-9) continue;
    const last = must(out.at(-1), "out.at(-1)");
    if (Math.abs(it.miles - last.miles) <= 1e-9) last.bottom = Math.max(last.bottom, it.y);
    else out.push({ miles: it.miles, top: it.y, bottom: it.y });
  }
  const last = must(out.at(-1), "out.at(-1)");
  if (endMiles > last.miles + 1e-9 && bottomY > last.bottom) {
    out.push({ miles: endMiles, top: bottomY, bottom: bottomY });
  } else if (Math.abs(endMiles - last.miles) <= 1e-9) {
    last.bottom = Math.max(last.bottom, bottomY);
  }
  return out;
}

function interpolateY(as: readonly Anchor[], miles: number): number {
  if (miles <= atIndex(as, 0).miles) return atIndex(as, 0).top;
  for (let i = 1; i < as.length; i++) {
    const a = atIndex(as, i - 1);
    const b = atIndex(as, i);
    if (miles <= b.miles) {
      if (miles === b.miles) return b.top;
      return a.bottom + ((miles - a.miles) / (b.miles - a.miles)) * (b.top - a.bottom);
    }
  }
  return must(as.at(-1), "as.at(-1)").bottom;
}

function sampleElevationAt(
  samples: readonly [number, number | null][],
  miles: number,
): number | null {
  for (const [m, v] of samples) if (Math.abs(m - miles) <= 1e-9) return v;
  for (let i = 1; i < samples.length; i++) {
    const a = atIndex(samples, i - 1);
    const b = atIndex(samples, i);
    if (a[0] < miles && b[0] > miles) {
      if (a[1] === null || b[1] === null) return null;
      return a[1] + ((miles - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
    }
  }
  return null;
}

/** Slices whole-trip elevation samples to one booklet strip page `[startMiles, endMiles]`,
 *  interpolating endpoints cleanly across page breaks and mapping miles to ribbon `y`. */
export function profilePointsForRange(
  samples: readonly [number, number | null][],
  items: readonly RibbonItem[],
  startMiles: number,
  endMiles: number,
  bottomY: number,
): [number, number | null][] {
  if (!samples.length || endMiles < startMiles) return [];
  const as = anchorsRange(items, startMiles, endMiles, bottomY);
  const firstM = atIndex(samples, 0)[0];
  const lastM = must(samples.at(-1), "samples.at(-1)")[0];
  const ranged: [number, number | null][] = [];
  let hasStart = false;
  let hasEnd = false;
  for (const [m, v] of samples) {
    if (m < startMiles - 1e-9 || m > endMiles + 1e-9) continue;
    if (Math.abs(m - startMiles) <= 1e-9) hasStart = true;
    if (Math.abs(m - endMiles) <= 1e-9) hasEnd = true;
    ranged.push([m, v]);
  }
  if (!hasStart && startMiles >= firstM - 1e-9 && startMiles <= lastM + 1e-9)
    ranged.unshift([startMiles, sampleElevationAt(samples, startMiles)]);
  if (
    !hasEnd &&
    endMiles > startMiles + 1e-9 &&
    endMiles >= firstM - 1e-9 &&
    endMiles <= lastM + 1e-9
  )
    ranged.push([endMiles, sampleElevationAt(samples, endMiles)]);
  return ranged.map(([m, v]) => [interpolateY(as, m), v]);
}

/** Where `miles` sits on the ribbon: linear between the items around it. */
export function milesToY(items: readonly RibbonItem[], miles: number): number {
  return interpolateY(anchors(items), miles);
}

/** The mileage at ribbon height `y` (the inverse of milesToY). */
export function yToMiles(items: readonly RibbonItem[], y: number): number {
  const as = anchors(items);
  if (y <= atIndex(as, 0).top) return atIndex(as, 0).miles;
  for (let i = 0; i < as.length; i++) {
    const b = atIndex(as, i);
    if (y <= b.bottom) {
      if (y >= b.top) return b.miles;
      const a = atIndex(as, i - 1);
      return a.miles + ((y - a.bottom) / (b.top - a.bottom)) * (b.miles - a.miles);
    }
  }
  return must(as.at(-1), "as.at(-1)").miles;
}

/** The step a click at ribbon height `y` selects: the nearest item's within
 *  half a gap, else the step that owns the mileage there. */
export function stepAtY(it: Itinerary, items: readonly RibbonItem[], y: number): number | null {
  if (!it.steps.length) return null;
  let best: RibbonItem | null = null;
  for (const item of items)
    if (
      Math.abs(item.y - y) <= MIN_GAP / 2 &&
      (!best || Math.abs(item.y - y) < Math.abs(best.y - y))
    )
      best = item;
  return best ? best.step : stepAtMiles(it, yToMiles(items, y));
}

/** A step's stretch on the ribbon, top and bottom (a point row: a short span). */
export function stepSpan(
  it: Itinerary,
  items: readonly RibbonItem[],
  step: number,
): [number, number] | null {
  const s = it.steps[step];
  if (!s) return null;
  const top = milesToY(items, s.totalMeters / MI);
  const bottom = milesToY(items, (s.totalMeters + s.legMeters) / MI);
  return bottom - top < 8 ? [top - 4, top + 4] : [top, bottom];
}

// ----------------------------------------------------------- shield art

/** The three shield glyphs' pixel art, the `d` of img/icons/yore/shield-*.svg
 *  verbatim (ribbon.test.ts holds them to the files): the Painter draws
 *  PNG/JPEG/GIF/WebP bitmaps but not SVG, so the ribbon fills these rows. */
export const SHIELD_ART: Record<"I" | "US" | "S", string> = {
  I: "M3 1h8v1H3zM13 1h8v1H13zM2 2h20v1H2zM2 3h20v1H2zM2 4h20v1H2zM2 5h20v1H2zM2 6h20v1H2zM2 7h20v1H2zM2 8h20v1H2zM2 9h20v1H2zM2 10h20v1H2zM2 11h20v1H2zM2 12h20v1H2zM2 13h20v1H2zM2 14h20v1H2zM3 15h18v1H3zM3 16h18v1H3zM4 17h16v1H4zM5 18h14v1H5zM6 19h12v1H6zM8 20h8v1H8zM10 21h4v1H10z",
  US: "M2 1h20v1H2zM2 2h20v1H2zM3 3h2v1H3zM19 3h2v1H19zM3 4h2v1H3zM19 4h2v1H19zM3 5h2v1H3zM19 5h2v1H19zM3 6h2v1H3zM19 6h2v1H19zM3 7h2v1H3zM19 7h2v1H19zM3 8h2v1H3zM19 8h2v1H19zM3 9h2v1H3zM19 9h2v1H19zM3 10h2v1H3zM19 10h2v1H19zM3 11h2v1H3zM19 11h2v1H19zM3 12h2v1H3zM19 12h2v1H19zM3 13h2v1H3zM19 13h2v1H19zM3 14h2v1H3zM19 14h2v1H19zM4 15h2v1H4zM18 15h2v1H18zM4 16h2v1H4zM18 16h2v1H18zM5 17h2v1H5zM17 17h2v1H17zM6 18h2v1H6zM16 18h2v1H16zM7 19h2v1H7zM15 19h2v1H15zM9 20h6v1H9zM10 21h4v1H10z",
  S: "M8 3h8v1H8zM6 4h12v1H6zM4 5h6v1H4zM14 5h6v1H14zM3 6h5v1H3zM16 6h5v1H16zM2 7h4v1H2zM18 7h4v1H18zM2 8h3v1H2zM19 8h3v1H19zM1 9h3v1H1zM20 9h3v1H20zM1 10h3v1H1zM20 10h3v1H20zM1 11h2v1H1zM21 11h2v1H21zM1 12h2v1H1zM21 12h2v1H21zM1 13h3v1H1zM20 13h3v1H20zM1 14h3v1H1zM20 14h3v1H20zM2 15h3v1H2zM19 15h3v1H19zM2 16h4v1H2zM18 16h4v1H18zM3 17h5v1H3zM16 17h5v1H16zM4 18h6v1H4zM14 18h6v1H14zM6 19h12v1H6zM8 20h8v1H8z",
};

/** The 1-pixel-high rects (x, y, width) of a pixel-art path's `d`. */
export function pixelRows(d: string): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1H\d+z/g))
    out.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  return out;
}

/** Each row's span from its leftmost to its rightmost pixel: the glyph's
 *  silhouette, so an outline sign can be filled behind. */
export function silhouetteRows(d: string): [number, number, number][] {
  const rows = new Map<number, [number, number]>();
  for (const [x, y, w] of pixelRows(d)) {
    const r = rows.get(y);
    rows.set(y, r ? [Math.min(r[0], x), Math.max(r[1], x + w)] : [x, x + w]);
  }
  return [...rows].sort((a, b) => a[0] - b[0]).map(([y, [l, r]]) => [l, y, r - l]);
}

/** A Changes row on the ribbon (design 2026-11-22-atlas-time § ribbon fades). */
export type RibbonChange = {
  top: number;
  bottom: number;
  tone: "new" | "gone" | "changed" | "different";
  /** On the shown route (a stripe beside the band), or the other year's
   *  route (a mark where it left this one, on the miles side). */
  on: "shown" | "other";
  picked: boolean;
};

/** The ribbon's spans for Changes rows (metres along the route), the least
 *  `minPx` tall so a short stretch still shows. */
export function changeSpans(
  items: readonly RibbonItem[],
  rows: readonly { at: number; to: number; tone: RibbonChange["tone"]; on: "shown" | "other" }[],
  picked: number | null,
  minPx = 4,
): RibbonChange[] {
  if (!items.length) return [];
  return rows.map((r, i) => {
    const a = milesToY(items, r.at / MI);
    const b = milesToY(items, Math.max(r.at, r.to) / MI);
    const mid = (a + b) / 2;
    const half = Math.max(minPx, b - a) / 2;
    return { top: mid - half, bottom: mid + half, tone: r.tone, on: r.on, picked: i === picked };
  });
}

/** How far a fade has come after `elapsed` seconds from `alpha` toward `target`. */
export function fadeStep(alpha: number, target: number, elapsed: number, seconds: number): number {
  const d = elapsed / seconds;
  return target > alpha ? Math.min(target, alpha + d) : Math.max(target, alpha - d);
}
