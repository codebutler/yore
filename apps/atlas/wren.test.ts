// The Atlas Wren service (wren.ts, script-service.ts) over a fake trip
// window: its places, a routing worker that answers a fixture plan, and its
// pins.
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { buildSearchIndex, type FormerAnswer } from "./search-index.ts";
import { signal } from "../../sdk/std/signal.ts";
import { stub } from "../../sdk/wren/bindings/define.ts";
import { Atlas } from "../../sdk/wren/generated/apps/atlas/Atlas.ts";
import { createTestVM } from "../../sdk/wren/test-vm.ts";
import { searchBusinesses } from "./businesses/model.ts";
import { yearBit, type BusinessRow, type BusinessesMeta } from "./businesses/format.ts";
import { buildPlacesIndex, searchPlaces } from "./places/model.ts";
import { decodeFeatures, encodeFeatures } from "./places/format.ts";
import type { AddressAnswer } from "./address-answer.ts";
import type { AtlasRoute } from "./wren.ts";
import {
  createAtlasService,
  createShownRouteLead,
  shownRouteValue,
  windowScriptTarget,
  type WindowTargetDeps,
} from "./script-service.ts";
import type { PlanRequest, PlanResult } from "./route-plan.ts";
import { SUPERSEDED } from "./route-client.ts";
import type { Itinerary, Step } from "./itinerary.ts";
import { DEFAULT_TRIP } from "./trip.ts";
import { MAX_PINS, MAX_STOPS, MAX_STRING, type TripPin } from "./trip-file.ts";

const MI = 1609.344;
const DENVER: [number, number] = [-104.99, 39.74];
const CHEYENNE: [number, number] = [-104.82, 41.14];

const index = buildSearchIndex({
  cities: [
    { name: "Denver", state: "Colorado", lon: DENVER[0], lat: DENVER[1], pop: 715_000 },
    { name: "Cheyenne", state: "Wyoming", lon: CHEYENNE[0], lat: CHEYENNE[1], pop: 65_000 },
    { name: "Springfield", state: "Illinois", lon: -89.65, lat: 39.8, pop: 114_000 },
    { name: "Springfield", state: "Missouri", lon: -93.29, lat: 37.21, pop: 169_000 },
  ],
  roads: [],
  pins: [],
  lat: 40,
  extent: [-125, 24, -66.5, 49.5],
});

const step = (kind: Step["kind"], over: Partial<Step>): Step => ({
  kind,
  heading: "N",
  legMeters: 0,
  totalMeters: 0,
  clock: new Date(2026, 10, 18, 8).getTime(),
  path: [],
  ...over,
});

/** A Denver → Cheyenne plan: depart north on I-25 (its 101 mi follow the
 *  row), cross into Wyoming, arrive. A step's total is where it is. */
const ITINERARY: Itinerary = {
  steps: [
    step("depart", {
      near: "Denver",
      road: { kind: "interstate", number: "25", name: "I-25" },
      legMeters: 101 * MI,
    }),
    step("state", { state: "Wyoming", totalMeters: 92.3 * MI }),
    step("arrive", { near: "Cheyenne", totalMeters: 101 * MI }),
  ],
  passes: [],
  meters: 101 * MI,
  seconds: 95 * 60,
  days: 1,
  states: ["Colorado", "Wyoming"],
  gallons: 4,
  fuelCost: 14,
};
const PLAN: PlanResult = { itinerary: ITINERARY, editionUsed: "base" };

