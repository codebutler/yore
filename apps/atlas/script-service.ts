// The Atlas Wren service's work (`import "atlas" for Atlas`, declared in
// wren.ts): the instance publishes `createAtlasService(target)` as its
// `wrenService`. Every function acts on one trip window through an
// `AtlasScriptTarget` (the frontmost window's, view.ts `scriptTarget`), so
// the rules — what NOT_FOUND and READ_ONLY mean, how a plan becomes an
// AtlasRoute — are here, headless and bun-tested (wren.test.ts), and the
// window supplies only its map, roads and trip.

import { must } from "./must.ts";
import { NO_ROADS } from "./catalog.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { effect, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import {
  candidates,
  FIND_LIMIT,
  search,
  type FormerAnswer,
  type HitKind,
  type Hit,
  type SearchIndex,
} from "./search-index.ts";
import { looksLikeAddress } from "./tiger/address.ts";
import { createStops, stopLetter } from "./stops.ts";
import { rowState, departureDate, failureText } from "./directions-model.ts";
import { instructionText, itineraryRows } from "./instructions.ts";
import { stopNames } from "./share-out.ts";
import { isSuperseded, type RouteClient } from "./route-client.ts";
import type { PlanRequest, PlanResult } from "./route-plan.ts";
import type { ResolvedStop, TripSettings } from "./trip.ts";
import { MAX_PINS, MAX_STOPS, MAX_STRING, type TripPin } from "./trip-file.ts";
import type { BusinessesClient } from "./businesses-source.ts";
import type { PlacesClient } from "./places-source.ts";
import type { AddressAnswer } from "./address-answer.ts";
import type * as AtlasWren from "./wren.ts";
import type { AtlasPin, AtlasPlace, AtlasRoute, AtlasRouteOptions, AtlasStep } from "./wren.ts";

/** The longest pushpin id a script may name (trip ids are far shorter). */
export const MAX_PIN_ID = 64;

/** A string a script passes, refused past `max` characters (named by `what`,
 *  never echoed: it may be huge). */
function capped(text: string, what: string, max = MAX_STRING): string {
  if (text.length > max)
    throw new YoreError(`${what} is longer than ${String(max)} characters`, "INVALID_ARGUMENT");
  return text;
}

/** The calling program ended: its work is dropped. */
function ended(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new YoreError("the program ended", "CANCELLED");
}

const METERS_PER_MILE = 1609.344;
const tenths = (meters: number): number => Math.round((meters / METERS_PER_MILE) * 10) / 10;

/** What a script's call needs of one trip window. */
export interface AtlasScriptTarget {
  /** The edition on the map. */
  edition(): string;
  /** Whether the trip may be edited (a peer waits for its host). */
  editable(): boolean;
  /** Find's hits for a query on the map shown (places, highways, pins,
   *  coordinates, and addresses on a TIGER map). */
  find(query: string, signal?: AbortSignal): Promise<AtlasPlace[]>;
  /** A stop written as in a stop row, resolved as that row would be (one
   *  place), or null when it names none or several. */
  resolveStop(query: string, signal?: AbortSignal): Promise<ResolvedStop | null>;
  /** Plans on the window's routing worker, in the scripts' own lane: the
   *  window's own plans are not cancelled by it, nor it by them. When
   *  `signal` aborts (the calling program ended) the plan is dropped, in the
   *  worker too, and this rejects CANCELLED. */
  plan(req: PlanRequest, signal?: AbortSignal): Promise<PlanResult>;
  /** The trip's settings (departure time, fuel) a plan uses. */
  trip(): TripSettings;
  /** The wall clock (epoch ms). */
  now(): number;
  pins(): readonly TripPin[];
  /** Drops a pin as one "Drop Pushpin" edit; the pin made. */
  addPin(lon: number, lat: number, label: string): TripPin;
  /** Removes a pin as one "Remove Pushpin" edit; false when there is none. */
  removePin(id: string): boolean;
}

const KINDS: Record<HitKind, AtlasPlace["kind"]> = {
  cities: "city",
  places: "place",
  businesses: "business",
  highways: "highway",
  streets: "street",
  former: "former",
  addresses: "address",
  pins: "pin",
  coordinates: "coordinates",
};

function placeValue(hit: Hit, kind: AtlasPlace["kind"], years: number[] = []): AtlasPlace {
  return { name: hit.label, detail: hit.detail, lon: hit.lon, lat: hit.lat, kind, years };
}

