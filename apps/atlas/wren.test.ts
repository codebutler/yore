// The Atlas Wren service (wren.ts, script-service.ts) over a fake trip
// window: its places, a routing worker that answers a fixture plan, and its
// pins.
import { describe, expect, test } from "bun:test";
import { buildSearchIndex } from "./search-index.ts";
import {
  createAtlasService,
  shownRouteValue,
  windowScriptTarget,
  type WindowTargetDeps,
} from "./script-service.ts";
import type { PlanRequest, PlanResult } from "./route-plan.ts";
import type { Itinerary, Step } from "./itinerary.ts";
import { DEFAULT_TRIP } from "./trip.ts";
import type { TripPin } from "./trip-file.ts";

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

/** A Denver → Cheyenne plan: depart, I-25 north, arrive (101 mi). */
const ITINERARY: Itinerary = {
  steps: [
    step("depart", { near: "Denver", road: { kind: "interstate", number: "25", name: "I-25" } }),
    step("continue", {
      road: { kind: "interstate", number: "25", name: "I-25" },
      legMeters: 101 * MI,
      totalMeters: 101 * MI,
    }),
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

function fakeWindow(opts: { editable?: boolean; plan?: PlanResult } = {}) {
  const sent: { req: PlanRequest; lane: string | undefined }[] = [];
  let pins: TripPin[] = [];
  const edits: string[] = [];
  const editable = opts.editable ?? true;
  const deps: WindowTargetDeps = {
    edition: () => "base",
    editable: () => editable,
    index: async () => ({ ...index, pins: pins.slice() }),
    routeClient: {
      plan: async (req, lane) => {
        sent.push({ req, lane });
        return opts.plan ?? PLAN;
      },
      address: async () => ({ kind: "needTiger" }),
    },
    trip: () => DEFAULT_TRIP,
    now: () => new Date(2026, 10, 17, 12).getTime(),
    pins: () => pins,
    // As the engine does: a read-only trip refuses silently.
    addPin: (lon, lat, label) => {
      if (!editable) return;
      pins = [...pins, { id: `pin-${pins.length + 1}`, lon, lat, label, n: pins.length + 1 }];
      edits.push("Drop Pushpin");
    },
    removePin: (id) => {
      if (!editable) return;
      pins = pins.filter((p) => p.id !== id);
      edits.push("Remove Pushpin");
    },
  };
  const service = createAtlasService(async () => windowScriptTarget(deps));
  return { service, sent, edits, pins: () => pins };
}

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
    expect(r.steps[0]!.text).toBe("Depart Denver north on I-25");
    expect(r.steps[1]).toMatchObject({ heading: "N", miles: 101, totalMiles: 101 });
    // The stops were resolved as stop rows: Denver's own place, in the
    // scripts' own lane (never the window's "plan").
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.req.stops[0]).toMatchObject({ lon: DENVER[0], lat: DENVER[1] });
    expect(w.sent[0]!.req.options).toEqual({
      objective: "quickest",
      avoidTolls: false,
      avoidFerries: false,
    });
    expect(w.sent[0]!.lane).toMatch(/^script-/);
  });

  test("route options reach the plan", async () => {
    const w = fakeWindow();
    await w.service.route(["Denver", "Cheyenne"], {
      objective: "shortest",
      avoidTolls: true,
      roundTrip: true,
    });
    expect(w.sent[0]!.req.options).toEqual({
      objective: "shortest",
      avoidTolls: true,
      avoidFerries: false,
    });
    expect(w.sent[0]!.req.roundTrip).toBe(true);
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

  test("a leg with no road is NO_ROUTE", async () => {
    const w = fakeWindow({ plan: { ...PLAN, failedLeg: 0 } });
    const err = await w.service.route(["Denver", "Cheyenne"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "NO_ROUTE", message: "No route between A and B" });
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
    expect(found[0]).toEqual({
      name: "Denver",
      detail: expect.stringContaining("CO"),
      lon: DENVER[0],
      lat: DENVER[1],
      kind: "city",
    });
    expect((await w.service.find("39.74, -104.99"))[0]!.kind).toBe("coordinates");
    expect(await w.service.edition()).toBe("base");
  });

  test("the shown route names its stops; no plan or a failed one is null", () => {
    expect(shownRouteValue(PLAN)).toMatchObject({ stops: ["Denver", "Cheyenne"], miles: 101 });
    expect(shownRouteValue(null)).toBeNull();
    expect(shownRouteValue({ ...PLAN, failedLeg: 0 })).toBeNull();
  });
});
