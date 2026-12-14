import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { Color } from "../../sdk/std/color.ts";
import { signal } from "../../sdk/std/signal.ts";
import type { PlanRequest, PlanResult, Superseded } from "./route-plan.ts";
import {
  REPLAN_DEBOUNCE_MS,
  buildPlanRequest,
  rowNote,
  DATA_LIMITS_NE,
  createDirections,
  dataLimitsLine,
  routingChanged,
  departureDate,
  hasTollData,
  hasFerryData,
  failureText,
  approximateText,
  routingEdition,
  failedLegText,
  optimizedIds,
  parseClock,
  rowState,
  stopColor,
  stopLetter,
  summaryLines,
  validateTrip,
  type DirectionsOptions,
} from "./directions-model.ts";
import type { Itinerary } from "./itinerary.ts";
import { createStops, type Candidate, type Stop } from "./stops.ts";
import { DEFAULT_TRIP } from "./trip.ts";

/** Every catalog edition counts as published. */
const ALL = (): boolean => true;

const BASE_CHOICE = { map: "base", year: 2006 } as const;

const OPTS: DirectionsOptions = { objective: "quickest", avoidTolls: false, avoidFerries: true };

const place = (id: string, label: string, lon = 0, lat = 0): Stop => ({
  id,
  source: { kind: "place", query: label },
  resolved: { lon, lat, label },
  candidates: [],
});
const empty = (id: string): Stop => ({
  id,
  source: { kind: "place", query: "" },
  resolved: null,
  candidates: [],
});
const cand = (label: string, lon: number): Candidate => ({
  id: label,
  label,
  detail: "",
  lon,
  lat: 40,
});
const ambiguous = (id: string): Stop => ({
  id,
  source: { kind: "place", query: "Springfield" },
  resolved: null,
  candidates: [cand("Springfield, IL", -89), cand("Springfield, MO", -93)],
});

describe("letters and colours", () => {
  test("letters run A, B, C … Z, AA", () => {
    expect([0, 1, 2, 25, 26, 27].map(stopLetter)).toEqual(["A", "B", "C", "Z", "AA", "AB"]);
  });
  test("first is success, last is danger, the rest warning", () => {
    expect(stopColor(0, 3).toString()).toBe(Color.success.toString());
    expect(stopColor(1, 3).toString()).toBe(Color.warning.toString());
    expect(stopColor(2, 3).toString()).toBe(Color.danger.toString());
    expect(stopColor(1, 2).toString()).toBe(Color.danger.toString());
  });
});

describe("row state", () => {
  test("empty, resolved, choose and not found", () => {
    expect(rowState(empty("a"))).toBe("empty");
    expect(rowState(place("a", "Denver, CO"))).toBe("resolved");
    expect(rowState(ambiguous("a"))).toBe("choose");
    expect(rowState({ ...empty("a"), source: { kind: "place", query: "Xyzzy" } })).toBe("notFound");
  });
});

