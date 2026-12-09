// The Directions panel's logic, headless and bun-tested: stop letters and
// their colours, which rows block a plan, the plan request built from the
// rows, the summary box's three lines, Optimize's reordering, Trip Settings
// validation — and `createDirections`, the controller that runs plans (the
// first on Get Directions, every later one by itself, 250 ms after the last
// change). It lives on AtlasContext, not in the panel, because the panel's
// ⋯ menu (Trip Settings…, Clear Route) is declared before the panel is built,
// and the map and Read Aloud reach it too.

import { atIndex, must } from "./must.ts";
import type { Color } from "../../sdk/std/color.ts";
import {
  computed,
  effect,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../sdk/std/signal.ts";
import { NO_ROADS, editionById } from "./catalog.ts";
import { editionRoutes, hasStreetFiles } from "./editions.ts";
import { editionInEffect, type MapChoice, type PublishedLookup } from "./map-choice.ts";
import type { Itinerary } from "./itinerary.ts";
import { STOP_INKS } from "./map-inks.ts";
import type { RouteClient } from "./route-client.ts";
import type { PlanRequest, PlanResult } from "./route-plan.ts";
import type { Objective, RouteOptions } from "./router.ts";
import { looksLikeAddress } from "./tiger/address.ts";
import {
  loadTrip,
  saveTrip,
  stopLetter,
  type Stop,
  type StopsModel,
  type TripStore,
} from "./stops.ts";
import { TRIP_RANGES, type TripSettings } from "./trip.ts";

/** The line every Directions panel on the Natural Earth map shows. */
export const DATA_LIMITS_NE = "Natural Earth map: no one-way or turn data; times are estimates.";

/** The editions whose roads carry Natural Earth's `toll` flag. */
const TOLL_EDITIONS: readonly string[] = ["base", "atlas-data"];

/**
 * The edition a route on `shown` is planned on (route-plan.ts editionFor):
 * the shown edition's own roads (Detailed or a TIGER edition) unless its disc
 * has none (`discRouting` false; null is "not read yet"), the built-in
 * highways for everything else — and null on the road-less map, where
 * nothing is planned (ruling 2), and on an edition that never routes (the
 * 1980 city maps: never the built-in highways under them).
 */
export function routingEdition(shown: string, discRouting: boolean | null): string | null {
  if (shown === NO_ROADS || !editionRoutes(shown)) return null;
  const own = shown === "atlas-data" || hasStreetFiles(shown);
  return own && discRouting !== false ? shown : "base";
}

/** Whether an edition's roads include ferries (Natural Earth's, and TIGER's A65). */
export function hasFerryData(edition: string | null): boolean {
  if (edition === null) return false;
  return edition === "base" || edition === "atlas-data" || hasStreetFiles(edition);
}

/** Whether a re-read of the Detailed disc's routing marker means its roads
 *  must be read again: only a change from a known value (a disc updated in
 *  the session). From null — the first read after a switch — the switch
 *  itself already had the worker forget them. */
export function routingChanged(previous: boolean | null, now: boolean): boolean {
  return previous !== null && previous !== now;
}

/** Whether an edition's roads say which are toll roads (Avoid tolls shows only then). */
export function hasTollData(edition: string | null): boolean {
  return edition !== null && TOLL_EDITIONS.includes(edition);
}

/** The Directions panel's data-limits line: what the roads directions use
 *  cannot know, naming the edition they come from. On the road-less map it
 *  says why there are no directions: no road map for the year, or the
 *  edition in effect is not installed; on an edition that never routes,
 *  its catalog line (`noDirections`). */
export function dataLimitsLine(
  shown: string,
  discRouting: boolean | null,
  choice: MapChoice,
  published: PublishedLookup,
): string {
  if (shown === NO_ROADS) {
    const inEffect = editionInEffect(choice, published);
    const spec = inEffect === null ? null : editionById(inEffect);
    if (spec?.region && spec.noDirections) return spec.noDirections;
    return spec
      ? `The ${spec.label} is not installed. Install it from Layers to get directions.`
      : `No road map for ${String(choice.year)}.`;
  }
  const noDirections = editionById(shown)?.noDirections ?? null;
  if (noDirections !== null) return noDirections;
  const spec = hasStreetFiles(shown) ? editionById(shown) : null;
  const year = spec?.year ?? null;
  if (spec?.detail === "major")
    return `${String(year)} map: major roads only, no one-way or turn data; times are estimates.`;
  if (year !== null) {
    return discRouting === false
      ? `${String(year)} map shown; directions use the built-in highways.`
      : `${String(year)} map: no one-way or turn data; times are estimates.`;
  }
  if (shown === "atlas-data" && discRouting === false)
    return "Detailed map shown; directions use the built-in highways until the Detailed disc is updated.";
  return DATA_LIMITS_NE;
}

/** Re-plans wait this long after the last change (ms). */
export const REPLAN_DEBOUNCE_MS = 250;

/** Optimize needs at least this many resolved stops (two ends and two to order). */
export const OPTIMIZE_MIN_STOPS = 4;

export type DirectionsOptions = RouteOptions;

export { stopLetter };

/** The start is green, the end red, the stops between amber (theme tokens). */
export function stopColor(index: number, count: number): Color {
  return STOP_INKS[index === 0 ? "start" : index === count - 1 ? "end" : "mid"];
}

/** What a row is: nothing typed, settled on a place, one of several places
 *  ("Choose a place"), a name the map does not have, an address being
 *  looked up, or a place it had that the edition now shown does not. */
export type RowState = "empty" | "resolved" | "choose" | "notFound" | "pending" | "missing";

export function rowState(stop: Stop): RowState {
  if (stop.pending) return "pending";
  if (stop.missingOn !== undefined) return "missing";
  if (stop.resolved) return "resolved";
  if (stop.source.kind === "place" && !stop.source.query.trim()) return "empty";
  return stop.candidates.length ? "choose" : "notFound";
}

/** The line under a row that needs the user (or is waiting), or null. */
export function rowNote(stop: Stop): string | null {
  switch (rowState(stop)) {
    case "choose":
      return "Choose a place";
    case "notFound":
      return stop.note ?? "Not found on the map";
    case "pending":
      return stop.source.kind === "place" && looksLikeAddress(stop.source.query.trim())
        ? "Looking up the address…"
        : "Loading places…";
    case "missing":
      return stop.note ?? `Not in the ${String(stop.missingOn)} map`;
    default:
      return null;
  }
}

export interface RequestInput {
  rows: readonly Stop[];
  roundTrip: boolean;
  options: DirectionsOptions;
  trip: TripSettings;
  edition: string;
  departDate: number;
}

/**
 * The request the rows make. `ready` carries the letters of the request's
 * stops in leg order (the start's again at the end of a round trip, which
 * the worker closes itself); `blocked` names the rows that must be fixed
 * first (ambiguous, not found, or an address still being looked up);
 * `waiting` is fewer than two places. Empty rows are skipped: a stop just
 * added and not yet filled stops nothing. A row missing on the edition shown
 * ends the route at the stop before it (spec, "Editions and routing rules"):
 * the rows after it are not asked about, a round trip is not closed, and it
 * blocks only when fewer than two places come before it. `noRoads`: the
 * map shows no roads, or roads that never route (the 1980 city maps), so
 * nothing is planned.
 */
export type RequestPlan =
  | { kind: "ready"; req: PlanRequest; letters: string[] }
  | { kind: "blocked"; rows: string[] }
  | { kind: "waiting" }
  | { kind: "noRoads" };

export function buildPlanRequest(input: RequestInput): RequestPlan {
  // The road-less map has nothing to plan on (ruling 2): never a plan, not
  // even on the built-in highways.
  if (input.edition === NO_ROADS || !editionRoutes(input.edition)) return { kind: "noRoads" };
  const blocked: string[] = [];
  const stops: PlanRequest["stops"] = [];
  const letters: string[] = [];
  const cut = input.rows.findIndex((row) => rowState(row) === "missing");
  const rows = cut < 0 ? input.rows : input.rows.slice(0, cut);
  rows.forEach((row, i) => {
    const state = rowState(row);
    if (state === "choose" || state === "notFound" || state === "pending") blocked.push(row.id);
    else if (state === "resolved") {
      const r = must(row.resolved, "row.resolved");
      stops.push({ lon: r.lon, lat: r.lat, label: r.label });
      letters.push(stopLetter(i));
    }
  });
  if (blocked.length) return { kind: "blocked", rows: blocked };
  if (stops.length < 2)
    return cut < 0 ? { kind: "waiting" } : { kind: "blocked", rows: [atIndex(input.rows, cut).id] };
  const roundTrip = input.roundTrip && cut < 0;
  if (roundTrip) letters.push(atIndex(letters, 0));
  return {
    kind: "ready",
    letters,
    req: {
      edition: input.edition,
      stops,
      options: { ...input.options },
      trip: { ...input.trip },
      roundTrip,
      departDate: input.departDate,
    },
  };
}

/** The message for a failed plan: "No route found within N mi" when the
 *  search ran out of budget, else "No route between B and C". */
export function failureText(res: PlanResult, letters: readonly string[]): string | null {
  if (res.failedLeg === undefined) return null;
  if (res.failure?.reason === "budget")
    return `No route found within ${String(res.failure.miles)} mi`;
  return failedLegText(res.failedLeg, letters);
}

/** The summary's dim line for a plan that has legs routed by main roads only. */
export function approximateText(res: PlanResult | null, objective: Objective): string | null {
  if (!res?.approximateLegs?.length) return null;
  return `${objective === "shortest" ? "Shortest" : "Quickest"} by main roads (long trip)`;
}

/** "No route between B and C", from the plan's `failedLeg` and the request's letters. */
export function failedLegText(failedLeg: number, letters: readonly string[]): string {
  return `No route between ${letters[failedLeg] ?? "?"} and ${letters[failedLeg + 1] ?? "?"}`;
}

const METERS_PER_MILE = 1609.344;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const plural = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? "" : "s"}`;

/** "h:mm AM" on the local clock. */
export function clockText(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  return `${String(h % 12 || 12)}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The summary box: the one place route totals appear. */
export function summaryLines(it: Itinerary): { totals: string; arrival: string; fuel: string } {
  const miles = Math.round(it.meters / METERS_PER_MILE).toLocaleString("en-US");
  const minutes = Math.round(it.seconds / 60);
  const time = `${String(Math.floor(minutes / 60))} h ${String(minutes % 60).padStart(2, "0")} m`;
  const end = it.steps.at(-1)?.clock;
  const arriveAt =
    end === undefined ? "" : `${String(DAY_NAMES[new Date(end).getDay()])} ${clockText(end)}`;
  const dollars = it.fuelCost.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return {
    totals: `${miles} mi · ${time} est.`,
    arrival: `Arrive ${arriveAt} · ${plural(it.days, "day")}`,
    fuel: `${it.gallons.toFixed(1)} gal · $${dollars} fuel · ${plural(it.states.length, "state")}`,
  };
}