/** Find's groups as places, best first. */
export function placesFor(
  index: SearchIndex,
  query: string,
  address?: AddressAnswer | null,
  former: FormerAnswer | null = null,
  regional: FormerAnswer | null = null,
): AtlasPlace[] {
  const out: AtlasPlace[] = [];
  for (const g of search(index, query, FIND_LIMIT, former, null, null, regional).groups)
    for (const h of g.items) out.push(placeValue(h, KINDS[g.kind]));
  if (address?.kind === "hits") for (const h of address.hits) out.push(placeValue(h, "address"));
  return out;
}

/** A plan as a script reads it. `stops` are the route's stops as named. */
export function routeValue(res: PlanResult, stops: readonly string[]): AtlasRoute {
  const it = res.itinerary;
  const steps: AtlasStep[] = itineraryRows(it).map((row) => ({
    text: instructionText(row.step, row.facts),
    heading: row.head,
    miles: tenths(row.step.legMeters),
    totalMiles: tenths(row.step.totalMeters),
    clock: row.time,
  }));
  return {
    stops: [...stops],
    edition: res.editionUsed,
    miles: tenths(it.meters),
    minutes: Math.round(it.seconds / 60),
    approximate: (res.approximateLegs?.length ?? 0) > 0,
    steps,
  };
}

/** The route a window shows, as `Atlas.shownRoute` publishes it; null for none. */
export function shownRouteValue(res: PlanResult | null): AtlasRoute | null {
  if (!res || res.failedLeg !== undefined || !res.itinerary.steps.length) return null;
  return routeValue(res, stopNames(res.itinerary));
}

const pinValue = (p: TripPin): AtlasPin => ({ id: p.id, label: p.label, lon: p.lon, lat: p.lat });

/** The functions `wren.ts` declares, which the instance publishes. */
type AtlasFunctions = Pick<
  typeof AtlasWren,
  "find" | "route" | "pins" | "addPin" | "removePin" | "edition"
>;

/** The functions the instance publishes as `wrenService`. Every input a
 *  script passes is capped as a trip file caps it (trip-file.ts), so a
 *  script can neither stall the page nor write what the file would drop. */
export function createAtlasService(target: () => Promise<AtlasScriptTarget>) {
  const editableTarget = async (): Promise<AtlasScriptTarget> => {
    const t = await target();
    if (!t.editable()) throw new YoreError("this trip is shared read-only", "READ_ONLY");
    return t;
  };
  return {
    async find(query: string, signal?: AbortSignal): Promise<AtlasPlace[]> {
      capped(query, "a query");
      return (await target()).find(query, signal);
    },
    async route(
      stops: readonly string[],
      options?: AtlasRouteOptions,
      signal?: AbortSignal,
    ): Promise<AtlasRoute> {
      if (stops.length > MAX_STOPS)
        throw new YoreError(`a route has at most ${String(MAX_STOPS)} stops`, "INVALID_ARGUMENT");
      for (const stop of stops) capped(stop, "a stop");
      const t = await target();
      // The road-less map has nothing to plan on (ruling 2), not even the
      // built-in highways.
      if (t.edition() === NO_ROADS)
        throw new YoreError("the map shows no roads to plan on", "NO_ROUTE");
      const places: ResolvedStop[] = [];
      for (const stop of stops) {
        ended(signal);
        const place = await t.resolveStop(stop, signal);
        if (!place) throw new YoreError(stop, "NOT_FOUND");
        places.push(place);
      }
      if (places.length < 2)
        throw new YoreError("a route needs two stops or more", "INVALID_ARGUMENT");
      const roundTrip = options?.roundTrip ?? false;
      // Read once, after the stops: the map may have turned road-less while
      // they were looked up, and the plan goes on exactly this edition.
      const edition = t.edition();
      if (edition === NO_ROADS)
        throw new YoreError("the map shows no roads to plan on", "NO_ROUTE");
      const req: PlanRequest = {
        edition,
        stops: places.map((p) => ({ lon: p.lon, lat: p.lat, label: p.label })),
        options: {
          objective: options?.objective ?? "quickest",
          avoidTolls: options?.avoidTolls ?? false,
          avoidFerries: options?.avoidFerries ?? false,
        },
        trip: { ...t.trip() },
        roundTrip,
        departDate: departureDate(t.now()),
      };
      ended(signal);
      const res = await t.plan(req, signal);
      const letters = stops.map((_s, i) => stopLetter(i));
      if (roundTrip) letters.push(must(letters[0], "letters[0]"));
      const failed = failureText(res, letters);
      if (failed) throw new YoreError(failed, "NO_ROUTE");
      return routeValue(res, stops);
    },
    async pins(): Promise<AtlasPin[]> {
      return (await target()).pins().map(pinValue);
    },
    async addPin(lon: number, lat: number, label: string): Promise<AtlasPin> {
      if (
        !Number.isFinite(lon) ||
        !Number.isFinite(lat) ||
        Math.abs(lon) > 180 ||
        Math.abs(lat) > 90
      )
        throw new YoreError(`no place at ${String(lon)}, ${String(lat)}`, "INVALID_ARGUMENT");
      capped(label, "a label");
      const t = await editableTarget();
      if (t.pins().length >= MAX_PINS)
        throw new YoreError(`a trip has at most ${String(MAX_PINS)} pushpins`, "INVALID_ARGUMENT");
      return pinValue(t.addPin(lon, lat, label));
    },
    async removePin(id: string): Promise<void> {
      capped(id, "a pushpin id", MAX_PIN_ID);
      if (!(await editableTarget()).removePin(id)) throw new YoreError(id, "NOT_FOUND");
    },
    async edition(): Promise<string> {
      return (await target()).edition();
    },
  } satisfies AtlasFunctions;
}