describe("plan request", () => {
  const base = {
    roundTrip: false,
    options: OPTS,
    trip: DEFAULT_TRIP,
    edition: "base",
    departDate: 7,
  };

  test("resolved rows become the request's stops; empty rows are skipped", () => {
    const r = buildPlanRequest({
      ...base,
      rows: [place("a", "San Francisco, CA", -122), empty("x"), place("b", "Denver, CO", -105)],
    });
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.req.stops.map((s) => s.label)).toEqual(["San Francisco, CA", "Denver, CO"]);
    expect(r.req.options).toEqual(OPTS);
    expect(r.req.departDate).toBe(7);
    expect(r.letters).toEqual(["A", "C"]);
  });

  test("fewer than two resolved stops waits", () => {
    expect(buildPlanRequest({ ...base, rows: [place("a", "X"), empty("b")] }).kind).toBe("waiting");
  });

  test("an ambiguous or unknown row blocks", () => {
    const r = buildPlanRequest({
      ...base,
      rows: [place("a", "X"), ambiguous("b"), place("c", "Y")],
    });
    expect(r).toEqual({ kind: "blocked", rows: ["b"] });
  });

  const missing = (id: string, label: string): Stop => ({
    id,
    source: { kind: "place", query: label },
    resolved: null,
    candidates: [],
    missingOn: "1992",
  });
  const pending = (id: string): Stop => ({
    id,
    source: { kind: "place", query: "199 Cow Hill Rd, Clinton, CT" },
    resolved: null,
    candidates: [],
    pending: true,
  });

  test("missing blocks the request", () => {
    // Nothing before the missing row to route between.
    expect(
      buildPlanRequest({
        ...base,
        rows: [missing("a", "Haddam"), place("b", "B"), place("c", "C")],
      }),
    ).toEqual({ kind: "blocked", rows: ["a"] });
    expect(
      buildPlanRequest({
        ...base,
        rows: [place("a", "A"), missing("b", "Haddam"), place("c", "C")],
      }),
    ).toEqual({ kind: "blocked", rows: ["b"] });
    // An address still being looked up blocks too.
    expect(buildPlanRequest({ ...base, rows: [place("a", "A"), pending("b")] })).toEqual({
      kind: "blocked",
      rows: ["b"],
    });
    const m = missing("b", "Haddam");
    expect(rowState(m)).toBe("missing");
    expect(rowNote(m)).toBe("Not in the 1992 map");
    expect(
      rowNote({ ...m, note: "Street addresses need a TIGER edition — choose one in Layers." }),
    ).toBe("Street addresses need a TIGER edition — choose one in Layers.");
    expect(rowState(pending("p"))).toBe("pending");
    expect(rowNote(pending("p"))).toBe("Looking up the address…");
    expect(
      rowNote({ ...empty("e"), source: { kind: "place", query: "Haddam" }, pending: true }),
    ).toBe("Loading places…");
    expect(
      rowNote({
        ...empty("e"),
        source: { kind: "place", query: "9 Elm St, Clinton" },
        note: "Not found in the 1992 map",
      }),
    ).toBe("Not found in the 1992 map");
  });

  test("route stops at previous stop", () => {
    const r = buildPlanRequest({
      ...base,
      roundTrip: true,
      rows: [
        place("a", "A", 1),
        place("b", "B", 2),
        missing("c", "Haddam"),
        place("d", "D", 4),
        ambiguous("e"),
      ],
    });
    if (r.kind !== "ready") throw new Error(`not ready: ${JSON.stringify(r)}`);
    expect(r.req.stops.map((s) => s.label)).toEqual(["A", "B"]);
    expect(r.letters).toEqual(["A", "B"]);
    // Stopping short of the trip's end, it does not close the round trip.
    expect(r.req.roundTrip).toBe(false);
  });

  test("a round trip sends each stop once and says so; letters close back to A", () => {
    const r = buildPlanRequest({
      ...base,
      roundTrip: true,
      rows: [place("a", "A"), place("b", "B"), place("c", "C")],
    });
    if (r.kind !== "ready") throw new Error("not ready");
    expect(r.req.stops).toHaveLength(3);
    expect(r.req.roundTrip).toBe(true);
    expect(r.letters).toEqual(["A", "B", "C", "A"]);
  });

  test("the round-trip duplicate in stops.points is not what is sent", () => {
    const stops = createStops({ lookup: () => [] });
    const [a, b] = stops.stops.get();
    stops.setSource(requiredFixtureValue(a, "expected a").id, {
      kind: "point",
      lon: 1,
      lat: 1,
      label: "P",
    });
    stops.setSource(requiredFixtureValue(b, "expected b").id, {
      kind: "point",
      lon: 2,
      lat: 2,
      label: "Q",
    });
    stops.setRoundTrip(true);
    expect(stops.points.get()).toHaveLength(3);
    const r = buildPlanRequest({ ...base, roundTrip: true, rows: stops.stops.get() });
    if (r.kind !== "ready") throw new Error("not ready");
    expect(r.req.stops).toHaveLength(2);
  });
});

describe("failed leg", () => {
  test("names the letters of the leg", () => {
    expect(failedLegText(1, ["A", "B", "C"])).toBe("No route between B and C");
    expect(failedLegText(2, ["A", "B", "C", "A"])).toBe("No route between C and A");
  });
});