/** Epoch ms of the local midnight that starts the day after `nowMs`: trips leave the next day. */
export function departureDate(nowMs: number): number {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/** The rows' ids after Optimize: the resolved rows, in `order` (indexes
 *  over the resolved rows), take the places the resolved rows held. */
export function optimizedIds(rows: readonly Stop[], order: readonly number[]): string[] {
  const resolved = rows.filter((r) => r.resolved);
  let k = 0;
  return rows.map((r) => (r.resolved ? atIndex(resolved, atIndex(order, k++)).id : r.id));
}

/** "08:00" (or "8:0") → hour and minute; null when it is no time of day. */
export function parseClock(text: string): { hour: number; minute: number } | null {
  const m = /^\s*(\d{1,2}):(\d{1,2})\s*$/.exec(text);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

export function formatClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The Trip Settings dialog's fields, as typed. */
export interface TripFields {
  depart: string;
  mpg: string;
  price: string;
  hours: string;
}

export function tripFields(t: TripSettings): TripFields {
  return {
    depart: formatClock(t.departHour, t.departMinute),
    mpg: String(t.mpg),
    price: t.fuelPrice.toFixed(2),
    hours: String(t.hoursPerDay),
  };
}

/** The settings the fields say, or the first thing wrong with them. */
export function validateTrip(f: TripFields): { trip?: TripSettings; error?: string } {
  const clock = parseClock(f.depart);
  if (!clock) return { error: "Departure time must be a time of day, like 08:00." };
  const num = (s: string): number => (s.trim() === "" ? NaN : Number(s));
  const mpg = num(f.mpg);
  if (!(mpg >= TRIP_RANGES.mpg.min && mpg <= TRIP_RANGES.mpg.max))
    return { error: "Fuel economy must be 1 to 150 mpg." };
  const price = num(f.price);
  if (!(price >= TRIP_RANGES.fuelPrice.min && price <= TRIP_RANGES.fuelPrice.max))
    return { error: "Fuel price must be $0 to $20." };
  const hours = num(f.hours);
  if (!(hours >= TRIP_RANGES.hoursPerDay.min && hours <= TRIP_RANGES.hoursPerDay.max))
    return { error: "Driving hours must be 1 to 24 a day." };
  return {
    trip: {
      departHour: clock.hour,
      departMinute: clock.minute,
      mpg,
      fuelPrice: price,
      hoursPerDay: hours,
    },
  };
}

/**
 * The plan cache's key for a request: its edition, then the stops' places,
 * round trip, route options and Trip Settings (the departure day is left
 * out: a new day re-plans only with the next change anyway).
 */
export function planCacheKey(req: PlanRequest): string {
  return `${req.edition}\u0000${JSON.stringify({
    stops: req.stops.map((s) => [s.lon, s.lat]),
    roundTrip: req.roundTrip,
    options: req.options,
    trip: req.trip,
  })}`;
}

// ── The controller ──────────────────────────────────────────────────

export interface DirectionsDeps {
  stops: StopsModel;
  routeClient: Pick<RouteClient, "plan" | "optimize">;
  plan: Signal<PlanResult | null>;
  tripStore: TripStore;
  edition: ReadSignal<string>;
  /** The wall clock (sdk/std/time's `now`). */
  now(): number;
  /** Timers (a test passes fake ones). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** `[atlas-route]` tracing (`yore.atlas.routeDebug`). */
  debug?: boolean;
  /** Whether the trip may be edited now (a shared trip's peer waits for
   *  its host): an answer that edits the stops (Optimize's order) that
   *  comes back when it may not is dropped. Absent: always. */
  editable?(): boolean;
}

export interface Directions {
  /** The trip's settings (a trip opening sets them; `setTrip` is the user's). */
  trip: Signal<TripSettings>;
  objective: Signal<Objective>;
  avoidTolls: Signal<boolean>;
  avoidFerries: Signal<boolean>;
  /** Get Directions was pressed (and Clear Route has not run since): every
   *  change re-plans by itself, and the button is gone. */
  started: ReadSignal<boolean>;
  /** What the rows ask for right now. */
  request: ReadSignal<RequestPlan>;
  /** "No route between B and C" for the latest plan, or null. */
  failure: ReadSignal<string | null>;
  /** The routing worker failed (its message), or null. */
  error: ReadSignal<string | null>;
  /** The route the map is drawing right now before the stitched plan arrives, or null. */
  previewRoute: ReadSignal<[number, number][] | null>;
  /** A plan is on its way. */
  busy: ReadSignal<boolean>;
  /** The request the rows make now, as a string ("ready" requests by their
   *  content, the rest by kind). */
  requestKey: ReadSignal<string>;
  /** The `requestKey` the route on the map (or its failure) answers; null
   *  before one. Play waits for it to catch up with `requestKey`. */
  answered: ReadSignal<string | null>;
  /** Forgets every cached plan (a disc was installed or updated). */
  clearPlanCache(): void;
  canOptimize: ReadSignal<boolean>;
  /** Plans now, and from then on after every change. */
  getDirections(): void;
  /** The user's new Trip Settings: also their default for new trips (a
   *  running route re-plans). */
  setTrip(trip: TripSettings): void;
  /** Two empty stops, no plan, the button back. */
  clearRoute(): void;
  /** No plan and the button back, the stops left as they are (an incoming
   *  trip value with fewer than two places). */
  stopRoute(): void;
  /** Reorders the stops between the ends for the quickest visit. */
  optimize(): Promise<void>;
  dispose(): void;
}

export function createDirections(deps: DirectionsDeps): Directions {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    });
  const dbg = (...a: unknown[]): void => {
    if (deps.debug) console.debug("[atlas-route] directions", ...a);
  };
  const { stops } = deps;

  const trip = signal(loadTrip(deps.tripStore));
  const objective = signal<Objective>("quickest");
  const avoidTolls = signal(false);
  const avoidFerries = signal(false);
  const started = signal(false);
  const failure = signal<string | null>(null);
  const error = signal<string | null>(null);
  const previewRoute = signal<[number, number][] | null>(null);
  const busy = signal(false);

  const request = computed(() =>
    buildPlanRequest({
      rows: stops.stops.get(),
      roundTrip: stops.roundTrip.get(),
      options: {
        objective: objective.get(),
        avoidTolls: avoidTolls.get(),
        avoidFerries: avoidFerries.get(),
      },
      trip: trip.get(),
      edition: deps.edition.get(),
      // Not tracked: a new day re-plans only with the next change.
      departDate: untrack(() => departureDate(deps.now())),
    }),
  );
  // Typing makes a new rows array on every keystroke; only a different
  // request re-plans.
  const key = computed(() => {
    const r = request.get();
    return r.kind === "ready" ? JSON.stringify(r.req) : r.kind;
  });
  const answered = signal<string | null>(null);

  // Plans already made for these stops, per edition: Play's second pass, or
  // its return to the trip's own year, shows them without asking the worker.
  // Keyed on the request (planCacheKey), never on what is shown when the plan
  // lands, so a late plan cannot be filed under the edition shown since.
  // Any edit of the stops, the options or Trip Settings empties it.
  const cache = new Map<string, PlanResult>();
  /** Bumped on every clear: a plan sent before a clear (on roads since
   *  replaced) is never filed after it. */
  let cacheEpoch = 0;
  const clearCache = (): void => {
    cacheEpoch++;
    cache.clear();
  };
  const offEdit = stops.onEdit(() => {
    clearCache();
  });
  const cacheEffect = effect(() => {
    stops.roundTrip.get();
    objective.get();
    avoidTolls.get();
    avoidFerries.get();
    trip.get();
    untrack(() => {
      clearCache();
    });
  });

  let generation = 0;
  let timer: unknown = null;
  let lastKey: string | null = null;
  const cancelTimer = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  /** Shows the cached plan for the current request, if there is one. */
  function fromCache(): boolean {
    const r = untrack(() => request.get());
    if (r.kind !== "ready") return false;
    const res = cache.get(planCacheKey(r.req));
    if (!res) return false;
    cancelTimer();
    generation++;
    const k = untrack(() => key.get());
    lastKey = k;
    dbg("plan cached", r.letters.join(""), r.req.edition);
    previewRoute.set(null);
    busy.set(false);
    error.set(null);
    failure.set(failureText(res, r.letters));
    deps.plan.set(res);
    answered.set(k);
    return true;
  }

  function run(): void {
    cancelTimer();
    const r = untrack(() => request.get());
    if (r.kind !== "ready") return;
    if (fromCache()) return;
    const k = untrack(() => key.get());
    lastKey = k;
    const cacheKey = planCacheKey(r.req);
    const epoch = cacheEpoch;
    const gen = ++generation;
    previewRoute.set(null);
    busy.set(true);
    dbg("plan", gen, r.letters.join(""));
    deps.routeClient
      .plan(r.req, undefined, (coords) => {
        if (gen === generation) previewRoute.set(coords);
      })
      .then(
        (res) => {
          if (gen !== generation) return;
          previewRoute.set(null);
          // Replaced by a plan someone else sent: nothing of ours is on its way.
          if ("superseded" in res) {
            busy.set(false);
            lastKey = null;
            answered.set(k);
            return;
          }
          if (epoch === cacheEpoch) cache.set(cacheKey, res);
          busy.set(false);
          error.set(null);
          failure.set(failureText(res, r.letters));
          deps.plan.set(res);
          answered.set(k);
        },
        (err: unknown) => {
          if (gen !== generation) return;
          previewRoute.set(null);
          busy.set(false);
          lastKey = null;
          answered.set(k);
          error.set(err instanceof Error ? err.message : String(err));
          dbg("plan failed", gen, err);
        },
      );
  }

  const stopEffect = effect(() => {
    const k = key.get();
    if (!started.get()) return;
    untrack(() => {
      const r = request.get();
      if (r.kind !== "ready") {
        // The route no longer matches the rows: take it off the map.
        cancelTimer();
        generation++;
        lastKey = null;
        previewRoute.set(null);
        busy.set(false);
        failure.set(null);
        deps.plan.set(null);
        return;
      }
      // A change and its undo inside the debounce: nothing left to plan.
      cancelTimer();
      if (k === lastKey) return;
      // A plan made before for exactly this (another edition, Play): at once.
      if (fromCache()) return;
      timer = setTimer(run, REPLAN_DEBOUNCE_MS);
    });
  });

  const canOptimize = computed(() => {
    const rows = stops.stops.get();
    const kind = request.get().kind;
    return (
      kind !== "blocked" &&
      kind !== "noRoads" &&
      rows.filter((r) => r.resolved).length >= OPTIMIZE_MIN_STOPS
    );
  });

  return {
    trip,
    objective,
    avoidTolls,
    avoidFerries,
    started,
    request,
    failure,
    error,
    previewRoute,
    busy,
    requestKey: key,
    answered,
    clearPlanCache() {
      clearCache();
    },
    canOptimize,
    getDirections() {
      // Fewer than two places, or no roads to plan on: nothing to start yet.
      const kind = untrack(() => request.get()).kind;
      if (kind === "waiting" || kind === "noRoads") return;
      started.set(true);
      run();
    },
    setTrip(next) {
      saveTrip(deps.tripStore, next);
      trip.set(next);
    },
    stopRoute() {
      cancelTimer();
      generation++;
      lastKey = null;
      started.set(false);
      previewRoute.set(null);
      busy.set(false);
      failure.set(null);
      error.set(null);
      deps.plan.set(null);
    },
    clearRoute() {
      cancelTimer();
      generation++;
      lastKey = null;
      started.set(false);
      previewRoute.set(null);
      busy.set(false);
      failure.set(null);
      error.set(null);
      // One edit: the rows and round trip together.
      stops.clear();
      deps.plan.set(null);
    },
    async optimize() {
      const rows = untrack(() => stops.stops.get());
      if (!untrack(() => canOptimize.get())) return;
      const points = rows
        .filter((r) => r.resolved)
        .map((r) => ({ ...must(r.resolved, "r.resolved") }));
      let order: number[];
      try {
        order = await deps.routeClient.optimize(
          points,
          untrack(() => deps.edition.get()),
          {
            avoidTolls: untrack(() => avoidTolls.get()),
            avoidFerries: untrack(() => avoidFerries.get()),
          },
        );
      } catch (err) {
        error.set(err instanceof Error ? err.message : String(err));
        return;
      }
      // The rows changed while the worker thought, or the trip turned read
      // only (a peer whose host left): leave them be.
      if (untrack(() => stops.stops.get()) !== rows) return;
      if (deps.editable && !deps.editable()) return;
      stops.applyOrder(optimizedIds(rows, order));
    },
    dispose() {
      cancelTimer();
      generation++;
      previewRoute.set(null);
      stopEffect();
      cacheEffect();
      offEdit();
      cache.clear();
    },
  };
}
