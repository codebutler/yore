// What the routing worker does with a request, as pure functions over a built
// network: snap the stops, route each leg, build the itinerary (and, for
// Optimize, the pairwise-time matrix). Headless and bun-tested; the worker
// (route-worker.ts) only loads the data and answers messages.
import { atIndex } from "./must.ts";
import {
  buildItinerary,
  type City,
  type Itinerary,
  type ItineraryContext,
  type StateRing,
} from "./itinerary.ts";
import { STREET_FILE_EDITIONS, editionRoutes } from "./editions.ts";
import type { Network } from "./network.ts";
import type { Survey } from "./catalog.ts";
import type { RouteRun } from "./route-runs.ts";
import { route, snap, type PathResult, type RouteOptions } from "./router.ts";
import type { ResolvedStop, TripSettings } from "./trip.ts";

export interface PlanRequest {
  /** The edition shown in Layers. Detailed routes on its own roads once the
   *  worker has them; every other edition falls back to base (`editionUsed`). */
  edition: string;
  stops: { lon: number; lat: number; label?: string }[];
  options: RouteOptions;
  trip: TripSettings;
  roundTrip: boolean;
  /** Epoch ms of local midnight of the departure day. */
  departDate: number;
}

export interface PlanResult {
  itinerary: Itinerary;
  /** Index of the first leg with no route; `itinerary` covers the legs before it. */
  failedLeg?: number;
  /**
   * Why `failedLeg` has no route (TIGER editions): `unroutable` — a stop's
   * piece of the map reaches nothing else, so no route exists; `budget` —
   * none was found within `miles` of the stops ("No route found within N
   * mi"). Absent on the Natural Earth editions, whose whole map is searched.
   */
  failure?: { reason: "unroutable" } | { reason: "budget"; miles: number };
  /**
   * Indexes of the legs routed by main roads only (TIGER editions: the exact
   * search would read more of the disc than a leg may), for both objectives —
   * shown as "Quickest/Shortest by main roads (long trip)". Absent when none.
   */
  approximateLegs?: number[];
  editionUsed: string;
  /**
   * The roads the route drives, one run per stretch of one road (TIGER
   * editions; route-runs.ts): what Compare and Play match against another
   * edition's chains. Absent on the Natural Earth editions.
   */
  runs?: RouteRun[];
}

/** One year of a Changes request: the plan's edition, year, survey and runs. */
export interface ChangesSide {
  edition: string;
  year: number;
  survey: Survey;
  runs: RouteRun[];
}

/** Compare's (and Play's) question to the route worker: what changed between two years' routes. */
export interface ChangesRequest {
  shown: ChangesSide;
  other: ChangesSide;
}

/** Answer for a request a newer one replaced. */
export interface Superseded {
  superseded: true;
}

export interface PlanData {
  states: StateRing[];
  cities: City[];
}

export const EMPTY_ITINERARY: Itinerary = {
  steps: [],
  passes: [],
  meters: 0,
  seconds: 0,
  days: 0,
  states: [],
  gallons: 0,
  fuelCost: 0,
};

/** The editions with routing roads of their own: Natural Earth's, and the
 *  TIGER editions whose discs carry routing data (`meta.routing`). */
export const ROUTING_EDITIONS: readonly string[] = [
  "base",
  "atlas-data",
  ...STREET_FILE_EDITIONS.filter(editionRoutes),
];

/**
 * The edition the worker actually routes on: an edition with roads of its
 * own once they are loaded (`loaded`), else the built-in highways (a disc
 * built before directions has none to send).
 */
export function editionFor(requested: string, loaded: (edition: string) => boolean): string {
  return requested !== "base" && ROUTING_EDITIONS.includes(requested) && loaded(requested)
    ? requested
    : "base";
}

/** `editionUsed` names the network `net` was built from (`editionFor`). */
export function planRoute(
  net: Network,
  data: PlanData,
  req: PlanRequest,
  editionUsed = "base",
): PlanResult {
  const stops: ResolvedStop[] = req.stops.map((s, i) => ({
    lon: s.lon,
    lat: s.lat,
    label: s.label ?? `Stop ${String(i + 1)}`,
  }));
  if (req.roundTrip && stops.length >= 2) stops.push(atIndex(stops, 0));
  const legs: PathResult[] = [];
  let failedLeg: number | undefined;
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = snap(net, atIndex(stops, i).lon, atIndex(stops, i).lat);
    const b = snap(net, atIndex(stops, i + 1).lon, atIndex(stops, i + 1).lat);
    const res = a && b ? route(net, a, b, req.options) : null;
    if (!res) {
      failedLeg = i;
      break;
    }
    legs.push(res);
  }
  const ctx: ItineraryContext = {
    states: data.states,
    cities: data.cities,
    trip: req.trip,
    departDate: req.departDate,
  };
  const itinerary = legs.length
    ? buildItinerary(net, legs, stops.slice(0, legs.length + 1), ctx)
    : EMPTY_ITINERARY;
  return failedLeg === undefined
    ? {
        itinerary:
          req.roundTrip && legs.length >= 2 ? { ...itinerary, roundTrip: true } : itinerary,
        editionUsed,
      }
    : { itinerary, failedLeg, editionUsed };
}

/** What Optimize avoids (the route options it times with; the objective is always Quickest). */
export interface AvoidOptions {
  avoidTolls: boolean;
  avoidFerries: boolean;
}

export const NO_AVOID: AvoidOptions = { avoidTolls: false, avoidFerries: false };

/** Quickest driving seconds between every ordered pair of stops (`m[i * n + j]`),
 *  avoiding what the plan avoids; unreachable is Infinity. */
export function timeMatrix(
  net: Network,
  stops: { lon: number; lat: number }[],
  avoid: AvoidOptions = NO_AVOID,
): Float64Array {
  const n = stops.length;
  const snaps = stops.map((s) => snap(net, s.lon, s.lat));
  const m = new Float64Array(n * n);
  const o: RouteOptions = { objective: "quickest", ...avoid };
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const a = snaps[i];
      const b = snaps[j];
      const r = a && b ? route(net, a, b, o) : null;
      m[i * n + j] = r ? r.seconds : Infinity;
    }
  return m;
}
