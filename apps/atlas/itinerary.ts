// Atlas's itinerary: a routed trip turned into the rows of the Itinerary
// panel (spec § "Itinerary model", § "Itinerary panel"). Pure and headless
// (bun-tested); it runs in the routing worker. Every rule below is a stated
// rule with a known-answer test in itinerary.test.ts.
//
// Input: the network, one `PathResult` per pair of consecutive stops, the
// stops, and the context (state outlines and cities from us.json, Trip
// Settings, the departure day). Each leg is re-snapped from its stops (`snap`
// is deterministic, so it lands where the router started and ended).
//
// Steps (one row each, in route order):
// - **Stretches.** A leg's pieces are grouped by road: consecutive pieces of
//   the same route kind + name are one stretch (an unnamed road only with
//   itself). A connector (`Edge.connector`) is never named: between two
//   stretches of the same road it is invisible; between different roads it
//   belongs to the turn onto the next road.
// - **Hops.** A stretch shorter than `scale.hopMeters` (2 km) between two
//   stretches of the same road is folded into them. Natural Earth's lines
//   are 1:10m (positions good to a few hundred metres), and every crossing is
//   a junction, so a route can step onto a crossing road at one node and off
//   it at the next; such a hop is below what the data can support as an
//   instruction. Time and distance are unchanged.
// - **Verbs.** The first stretch of each leg is "depart". At each later
//   stretch: leaving a limited-access road (Interstate or expressway) for one
//   that is not is "exit", the reverse is "merge" (Natural Earth has no
//   ramps); otherwise the turn angle picks the verb by `VERB_DEGREES`
//   (|angle| ≤ 20 continue, ≤ 60 bear, ≤ 135 turn, else sharp). The angle is
//   from the previous road's bearing over its last `scale.bearingWindowMeters` to
//   the next road's bearing over its first `scale.bearingWindowMeters` of named road
//   (connectors before it skipped). `side` is set when |angle| > 20°.
// - **Ferries.** A ferry crossing (`isFerry`: Natural Earth's ferry routes,
//   TIGER's A65) is a stretch of its own, never merged with the road it
//   carries (a TIGER ferry may file the route it carries, CT 160) and never
//   folded as a hop: its row is "ferry", whatever the turn angle onto it.
// - **Heading** is the 8-point compass of a stretch's bearing from its start
//   to its end (a point row: of the route where it stands).
// - **toward** is the first city (from `ctx.cities`) whose centre is ahead:
//   each pass of the route within `scale.towardMeters` of a city is placed where
//   the route comes closest to its centre, and the first such place after the
//   row on the same leg wins, so a row inside a city's radius with the centre
//   still ahead names it. A city whose centre is within `scale.hereMeters` (2 km)
//   of the row's point (or, on a leg's first row, of its stop) is where the
//   row is, not ahead. A city counts only in front of the row: the bearing
//   from the row's point to its centre within `TOWARD_DEGREES` of the row's
//   own bearing (a stretch's start to its end), so a town the route passes
//   beside or behind is never "toward" (TIGER's dense towns made CT 9 south
//   "toward Portland", across the river to the north). With none, the leg's
//   destination stop. **near** on
//   stop/arrive and a leg's first depart row is the stop's label; on overnight
//   rows (and the next day's continuing row) the nearest city.
// - **States.** Each path vertex is tested against the state rings (even-odd
//   rule, so a point exactly on a border gets one deterministic answer) and a
//   change between vertices is located on the segment by bisection. "No
//   state" (sea, a lake, a gap in the simplified outlines) is unknown, not a
//   state. A state run shorter than `scale.stateHoldMeters` (1 km) that the route
//   leaves again is dropped, then equal neighbours merge, so a road along a
//   border never oscillates: one "state" row per crossing, at the point the
//   new state begins. A run the route ends in counts at any length. The
//   itinerary's `states` are the states visited, in first-visit order.
// - **Stops.** Between legs a "stop" row; the last row is "arrive".
// - **Overnights.** Each day ends exactly where its driving time reaches
//   `hoursPerDay` (interpolated along the route by time; a moment inside a
//   change penalty is placed before the penalty), so no day drives longer
//   and the last day may be shorter. An "overnight" row ("Day N ends near X")
//   stands at that point; when it falls inside a step, the step stops there
//   and continues next day as a "depart" row on the same road from the same
//   point. At a stop the overnight follows the stop row. None at the final
//   arrival. A day's hours are overnight.clock − that day's start.
// - **Clock.** Day 0 starts at `departDate` (local midnight) + the departure
//   time; each later day at the same local clock time the next day. A row's
//   clock is its day's start + the driving time since the day began (the
//   router's own seconds, change penalties included, at the row's point).
//
// - **Passes** (for the strip ribbon): every town the route comes within
//   `scale.passMeters` (10 km) of, once per pass, at the metres of its closest
//   approach, in route order. The ribbon decides which to show.
//
// Scale and TIGER: the distances above are `NE_SCALE`'s; a TIGER edition passes
// `TIGER_SCALE` (hop 100 m, bearing window 150 m, here 200 m, pass 3 km, state
// hold 100 m). A road with `identity` is grouped by it (one stretch across
// filings of one route); a `ramp` is folded into the turn like a connector,
// and the change across one is "exit" from a limited-access road, else "merge"
// onto one. `stateSource: "roads"` reads states from `NetRoad.state` (a road on
// a state line has none and keeps the previous state). Given `snaps` replace the
// re-snap of each leg's stops.
//
// Distances: `legMeters` is a stretch's length (0 on point rows);
// `totalMeters` is the distance driven when the row is reached. Totals:
// `meters`/`seconds` are the legs' (the router's), `gallons` = miles / mpg,
// `fuelCost` = gallons × price.

