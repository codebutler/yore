// Stop-list logic for Atlas. Pure and headless (bun-tested); it runs in the
// routing worker where it needs the network.

import { atIndex, must } from "./must.ts";
import { type ReadSignal, type Signal, computed, signal } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { addressNote, type AddressAnswer } from "./address-answer.ts";
import { tigerEditionYear } from "./editions.ts";
import { looksLikeAddress } from "./tiger/address.ts";
import { DEFAULT_TRIP, type ResolvedStop, type TripSettings } from "./trip.ts";

/**
 * A good visiting order for `n` stops from a pairwise cost matrix
 * (`dist[i * n + j]`, directed): nearest-neighbour from the first stop, then
 * 2-opt improvement. The first and last stops stay where they are (the trip
 * starts and ends where the user said); only the ones between move. Returns
 * the order as indexes into the input, `[0, …, n - 1]` when nothing improves.
 */
export function optimizeOrder(dist: ArrayLike<number>, n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  if (n <= 3) return order;
  // An unreachable pair is very far, not infinite, so sums still compare.
  const d = (a: number, b: number): number => {
    const x = atIndex(dist, a * n + b);
    return Number.isFinite(x) ? x : 1e12;
  };

  // Nearest neighbour over the interior stops, from the first.
  const rest = new Set(order.slice(1, n - 1));
  const seq = [0];
  while (rest.size) {
    const from = atIndex(seq, seq.length - 1);
    let best = -1;
    let bestD = Infinity;
    for (const c of rest) {
      const x = d(from, c);
      if (x < bestD) {
        bestD = x;
        best = c;
      }
    }
    seq.push(best);
    rest.delete(best);
  }
  seq.push(n - 1);

  const cost = (s: number[]): number => {
    let t = 0;
    for (let i = 1; i < s.length; i++) t += d(atIndex(s, i - 1), atIndex(s, i));
    return t;
  };
  // 2-opt: reverse an interior run while that shortens the (directed) tour.
  let improved = true;
  let current = cost(seq);
  while (improved) {
    improved = false;
    for (let i = 1; i < n - 2; i++) {
      for (let j = i + 1; j < n - 1; j++) {
        const cand = seq.slice(0, i).concat(seq.slice(i, j + 1).reverse(), seq.slice(j + 1));
        const c = cost(cand);
        if (c < current - 1e-9) {
          seq.splice(0, n, ...cand);
          current = c;
          improved = true;
        }
      }
    }
  }
  // Never worse than the input order.
  return cost(order) <= current ? order : seq;
}

/** One place a search can offer for a typed query. */
export interface Candidate {
  id: string;
  label: string;
  detail: string;
  lon: number;
  lat: number;
}

export type StopSource =
  | { kind: "place"; query: string }
  | { kind: "point"; lon: number; lat: number; label: string };

export interface Stop {
  id: string;
  source: StopSource;
  resolved: ResolvedStop | null;
  /** What the typed query matched, when it matched more than one place. */
  candidates: Candidate[];
  /** A street address (or a place, while the edition's index is on its
   *  way) being looked up: the row waits, the route does not use it. */
  pending?: true;
  /** The edition the row's place or address is not on, shown as "the
   *  <missingOn> map" ("1992", "built-in", "Detailed"): it was resolved
   *  before the edition changed. */
  missingOn?: string;
  /** Why an address did not resolve ("Not found in the 1992 map", the
   *  needTiger sentence…), shown under the row. */
  note?: string;
}

export interface StopsModel {
  stops: Signal<Stop[]>;
  roundTrip: Signal<boolean>;
  /** The resolved stops in order, the first appended again on a round trip. */
  points: ReadSignal<ResolvedStop[]>;
  add(at?: number): string;
  remove(id: string): void;
  move(id: string, index: number): void;
  reverse(): void;
  setSource(id: string, source: StopSource): void;
  resolve(id: string, index: number): void;
  /** Settles a row on a place picked from its suggestion list. */
  choose(id: string, candidate: Candidate): void;
  /**
   * Re-runs every place and address row on `edition` (the one now shown):
   * a row that was resolved and is not found there is marked `missingOn`,
   * one of several keeps the place it had when that place is still among
   * them. Map points are untouched.
   */
  reresolve(edition: string): void;
  /** Re-runs only the rows waiting for the shown edition's index (it has
   *  landed); address rows were looked up already. */
  indexLanded(edition: string): void;
  /** Whether a place row is waiting for the shown edition's index. */
  waitingForIndex(): boolean;
  /** The index could not be built (its retry failed too): rows waiting for
   *  it settle as not found, so they never block the route forever. */
  indexUnavailable(): void;
}

const asResolved = (c: Candidate): ResolvedStop => ({ lon: c.lon, lat: c.lat, label: c.label });

/** Places a row offers to choose from, at most. */
export const ROW_CHOICES = 8;

/** An edition as "the … map" names it: its year, "built-in", "Detailed". */
export function editionMapName(edition: string): string {
  const year = tigerEditionYear(edition);
  if (year !== null) return String(year);
  return edition === "atlas-data" ? "Detailed" : "built-in";
}

