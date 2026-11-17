import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildItinerary, type City, type Itinerary, type StateRing } from "./itinerary.ts";
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import { route, routingRoads, snap, type RouteOptions, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP, type ResolvedStop } from "./trip.ts";
import {
  calendarDays,
  directionsMail,
  directionsMailBody,
  parseDirectionsMail,
  stopNames,
  type DirectionsMail,
} from "./share-out.ts";

const LINK = "atlas:route?from=San%20Francisco&via=Denver&to=Chicago";
const STOPS = ["San Francisco", "Denver", "Chicago"];

/** booklet.test.ts's cross-country base-map route: San Francisco → Denver →
 *  Chicago on the built-in roads, 8 driving hours a day. */
function crossCountry(names = STOPS): Itinerary {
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
    const c = us.cities.find((x) => x.name === n)!;
    return { lon: c.lon, lat: c.lat, label: n };
  };
  const stops = names.map(at);
  const quick: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
  const legs = stops
    .slice(1)
    .map(
      (_, i) =>
        route(
          net,
          snap(net, stops[i]!.lon, stops[i]!.lat)!,
          snap(net, stops[i + 1]!.lon, stops[i + 1]!.lat)!,
          quick,
        )!,
    );
  return buildItinerary(net, legs, stops, {
    states: us.states,
    cities: us.towns,
    trip: { ...DEFAULT_TRIP, hoursPerDay: 8 },
    departDate: new Date(2026, 10, 12).getTime(),
  });
}

const dateOf = (iso: string): string => iso.slice(0, 10);

describe("calendarDays", () => {
  let it: Itinerary;
  beforeAll(() => {
    it = crossCountry();
  });

  test("days split at overnights", () => {
    const depart = it.steps[0]!.clock;
    const days = calendarDays(it, STOPS, depart, LINK);
    expect(it.days).toBeGreaterThan(1);
    expect(days.length).toBe(it.days);
    expect(days[0]!.start).toBe("2026-11-12T08:00");
    for (let n = 1; n < days.length; n++) {
      const prev = new Date(dateOf(days[n - 1]!.start) + "T00:00");
      prev.setDate(prev.getDate() + 1);
      const next = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
      expect(dateOf(days[n]!.start)).toBe(next);
      expect(days[n]!.start.slice(11)).toBe("08:00");
      // Each day starts where the last ended.
      expect(days[n]!.location).toBe(
        days[n - 1]!.title.replace(/^Drive: .* → (.*) \(Day.*$/, "$1"),
      );
    }
    for (const d of days) {
      expect(d.end > d.start).toBe(true);
      expect(d.notes.endsWith("\n" + LINK)).toBe(true);
    }
    expect(days[0]!.title).toMatch(
      new RegExp(`^Drive: San Francisco → .+ \\(Day 1 of ${it.days}\\)$`),
    );
    expect(days[0]!.location).toBe("San Francisco");
    expect(days.at(-1)!.title).toMatch(/ → Chicago \(Day \d+ of \d+\)$/);
    const arrival = new Date(it.steps.at(-1)!.clock);
    expect(days.at(-1)!.end.slice(11)).toBe(
      `${String(arrival.getHours()).padStart(2, "0")}:${String(arrival.getMinutes()).padStart(2, "0")}`,
    );
  });

  test("one-day trip is one event", () => {
    const short = crossCountry(["San Francisco", "Sacramento"]);
    expect(short.days).toBe(1);
    const days = calendarDays(short, ["San Francisco", "Sacramento"], short.steps[0]!.clock, LINK);
    expect(days.length).toBe(1);
    expect(days[0]!.title).toBe("Drive: San Francisco → Sacramento (Day 1 of 1)");
    expect(days[0]!.start).toBe("2026-11-12T08:00");
    expect(days[0]!.notes.split("\n").length).toBe(short.steps.length + 1);
  });
});

describe("directions letter", () => {
  let m: DirectionsMail;
  beforeAll(() => {
    m = directionsMail(crossCountry(), STOPS, LINK);
  });

  test("mail body round-trips", () => {
    const body = directionsMailBody(m);
    expect(body.split("\n")[0]).toBe("Directions: San Francisco → Denver → Chicago");
    expect(body).toContain("\nA  San Francisco\n1. ");
    expect(body).toContain("\nB  Denver\n");
    expect(body).toContain("\nC  Chicago\n\nOpen in Atlas: " + LINK);
    expect(body.endsWith("\n\nOpen in Atlas: " + LINK)).toBe(true);
    expect(m.steps.length).toBeGreaterThan(2);
    expect(m.legs.reduce((a, b) => a + b, 0)).toBe(m.steps.length);
    expect(parseDirectionsMail(body)).toEqual(m);
  });

  test("a step line is `<n>. <text> — <leg> mi (<total>)`", () => {
    const line = directionsMailBody(m).split("\n")[6]!;
    expect(line).toMatch(/^1\. Depart San Francisco .+ — [\d.,]+ mi \([\d.,]+\)$/);
  });

  test("foreign text is null", () => {
    expect(parseDirectionsMail("")).toBeNull();
    expect(parseDirectionsMail("Hi there,\n\nLunch at noon?\n")).toBeNull();
    const body = directionsMailBody(m);
    // Not an atlas:route link at the end.
    expect(
      parseDirectionsMail(body.replace(/Open in Atlas: .*$/, "Open in Atlas: https://x.test")),
    ).toBeNull();
    // A line out of place.
    expect(parseDirectionsMail(body.replace("\nB  Denver\n", "\nC  Denver\n"))).toBeNull();
    expect(parseDirectionsMail(body + "\nP.S.")).toBeNull();
    // Miles that are no number.
    expect(parseDirectionsMail(body.replace(/ — [\d.,]+ mi /, " — ... mi "))).toBeNull();
  });

  test("a trailing newline is still the letter", () => {
    expect(parseDirectionsMail(directionsMailBody(m) + "\n\n")).toEqual(m);
  });

  test("a round trip's return is a stop of its own", () => {
    const loop = crossCountry(["San Francisco", "Sacramento", "San Francisco"]);
    loop.roundTrip = true;
    const names = stopNames(loop);
    expect(names).toEqual(["San Francisco", "Sacramento", "San Francisco"]);
    const letter = directionsMail(loop, names, LINK);
    expect(letter.legs.length).toBe(2);
    expect(parseDirectionsMail(directionsMailBody(letter))).toEqual(letter);
    const days = calendarDays(loop, names, loop.steps[0]!.clock, LINK);
    expect(days.at(-1)!.title).toMatch(/ → San Francisco \(Day \d+ of \d+\)$/);
  });
});