import { atIndex, must } from "./must.ts";
import {
  haversineMeters,
  isFerry,
  limitedAccess,
  type Network,
  type RouteKind,
} from "./network.ts";
import { pathPieces, snap, type PathPiece, type PathResult, type Snap } from "./router.ts";
import type { ResolvedStop, TripSettings } from "./trip.ts";
import { VARIANT_SPOKEN } from "./tiger/names.ts";

export type StepKind =
  | "depart"
  | "continue"
  | "bear"
  | "turn"
  | "sharp"
  | "exit"
  | "merge"
  | "ferry"
  | "state"
  | "stop"
  | "overnight"
  | "arrive";

export type Compass8 = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

/** A road as data: `number` from a numeric name (or alt); shields.ts makes the text. */
export interface RoadRef {
  kind: RouteKind;
  number?: string;
  name: string;
}

export interface Step {
  kind: StepKind;
  side?: "left" | "right";
  road?: RoadRef;
  toward?: string;
  near?: string;
  state?: string;
  heading: Compass8;
  legMeters: number;
  totalMeters: number;
  /** Local clock, epoch ms. */
  clock: number;
  path: [number, number][];
}

/** A town the route passes (within `scale.passMeters`), at its closest approach. */
export interface Pass {
  name: string;
  state: string;
  meters: number;
}

export interface Itinerary {
  steps: Step[];
  /** Towns passed, in route order (see the header). */
  passes: Pass[];
  meters: number;
  seconds: number;
  days: number;
  states: string[];
  gallons: number;
  fuelCost: number;
  /** The route returns to its start (set by the plan for a whole round trip). */
  roundTrip?: boolean;
}

/** A state outline from us.json. */
export interface StateRing {
  name: string;
  rings: [number, number][][];
}

/** A city from us.json. */
export interface City {
  name: string;
  state: string;
  lon: number;
  lat: number;
}

export interface ItineraryContext {
  states: StateRing[];
  cities: City[];
  trip: TripSettings;
  /** Epoch ms of local midnight of the departure day. */
  departDate: number;
  /** Distance constants (default `NE_SCALE`). */
  scale?: ItineraryScale;
  /** Where state rows come from: the outlines (default) or each road's `state`. */
  stateSource?: "rings" | "roads";
}

/** The distance constants an itinerary is built with (the data's resolution). */
export interface ItineraryScale {
  hopMeters: number;
  hereMeters: number;
  bearingWindowMeters: number;
  towardMeters: number;
  passMeters: number;
  stateHoldMeters: number;
}

/** Natural Earth's 1:10m lines: positions good to a few hundred metres. */
export const NE_SCALE: ItineraryScale = {
  hopMeters: 2_000,
  hereMeters: 2_000,
  bearingWindowMeters: 2_000,
  towardMeters: 20_000,
  passMeters: 10_000,
  stateHoldMeters: 1_000,
};

/** TIGER chains: street-level geometry (ruling 7). */
export const TIGER_SCALE: ItineraryScale = {
  hopMeters: 100,
  hereMeters: 200,
  bearingWindowMeters: 150,
  towardMeters: 20_000,
  passMeters: 3_000,
  stateHoldMeters: 100,
};

/** A "toward" city's centre lies within this many degrees of the row's bearing. */
export const TOWARD_DEGREES = 45;

/** Turn-angle limits, degrees: ≤ continue, ≤ bear, ≤ turn; more is sharp. */
export const VERB_DEGREES = { continue: 20, bear: 60, turn: 135 } as const;