/** What an approximate address's label ends with (an imputed range). */
const APPROX_SUFFIX = " (approx.)";

/** An address hit as a stop candidate: "181 Cow Hill Rd, Clinton, CT", plus
 *  " (approx.)" when its range is imputed. */
function addressCandidate(h: {
  id: string;
  label: string;
  detail: string;
  lon: number;
  lat: number;
}): Candidate {
  const [first, ...rest] = h.detail.split(" · ");
  const where = (first ?? "").replace(/ \d{5}$/, "");
  const approx = rest.includes("approx.") ? APPROX_SUFFIX : "";
  return {
    id: h.id,
    label: `${where ? `${h.label}, ${where}` : h.label}${approx}`,
    detail: h.detail,
    lon: h.lon,
    lat: h.lat,
  };
}

export interface StopsOptions {
  /** Places for a query on the shown edition's index, every one (the row
   *  lists `ROW_CHOICES`, but finds the place it had among all of them);
   *  null while that index is not here yet (the row waits, and `reresolve`
   *  runs it). */
  lookup(query: string): Candidate[] | null;
  /** A street address on the shown edition (the routing worker); `lane`
   *  is the row's id, so rows do not supersede each other. Null when the
   *  answer was superseded by a newer query in the lane. */
  lookupAddress?(query: string, lane: string): Promise<AddressAnswer | null>;
  /** A lookup found the shown edition's index missing (`lookup` gave
   *  null): the caller asks for it again if its request failed. */
  onIndexNeeded?(): void;
}

