import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildItinerary, type City, type Itinerary, type StateRing } from "./itinerary.ts";
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import { route, routingRoads, snap, type RouteOptions, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP, type ResolvedStop } from "./trip.ts";
import { instructionText, itineraryRows } from "./instructions.ts";
import {
  calendarDays,
  directionsMail,
  directionsMailBody,
  parseDirectionsMail,
  isCanonicalRouteLink,
  MAX_BODY,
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
    const c = requiredFixtureValue(
      us.cities.find((x) => x.name === n),
      "us.cities.find((x) => x.name === n)",
    );
    return { lon: c.lon, lat: c.lat, label: n };
  };
  const stops = names.map(at);
  const quick: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
  const legs = stops
    .slice(1)
    .map((_, i) =>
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
    const depart = requiredFixtureValue(it.steps[0], "it.steps[0]").clock;
    const days = calendarDays(it, STOPS, depart, LINK);
    expect(it.days).toBeGreaterThan(1);
    expect(days.length).toBe(it.days);
    expect(requiredFixtureValue(days[0], "days[0]").start).toBe("2026-11-12T08:00");
    for (let n = 1; n < days.length; n++) {
      const prev = new Date(
        dateOf(requiredFixtureValue(days[n - 1], "days[n - 1]").start) + "T00:00",
      );
      prev.setDate(prev.getDate() + 1);
      const next = `${String(prev.getFullYear())}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
      expect(dateOf(requiredFixtureValue(days[n], "days[n]").start)).toBe(next);
      expect(requiredFixtureValue(days[n], "days[n]").start.slice(11)).toBe("08:00");
      // Each day starts where the last ended.
      expect(requiredFixtureValue(days[n], "days[n]").location).toBe(
        requiredFixtureValue(days[n - 1], "days[n - 1]").title.replace(
          /^Drive: .* → (.*) \(Day.*$/,
          "$1",
        ),
      );
    }
    for (const d of days) {
      expect(d.end > d.start).toBe(true);
      expect(d.notes.endsWith("\n" + LINK)).toBe(true);
    }
    expect(requiredFixtureValue(days[0], "days[0]").title).toMatch(
      new RegExp(`^Drive: San Francisco → .+ \\(Day 1 of ${String(it.days)}\\)$`),
    );
    expect(requiredFixtureValue(days[0], "days[0]").location).toBe("San Francisco");
    expect(requiredFixtureValue(days.at(-1), "days.at(-1)").title).toMatch(
      / → Chicago \(Day \d+ of \d+\)$/,
    );
    const arrival = new Date(requiredFixtureValue(it.steps.at(-1), "it.steps.at(-1)").clock);
    expect(requiredFixtureValue(days.at(-1), "days.at(-1)").end.slice(11)).toBe(
      `${String(arrival.getHours()).padStart(2, "0")}:${String(arrival.getMinutes()).padStart(2, "0")}`,
    );
  });

  test("one-day trip is one event", () => {
    const short = crossCountry(["San Francisco", "Sacramento"]);
    expect(short.days).toBe(1);
    const days = calendarDays(
      short,
      ["San Francisco", "Sacramento"],
      requiredFixtureValue(short.steps[0], "short.steps[0]").clock,
      LINK,
    );
    expect(days.length).toBe(1);
    expect(requiredFixtureValue(days[0], "days[0]").title).toBe(
      "Drive: San Francisco → Sacramento (Day 1 of 1)",
    );
    expect(requiredFixtureValue(days[0], "days[0]").start).toBe("2026-11-12T08:00");
    expect(requiredFixtureValue(days[0], "days[0]").notes.split("\n").length).toBe(
      short.steps.length + 1,
    );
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

  test("step lines carry the Itinerary table's numbers; the start's depart row is the A line", () => {
    const it = crossCountry();
    const numbered = itineraryRows(it).filter((r) => r.mark && "number" in r.mark);
    expect(m.steps.length).toBe(numbered.length);
    const body = directionsMailBody(m).split("\n");
    expect(body[5]).toBe("A  San Francisco");
    expect(body[6]).toMatch(/^1\. .+ — [\d.,]+ mi \([\d.,]+\)$/);
    expect(body[6]).not.toContain("Depart San Francisco");
    numbered.forEach((row, k) => {
      const mark = row.mark as { number: number };
      const line = requiredFixtureValue(
        body.find((l) => l.startsWith(`${String(mark.number)}. `)),
        "body.find((l) => l.startsWith(`${mark.number}. `))",
      );
      expect(
        line.startsWith(`${String(mark.number)}. ${instructionText(row.step, row.facts)} — `),
      ).toBe(true);
      expect(requiredFixtureValue(m.steps[k], "m.steps[k]").text).toBe(
        instructionText(row.step, row.facts),
      );
    });
  });

  test("only the canonical route link is accepted", () => {
    const body = directionsMailBody(m);
    const withLink = (link: string) =>
      parseDirectionsMail(body.replace(/Open in Atlas: .*$/, `Open in Atlas: ${link}`));
    expect(withLink(LINK)).toEqual(m);
    // A fragment, extra or reordered parameters, or other spellings of the
    // same stops are not what Atlas writes.
    expect(withLink(LINK + "#x")).toBeNull();
    expect(withLink(LINK + "&x=1")).toBeNull();
    expect(withLink("atlas:route?to=Chicago&via=Denver&from=San%20Francisco")).toBeNull();
    expect(withLink("atlas:route?from=San+Francisco&via=Denver&to=Chicago")).toBeNull();
    expect(withLink("atlas:find?q=Denver")).toBeNull();
    expect(isCanonicalRouteLink(LINK)).toBe(true);
  });

  test("a huge foreign body is turned away quickly", () => {
    // A trailing-whitespace pattern over the whole body once took V8 ~100 s here.
    const spaces = " ".repeat(MAX_BODY - 1) + "x";
    const blanks = "Directions: x" + "\n ".repeat((MAX_BODY - 20) / 2) + "x";
    const longLine = "Directions: " + "a — 1 mi ".repeat(20_000);
    const t0 = performance.now();
    expect(parseDirectionsMail(spaces)).toBeNull();
    expect(parseDirectionsMail(blanks)).toBeNull();
    expect(parseDirectionsMail(longLine)).toBeNull();
    expect(parseDirectionsMail(" ".repeat(MAX_BODY + 1))).toBeNull();
    expect(performance.now() - t0).toBeLessThan(500);
  });

  test("the parser runs no pattern over the whole body", () => {
    const source = readFileSync(new URL("share-out.ts", import.meta.url), "utf8");
    const parser = source.slice(source.indexOf("export function parseDirectionsMail"));
    expect(parser).not.toMatch(/body\.(replace|match|search)\(|\.exec\(body\)|\.test\(body\)/);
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

  test("a long title (many stops) still reads; a long step line does not", () => {
    const title =
      "Directions: " +
      Array.from({ length: 200 }, (_, i) => `Townsville Junction ${String(i)}, ST`).join(" → ");
    expect(title.length).toBeGreaterThan(4096);
    const lines = directionsMailBody(m).split("\n");
    expect(parseDirectionsMail([title, ...lines.slice(1)].join("\n"))?.title).toBe(title);
    const longStep = lines.map((l) =>
      l.startsWith("1. ") ? "1. " + "x".repeat(5000) + " — 1.0 mi (1.0)" : l,
    );
    expect(parseDirectionsMail(longStep.join("\n"))).toBeNull();
  });

  test("a trailing newline is still the letter", () => {
    expect(parseDirectionsMail(directionsMailBody(m) + "\n\n")).toEqual(m);
  });

  test("a round trip's return is lettered A again", () => {
    const loop = crossCountry(["San Francisco", "Sacramento", "San Francisco"]);
    loop.roundTrip = true;
    const names = stopNames(loop);
    expect(names).toEqual(["San Francisco", "Sacramento", "San Francisco"]);
    const letter = directionsMail(loop, names, LINK);
    expect(letter.legs.length).toBe(2);
    expect(letter.roundTrip).toBe(true);
    const body = directionsMailBody(letter);
    expect(body).toContain("\nA  San Francisco\n\nOpen in Atlas: ");
    expect(body).not.toContain("\nC  ");
    expect(parseDirectionsMail(body)).toEqual(letter);
    // Nothing may follow the return.
    expect(
      parseDirectionsMail(body.replace("\nA  San Francisco\n\n", "\nA  San Francisco\nD  X\n\n")),
    ).toBeNull();
    const days = calendarDays(
      loop,
      names,
      requiredFixtureValue(loop.steps[0], "loop.steps[0]").clock,
      LINK,
    );
    expect(requiredFixtureValue(days.at(-1), "days.at(-1)").title).toMatch(
      / → San Francisco \(Day \d+ of \d+\)$/,
    );
  });
});