describe("summary", () => {
  const it: Itinerary = {
    steps: [
      {
        kind: "arrive",
        heading: "S",
        legMeters: 0,
        totalMeters: 0,
        // Monday 2026-11-16, 11:20 AM local.
        clock: new Date(2026, 10, 16, 11, 20).getTime(),
        path: [],
      },
    ],
    meters: 2261 * 1609.344,
    seconds: 35.35 * 3600,
    days: 5,
    states: ["California", "Nevada", "Utah", "Wyoming", "Colorado", "Nebraska", "Iowa", "Illinois"],
    gallons: 94.2,
    fuelCost: 186.54,
    passes: [],
  };
  test("three lines: totals est., arrival and days, fuel and states", () => {
    expect(summaryLines(it)).toEqual({
      totals: "2,261 mi · 35 h 21 m est.",
      arrival: "Arrive Mon 11:20 AM · 5 days",
      fuel: "94.2 gal · $186.54 fuel · 8 states",
    });
  });
  test("minutes are two digits; one day and one state are singular; noon is PM", () => {
    const one = {
      ...it,
      meters: 12 * 1609.344,
      seconds: 3600 + 5 * 60,
      days: 1,
      states: ["Ohio"],
      fuelCost: 1234.5,
      steps: [
        {
          ...requiredFixtureValue(it.steps[0], "expected it.steps[0]"),
          clock: new Date(2026, 10, 12, 12, 5).getTime(),
        },
      ],
    };
    expect(summaryLines(one)).toEqual({
      totals: "12 mi · 1 h 05 m est.",
      arrival: "Arrive Thu 12:05 PM · 1 day",
      fuel: "94.2 gal · $1,234.50 fuel · 1 state",
    });
  });
});

describe("departure date", () => {
  test("tomorrow's local midnight", () => {
    expect(departureDate(new Date(2026, 10, 12, 15, 30).getTime())).toBe(
      new Date(2026, 10, 13).getTime(),
    );
    expect(departureDate(new Date(2026, 11, 31, 23, 59).getTime())).toBe(
      new Date(2027, 0, 1).getTime(),
    );
  });
});

describe("optimize order", () => {
  test("resolved rows take the new order in the slots they held", () => {
    const rows = [place("a", "A"), empty("x"), place("b", "B"), place("c", "C"), place("d", "D")];
    // Over the resolved rows a, b, c, d: visit a, c, b, d.
    expect(optimizedIds(rows, [0, 2, 1, 3])).toEqual(["a", "x", "c", "b", "d"]);
  });
});

describe("trip settings", () => {
  test("clock text", () => {
    expect(parseClock("08:00")).toEqual({ hour: 8, minute: 0 });
    expect(parseClock("7:5")).toEqual({ hour: 7, minute: 5 });
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("noon")).toBeNull();
  });
  test("valid fields make a TripSettings", () => {
    expect(validateTrip({ depart: "09:30", mpg: "30", price: "2.5", hours: "10" })).toEqual({
      trip: { departHour: 9, departMinute: 30, mpg: 30, fuelPrice: 2.5, hoursPerDay: 10 },
    });
  });
  test("each range is checked", () => {
    const ok = { depart: "08:00", mpg: "24", price: "1.98", hours: "8" };
    expect(validateTrip({ ...ok, mpg: "0" }).error).toBe("Fuel economy must be 1 to 150 mpg.");
    expect(validateTrip({ ...ok, mpg: "151" }).error).toBeDefined();
    expect(validateTrip({ ...ok, price: "-1" }).error).toBe("Fuel price must be $0 to $20.");
    expect(validateTrip({ ...ok, price: "abc" }).error).toBeDefined();
    expect(validateTrip({ ...ok, hours: "25" }).error).toBe("Driving hours must be 1 to 24 a day.");
    expect(validateTrip({ ...ok, depart: "25:00" }).error).toBe(
      "Departure time must be a time of day, like 08:00.",
    );
  });
});

describe("choosing a suggestion", () => {
  test("choose settles the row on that candidate", () => {
    const springfields = [
      cand("Springfield, IL", -89),
      cand("Springfield, MO", -93),
      cand("Springfield, MA", -72),
    ];
    const stops = createStops({ lookup: () => springfields });
    const id = requiredFixtureValue(stops.stops.get()[0], "expected stops.stops.get()[0]").id;
    stops.setSource(id, { kind: "place", query: "Springfield" });
    expect(
      rowState(requiredFixtureValue(stops.stops.get()[0], "expected stops.stops.get()[0]")),
    ).toBe("choose");
    stops.choose(id, requiredFixtureValue(springfields[2], "expected springfields[2]"));
    const row = requiredFixtureValue(stops.stops.get()[0], "expected stops.stops.get()[0]");
    expect(rowState(row)).toBe("resolved");
    expect(row.resolved).toEqual({ lon: -72, lat: 40, label: "Springfield, MA" });
    expect(row.source).toEqual({ kind: "place", query: "Springfield, MA" });
  });
});