/** The stop list: two empty stops to begin with, ids never reused. */
export function createStops(opts: StopsOptions): StopsModel {
  let counter = 0;
  const fresh = (): Stop => ({
    id: `stop-${String(++counter)}`,
    source: { kind: "place", query: "" },
    resolved: null,
    candidates: [],
  });
  const stops = signal<Stop[]>([fresh(), fresh()]);
  const roundTrip = signal(false);
  const points = computed(() => {
    const out = stops
      .get()
      .map((s) => s.resolved)
      .filter((r): r is ResolvedStop => r !== null);
    const first = stops.get()[0]?.resolved;
    if (roundTrip.get() && first && out.length) out.push(first);
    return out;
  });
  const patch = (id: string, f: (s: Stop) => Stop): void => {
    stops.set(stops.get().map((s) => (s.id === id ? f(s) : s)));
  };
  /** A row with only its source: nothing resolved, nothing to choose. */
  const bare = (s: Stop, source: StopSource = s.source): Stop => ({
    id: s.id,
    source,
    resolved: null,
    candidates: [],
  });
  /** Each row's latest lookup: an answer for an older one is dropped. */
  const tickets = new Map<string, number>();
  const nextTicket = (id: string): number => {
    const t = (tickets.get(id) ?? 0) + 1;
    tickets.set(id, t);
    return t;
  };
  /** The place each row stands for once resolved, kept while it is missing
   *  or waiting on another edition, so switching back finds it again. */
  const had = new Map<string, ResolvedStop>();
  /** The edition rows were last re-resolved on (`missingOn` names it). */
  let shown = "base";

  /** A row's state from what its query found. `before` is the place it
   *  stood for (a re-resolve): when it is not among `found`, the row is
   *  missing on the shown edition. */
  const settle = (
    s: Stop,
    query: string,
    found: Candidate[],
    before: ResolvedStop | null,
    note: string | null,
  ): Stop => {
    const same = before ? found.find((c) => c.label === before.label) : undefined;
    const exact = found.find((c) => c.label.toLowerCase() === query.toLowerCase());
    const one = same ?? (found.length === 1 ? found[0] : exact);
    if (one) {
      const resolved = asResolved(one);
      had.set(s.id, resolved);
      return { ...bare(s), resolved };
    }
    if (found.length) return { ...bare(s), candidates: found.slice(0, ROW_CHOICES) };
    if (before) {
      const out: Stop = { ...bare(s), missingOn: editionMapName(shown) };
      // An edition with no addresses at all says so, rather than "not in".
      if (note && !note.startsWith("Not found in the")) out.note = note;
      return out;
    }
    return note ? { ...bare(s), note } : bare(s);
  };

  /**
   * Places for a query. A row settled by a pick holds the pick's label
   * ("Middletown, CT"), which the index's name search does not match: such a
   * query is also looked up by its name and kept to the places so labelled.
   */
  const placeLookup = (query: string): Candidate[] | null => {
    const found = opts.lookup(query);
    if (found === null || found.length || !query.includes(",")) return found;
    const named = opts.lookup(query.slice(0, query.indexOf(",")).trim());
    return named && named.filter((c) => c.label.toLowerCase() === query.toLowerCase());
  };

  /** Place rows waiting for the shown edition's index. */
  const waiting = new Set<string>();

  /** Looks a row's place or address up; `before` as in `settle`. */
  const run = (id: string, query: string, before: ResolvedStop | null): void => {
    const ticket = nextTicket(id);
    waiting.delete(id);
    if (!query) return;
    if (opts.lookupAddress && looksLikeAddress(query)) {
      // A pin or place the index has under exactly this name ("42 Elm St")
      // is that place, not a street address.
      const named = placeLookup(query)?.find(
        (c) =>
          c.label.toLowerCase() === query.toLowerCase() ||
          (before !== null && c.label === before.label),
      );
      if (named) {
        patch(id, (s) => settle(s, query, [named], before, null));
        return;
      }
      patch(id, (s) => ({ ...bare(s), pending: true }));
      // A label picked from an approximate hit carries " (approx.)".
      const asked = query.endsWith(APPROX_SUFFIX) ? query.slice(0, -APPROX_SUFFIX.length) : query;
      opts.lookupAddress(asked, id).then(
        (a) => {
          if (!a || tickets.get(id) !== ticket) return;
          const found = a.kind === "hits" ? a.hits.map(addressCandidate) : [];
          patch(id, (s) => settle(s, query, found, before, addressNote(a)));
        },
        (err: unknown) => {
          if (tickets.get(id) !== ticket) return;
          console.warn("atlas: address lookup failed", err);
          patch(id, (s) => ({ ...bare(s), note: "The address could not be looked up" }));
        },
      );
      return;
    }
    const found = placeLookup(query);
    if (found === null) {
      // The edition's index is on its way: `indexLanded` runs the row then.
      waiting.add(id);
      patch(id, (s) => ({ ...bare(s), pending: true }));
      opts.onIndexNeeded?.();
    } else {
      waiting.delete(id);
      patch(id, (s) => settle(s, query, found, before, null));
    }
  };

  return {
    stops,
    roundTrip,
    points,
    add(at) {
      const list = stops.get().slice();
      const s = fresh();
      const i = Math.max(0, Math.min(at ?? list.length - 1, list.length));
      list.splice(i, 0, s);
      stops.set(list);
      return s.id;
    },
    remove(id) {
      const list = stops.get();
      nextTicket(id);
      waiting.delete(id);
      had.delete(id);
      if (list.length <= 2) {
        patch(id, (s) => bare(s, { kind: "place", query: "" }));
        return;
      }
      stops.set(list.filter((s) => s.id !== id));
    },
    move(id, index) {
      const list = stops.get().slice();
      const from = list.findIndex((s) => s.id === id);
      if (from < 0) return;
      const [s] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(index, list.length)), 0, must(s, "s"));
      stops.set(list);
    },
    reverse() {
      stops.set(stops.get().slice().reverse());
    },
    setSource(id, source) {
      had.delete(id);
      if (source.kind === "point") {
        nextTicket(id);
        waiting.delete(id);
        patch(id, (s) => ({
          ...bare(s, source),
          resolved: { lon: source.lon, lat: source.lat, label: source.label },
        }));
        return;
      }
      patch(id, (s) => bare(s, source));
      run(id, source.query.trim(), null);
    },
    choose(id, c) {
      nextTicket(id);
      waiting.delete(id);
      const resolved = asResolved(c);
      had.set(id, resolved);
      patch(id, (s) => ({ ...bare(s, { kind: "place", query: c.label }), resolved }));
    },
    resolve(id, index) {
      const c = stops.get().find((s) => s.id === id)?.candidates[index];
      if (!c) return;
      const resolved = asResolved(c);
      had.set(id, resolved);
      patch(id, (s) => ({ ...bare(s), resolved }));
    },
    reresolve(edition) {
      shown = edition;
      for (const s of stops.get()) {
        if (s.source.kind !== "place") continue;
        run(s.id, s.source.query.trim(), s.resolved ?? had.get(s.id) ?? null);
      }
    },
    indexLanded(edition) {
      shown = edition;
      for (const s of stops.get()) {
        if (!waiting.has(s.id) || s.source.kind !== "place") continue;
        run(s.id, s.source.query.trim(), had.get(s.id) ?? null);
      }
    },
    waitingForIndex() {
      return stops.get().some((s) => waiting.has(s.id));
    },
    indexUnavailable() {
      for (const s of stops.get()) {
        if (!waiting.has(s.id)) continue;
        waiting.delete(s.id);
        nextTicket(s.id);
        // Not found, with the row's usual copy: the user can type again.
        patch(s.id, (x) => bare(x));
      }
    },
  };
}

export interface TripStore {
  get(): JsonValue | null;
  set(value: JsonValue): void;
}

const RANGES: Record<keyof TripSettings, [number, number]> = {
  departHour: [0, 23],
  departMinute: [0, 59],
  mpg: [1, 150],
  fuelPrice: [0, 20],
  hoursPerDay: [1, 24],
};

/** The saved Trip Settings; any field missing or out of range is its default. */
export function loadTrip(store: TripStore): TripSettings {
  const raw = store.get();
  const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = { ...DEFAULT_TRIP };
  for (const k of Object.keys(RANGES) as (keyof TripSettings)[]) {
    const v = (rec as Record<string, JsonValue>)[k];
    const [lo, hi] = RANGES[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi) out[k] = v;
  }
  return out;
}

export function saveTrip(store: TripStore, trip: TripSettings): void {
  store.set({ ...trip });
}