function fakeWindow(
  opts: {
    editable?: boolean;
    plan?: PlanResult;
    address?: AddressAnswer;
    /** Plans and addresses wait until their lane is cancelled. */
    hold?: boolean;
    /** Addresses come back superseded (a newer query in the lane). */
    dropAddresses?: boolean;
    /** The routing worker's former places answer (none by default). */
    former?: FormerAnswer;
    pins?: TripPin[];
    findOverlays?: WindowTargetDeps["findOverlays"];
    /** The edition on the map (default "base"); a function reads it live. */
    edition?: string | (() => string);
  } = {},
) {
  const sent: { req: PlanRequest; lane: string | undefined }[] = [];
  const cancelled: string[] = [];
  const held = new Map<string, () => void>();
  let pins: TripPin[] = opts.pins ?? [];
  const edits: string[] = [];
  const editable = opts.editable ?? true;
  /** Resolves `value` now, or Superseded once its lane is cancelled when holding. */
  const answer = <T>(lane: string, value: T): Promise<T | typeof SUPERSEDED> =>
    opts.hold
      ? new Promise((resolve) =>
          held.set(lane, () => {
            resolve(SUPERSEDED);
          }),
        )
      : Promise.resolve(value);
  const deps: WindowTargetDeps = {
    edition: () => (typeof opts.edition === "function" ? opts.edition() : (opts.edition ?? "base")),
    editable: () => editable,
    index: () => Promise.resolve({ ...index, pins: pins.slice() }),
    findOverlays:
      opts.findOverlays ?? (() => ({ center: DENVER, year: null, places: null, businesses: null })),
    routeClient: {
      plan: (req, lane = "plan") => {
        sent.push({ req, lane });
        return answer(lane, opts.plan ?? PLAN);
      },
      // An address answers on a later turn, as the routing worker does.
      address: async (_edition, _query, lane = "find") => {
        await new Promise((r) => setTimeout(r, 1));
        if (opts.dropAddresses) return SUPERSEDED;
        return answer(lane, opts.address ?? { kind: "needTiger" });
      },
      regionalStreets: () => Promise.resolve({ hits: [], total: 0 }),
      former: async (_query, _limit, lane = "find") => {
        await new Promise((r) => setTimeout(r, 1));
        return answer(lane, opts.former ?? null);
      },
      cancel: (lane) => {
        cancelled.push(lane);
        held.get(lane)?.();
        held.delete(lane);
      },
    },
    trip: () => DEFAULT_TRIP,
    now: () => new Date(2026, 10, 17, 12).getTime(),
    pins: () => pins,
    // As the engine does: a read-only trip refuses silently.
    addPin: (lon, lat, label) => {
      if (!editable) return;
      pins = [
        ...pins,
        { id: `pin-${String(pins.length + 1)}`, lon, lat, label, n: pins.length + 1 },
      ];
      edits.push("Drop Pushpin");
    },
    removePin: (id) => {
      if (!editable) return;
      pins = pins.filter((p) => p.id !== id);
      edits.push("Remove Pushpin");
    },
  };
  const service = createAtlasService(() => Promise.resolve(windowScriptTarget(deps)));
  return { service, sent, edits, cancelled, held, pins: () => pins };
}

/** Lets the pending turns (lookups, the fake worker's delay) run. */
const turns = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 2));
};

