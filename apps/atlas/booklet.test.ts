import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bookletPages, MIN_TAIL, STEPS_PER_PAGE } from "./booklet.ts";
import { buildItinerary, type City, type Itinerary, type StateRing } from "./itinerary.ts";
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import { MI } from "./ribbon.ts";
import { route, routingRoads, snap, type RouteOptions, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP, type ResolvedStop } from "./trip.ts";

/** The cross-country base-map route itinerary.test.ts builds: San Francisco →
 *  Denver → Chicago on the built-in roads. */
function crossCountry(): Itinerary {
  const dir = new URL("./", import.meta.url);
  const net = buildNetwork(
    routingRoads(JSON.parse(readFileSync(new URL("us-routing.json", dir), "utf8")) as RoutingFile),
    { joinMeters: NE_JOIN_METERS, bridgeMeters: NE_BRIDGE_METERS, linkMeters: NE_LINK_METERS },
  );
  const us = JSON.parse(readFileSync(new URL("us.json", dir), "utf8")) as {
    states: StateRing[];
    cities: City[];
    towns: City[];
  };
  const at = (n: string): ResolvedStop => {
    const c = requiredFixtureValue(
      us.cities.find((x) => x.name === n),
      "us.cities.find((x) => x.name === n)",
    );
    return { lon: c.lon, lat: c.lat, label: n };
  };
  const stops = [at("San Francisco"), at("Denver"), at("Chicago")];
  const quick: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
  const legs = [0, 1].map((i) =>
    requiredFixtureValue(
      route(
        net,
        requiredFixtureValue(
          snap(
            net,
            requiredFixtureValue(stops[i], "stops[i]").lon,
            requiredFixtureValue(stops[i], "stops[i]").lat,
          ),
          'snap(net, requiredFixtureValue(stops[i], "stops[i]").lon, requiredFixtureValue(stops[i], "stops[i]").lat)',
        ),
        requiredFixtureValue(
          snap(
            net,
            requiredFixtureValue(stops[i + 1], "stops[i + 1]").lon,
            requiredFixtureValue(stops[i + 1], "stops[i + 1]").lat,
          ),
          'snap(net, requiredFixtureValue(stops[i + 1], "stops[i + 1]").lon, requiredFixtureValue(stops[i + 1], "stops[i + 1]").lat)',
        ),
        quick,
      ),
      'route( net, requiredFixtureValue(snap(net, requiredFixtureValue(stops[i], "stops[i]").lon, requiredFixtureValue(stops[i], "stops[i]").lat), "snap(net, requiredFixtureValue(stops[i], \\"stops[i]\\").lon, requiredFixtureValue(stops[i], \\"stops[i]\\").lat)"), requiredFixtureValue(snap(net, requiredFixtureValue(stops[i + 1], "stops[i + 1]").lon, requiredFixtureValue(stops[i + 1], "stops[i + 1]").lat), "snap(net, requiredFixtureValue(stops[i + 1], \\"stops[i + 1]\\").lon, requiredFixtureValue(stops[i + 1], \\"stops[i + 1]\\").lat)"), quick, )',
    ),
  );
  return buildItinerary(net, legs, stops, {
    states: us.states,
    cities: us.towns,
    trip: DEFAULT_TRIP,
    departDate: new Date(2026, 10, 12).getTime(),
  });
}