/** What a window gives `windowScriptTarget`. */
export interface WindowTargetDeps {
  readonly edition: () => string;
  readonly editable: () => boolean;
  /** The map shown's Find index (pins included), once it is here; rejects
   *  when `signal` aborts first. */
  index(signal?: AbortSignal): Promise<SearchIndex>;
  findOverlays(): {
    center: [number, number];
    year: number | null;
    places: Pick<PlacesClient, "search"> | null;
    businesses: Pick<BusinessesClient, "search"> | null;
  };
  routeClient: Pick<RouteClient, "plan" | "address" | "former" | "regionalStreets" | "cancel">;
  readonly trip: () => TripSettings;
  readonly now: () => number;
  readonly pins: () => readonly TripPin[];
  addPin(lon: number, lat: number, label: string): void;
  removePin(id: string): void;
}

/** Matches a stop's lookup sees, as a stop row's (view.ts STOP_LOOKUP_LIMIT). */
const STOP_LOOKUP_LIMIT = 1000;

/** A window's script target over its own map, roads and trip. Lanes are
 *  numbered per call, so a script's lookups never supersede the window's
 *  (or each other's). */
export function windowScriptTarget(deps: WindowTargetDeps): AtlasScriptTarget {
  let lanes = 0;
  const lane = (): string => `script-${String(++lanes)}`;
  /** An address in a lane of its own, dropped when `signal` aborts. */
  const address = async (
    edition: string,
    query: string,
    signal?: AbortSignal,
  ): Promise<AddressAnswer | null> => {
    const own = lane();
    const drop = (): void => {
      deps.routeClient.cancel(own);
    };
    signal?.addEventListener("abort", drop, { once: true });
    try {
      const a = await deps.routeClient.address(edition, query, own);
      return isSuperseded(a) ? null : a;
    } finally {
      signal?.removeEventListener("abort", drop);
    }
  };
  /** Query a worker-owned name index in this script's own cancellation lane. */
  const workerNames = async (
    edition: string | undefined,
    query: string,
    signal?: AbortSignal,
  ): Promise<FormerAnswer | null> => {
    const own = lane();
    const drop = (): void => {
      deps.routeClient.cancel(own);
    };
    signal?.addEventListener("abort", drop, { once: true });
    try {
      const a = edition
        ? await deps.routeClient.regionalStreets(edition, query, FIND_LIMIT, own)
        : await deps.routeClient.former(query, FIND_LIMIT, own);
      return a && !isSuperseded(a) ? a : null;
    } finally {
      signal?.removeEventListener("abort", drop);
    }
  };
  return {
    edition: deps.edition,
    editable: deps.editable,
    async find(query, signal) {
      ended(signal);
      const q = query.trim();
      if (!q) return [];
      const index = await deps.index(signal);
      ended(signal);
      const { center, year, places, businesses } = deps.findOverlays();
      const request = { query: q, limit: FIND_LIMIT, center, year };
      const [found, former, regional, placeMatches, businessMatches] = await Promise.all([
        looksLikeAddress(q, deps.edition() === "atlas-europe-2005")
          ? address(deps.edition(), q, signal)
          : null,
        workerNames(undefined, q, signal),
        index.regionalEdition ? workerNames(index.regionalEdition, q, signal) : null,
        places?.search(request, false).catch((err: unknown) => {
          console.warn("atlas: the Places search failed", err);
          return null;
        }),
        q.length >= 2
          ? businesses?.search(request, false).catch((err: unknown) => {
              console.warn("atlas: the Businesses search failed", err);
              return null;
            })
          : null,
      ]);
      ended(signal);
      return [
        ...placesFor(index, q, found, former, regional),
        ...(placeMatches?.hits.map((hit) => placeValue(hit, "place")) ?? []),
        ...(businessMatches?.hits.map((hit) => placeValue(hit, "business", hit.years)) ?? []),
      ];
    },
    async resolveStop(query, signal) {
      const index = await deps.index(signal);
      const edition = deps.edition();
      // A stop row of its own, never one of the window's: the same rules
      // (one match, an exact name, "Denver, CO", an address) and no edit.
      // A lookup with no answer (dropped) settles the row as no place.
      let unanswered = (): void => {};
      const row = createStops({
        edition: () => edition,
        lookup: (q) => candidates(index, q, STOP_LOOKUP_LIMIT),
        lookupAddress: (q) =>
          address(edition, q, signal).then((a) => {
            if (a === null)
              queueMicrotask(() => {
                unanswered();
              });
            return a;
          }),
      });
      const id = must(row.stops.get()[0], "row.stops.get()[0]").id;
      row.setSource(id, { kind: "place", query });
      const current = () =>
        must(
          row.stops.get().find((s) => s.id === id),
          "row.stops.get().find((s) => s.id === id)",
        );
      // An address waits for its lookup: until the row leaves "pending"
      // (its own handler settles it), the lookup goes unanswered, or the
      // program ends.
      await new Promise<void>((resolve, reject) => {
        let done = false;
        const finish = (fail?: Error): void => {
          if (done) return;
          done = true;
          queueMicrotask(() => {
            stop();
          });
          signal?.removeEventListener("abort", onAbort);
          if (fail) reject(fail);
          else resolve();
        };
        const onAbort = (): void => {
          finish(new YoreError("the program ended", "CANCELLED"));
        };
        unanswered = () => {
          finish();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        const stop = effect(() => {
          if (rowState(current()) !== "pending") finish();
        });
        if (signal?.aborted) onAbort();
      });
      const stop = current();
      return rowState(stop) === "resolved" ? stop.resolved : null;
    },
    async plan(req, signal) {
      ended(signal);
      const own = lane();
      const drop = (): void => {
        deps.routeClient.cancel(own);
      };
      signal?.addEventListener("abort", drop, { once: true });
      try {
        const res = await deps.routeClient.plan(req, own);
        ended(signal);
        if (isSuperseded(res)) throw new YoreError("the route was not planned", "CANCELLED");
        return res;
      } finally {
        signal?.removeEventListener("abort", drop);
      }
    },
    trip: deps.trip,
    now: deps.now,
    pins: deps.pins,
    addPin(lon, lat, label) {
      const before = new Set(deps.pins().map((p) => p.id));
      deps.addPin(lon, lat, label);
      const made = deps.pins().find((p) => !before.has(p.id));
      if (!made) throw new YoreError("this trip is shared read-only", "READ_ONLY");
      return made;
    },
    removePin(id) {
      if (!deps.pins().some((p) => p.id === id)) return false;
      deps.removePin(id);
      return true;
    },
  };
}

/**
 * The trip window the user worked in last (the lead), whichever app is
 * active now: scripts act on it (`lead()`), and `Atlas.shownRoute` is its
 * route. The first window leads until another is activated; only the lead's
 * changes are published; a closing lead hands over to `next` (the frontmost
 * trip left), or null. `shows` reads a window's route.
 */
export function createShownRouteLead<V>(
  publish: (route: AtlasRoute | null) => void,
  shows: (view: V) => ReadSignal<AtlasRoute | null>,
) {
  let lead: V | null = null;
  let published = "null";
  const send = (route: AtlasRoute | null): void => {
    const text = JSON.stringify(route);
    if (text === published) return;
    published = text;
    publish(route);
  };
  const take = (view: V | null): void => {
    lead = view;
    send(view ? untrack(() => shows(view).get()) : null);
  };
  return {
    /** The window scripts act on, or null with none. */
    lead(): V | null {
      return lead;
    },
    /** A window was built: its route is published while it leads. Returns
     *  the stop for its teardown. */
    built(view: V): () => void {
      const stop = effect(() => {
        const route = shows(view).get();
        if (lead === view) send(route);
      });
      if (lead === null) take(view);
      return stop;
    },
    /** A trip window became the active one. */
    activated(view: V): void {
      take(view);
    },
    /** A window closed; `next` is the trip window that leads now, if any. */
    closed(view: V, next: V | null): void {
      if (lead === view) take(next === view ? null : next);
    },
    /** Atlas quit: no route is shown. */
    quit(): void {
      take(null);
    },
  };
}
