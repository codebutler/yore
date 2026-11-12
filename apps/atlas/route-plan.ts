// What the routing worker does with a request, as pure functions over a built
// network: snap the stops, route each leg, build the itinerary (and, for
// Optimize, the pairwise-time matrix). Headless and bun-tested; the worker
// (route-worker.ts) only loads the data and answers messages.
import {
  buildItinerary,
  type City,
  type Itinerary,
  type ItineraryContext,
  type StateRing,
} from "./itinerary.ts";
import type { Network } from "./network.ts";
import { route, snap, type PathResult, type RouteOptions } from "./router.ts";
import type { ResolvedStop, TripSettings } from "./trip.ts";

export interface PlanRequest {
  /** "base" today; any other edition falls back to base (`editionUsed`). */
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
  editionUsed: string;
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

/** The edition the worker actually routes on: only the base network exists yet. */
export function editionFor(_requested: string): string {
  return "base";
}

export function planRoute(net: Network, data: PlanData, req: PlanRequest): PlanResult {
  const editionUsed = editionFor(req.edition);
  const stops: ResolvedStop[] = req.stops.map((s, i) => ({
    lon: s.lon,
    lat: s.lat,
    label: s.label ?? `Stop ${i + 1}`,
  }));
  if (req.roundTrip && stops.length >= 2) stops.push(stops[0]!);
  const legs: PathResult[] = [];
  let failedLeg: number | undefined;
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = snap(net, stops[i]!.lon, stops[i]!.lat);
    const b = snap(net, stops[i + 1]!.lon, stops[i + 1]!.lat);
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

/** Quickest driving seconds between every ordered pair of stops (`m[i * n + j]`); unreachable is Infinity. */
export function timeMatrix(net: Network, stops: { lon: number; lat: number }[]): Float64Array {
  const n = stops.length;
  const snaps = stops.map((s) => snap(net, s.lon, s.lat));
  const m = new Float64Array(n * n);
  const o: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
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