const MI = 1609.344;
const RAD = Math.PI / 180;
const COMPASS: Compass8[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** Initial great-circle bearing from a to b, degrees clockwise from north, [0, 360). */
export function bearingDeg(a: [number, number], b: [number, number]): number {
  const la1 = a[1] * RAD;
  const la2 = b[1] * RAD;
  const dl = (b[0] - a[0]) * RAD;
  const y = Math.sin(dl) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** The 8-point compass sector of a bearing (each 45° wide, N centred on 0°). */
export function compass8(bearing: number): Compass8 {
  const b = ((bearing % 360) + 360) % 360;
  return atIndex(COMPASS, Math.floor((b + 22.5) / 45) % 8);
}

function clean(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

function lineMeters(line: [number, number][]): number {
  let m = 0;
  for (let k = 1; k < line.length; k++)
    m += haversineMeters(
      atIndex(line, k - 1)[0],
      atIndex(line, k - 1)[1],
      atIndex(line, k)[0],
      atIndex(line, k)[1],
    );
  return m;
}

/** The point `m` metres along a line (clamped to its ends). */
function pointAlong(line: [number, number][], m: number): [number, number] {
  let left = m;
  for (let k = 1; k < line.length; k++) {
    const a = atIndex(line, k - 1);
    const b = atIndex(line, k);
    const d = haversineMeters(a[0], a[1], b[0], b[1]);
    if (left <= d) {
      const u = d === 0 ? 0 : left / d;
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    }
    left -= d;
  }
  return atIndex(line, line.length - 1);
}

function reversed(line: [number, number][]): [number, number][] {
  return line.slice().reverse();
}

/** Bearing of a line's first `window` metres (start to the point there). */
function bearingOut(line: [number, number][], window: number): number {
  const len = lineMeters(line);
  return bearingDeg(atIndex(line, 0), pointAlong(line, Math.min(len, window)));
}

/** Bearing of a line's last `window` metres (the point there to the end). */
function bearingIn(line: [number, number][], window: number): number {
  const back = reversed(line);
  const len = lineMeters(back);
  return bearingDeg(pointAlong(back, Math.min(len, window)), atIndex(back, 0));
}

function append(out: [number, number][], pts: [number, number][]): void {
  for (const q of pts) {
    const l = out[out.length - 1];
    if (!l || l[0] !== q[0] || l[1] !== q[1]) out.push(q);
  }
}

// ---------------------------------------------------------------- points in states

export function inRings(rings: [number, number][][], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = atIndex(ring, i);
      const b = atIndex(ring, j);
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
  return inside;
}

interface StateBox {
  name: string;
  rings: [number, number][][];
  box: [number, number, number, number];
}

function stateBoxes(states: StateRing[]): StateBox[] {
  return states.map((s) => {
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of s.rings)
      for (const [x, y] of r) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
    return { name: s.name, rings: s.rings, box };
  });
}

/** Index of the state containing (x, y), or -1. */
function stateAt(boxes: StateBox[], x: number, y: number): number {
  for (let i = 0; i < boxes.length; i++) {
    const s = atIndex(boxes, i);
    if (x < s.box[0] || x > s.box[2] || y < s.box[1] || y > s.box[3]) continue;
    if (inRings(s.rings, x, y)) return i;
  }
  return -1;
}

interface Run {
  state: number;
  /** Metres along the route where the run begins. */
  at: number;
  pt: [number, number];
}

/** The route's state runs (see the header), each a crossing but the first. */
function stateRuns(
  boxes: StateBox[],
  line: [number, number][],
  cum: number[],
  hold: number,
): Run[] {
  const raw: Run[] = [];
  const push = (state: number, at: number, pt: [number, number]) => {
    if (raw.length === 0 || atIndex(raw, raw.length - 1).state !== state)
      raw.push({ state, at, pt });
  };
  const lerp = (a: [number, number], b: [number, number], t: number): [number, number] => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];
  let prev = stateAt(boxes, atIndex(line, 0)[0], atIndex(line, 0)[1]);
  push(prev, 0, atIndex(line, 0));
  for (let k = 1; k < line.length; k++) {
    const a = atIndex(line, k - 1);
    const b = atIndex(line, k);
    const end = stateAt(boxes, b[0], b[1]);
    // Walk the segment's changes in order: bisect for where `prev` ends.
    let t0 = 0;
    let guard = 0;
    while (prev !== end && guard++ < 8) {
      let lo = t0;
      let hi = 1;
      for (let it = 0; it < 40; it++) {
        const mid = (lo + hi) / 2;
        const p = lerp(a, b, mid);
        if (stateAt(boxes, p[0], p[1]) === prev) lo = mid;
        else hi = mid;
      }
      const pt = lerp(a, b, hi);
      const s = stateAt(boxes, pt[0], pt[1]);
      push(s, atIndex(cum, k - 1) + (atIndex(cum, k) - atIndex(cum, k - 1)) * hi, pt);
      prev = s;
      t0 = hi;
    }
    if (prev !== end) push(end, atIndex(cum, k), b);
    prev = end;
  }
  return settleRuns(raw, hold);
}

/** Unknown (< 0) is not a state: drop it, then merge equal neighbours. */
function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs)
    if (out.length === 0 || atIndex(out, out.length - 1).state !== r.state) out.push(r);
  return out;
}

function settleRuns(raw: Run[], hold: number): Run[] {
  const merge = mergeRuns;
  let runs = merge(raw.filter((r) => r.state >= 0));
  // Short runs the route leaves again do not count. Shortest first, so an
  // oscillation collapses from its smallest wiggle outwards.
  for (;;) {
    let drop = -1;
    let dropLen = hold;
    for (let i = 1; i < runs.length - 1; i++) {
      const len = atIndex(runs, i + 1).at - atIndex(runs, i).at;
      if (len < dropLen) {
        dropLen = len;
        drop = i;
      }
    }
    if (drop < 0) break;
    runs = merge(runs.filter((_, i) => i !== drop));
  }
  return runs;
}

// ---------------------------------------------------------------- cities

interface CityEvent {
  /** Metres along the route of the closest approach to the city's centre. */
  at: number;
  name: string;
  state: string;
  lon: number;
  lat: number;
  /** How far the route comes from the centre, metres. */
  dist: number;
}