describe("bookletPages", () => {
  let it: Itinerary;
  beforeAll(() => {
    it = crossCountry();
  });

  test("every step once, in order", () => {
    const pages = bookletPages(it);
    const printed: number[] = [];
    for (const p of pages) for (let i = p.from; i < p.to; i++) printed.push(i);
    expect(printed).toEqual(it.steps.map((_, i) => i));
    const n = it.steps.length;
    const tail = n % STEPS_PER_PAGE;
    const folded = tail > 0 && tail < MIN_TAIL && n > STEPS_PER_PAGE;
    expect(pages.length).toBe(Math.ceil(n / STEPS_PER_PAGE) - (folded ? 1 : 0));
    for (const p of pages) expect(p.to - p.from).toBeLessThan(STEPS_PER_PAGE + MIN_TAIL);
  });

  test("a page's miles cover its steps", () => {
    const pages = bookletPages(it);
    const eps = 1e-6;
    for (const p of pages)
      for (let i = p.from; i < p.to; i++) {
        const s = requiredFixtureValue(it.steps[i], "it.steps[i]");
        expect(s.totalMeters / MI).toBeGreaterThanOrEqual(p.startMiles - eps);
        expect((s.totalMeters + s.legMeters) / MI).toBeLessThanOrEqual(p.endMiles + eps);
      }
    // The pages meet end to end, from the start to the trip's length.
    expect(requiredFixtureValue(pages[0], "pages[0]").startMiles).toBe(0);
    for (let k = 1; k < pages.length; k++)
      expect(requiredFixtureValue(pages[k], "pages[k]").startMiles).toBe(
        requiredFixtureValue(pages[k - 1], "pages[k - 1]").endMiles,
      );
    expect(requiredFixtureValue(pages.at(-1), "pages.at(-1)").endMiles).toBeCloseTo(
      it.meters / MI,
      6,
    );
  });

  test("a short trip is one page", () => {
    const short: Itinerary = { ...it, steps: it.steps.slice(0, 5) };
    const pages = bookletPages(short);
    expect(pages.length).toBe(1);
    expect([
      requiredFixtureValue(pages[0], "pages[0]").from,
      requiredFixtureValue(pages[0], "pages[0]").to,
    ]).toEqual([0, 5]);
    expect(bookletPages({ ...it, steps: [] })).toEqual([]);
  });
  test("a long trip: 120 steps, every one once, on 8 pages", () => {
    // The base-map fixture has 31 steps; a long trip is many more rows.
    const steps = Array.from({ length: 120 }, (_, i) => ({
      ...requiredFixtureValue(it.steps[1], "it.steps[1]"),
      kind: i === 0 ? ("depart" as const) : i === 119 ? ("arrive" as const) : ("continue" as const),
      totalMeters: i * 10 * MI,
      legMeters: i === 119 ? 0 : 10 * MI,
    }));
    const long: Itinerary = { ...it, steps, meters: 1190 * MI };
    const pages = bookletPages(long);
    expect(pages.length).toBe(8);
    expect(
      pages.flatMap((p) => Array.from({ length: p.to - p.from }, (_, k) => p.from + k)),
    ).toEqual(steps.map((_, i) => i));
    expect(pages.map((p) => p.endMiles - p.startMiles)).toEqual([
      160, 160, 160, 160, 160, 160, 160, 70,
    ]);
  });

  test("no lone tail: a last page of under 4 steps joins the page before", () => {
    const steps = (n: number): Itinerary => ({
      ...it,
      steps: Array.from({ length: n }, (_, i) => ({
        ...requiredFixtureValue(it.steps[1], "it.steps[1]"),
        totalMeters: i * MI,
        legMeters: i === n - 1 ? 0 : MI,
      })),
      meters: (n - 1) * MI,
    });
    const sizes = (n: number) => bookletPages(steps(n)).map((p) => p.to - p.from);
    expect(sizes(17)).toEqual([17]);
    expect(sizes(19)).toEqual([19]);
    expect(sizes(20)).toEqual([16, 4]);
    expect(sizes(33)).toEqual([16, 17]);
    expect(sizes(3)).toEqual([3]);
    for (const n of [1, 16, 17, 18, 19, 20, 35, 49, 112]) {
      const pages = bookletPages(steps(n));
      const order = pages.flatMap((p) =>
        Array.from({ length: p.to - p.from }, (_, k) => p.from + k),
      );
      expect(order).toEqual(Array.from({ length: n }, (_, i) => i));
      if (pages.length > 1)
        expect(
          requiredFixtureValue(pages.at(-1), "pages.at(-1)").to -
            requiredFixtureValue(pages.at(-1), "pages.at(-1)").from,
        ).toBeGreaterThanOrEqual(MIN_TAIL);
    }
  });
});