describe("createDirections", () => {
  type Pending = {
    req: PlanRequest;
    resolve(r: PlanResult | Superseded): void;
    onPreview?: (coords: [number, number][]) => void;
  };
  function harness(extra: Partial<Parameters<typeof createDirections>[0]> = {}) {
    const sent: Pending[] = [];
    const timers: { fn: () => void; ms: number; live: boolean }[] = [];
    const optimizeOrder: number[][] = [];
    const optimizeEditions: (string | undefined)[] = [];
    const optimizeAvoid: unknown[] = [];
    const edition = signal("base");
    const client = {
      plan: (req: PlanRequest, _lane?: string, onPreview?: (coords: [number, number][]) => void) =>
        new Promise<PlanResult | Superseded>((resolve) => sent.push({ req, resolve, onPreview })),
      optimize: (pts: { lon: number; lat: number }[], e?: string, avoid?: unknown) => {
        optimizeEditions.push(e);
        optimizeAvoid.push(avoid);
        return Promise.resolve(optimizeOrder.shift() ?? pts.map((_, i) => i));
      },
    };
    const stops = createStops({ lookup: () => [] });
    const plan = signal<PlanResult | null>(null);
    let saved: unknown = null;
    const d = createDirections({
      stops,
      routeClient: client,
      plan,
      tripStore: { get: () => null, set: (v) => (saved = v) },
      edition,
      now: () => new Date(2026, 10, 12, 9).getTime(),
      setTimer: (fn, ms) => {
        const t = { fn, ms, live: true };
        timers.push(t);
        return t;
      },
      clearTimer: (h) => ((h as { live: boolean }).live = false),
      ...extra,
    });
    const fire = (): void => {
      for (const t of timers.splice(0)) if (t.live) t.fn();
    };
    const point = (id: string, lon: number): void => {
      stops.setSource(id, { kind: "point", lon, lat: 40, label: `P${String(lon)}` });
    };
    return {
      d,
      stops,
      plan,
      sent,
      timers,
      fire,
      point,
      optimizeOrder,
      optimizeEditions,
      optimizeAvoid,
      edition,
      saved: () => saved,
    };
  }
  const result = (meters: number, failedLeg?: number): PlanResult => ({
    itinerary: {
      steps: [],
      passes: [],
      meters,
      seconds: 0,
      days: 1,
      states: [],
      gallons: 0,
      fuelCost: 0,
    },
    editionUsed: "base",
    ...(failedLeg === undefined ? {} : { failedLeg }),
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));

  test("nothing plans before Get Directions; then at once, and later after 250 ms", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    expect(h.sent).toHaveLength(0);
    expect(h.timers).toHaveLength(0);
    h.d.getDirections();
    expect(h.sent).toHaveLength(1);
    expect(requiredFixtureValue(h.sent[0], "expected h.sent[0]").req.departDate).toBe(
      new Date(2026, 10, 13).getTime(),
    );
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100));
    await flush();
    expect(h.plan.get()?.itinerary.meters).toBe(100);
    expect(h.d.started.get()).toBe(true);

    h.d.avoidTolls.set(true);
    expect(h.sent).toHaveLength(1);
    expect(requiredFixtureValue(h.timers.at(-1), "expected h.timers.at(-1)").ms).toBe(
      REPLAN_DEBOUNCE_MS,
    );
    h.fire();
    expect(h.sent).toHaveLength(2);
    expect(requiredFixtureValue(h.sent[1], "expected h.sent[1]").req.options.avoidTolls).toBe(true);
  });

  test("never plans on the road-less map; the route goes and comes back with the roads", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.edition.set("none");
    h.d.getDirections();
    expect(h.sent).toHaveLength(0);
    expect(h.d.started.get()).toBe(false);
    expect(h.d.canOptimize.get()).toBe(false);
    h.edition.set("base");
    h.d.getDirections();
    expect(h.sent).toHaveLength(1);
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100));
    await flush();
    expect(h.plan.get()?.itinerary.meters).toBe(100);
    // A year with no installed edition: the route leaves the map, unplanned.
    h.edition.set("none");
    h.fire();
    expect(h.plan.get()).toBeNull();
    expect(h.sent).toHaveLength(1);
    // Its roads back: the route comes back (the plan made for them before).
    h.edition.set("base");
    h.fire();
    expect(h.sent).toHaveLength(1);
    expect(h.plan.get()?.itinerary.meters).toBe(100);
    // Planned again once the cache is gone (a disc installed meanwhile).
    h.edition.set("none");
    h.d.clearPlanCache();
    h.edition.set("base");
    h.fire();
    expect(h.sent).toHaveLength(2);
  });

  test("only the latest plan shows", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    h.d.objective.set("shortest");
    h.fire();
    requiredFixtureValue(h.sent[1], "expected h.sent[1]").resolve(result(2));
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(1)); // late: dropped
    await flush();
    expect(h.plan.get()?.itinerary.meters).toBe(2);
  });

  test("a failed leg names its letters; a blocked row clears the plan", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    const c = h.stops.add();
    h.point(c, 3);
    h.d.getDirections();
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(5, 1));
    await flush();
    expect(h.d.failure.get()).toBe("No route between B and C");
    h.stops.setSource(c, { kind: "place", query: "Nowhere" });
    expect(h.d.request.get()).toEqual({ kind: "blocked", rows: [c] });
    expect(h.plan.get()).toBeNull();
    expect(h.d.failure.get()).toBeNull();
    expect(h.d.started.get()).toBe(true);
  });

  test("Clear Route: two empty stops, no plan, not started; a late plan is dropped", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.point(h.stops.add(), 3);
    h.d.getDirections();
    const labels: string[] = [];
    h.stops.onEdit((l) => labels.push(l));
    h.d.clearRoute();
    expect(labels).toEqual(["Clear Route"]);
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(9));
    await flush();
    expect(h.plan.get()).toBeNull();
    expect(h.d.started.get()).toBe(false);
    expect(h.stops.stops.get().map(rowState)).toEqual(["empty", "empty"]);
  });

  test("Add Stop's row goes before the destination, which keeps the last letter", () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    const added = h.stops.add();
    const rows = h.stops.stops.get();
    expect(rows.map((r) => r.id)).toEqual([
      requiredFixtureValue(a, "expected a").id,
      added,
      requiredFixtureValue(b, "expected b").id,
    ]);
    expect(stopColor(rows.length - 1, rows.length).toString()).toBe(Color.danger.toString());
    expect(
      requiredFixtureValue(
        requiredFixtureValue(rows.at(-1), "expected rows.at(-1)").resolved,
        'expected requiredFixtureValue(rows.at(-1), "expected rows.at(-1)").resolved',
      ).label,
    ).toBe("P2");
  });

  test("a plan superseded by someone else's leaves the controller idle", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    expect(h.d.busy.get()).toBe(true);
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve({ superseded: true });
    await flush();
    expect(h.d.busy.get()).toBe(false);
  });

  test("a change undone inside the debounce plans nothing", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(1));
    await flush();
    h.d.avoidTolls.set(true);
    h.d.avoidTolls.set(false);
    h.fire();
    expect(h.sent).toHaveLength(1);
  });

  test("Optimize needs four stops and applies the worker's order", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 0);
    h.point(requiredFixtureValue(b, "expected b").id, 30);
    const c = h.stops.add();
    h.point(c, 20);
    expect(h.d.canOptimize.get()).toBe(false);
    const d = h.stops.add();
    h.point(d, 10);
    expect(h.d.canOptimize.get()).toBe(true);
    h.optimizeOrder.push([0, 2, 1, 3]);
    h.edition.set("atlas-data");
    await h.d.optimize();
    expect(
      h.stops.stops.get().map((s) => requiredFixtureValue(s.resolved, "expected s.resolved").label),
    ).toEqual(["P0", "P10", "P20", "P30"]);
    // Timed on the roads plans use: the edition on the map.
    expect(h.optimizeEditions).toEqual(["atlas-data"]);
    // And avoiding what the plan avoids.
    expect(h.optimizeAvoid).toEqual([{ avoidTolls: false, avoidFerries: false }]);
    h.d.avoidFerries.set(true);
    h.optimizeOrder.push([0, 1, 2, 3]);
    await h.d.optimize();
    expect(h.optimizeAvoid[1]).toEqual({ avoidTolls: false, avoidFerries: true });
  });

  test("Optimize's order is dropped when the trip turned read only meanwhile", async () => {
    let editable = true;
    const h = harness({ editable: () => editable });
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "a").id, 0);
    h.point(requiredFixtureValue(b, "b").id, 30);
    h.point(h.stops.add(), 20);
    h.point(h.stops.add(), 10);
    const before = h.stops.stops.get();
    h.optimizeOrder.push([0, 2, 1, 3]);
    const run = h.d.optimize();
    editable = false;
    await run;
    expect(h.stops.stops.get()).toBe(before);
  });

  test("setTrip saves and re-plans", () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    const trip = { ...DEFAULT_TRIP, mpg: 30 };
    h.d.setTrip(trip);
    expect(h.saved()).toEqual(trip);
    h.fire();
    expect(requiredFixtureValue(h.sent.at(-1), "expected h.sent.at(-1)").req.trip.mpg).toBe(30);
  });

  test("a plan made before for the same stops and edition shows at once (Play)", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100));
    await flush();
    expect(h.d.answered.get()).toBe(h.d.requestKey.get());
    // Another edition: planned by the worker after the debounce.
    h.edition.set("atlas-2006");
    expect(h.d.answered.get()).not.toBe(h.d.requestKey.get());
    h.fire();
    expect(h.sent).toHaveLength(2);
    requiredFixtureValue(h.sent[1], "expected h.sent[1]").resolve(result(200));
    await flush();
    expect(h.plan.get()?.itinerary.meters).toBe(200);
    // Back to the first: no worker, no debounce.
    h.edition.set("base");
    expect(h.sent).toHaveLength(2);
    expect(h.plan.get()?.itinerary.meters).toBe(100);
    expect(h.d.answered.get()).toBe(h.d.requestKey.get());
    h.edition.set("atlas-2006");
    expect(h.plan.get()?.itinerary.meters).toBe(200);
    expect(h.sent).toHaveLength(2);
  });

  test("a late plan is cached under the edition it was asked for, not the one shown", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    // The 1992 answer is still on its way when the map moves on.
    h.edition.set("atlas-2006");
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100));
    await flush();
    h.fire();
    expect(h.sent).toHaveLength(2);
    expect(requiredFixtureValue(h.sent[1], "expected h.sent[1]").req.edition).toBe("atlas-2006");
  });

  test("an edit of the stops, the options or Trip Settings empties the plan cache", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100));
    await flush();
    // Tolls on and off again: the same request, planned afresh.
    h.d.avoidTolls.set(true);
    h.fire();
    requiredFixtureValue(h.sent[1], "expected h.sent[1]").resolve(result(150));
    await flush();
    h.d.avoidTolls.set(false);
    h.fire();
    expect(h.sent).toHaveLength(3);
    requiredFixtureValue(h.sent[2], "expected h.sent[2]").resolve(result(100));
    await flush();
    h.d.clearPlanCache();
    h.edition.set("atlas-2006");
    h.fire();
    requiredFixtureValue(h.sent[3], "expected h.sent[3]").resolve(result(200));
    await flush();
    h.edition.set("base");
    h.fire();
    expect(h.sent).toHaveLength(5);
  });

  test("a plan in flight when the cache is cleared is not cached", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    // A disc is updated while its plan is on its way.
    h.d.clearPlanCache();
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100));
    await flush();
    expect(h.plan.get()?.itinerary.meters).toBe(100);
    h.edition.set("atlas-2006");
    h.fire();
    requiredFixtureValue(h.sent[1], "expected h.sent[1]").resolve(result(200));
    await flush();
    // Back: planned again on the new roads, not the old plan.
    h.edition.set("base");
    h.fire();
    expect(h.sent).toHaveLength(3);
  });

  test("a failed plan answers its request too", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    h.point(requiredFixtureValue(a, "expected a").id, 1);
    h.point(requiredFixtureValue(b, "expected b").id, 2);
    h.d.getDirections();
    requiredFixtureValue(h.sent[0], "expected h.sent[0]").resolve(result(100, 0));
    await flush();
    expect(h.d.answered.get()).toBe(h.d.requestKey.get());
  });

  test("previewRoute shows an in-flight preview, clears on settlement, and drops stale generations", async () => {
    const h = harness();
    const [a, b] = h.stops.stops.get();
    const aid = requiredFixtureValue(a, "expected a").id;
    const bid = requiredFixtureValue(b, "expected b").id;
    h.point(aid, 1);
    h.point(bid, 2);
    h.d.getDirections();
    expect(h.d.previewRoute.get()).toBeNull();
    const first = requiredFixtureValue(h.sent[0], "sent[0]");
    first.onPreview?.([
      [-72.6, 41.5],
      [-72.5, 41.6],
    ]);
    expect(h.d.previewRoute.get()).toEqual([
      [-72.6, 41.5],
      [-72.5, 41.6],
    ]);
    first.resolve(result(100));
    await flush();
    expect(h.d.previewRoute.get()).toBeNull();

    // Re-plan: stale generation's preview is ignored.
    h.point(bid, 3);
    h.fire();
    const second = requiredFixtureValue(h.sent[1], "sent[1]");
    first.onPreview?.([
      [0, 0],
      [1, 1],
    ]);
    expect(h.d.previewRoute.get()).toBeNull();
    second.onPreview?.([
      [-72.6, 41.5],
      [-72.3, 41.4],
    ]);
    expect(h.d.previewRoute.get()).toEqual([
      [-72.6, 41.5],
      [-72.3, 41.4],
    ]);
    h.d.stopRoute();
    expect(h.d.previewRoute.get()).toBeNull();
  });
});