/**
 * Each pass of the route within `toward` metres of a city, placed where the
 * route comes closest to the city's centre (the centre projected onto the
 * route), so a row inside a city's radius with its centre still ahead is
 * "toward" it.
 */
function cityEvents(
  cities: City[],
  line: [number, number][],
  cum: number[],
  toward: number,
): CityEvent[] {
  const events: CityEvent[] = [];
  const pad = toward / 111_000 + 0.01;
  // Segments by grid cell (their bounding boxes): a city looks only at the
  // segments in the cells its padded box covers, in order. Every other
  // segment fails the box test below, which only ends a pass (`close`), so
  // a gap in the candidates ends one too. A national route against every
  // town was ~12 s (Task 18b).
  const CELL = 0.1;
  const cell = (x: number) => Math.floor(x / CELL);
  const grid = new Map<number, number[]>();
  const cellKey = (cx: number, cy: number) => cx * 4096 + cy;
  for (let k = 1; k < line.length; k++) {
    const a = atIndex(line, k - 1);
    const b = atIndex(line, k);
    for (let cx = cell(Math.min(a[0], b[0])); cx <= cell(Math.max(a[0], b[0])); cx++)
      for (let cy = cell(Math.min(a[1], b[1])); cy <= cell(Math.max(a[1], b[1])); cy++) {
        const list = grid.get(cellKey(cx, cy));
        if (list) list.push(k);
        else grid.set(cellKey(cx, cy), [k]);
      }
  }
  let near = new Int32Array(1024);
  for (const c of cities) {
    const kx = Math.cos(c.lat * RAD);
    let best = Infinity;
    let bestAt = 0;
    const close = () => {
      if (best <= toward)
        events.push({
          at: bestAt,
          name: clean(c.name),
          state: c.state,
          lon: c.lon,
          lat: c.lat,
          dist: best,
        });
      best = Infinity;
    };
    // The candidates, sorted and without repeats, in one reused buffer.
    let n = 0;
    const px = pad / kx;
    for (let cx = cell(c.lon - px); cx <= cell(c.lon + px); cx++)
      for (let cy = cell(c.lat - pad); cy <= cell(c.lat + pad); cy++) {
        const list = grid.get(cellKey(cx, cy));
        if (!list) continue;
        if (n + list.length > near.length) {
          const grown = new Int32Array(Math.max(2 * near.length, n + list.length));
          grown.set(near.subarray(0, n));
          near = grown;
        }
        for (const k of list) near[n++] = k;
      }
    if (n === 0) continue;
    const ks = near.subarray(0, n).sort();
    let last = -1;
    for (let j = 0; j < n; j++) {
      const k = atIndex(ks, j);
      if (k === last) continue;
      if (k !== last + 1) close();
      last = k;
      const a = atIndex(line, k - 1);
      const b = atIndex(line, k);
      if (
        Math.min(a[1], b[1]) > c.lat + pad ||
        Math.max(a[1], b[1]) < c.lat - pad ||
        Math.min(a[0], b[0]) > c.lon + pad / kx ||
        Math.max(a[0], b[0]) < c.lon - pad / kx
      ) {
        close();
        continue;
      }
      const ax = (a[0] - c.lon) * kx;
      const ay = a[1] - c.lat;
      const vx = (b[0] - a[0]) * kx;
      const vy = b[1] - a[1];
      const l2 = vx * vx + vy * vy;
      const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * vx + ay * vy) / l2));
      const d = haversineMeters(a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, c.lon, c.lat);
      if (d > toward) {
        close();
        continue;
      }
      if (d < best) {
        best = d;
        bestAt = atIndex(cum, k - 1) + (atIndex(cum, k) - atIndex(cum, k - 1)) * u;
      }
    }
    close();
  }
  return events.sort((x, y) => x.at - y.at);
}