describe("the Atlas Wren service", () => {
  test("route answers values", async () => {
    const w = fakeWindow();
    const r = await w.service.route(["Denver, CO", "Cheyenne, WY"]);
    expect(r.stops).toEqual(["Denver, CO", "Cheyenne, WY"]);
    expect(r.steps.length).toBeGreaterThan(0);
    expect(Math.abs(r.miles - ITINERARY.meters / MI)).toBeLessThan(1);
    expect(r.minutes).toBe(95);
    expect(r.edition).toBe("base");
    expect(r.approximate).toBe(false);
    expect(requiredFixtureValue(r.steps[0], "r.steps[0]").text).toBe("Depart Denver north on I-25");
    expect(r.steps[0]).toMatchObject({ heading: "N", miles: 101, totalMiles: 0 });
    expect(r.steps[1]).toMatchObject({ heading: "", miles: 0, totalMiles: 92.3 });
    expect(r.steps[2]).toMatchObject({ miles: 0, totalMiles: 101 });
    // The stops were resolved as stop rows: Denver's own place, in the
    // scripts' own lane (never the window's "plan").
    expect(w.sent).toHaveLength(1);
    expect(requiredFixtureValue(w.sent[0], "w.sent[0]").req.stops[0]).toMatchObject({
      lon: DENVER[0],
      lat: DENVER[1],
    });
    expect(requiredFixtureValue(w.sent[0], "w.sent[0]").req.options).toEqual({
      objective: "quickest",
      avoidTolls: false,
      avoidFerries: false,
    });
    expect(requiredFixtureValue(w.sent[0], "w.sent[0]").lane).toMatch(/^script-/);
  });

  test("route options reach the plan", async () => {
    const w = fakeWindow();
    await w.service.route(["Denver", "Cheyenne"], {
      objective: "shortest",
      avoidTolls: true,
      roundTrip: true,
    });
    expect(requiredFixtureValue(w.sent[0], "w.sent[0]").req.options).toEqual({
      objective: "shortest",
      avoidTolls: true,
      avoidFerries: false,
    });
    expect(requiredFixtureValue(w.sent[0], "w.sent[0]").req.roundTrip).toBe(true);
  });

  test("an unknown stop is NOT_FOUND", async () => {
    const w = fakeWindow();
    const err = await w.service.route(["Denver, CO", "Atlantis"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NOT_FOUND", message: "Atlantis" });
    // A stop that names two places is no one place either.
    const two = await w.service.route(["Denver", "Springfield"]).catch((e: unknown) => e);
    expect(two).toMatchObject({ code: "NOT_FOUND", message: "Springfield" });
    expect(w.sent).toHaveLength(0);
  });

  test("an address stop waits for its lookup, as a stop row does", async () => {
    const hit = (label: string, lon: number, lat: number) => ({
      id: `addr:${label}`,
      label,
      detail: "Denver, CO 80202",
      marks: [],
      lon,
      lat,
    });
    const w = fakeWindow({
      address: { kind: "hits", hits: [hit("1701 Wynkoop St", -105, 39.75)] },
    });
    const r = await w.service.route(["1701 Wynkoop St, Denver CO", "Cheyenne"]);
    expect(r.stops[0]).toBe("1701 Wynkoop St, Denver CO");
    expect(requiredFixtureValue(w.sent[0], "w.sent[0]").req.stops[0]).toMatchObject({
      lon: -105,
      lat: 39.75,
    });
    // An address the edition cannot look up is no place.
    const none = fakeWindow();
    const err = await none.service
      .route(["1701 Wynkoop St, Denver CO", "Cheyenne"])
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NOT_FOUND", message: "1701 Wynkoop St, Denver CO" });
  });

  test("an address with no answer is no place, and never hangs", async () => {
    const w = fakeWindow({ dropAddresses: true });
    const err = await w.service
      .route(["1701 Wynkoop St, Denver CO", "Cheyenne"])
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NOT_FOUND", message: "1701 Wynkoop St, Denver CO" });
  });

  test("script inputs are capped as a trip file caps them", async () => {
    const w = fakeWindow();
    const invalid = async (p: Promise<unknown>, says: string) => {
      const err = await p.catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "INVALID_ARGUMENT" });
      expect((err as Error).message).toContain(says);
    };
    const long = "x".repeat(MAX_STRING + 1);
    await invalid(
      w.service.route(Array.from({ length: MAX_STOPS + 1 }, () => "Denver")),
      `at most ${String(MAX_STOPS)} stops`,
    );
    await invalid(w.service.route(["Denver", long]), "a stop is longer than");
    await invalid(w.service.find(long), "a query is longer than");
    await invalid(w.service.addPin(-104.99, 39.74, long), "a label is longer than");
    await invalid(w.service.removePin("p".repeat(65)), "a pushpin id is longer than 64");
    await invalid(w.service.addPin(181, 39.74, "Off the globe"), "no place at 181");
    await invalid(w.service.addPin(-104.99, -91, "Off the globe"), "no place at");
    // Nothing was looked up, planned or written.
    expect(w.sent).toEqual([]);
    expect(w.edits).toEqual([]);
    // Exactly at the caps is fine.
    await w.service.addPin(-180, 90, "x".repeat(MAX_STRING));
    expect(w.edits).toEqual(["Drop Pushpin"]);
  });

  test("a trip with MAX_PINS pushpins takes no more", async () => {
    const full = Array.from({ length: MAX_PINS }, (_v, i) => ({
      id: `p${String(i)}`,
      lon: 0,
      lat: 0,
      label: "pin",
      n: i + 1,
    }));
    const w = fakeWindow({ pins: full });
    const err = await w.service.addPin(1, 1, "one more").catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(w.edits).toEqual([]);
  });

  test("a program that ends drops its plan, in the worker too", async () => {
    const w = fakeWindow({ hold: true });
    const program = new AbortController();
    const asked = w.service.route(["Denver", "Cheyenne"], undefined, program.signal);
    await turns();
    expect(w.sent).toHaveLength(1);
    const lane = requiredFixtureValue(
      requiredFixtureValue(w.sent[0], "w.sent[0]").lane,
      'requiredFixtureValue(w.sent[0], "w.sent[0]").lane',
    );
    program.abort();
    expect(await asked.catch((e: unknown) => e)).toMatchObject({ code: "CANCELLED" });
    // The plan's own lane was cancelled (the client drops it and tells the worker).
    expect(w.cancelled).toEqual([lane]);
    // A program that has ended plans nothing.
    const again = await w.service
      .route(["Denver", "Cheyenne"], undefined, program.signal)
      .catch((e: unknown) => e);
    expect(again).toMatchObject({ code: "CANCELLED" });
    expect(w.sent).toHaveLength(1);
  });

  test("a program that ends while an address stop is looked up drops the lookup", async () => {
    const w = fakeWindow({ hold: true });
    const program = new AbortController();
    const asked = w.service.route(
      ["1701 Wynkoop St, Denver CO", "Cheyenne"],
      undefined,
      program.signal,
    );
    await turns();
    expect(w.held.size).toBe(1);
    program.abort();
    expect(await asked.catch((e: unknown) => e)).toMatchObject({ code: "CANCELLED" });
    expect(w.cancelled).toHaveLength(1);
    expect(w.held.size).toBe(0);
    expect(w.sent).toEqual([]);
  });

  test("a leg with no road is NO_ROUTE", async () => {
    const w = fakeWindow({ plan: { ...PLAN, failedLeg: 0 } });
    const err = await w.service.route(["Denver", "Cheyenne"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NO_ROUTE", message: "No route between A and B" });
  });

  test("a route on the road-less map is NO_ROUTE, and nothing is planned", async () => {
    const w = fakeWindow({ edition: "none" });
    const err = await w.service.route(["Denver", "Cheyenne"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NO_ROUTE", message: "the map shows no roads to plan on" });
    expect(w.sent).toEqual([]);
    expect(await w.service.edition()).toBe("none");
  });

  test("a map that turns road-less while the stops are looked up plans nothing", async () => {
    const seen: string[] = [];
    const w = fakeWindow({
      // Base for the up-front check and both stop lookups; road-less after.
      edition: () => {
        const e = seen.length < 3 ? "base" : "none";
        seen.push(e);
        return e;
      },
    });
    const err = await w.service.route(["Denver", "Cheyenne"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NO_ROUTE", message: "the map shows no roads to plan on" });
    expect(seen).toEqual(["base", "base", "base", "none"]);
    expect(w.sent).toEqual([]);
  });

  test("addPin on a read-only trip is refused", async () => {
    const w = fakeWindow({ editable: false });
    const err = await w.service.addPin(-104.99, 39.74, "Union Station").catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "READ_ONLY", message: "this trip is shared read-only" });
    const remove = await w.service.removePin("pin-1").catch((e: unknown) => e);
    expect(remove).toMatchObject({ code: "READ_ONLY" });
    expect(w.edits).toEqual([]);
  });

  test("pins are trip edits, one each", async () => {
    const w = fakeWindow();
    const pin = await w.service.addPin(-104.99, 39.74, "Union Station");
    expect(pin).toEqual({ id: "pin-1", label: "Union Station", lon: -104.99, lat: 39.74 });
    expect(await w.service.pins()).toEqual([pin]);
    // Find sees the trip's pins.
    expect((await w.service.find("Union")).map((p) => [p.name, p.kind])).toEqual([
      ["Union Station", "pin"],
    ]);
    await w.service.removePin(pin.id);
    expect(await w.service.pins()).toEqual([]);
    expect(w.edits).toEqual(["Drop Pushpin", "Remove Pushpin"]);
    const gone = await w.service.removePin(pin.id).catch((e: unknown) => e);
    expect(gone).toMatchObject({ code: "NOT_FOUND", message: "pin-1" });
  });

  test("find lists places by Find's groups", async () => {
    const w = fakeWindow();
    const found = await w.service.find("Denver");
    const first = requiredFixtureValue(found[0], "the first place found");
    expect(Object.keys(first).sort()).toEqual(["detail", "kind", "lat", "lon", "name", "years"]);
    expect(first).toMatchObject({ name: "Denver", lon: DENVER[0], lat: DENVER[1], kind: "city" });
    expect(first.detail).toContain("CO");
    expect(first.years).toEqual([]);
    expect(
      requiredFixtureValue(
        (await w.service.find("39.74, -104.99"))[0],
        '(await w.service.find("39.74, -104.99"))[0]',
      ).kind,
    ).toBe("coordinates");
    expect(await w.service.edition()).toBe("base");
  });

  test("find lists the worker's former places after the highways", async () => {
    const w = fakeWindow({
      former: {
        hits: [
          {
            id: "former:1",
            label: "Denver Mill (historical)",
            detail: "Locale · CO · Denver County",
            marks: [0, 1, 2, 3, 4, 5],
            lon: -105,
            lat: 39.7,
          },
        ],
        total: 1,
      },
    });
    const found = await w.service.find("Denver");
    expect(found.map((p) => p.kind)).toEqual(["city", "former"]);
    expect(found[1]).toMatchObject({ name: "Denver Mill (historical)", kind: "former" });
  });

  test("Wren finds rest areas and the 1998 map's restaurants with their listing years", async () => {
    const center: [number, number] = [-72.65, 41.55];
    const places = buildPlacesIndex(
      decodeFeatures(
        encodeFeatures([
          {
            id: 1,
            name: "Hilltop Rest Area",
            cls: "Rest area",
            state: "CT",
            county: "Middlesex",
            lon: center[0],
            lat: center[1],
            elev: null,
            pop: 0,
            year: 0,
            nhl: false,
          },
        ]),
      ),
    );
    const diner: BusinessRow = {
      name: "Elm Diner",
      street: "12 Main St",
      city: "Middletown",
      st: "CT",
      zip: "06457",
      phone: "8605550100",
      sic: "581208",
      years: yearBit(1995) | yearBit(1998),
      lon: -7265000,
      lat: 4155000,
      prec: 0,
      src: 0,
      spc: -1,
      since: "",
    };
    const tiles = new Map([[0, [diner, { ...diner, name: "Old Diner", years: yearBit(1995) }]]]);
    const meta: BusinessesMeta = {
      tiles: "businesses/tiles.bin",
      states: ["CT"],
      coverage: { CT: [1995, 1998] },
      headings6: { "581208": "Restaurants" },
      headings4: {},
      count: 2,
    };
    let year: number | null = null;
    const w = fakeWindow({
      findOverlays: () => ({
        center,
        year,
        places: { search: (request) => Promise.resolve(searchPlaces(places, request)) },
        businesses: {
          search: (request) => Promise.resolve(searchBusinesses(tiles, meta, request)),
        },
      }),
    });
    const vm = await createTestVM({
      stdlib: true,
      hosts: { bindings: [stub(Atlas, { find: ({ query }) => w.service.find(query) })] },
    });
    try {
      expect(
        await vm.interpret(`
        import "atlas" for Atlas
        for (hit in Atlas.find("rest areas")) System.print("%(hit.kind): %(hit.name)")
      `),
      ).toBe(0);
      expect(vm.output()).toBe("place: Hilltop Rest Area\n");
      year = 1998;
      vm.reset();
      expect(
        await vm.interpret(`
        import "atlas" for Atlas
        System.print(Atlas.find("rest areas").count)
        for (hit in Atlas.find("restaurants")) {
          System.print("%(hit.kind): %(hit.name) %(hit.years.join(", "))")
        }
      `),
      ).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe("0\nbusiness: Elm Diner 1995, 1998\n");
    } finally {
      await vm.dispose();
    }
  });

  test("the shown route names its stops; no plan or a failed one is null", () => {
    expect(shownRouteValue(PLAN)).toMatchObject({ stops: ["Denver", "Cheyenne"], miles: 101 });
    expect(shownRouteValue(null)).toBeNull();
    expect(shownRouteValue({ ...PLAN, failedLeg: 0 })).toBeNull();
  });
});

type Shows = ReturnType<typeof signal<AtlasRoute | null>>;

describe("Atlas.shownRoute follows the trip window worked in last", () => {
  const route = (miles: number): AtlasRoute => ({
    stops: ["A", "B"],
    edition: "base",
    miles,
    minutes: 1,
    approximate: false,
    steps: [],
  });

  test("the lead's changes are published, another window's are not", () => {
    const published: (number | null)[] = [];
    const lead = createShownRouteLead<Shows>(
      (r) => published.push(r?.miles ?? null),
      (v) => v,
    );
    const first = signal<AtlasRoute | null>(null);
    const second = signal<AtlasRoute | null>(null);
    lead.built(first);
    lead.built(second);
    first.set(route(10));
    // The second window's plan, while the first leads: nothing.
    second.set(route(20));
    expect(published).toEqual([10]);
    // Scripts act on the lead too.
    expect(lead.lead()).toBe(first);
    // Activating the second hands it the lead and its route.
    lead.activated(second);
    expect(lead.lead()).toBe(second);
    first.set(route(11));
    expect(published).toEqual([10, 20]);
    // Back to the first, which has no route now.
    first.set(null);
    lead.activated(first);
    expect(published).toEqual([10, 20, null]);
    // The same value again is not published again.
    lead.activated(first);
    expect(published).toEqual([10, 20, null]);
  });

  test("a closing lead hands over to the next trip window, the last to null; quit is null", () => {
    const published: (number | null)[] = [];
    const lead = createShownRouteLead<Shows>(
      (r) => published.push(r?.miles ?? null),
      (v) => v,
    );
    const first = signal<AtlasRoute | null>(route(10));
    const second = signal<AtlasRoute | null>(route(20));
    const stopFirst = lead.built(first);
    lead.built(second);
    expect(published).toEqual([10]);
    // A window that does not lead closes: nothing changes.
    lead.closed(second, first);
    expect(published).toEqual([10]);
    lead.built(second);
    lead.activated(second);
    stopFirst();
    lead.closed(second, first);
    expect(published).toEqual([10, 20, 10]);
    lead.closed(first, null);
    expect(published).toEqual([10, 20, 10, null]);
    lead.built(first);
    expect(published).toEqual([10, 20, 10, null, 10]);
    lead.quit();
    expect(published).toEqual([10, 20, 10, null, 10, null]);
    expect(lead.lead()).toBeNull();
  });
});