describe("createDirections edge cases", () => {
  test("Get Directions with fewer than two places starts nothing", () => {
    const stops = createStops({ lookup: () => [] });
    let sent = 0;
    const d = createDirections({
      stops,
      routeClient: {
        plan: () => {
          sent++;
          return new Promise(() => {});
        },
        optimize: () => Promise.resolve([]),
      },
      plan: signal(null),
      tripStore: { get: () => null, set: () => {} },
      edition: signal("base"),
      now: () => 0,
    });
    d.getDirections();
    expect(d.started.get()).toBe(false);
    expect(sent).toBe(0);
    d.dispose();
  });

  test("a failed Optimize reports the error", async () => {
    const stops = createStops({ lookup: () => [] });
    const d = createDirections({
      stops,
      routeClient: {
        plan: () => new Promise(() => {}),
        optimize: () => {
          return Promise.reject(new Error("atlas route worker died"));
        },
      },
      plan: signal(null),
      tripStore: { get: () => null, set: () => {} },
      edition: signal("base"),
      now: () => 0,
    });
    const [a, b] = stops.stops.get();
    stops.setSource(requiredFixtureValue(a, "expected a").id, {
      kind: "point",
      lon: 0,
      lat: 0,
      label: "P0",
    });
    stops.setSource(requiredFixtureValue(b, "expected b").id, {
      kind: "point",
      lon: 3,
      lat: 0,
      label: "P3",
    });
    for (const lon of [1, 2]) {
      const id = stops.add();
      stops.setSource(id, { kind: "point", lon, lat: 0, label: `P${String(lon)}` });
    }
    await d.optimize();
    expect(d.error.get()).toBe("atlas route worker died");
    d.dispose();
  });
});