function nearestCity(cities: City[], p: [number, number]): string | undefined {
  let best: City | undefined;
  let bestD = Infinity;
  for (const c of cities) {
    const d = haversineMeters(p[0], p[1], c.lon, c.lat);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best && clean(best.name);
}

// ---------------------------------------------------------------- stretches

interface Stretch {
  /** Road identity: the chosen route key, else kind + name, or the road index when unnamed. */
  key: string;
  /** Index of the stretch's first named road in `net.roads`. */
  road: number;
  pieces: PathPiece[];
  /** Index (into `pieces`) of the first named piece: connectors before it lead in. */
  firstNamed: number;
  /** A ramp lies between this stretch and the one before it. */
  viaRamp: boolean;
  /** A ferry crossing. */
  ferry: boolean;
}

function roadKey(net: Network, road: number): string {
  const r = atIndex(net.roads, road);
  const key = r.identity ? `id:${r.identity}` : r.name ? `${r.lvl}:${r.name}` : `#${String(road)}`;
  return isFerry(r) ? `ferry:${key}` : key;
}

function stretchesOf(net: Network, pieces: PathPiece[], hop: number): Stretch[] {
  const out: Stretch[] = [];
  let lead: PathPiece[] = [];
  let leadRamp = false;
  for (const p of pieces) {
    // A stop exactly on a node starts (or ends) with none of an edge: nothing to drive.
    if (p.meters === 0) continue;
    const e = atIndex(net.edges, p.edge);
    if (e.connector || atIndex(net.roads, e.road).ramp) {
      lead.push(p);
      if (atIndex(net.roads, e.road).ramp) leadRamp = true;
      continue;
    }
    const key = roadKey(net, e.road);
    const cur = out[out.length - 1];
    if (cur && cur.key === key) {
      cur.pieces.push(...lead, p);
      cur.viaRamp ||= leadRamp;
    } else
      out.push({
        key,
        road: e.road,
        pieces: [...lead, p],
        firstNamed: lead.length,
        viaRamp: leadRamp,
        ferry: isFerry(atIndex(net.roads, e.road)),
      });
    lead = [];
    leadRamp = false;
  }
  if (lead.length > 0) {
    const cur = out[out.length - 1];
    if (!cur) throw new Error("atlas itinerary: a leg of connectors only");
    cur.pieces.push(...lead);
  }
  // Fold short hops between two stretches of one road.
  const meters = (s: Stretch) => s.pieces.reduce((m, p) => m + p.meters, 0);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 1; i + 1 < out.length; i++) {
      const [a, h, b] = [atIndex(out, i - 1), atIndex(out, i), atIndex(out, i + 1)];
      if (a.key === b.key && !h.ferry && meters(h) < hop) {
        a.pieces.push(...h.pieces, ...b.pieces);
        a.viaRamp ||= h.viaRamp || b.viaRamp;
        out.splice(i, 2);
        changed = true;
        break;
      }
    }
  }
  return out;
}

const ROUTE_NUMBER = new RegExp(
  String.raw`^(?:\d+[A-Z]?|S-\d+(?:-\d+)?)(?: (?:${Object.keys(VARIANT_SPOKEN).join("|")}))?$`,
);

export function roadRef(net: Network, road: number): RoadRef {
  return refOf(atIndex(net.roads, road));
}

/** A road's RoadRef from its names and level (a NetRoad's, a TileChain's road). */
export function refOf(r: { name: string; alt?: string; lvl: RouteKind }): RoadRef {
  // A TIGER variant route keeps its own number: "17 Alt", "1 Bus" (names.ts
  // routeLabel); South Carolina's secondary roads are "S-10-123".
  const numeric = (s: string | undefined) => (s && ROUTE_NUMBER.test(s) ? s : undefined);
  const number = numeric(r.name) ?? numeric(r.alt);
  return number ? { kind: r.lvl, number, name: r.name } : { kind: r.lvl, name: r.name };
}

/**
 * A stretch's road: its first road's, except that a route its first road
 * files under the bare number ("9") takes the street name its other chains
 * file it under, the one driven farthest (TIGER's CT 9 is "State Hwy 9" on
 * some chains and "Chester Bowles Hwy" with alternate 9 on others: one row,
 * "CT 9 Chester Bowles Hwy").
 */
function stretchRef(net: Network, st: Stretch): RoadRef {
  const ref = roadRef(net, st.road);
  if (!ref.number || ref.name !== ref.number) return ref;
  const by = new Map<string, number>();
  for (const p of st.pieces) {
    const e = atIndex(net.edges, p.edge);
    if (e.connector || atIndex(net.roads, e.road).ramp) continue;
    const r = roadRef(net, e.road);
    if (r.kind === ref.kind && r.number === ref.number && r.name !== r.number)
      by.set(r.name, (by.get(r.name) ?? 0) + p.meters);
  }
  let best: string | null = null;
  for (const [name, m] of by)
    if (best === null || m > must(by.get(best), "by.get(best)")) best = name;
  return best === null ? ref : { ...ref, name: best };
}

// ---------------------------------------------------------------- build

/** A row before clocks: where along the route it stands, in metres and driving seconds. */
interface Row {
  step: Omit<Step, "clock">;
  secs: number;
}

