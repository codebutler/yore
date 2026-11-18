// Stop-list logic for Atlas. Pure and headless (bun-tested); it runs in the
// routing worker where it needs the network.

import { atIndex, must } from "./must.ts";
import { type ReadSignal, type Signal, computed, signal } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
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
}

const asResolved = (c: Candidate): ResolvedStop => ({ lon: c.lon, lat: c.lat, label: c.label });

/** The stop list: two empty stops to begin with, ids never reused. */
export function createStops(opts: { lookup(query: string): Candidate[] }): StopsModel {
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
      if (list.length <= 2) {
        patch(id, (s) => ({
          ...s,
          source: { kind: "place", query: "" },
          resolved: null,
          candidates: [],
        }));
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
      if (source.kind === "point") {
        patch(id, (s) => ({
          ...s,
          source,
          resolved: { lon: source.lon, lat: source.lat, label: source.label },
          candidates: [],
        }));
        return;
      }
      const query = source.query.trim();
      const found = query ? opts.lookup(query) : [];
      const exact = found.find((c) => c.label.toLowerCase() === query.toLowerCase());
      const one = found.length === 1 ? found[0] : exact;
      patch(id, (s) => ({
        ...s,
        source,
        resolved: one ? asResolved(one) : null,
        candidates: one ? [] : found,
      }));
    },
    choose(id, c) {
      patch(id, (s) => ({
        ...s,
        source: { kind: "place", query: c.label },
        resolved: asResolved(c),
        candidates: [],
      }));
    },
    resolve(id, index) {
      patch(id, (s) => {
        const c = s.candidates[index];
        return c ? { ...s, resolved: asResolved(c), candidates: [] } : s;
      });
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