describe("the edition's data-limits line", () => {
  test("the Natural Earth editions name Natural Earth", () => {
    expect(dataLimitsLine("base", null, BASE_CHOICE, ALL)).toBe(DATA_LIMITS_NE);
    expect(dataLimitsLine("atlas-data", true, BASE_CHOICE, ALL)).toBe(DATA_LIMITS_NE);
    // Not read yet: the disc is assumed to have its roads.
    expect(dataLimitsLine("atlas-data", null, BASE_CHOICE, ALL)).toBe(DATA_LIMITS_NE);
  });
  test("the disc's roads are read again only when a known marker changes", () => {
    expect(routingChanged(null, true)).toBe(false);
    expect(routingChanged(null, false)).toBe(false);
    expect(routingChanged(true, true)).toBe(false);
    expect(routingChanged(false, true)).toBe(true);
    expect(routingChanged(true, false)).toBe(true);
  });

  test("a Detailed disc built before directions names the built-in highways", () => {
    expect(dataLimitsLine("atlas-data", false, BASE_CHOICE, ALL)).toBe(
      "Detailed map shown; directions use the built-in highways until the Detailed disc is updated.",
    );
  });
  test("TIGER line", () => {
    expect(dataLimitsLine("atlas-1992", true, { map: "year", year: 1992 }, ALL)).toBe(
      "1992 map: no one-way or turn data; times are estimates.",
    );
    expect(dataLimitsLine("atlas-2000", null, { map: "year", year: 2000 }, ALL)).toBe(
      "2000 map: no one-way or turn data; times are estimates.",
    );
  });
  test("old TIGER disc", () => {
    expect(dataLimitsLine("atlas-2006", false, { map: "year", year: 2006 }, ALL)).toBe(
      "2006 map shown; directions use the built-in highways.",
    );
    expect(routingEdition("atlas-2006", false)).toBe("base");
  });
});