/** The trip as Itinerary panel rows (see the header for every rule). */
export function buildItinerary(
  net: Network,
  legs: PathResult[],
  stops: ResolvedStop[],
  ctx: ItineraryContext,
  snaps?: [Snap, Snap][],
): Itinerary {
  const scale = ctx.scale ?? NE_SCALE;
  if (stops.length !== legs.length + 1)
    throw new Error("atlas itinerary: need one more stop than legs");

  // The whole route as pieces, with each piece's start in metres and seconds.
  interface Placed {
    piece: PathPiece;
    leg: number;
    m0: number;
    s0: number;
  }
  const placed: Placed[] = [];
  const placedOf = new Map<PathPiece, Placed>();
  const legPieces: PathPiece[][] = [];
  const legStart: { m: number; s: number }[] = [];
  let m = 0;
  let s = 0;
  for (let i = 0; i < legs.length; i++) {
    legStart.push({ m, s });
    const a = snaps?.[i]?.[0] ?? snap(net, atIndex(stops, i).lon, atIndex(stops, i).lat);
    const b = snaps?.[i]?.[1] ?? snap(net, atIndex(stops, i + 1).lon, atIndex(stops, i + 1).lat);
    if (!a || !b) throw new Error("atlas itinerary: a stop does not snap");
    const pieces = pathPieces(net, a, b, atIndex(legs, i));
    legPieces.push(pieces);
    for (const p of pieces) {
      const pl = { piece: p, leg: i, m0: m, s0: s };
      placed.push(pl);
      placedOf.set(p, pl);
      m += p.meters;
      s += p.penalty + p.seconds;
    }
  }
  legStart.push({ m, s });

  // The route's line with cumulative metres (scaled per piece to the router's metres).
  const line: [number, number][] = [];
  const cum: number[] = [];
  placed.forEach((pl) => {
    const geo = pl.piece.line;
    const len = lineMeters(geo);
    const k0 = len === 0 ? 0 : pl.piece.meters / len;
    let along = 0;
    for (let k = 0; k < geo.length; k++) {
      if (k > 0)
        along += haversineMeters(
          atIndex(geo, k - 1)[0],
          atIndex(geo, k - 1)[1],
          atIndex(geo, k)[0],
          atIndex(geo, k)[1],
        );
      const q = atIndex(geo, k);
      const l = line[line.length - 1];
      if (l && l[0] === q[0] && l[1] === q[1]) continue;
      line.push(q);
      cum.push(pl.m0 + along * k0);
    }
  });

  /** Driving seconds when `at` metres along the route are reached (a piece's
   *  change penalty is spent once the piece is entered, so a turn row's clock
   *  is the arrival at the turn). */
  const secsAt = (at: number): number => {
    let lo = 0;
    let hi = placed.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (atIndex(placed, mid).m0 <= at) lo = mid;
      else hi = mid - 1;
    }
    const pl = placed[lo];
    if (!pl) return 0;
    const f = pl.piece.meters === 0 ? 0 : Math.min(1, (at - pl.m0) / pl.piece.meters);
    return at > pl.m0 ? pl.s0 + pl.piece.penalty + f * pl.piece.seconds : pl.s0;
  };
  /** Bearing of the route at `at` metres (over a short window either side). */
  const bearingAt = (at: number): number => {
    const i = Math.max(0, cum.findIndex((c) => c > at) - 1);
    const a = line[Math.min(i, line.length - 2)] ?? atIndex(line, 0);
    const b = line[Math.min(i + 1, line.length - 1)] ?? atIndex(line, 0);
    return bearingDeg(a, b);
  };

  const events = cityEvents(ctx.cities, line, cum, scale.towardMeters);
  /** The first city whose centre is ahead of `at` on this leg; a city whose
   *  centre is within `scale.hereMeters` of `here` (or of `stop`) is where the row
   *  is, not ahead. */
  const towardAt = (
    at: number,
    leg: number,
    here: [number, number],
    bearing: number,
    stop?: ResolvedStop,
  ): string => {
    const end = atIndex(legStart, leg + 1).m;
    const inFront = (ev: CityEvent) => {
      const d = Math.abs(((bearingDeg(here, [ev.lon, ev.lat]) - bearing + 540) % 360) - 180);
      return d <= TOWARD_DEGREES;
    };
    const e = events.find(
      (ev) =>
        ev.at > at &&
        ev.at <= end &&
        inFront(ev) &&
        haversineMeters(here[0], here[1], ev.lon, ev.lat) > scale.hereMeters &&
        (!stop || haversineMeters(stop.lon, stop.lat, ev.lon, ev.lat) > scale.hereMeters),
    );
    return e ? e.name : clean(atIndex(stops, leg + 1).label);
  };

  const rows: Row[] = [];
  // Instruction rows, leg by leg, with stop rows between.
  for (let i = 0; i < legs.length; i++) {
    const stretches = stretchesOf(net, atIndex(legPieces, i), scale.hopMeters);
    let at = atIndex(legStart, i).m;
    let prevLine: [number, number][] | null = null;
    let prevLimited = false;
    for (let k = 0; k < stretches.length; k++) {
      const st = atIndex(stretches, k);
      const path: [number, number][] = [];
      for (const p of st.pieces) append(path, p.line);
      const named: [number, number][] = [];
      for (const p of st.pieces.slice(st.firstNamed)) append(named, p.line);
      const legMeters = st.pieces.reduce((sum, p) => sum + p.meters, 0);
      const limited = limitedAccess(atIndex(net.roads, st.road));
      const step: Omit<Step, "clock"> = {
        kind: "depart",
        road: stretchRef(net, st),
        toward: towardAt(
          at,
          i,
          atIndex(path, 0),
          bearingDeg(atIndex(path, 0), atIndex(path, path.length - 1)),
          k === 0 ? stops[i] : undefined,
        ),
        heading: compass8(bearingDeg(atIndex(path, 0), atIndex(path, path.length - 1))),
        legMeters,
        totalMeters: at,
        path,
      };
      if (st.ferry) {
        // The crossing's own name when it has one ("Glastonbury-Rocky Hill
        // Ferry"), never the route it carries.
        const name = clean(atIndex(net.roads, st.road).name);
        if (/ferry/i.test(name)) step.road = { kind: atIndex(net.roads, st.road).lvl, name };
        else delete step.road;
      }
      if (k === 0) step.near = clean(atIndex(stops, i).label);
      else if (st.ferry) step.kind = "ferry";
      else {
        let angle =
          bearingOut(named, scale.bearingWindowMeters) -
          bearingIn(must(prevLine, "prevLine"), scale.bearingWindowMeters);
        angle = ((angle + 540) % 360) - 180;
        const abs = Math.abs(angle);
        if (st.viaRamp && prevLimited) step.kind = "exit";
        else if (st.viaRamp && limited) step.kind = "merge";
        else if (prevLimited && !limited) step.kind = "exit";
        else if (!prevLimited && limited) step.kind = "merge";
        else if (abs <= VERB_DEGREES.continue) step.kind = "continue";
        else if (abs <= VERB_DEGREES.bear) step.kind = "bear";
        else if (abs <= VERB_DEGREES.turn) step.kind = "turn";
        else step.kind = "sharp";
        if (abs > VERB_DEGREES.continue) step.side = angle > 0 ? "right" : "left";
      }
      // The turn's clock is the driving time where the stretch's first piece
      // starts, read off that piece: `secsAt(at)` would compare `at` (summed
      // per stretch) with the pieces' starts (summed per piece), and an ulp
      // past one charged the next road's change penalty before the turn.
      rows.push({ step, secs: must(placedOf.get(atIndex(st.pieces, 0)), "placed piece").s0 });
      at += legMeters;
      prevLine = path;
      prevLimited = limited;
    }
    const end = atIndex(legStart, i + 1).m;
    const stop = atIndex(stops, i + 1);
    const last = i === legs.length - 1;
    const lastStep = rows[rows.length - 1]?.step;
    rows.push({
      step: {
        kind: last ? "arrive" : "stop",
        near: clean(stop.label),
        heading: lastStep?.heading ?? "N",
        legMeters: 0,
        totalMeters: end,
        path: [[stop.lon, stop.lat]],
      },
      secs: atIndex(legStart, i + 1).s,
    });
  }
  if (legs.length === 0 && stops.length === 1)
    rows.push({
      step: {
        kind: "arrive",
        near: clean(atIndex(stops, 0).label),
        heading: "N",
        legMeters: 0,
        totalMeters: 0,
        path: [[atIndex(stops, 0).lon, atIndex(stops, 0).lat]],
      },
      secs: 0,
    });

  // State rows, placed among the others by distance (after a row at the same point).
  let stateNames: string[] = ctx.states.map((st) => st.name);
  let runs: Run[] = [];
  if (ctx.stateSource === "roads") {
    // Each piece's state is its road's; a road on a state line has none and
    // keeps the previous state.
    const names: string[] = [];
    const raw: Run[] = [];
    for (const pl of placed) {
      const nm = atIndex(net.roads, atIndex(net.edges, pl.piece.edge).road).state;
      if (nm === undefined) continue;
      let idx = names.indexOf(nm);
      if (idx < 0) idx = names.push(nm) - 1;
      if (raw.length === 0 || atIndex(raw, raw.length - 1).state !== idx)
        raw.push({ state: idx, at: pl.m0, pt: atIndex(pl.piece.line, 0) });
    }
    stateNames = names;
    runs = settleRuns(raw, scale.stateHoldMeters);
  } else if (line.length > 0)
    runs = stateRuns(stateBoxes(ctx.states), line, cum, scale.stateHoldMeters);
  const states: string[] = [];
  for (const r of runs) {
    const name = atIndex(stateNames, r.state);
    if (!states.includes(name)) states.push(name);
  }
  for (const r of runs.slice(1)) {
    let legIdx = 0;
    while (legIdx + 1 < legs.length && atIndex(legStart, legIdx + 1).m <= r.at) legIdx++;
    let idx = rows.findIndex((row) => row.step.totalMeters > r.at);
    if (idx < 0) idx = rows.length - 1; // before the arrive row
    // The road in force: the last instruction row before this point.
    let road: RoadRef | undefined;
    for (let j = idx - 1; j >= 0; j--)
      if (atIndex(rows, j).step.road) {
        road = atIndex(rows, j).step.road;
        break;
      }
    rows.splice(idx, 0, {
      step: {
        kind: "state",
        state: atIndex(stateNames, r.state),
        ...(road ? { road } : {}),
        toward: towardAt(r.at, legIdx, r.pt, bearingAt(r.at)),
        heading: compass8(bearingAt(r.at)),
        legMeters: 0,
        totalMeters: r.at,
        path: [r.pt],
      },
      secs: secsAt(r.at),
    });
  }

  // Overnights: split the route where each day's driving reaches hoursPerDay.
  const limit = ctx.trip.hoursPerDay * 3600;
  const total = atIndex(legStart, legs.length).s;
  /** Where driving time `t` is reached: metres along and the seconds there (a
   *  time inside a change penalty is placed before the penalty). */
  const reach = (t: number): { at: number; secs: number } => {
    let lo = 0;
    let hi = placed.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (atIndex(placed, mid).s0 <= t) lo = mid;
      else hi = mid - 1;
    }
    const pl = atIndex(placed, lo);
    if (t <= pl.s0 + pl.piece.penalty) return { at: pl.m0, secs: pl.s0 };
    const f =
      pl.piece.seconds === 0 ? 1 : Math.min(1, (t - pl.s0 - pl.piece.penalty) / pl.piece.seconds);
    return { at: pl.m0 + f * pl.piece.meters, secs: t };
  };
  const pointAt = (at: number): [number, number] => {
    const k = cum.findIndex((c) => c >= at);
    if (k <= 0) return k === 0 ? atIndex(line, 0) : atIndex(line, line.length - 1);
    const span = atIndex(cum, k) - atIndex(cum, k - 1);
    const u = span === 0 ? 0 : (at - atIndex(cum, k - 1)) / span;
    const a = atIndex(line, k - 1);
    const b = atIndex(line, k);
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  };
  const lineBetween = (from: number, to: number): [number, number][] => {
    const out: [number, number][] = [pointAt(from)];
    for (let k = 0; k < line.length; k++)
      if (atIndex(cum, k) > from && atIndex(cum, k) < to) append(out, [atIndex(line, k)]);
    append(out, [pointAt(to)]);
    return out.length > 1 ? out : [atIndex(out, 0), atIndex(out, 0)];
  };
  const instruction = (row: Row) =>
    !["state", "stop", "arrive", "overnight"].includes(row.step.kind);
  const EPS = 1e-6;
  if (legs.length > 0 && limit > 0) {
    for (let from = 0; from + limit < total; ) {
      const night = reach(from + limit);
      if (night.secs <= from) break;
      from = night.secs;
      const pt = pointAt(night.at);
      const near = nearestCity(ctx.cities, pt);
      let leg = 0;
      while (leg + 1 < legs.length && atIndex(legStart, leg + 1).m <= night.at) leg++;
      // Rows at this point that end the day's last step come first (a stop),
      // then the overnight, then everything after it.
      let idx = rows.findIndex(
        (r) =>
          r.step.totalMeters > night.at + EPS ||
          (Math.abs(r.step.totalMeters - night.at) <= EPS && r.step.kind !== "stop"),
      );
      if (idx < 0) idx = rows.length;
      let j = idx - 1;
      while (j >= 0 && !instruction(atIndex(rows, j))) j--;
      const covering = j >= 0 ? atIndex(rows, j) : undefined;
      const inserted: Row[] = [];
      const heading = covering?.step.heading ?? atIndex(rows, Math.max(0, idx - 1)).step.heading;
      inserted.push({
        step: {
          kind: "overnight",
          ...(near ? { near } : {}),
          heading,
          legMeters: 0,
          totalMeters: night.at,
          path: [pt],
        },
        secs: night.secs,
      });
      // Inside a step: it stops here and continues next day from this point.
      if (covering) {
        const start = covering.step.totalMeters;
        const end = start + covering.step.legMeters;
        if (night.at > start + EPS && night.at < end - EPS) {
          const before = lineBetween(start, night.at);
          const after = lineBetween(night.at, end);
          covering.step.legMeters = night.at - start;
          covering.step.path = before;
          covering.step.heading = compass8(
            bearingDeg(atIndex(before, 0), atIndex(before, before.length - 1)),
          );
          atIndex(inserted, 0).step.heading = covering.step.heading;
          inserted.push({
            step: {
              kind: "depart",
              ...(covering.step.road ? { road: covering.step.road } : {}),
              ...(near ? { near } : {}),
              toward: towardAt(
                night.at,
                leg,
                pt,
                bearingDeg(atIndex(after, 0), atIndex(after, after.length - 1)),
              ),
              heading: compass8(bearingDeg(atIndex(after, 0), atIndex(after, after.length - 1))),
              legMeters: end - night.at,
              totalMeters: night.at,
              path: after,
            },
            secs: night.secs,
          });
        }
      }
      rows.splice(idx, 0, ...inserted);
    }
  }

  // Clocks: each day starts at the departure time; a row is its day's start
  // plus the driving time since the day began.
  const dayStart = (day: number): number => {
    const d = new Date(ctx.departDate);
    d.setDate(d.getDate() + day);
    d.setHours(ctx.trip.departHour, ctx.trip.departMinute, 0, 0);
    return d.getTime();
  };
  const steps: Step[] = [];
  let day = 0;
  let dayFrom = 0;
  for (const row of rows) {
    steps.push({ ...row.step, clock: dayStart(day) + (row.secs - dayFrom) * 1000 });
    if (row.step.kind === "overnight") {
      day++;
      dayFrom = row.secs;
    }
  }

  const meters = legs.reduce((sum, l) => sum + l.meters, 0);
  const seconds = legs.reduce((sum, l) => sum + l.seconds, 0);
  const gallons = meters / MI / ctx.trip.mpg;
  const passes = events
    .filter((e) => e.dist <= scale.passMeters)
    .map((e) => ({ name: e.name, state: e.state, meters: e.at }));
  return {
    steps,
    passes,
    meters,
    seconds,
    days: day + 1,
    states,
    gallons,
    fuelCost: gallons * ctx.trip.fuelPrice,
  };
}