describe("the road-less map", () => {
  test("nothing routes on it, and the line says why", () => {
    expect(routingEdition("none", null)).toBeNull();
    expect(hasTollData(routingEdition("none", null))).toBe(false);
    expect(hasFerryData(routingEdition("none", null))).toBe(false);
    expect(dataLimitsLine("none", null, { map: "year", year: 1850 }, ALL)).toBe(
      "No road map for 1850.",
    );
    expect(dataLimitsLine("none", null, { map: "year", year: 2001 }, ALL)).toBe(
      "The 2001 Edition is not installed. Install it from Layers to get directions.",
    );
    // Ruling 117 unchanged.
    expect(dataLimitsLine("atlas-1992", false, { map: "year", year: 1992 }, ALL)).toBe(
      "1992 map shown; directions use the built-in highways.",
    );
  });

  test("the rows ask for no plan on it", () => {
    const plan = buildPlanRequest({
      rows: [place("a", "A", 1), place("b", "B", 2)],
      roundTrip: false,
      options: OPTS,
      trip: DEFAULT_TRIP,
      edition: "none",
      departDate: 0,
    });
    expect(plan).toEqual({ kind: "noRoads" });
  });
});

describe("an edition that never routes (the 1980 city maps)", () => {
  test("nothing routes on it — never the built-in highways — and the line says why", () => {
    for (const discRouting of [null, true, false])
      expect(routingEdition("atlas-1980", discRouting)).toBeNull();
    expect(hasTollData(routingEdition("atlas-1980", null))).toBe(false);
    expect(dataLimitsLine("atlas-1980", null, { map: "year", year: 1985 }, ALL)).toBe(
      "The 1980 city maps have no road classes, so Atlas cannot tell a freeway overpass from a crossing. No directions on this map.",
    );
  });

  test("the rows ask for no plan on it", () => {
    const plan = buildPlanRequest({
      rows: [place("a", "A", 1), place("b", "B", 2)],
      roundTrip: false,
      options: OPTS,
      trip: DEFAULT_TRIP,
      edition: "atlas-1980",
      departDate: 0,
    });
    expect(plan).toEqual({ kind: "noRoads" });
  });
});

describe("the routing edition and its toll data", () => {
  test("Detailed routes on its own roads unless its disc has none", () => {
    expect(routingEdition("atlas-data", true)).toBe("atlas-data");
    expect(routingEdition("atlas-data", null)).toBe("atlas-data");
    expect(routingEdition("atlas-data", false)).toBe("base");
    expect(routingEdition("atlas-2000", null)).toBe("atlas-2000");
    expect(routingEdition("atlas-1992", true)).toBe("atlas-1992");
    expect(routingEdition("base", null)).toBe("base");
  });
  test("the Natural Earth editions have toll data; others do not", () => {
    expect(hasTollData("base")).toBe(true);
    expect(hasTollData("atlas-data")).toBe(true);
    expect(hasTollData("atlas-1992")).toBe(false);
  });
  test("tolls hidden on TIGER", () => {
    expect(hasTollData("atlas-2000")).toBe(false);
    for (const e of ["base", "atlas-data", "atlas-1992", "atlas-2000", "atlas-2006"])
      expect(hasFerryData(e)).toBe(true);
  });
  test("failure and approximate-leg text", () => {
    const base = { itinerary: {} as never, editionUsed: "atlas-1992" };
    expect(
      failureText({ ...base, failedLeg: 1, failure: { reason: "budget", miles: 250 } }, [
        "A",
        "B",
        "C",
      ]),
    ).toBe("No route found within 250 mi");
    expect(
      failureText({ ...base, failedLeg: 1, failure: { reason: "unroutable" } }, ["A", "B", "C"]),
    ).toBe("No route between B and C");
    expect(failureText(base, ["A", "B"])).toBeNull();
    expect(approximateText({ ...base, approximateLegs: [0] }, "quickest")).toBe(
      "Quickest by main roads (long trip)",
    );
    expect(approximateText({ ...base, approximateLegs: [0] }, "shortest")).toBe(
      "Shortest by main roads (long trip)",
    );
    expect(approximateText(base, "quickest")).toBeNull();
  });
});
