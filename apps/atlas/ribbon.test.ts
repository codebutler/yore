import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  buildItinerary,
  type City,
  type Itinerary,
  type StateRing,
  type Step,
} from "./itinerary.ts";
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import { bookletPages } from "./booklet.ts";
import {
  layoutRibbon,
  layoutRibbonRange,
  PAD,
  changeSpans,
  fadeStep,
  MAX_GAP,
  MI,
  milesToY,
  MIN_GAP,
  pixelRows,
  profilePointsForRange,
  ribbonHeight,
  SHIELD_ART,
  silhouetteRows,
  stepAtY,
  stepSpan,
  yToMiles,
  type RibbonItem,
  type RibbonMark,
} from "./ribbon.ts";
import { route, routingRoads, snap, type RouteOptions, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP, type ResolvedStop } from "./trip.ts";

const I80 = { kind: "I" as const, number: "80", name: "80" };
const I25 = { kind: "I" as const, number: "25", name: "25" };

function step(kind: Step["kind"], miles: number, over: Partial<Step> = {}): Step {
  return {
    kind,
    heading: "E",
    legMeters: 0,
    totalMeters: miles * MI,
    clock: 0,
    path: [],
    ...over,
  };
}

/** A → 1,000 mi of I-80 with a state line at 400 and towns, a turn onto I-25 at 900 → B. */
function fixture(): Itinerary {
  const steps: Step[] = [
    step("depart", 0, { road: I80, near: "Alpha", legMeters: 400 * MI }),
    step("state", 400, { state: "Nevada" }),
    step("continue", 400, { road: I80, legMeters: 500 * MI }),
    step("turn", 900, { road: I25, legMeters: 100 * MI, heading: "S", toward: "Denver" }),
    step("arrive", 1000, { near: "Beta" }),
  ];
  return {
    steps,
    passes: [
      { name: "Alpha", state: "CA", meters: 1 * MI }, // at the start stop: the stop names it
      { name: "Near1", state: "CA", meters: 100 * MI },
      { name: "Near2", state: "CA", meters: 101 * MI }, // a mile on: no room, dropped
      { name: "Pushed", state: "CA", meters: 121 * MI }, // 10.5 px on: kept, pushed to a full gap
      { name: "Edge", state: "NV", meters: 399 * MI }, // a mile before the state line: dropped
      { name: "Far", state: "NV", meters: 600 * MI },
    ],
    meters: 1000 * MI,
    seconds: 0,
    days: 1,
    states: ["California", "Nevada"],
    gallons: 0,
    fuelCost: 0,
  };
}

/** Labels beside the band (a shield's number is drawn inside it). */
const labelled = (items: RibbonItem[]) => items.filter((i) => i.kind !== "shield");

function expectMonotonic(items: RibbonItem[]): void {
  for (let k = 1; k < items.length; k++) {
    const a = requiredFixtureValue(items[k - 1], "expected items[k - 1]");
    const b = requiredFixtureValue(items[k], "expected items[k]");
    expect(b.miles).toBeGreaterThanOrEqual(a.miles);
    expect(b.y).toBeGreaterThanOrEqual(a.y);
    if (b.miles > a.miles) expect(b.y).toBeGreaterThan(a.y);
  }
}

function expectNoOverlap(items: RibbonItem[]): void {
  const ys = labelled(items).map((i) => i.y);
  for (let k = 1; k < ys.length; k++)
    expect(
      requiredFixtureValue(ys[k], "expected ys[k]") -
        requiredFixtureValue(ys[k - 1], "expected ys[k - 1]"),
    ).toBeGreaterThanOrEqual(MIN_GAP);
}

describe("layoutRibbon", () => {
  test("y is monotonic in miles", () => {
    for (const h of [100, 400, 3000]) expectMonotonic(layoutRibbon(fixture(), h));
    // The mapping between the items too.
    const items = layoutRibbon(fixture(), 400);
    let prev = -Infinity;
    for (let m = 0; m <= 1000; m += 5) {
      const y = milesToY(items, m);
      expect(y).toBeGreaterThan(prev);
      expect(yToMiles(items, y)).toBeCloseTo(m, 6);
      prev = y;
    }
  });

  test("no two labels overlap", () => {
    for (const h of [100, 400, 3000]) expectNoOverlap(layoutRibbon(fixture(), h));
  });

  test("passes and summits are labelled with their heights and give way like towns", () => {
    const marks = [
      { miles: 250, name: "Donner Pass", ft: 7056, kind: "pass" as const },
      { miles: 400.5, name: "Crowded Peak", ft: 9000, kind: "summit" as const },
    ];
    const items = layoutRibbon(fixture(), 400, marks);
    expectMonotonic(items);
    expectNoOverlap(items);
    const pass = items.find((i) => i.kind === "pass");
    expect(pass).toMatchObject({ label: "Donner Pass · 7,056 ft", miles: 250 });
    // Half a mile past the state line: no room, so it gives way.
    expect(items.some((i) => i.kind === "summit")).toBe(false);
  });

  test("state rule at the crossing's mileage", () => {
    const items = layoutRibbon(fixture(), 400);
    const state = requiredFixtureValue(
      items.find((i) => i.kind === "state"),
      'expected items.find((i) => i.kind === "state")',
    );
    expect(state).toMatchObject({ label: "Nevada", miles: 400, step: 1 });
    expect(milesToY(items, 400)).toBe(state.y);
  });

  test("long empty stretch compressed to 60 px", () => {
    const items = layoutRibbon(fixture(), 400);
    const far = requiredFixtureValue(
      items.find((i) => i.label === "Far"),
      'expected items.find((i) => i.label === "Far")',
    );
    const state = requiredFixtureValue(
      items.find((i) => i.kind === "state"),
      'expected items.find((i) => i.kind === "state")',
    );
    // 200 mi of nothing between the state line and Far: 100 px at 0.5 px/mi, drawn 60.
    expect(far.y - state.y).toBe(MAX_GAP);
    // A stretch shorter than 60 px keeps its scale: the base scale here is the
    // panel's, (400 − 36) / 1000 px a mile — under the 0.5 px floor, so 0.5.
    const near1 = requiredFixtureValue(
      items.find((i) => i.label === "Near1"),
      'expected items.find((i) => i.label === "Near1")',
    );
    // (From the start shield, which sits a label's height under stop A.)
    const shield = requiredFixtureValue(items[1], "expected items[1]");
    expect(shield).toMatchObject({ kind: "shield", miles: 0 });
    expect(near1.y - shield.y).toBe(50);
  });

  test("stops, shields, junction and towns", () => {
    const items = layoutRibbon(fixture(), 400);
    expect(items.map((i) => [i.kind, i.label])).toEqual([
      ["stop", "Alpha"],
      ["shield", "80"],
      ["town", "Near1"],
      ["town", "Pushed"],
      ["state", "Nevada"],
      ["town", "Far"],
      ["junction", "→ I-25 S Denver"],
      ["shield", "25"],
      ["stop", "Beta"],
    ]);
    expect(items[0]).toMatchObject({ letter: "A", tone: "start", step: 0 });
    expect(items.at(-1)).toMatchObject({ letter: "B", tone: "end", step: 4 });
    // The new road's shield rides the band beside the junction label.
    expect(requiredFixtureValue(items[7], "expected items[7]").y).toBe(
      requiredFixtureValue(items[6], "expected items[6]").y,
    );
    expect(items[7]).toMatchObject({ road: "I", step: 3 });
    expect(
      requiredFixtureValue(items[3], "expected items[3]").y -
        requiredFixtureValue(items[2], "expected items[2]").y,
    ).toBe(MIN_GAP);
    // The continue onto the same road after the state line adds no shield.
    expect(items.filter((i) => i.label === "80")).toHaveLength(1);
    // A town belongs to the stretch it is on.
    expect(
      requiredFixtureValue(
        items.find((i) => i.label === "Far"),
        'expected items.find((i) => i.label === "Far")',
      ).step,
    ).toBe(2);
  });

  test("a ferry has its own item, and the road after it its shield", () => {
    const it: Itinerary = {
      ...fixture(),
      steps: [
        step("depart", 0, { road: I80, near: "Alpha", legMeters: 400 * MI }),
        step("ferry", 400, {
          road: { kind: "S", name: "Bay Ferry" },
          legMeters: 10 * MI,
          heading: "N",
          toward: "Gamma, CA",
        }),
        step("continue", 410, { road: I80, legMeters: 590 * MI }),
        step("arrive", 1000, { near: "Beta" }),
      ],
      passes: [],
    };
    const items = layoutRibbon(it, 400);
    expect(items.map((i) => [i.kind, i.label])).toEqual([
      ["stop", "Alpha"],
      ["shield", "80"],
      ["junction", "→ Ferry N Gamma"],
      ["shield", "80"],
      ["stop", "Beta"],
    ]);
    expect(requiredFixtureValue(items[2], "expected items[2]").step).toBe(1);
  });

  test("a short trip fills the panel; the drawn height is at least the panel", () => {
    const it = fixture();
    const items = layoutRibbon(it, 3000);
    expect(ribbonHeight(items, 3000)).toBe(3000);
    expect(ribbonHeight(layoutRibbon(it, 100), 100)).toBeGreaterThan(100);
  });

  test("clicks select the item's step, else the stretch's", () => {
    const it = fixture();
    const items = layoutRibbon(it, 400);
    const state = requiredFixtureValue(
      items.find((i) => i.kind === "state"),
      'expected items.find((i) => i.kind === "state")',
    );
    expect(stepAtY(it, items, state.y + 3)).toBe(1);
    const far = requiredFixtureValue(
      items.find((i) => i.label === "Far"),
      'expected items.find((i) => i.label === "Far")',
    );
    // Halfway between the state line and Far: on the continue stretch.
    expect(stepAtY(it, items, (state.y + far.y) / 2)).toBe(2);
    const span = requiredFixtureValue(stepSpan(it, items, 2), "expected stepSpan(it, items, 2)");
    expect(span[0]).toBe(state.y);
    expect(span[1]).toBe(
      requiredFixtureValue(
        items.find((i) => i.kind === "junction"),
        'expected items.find((i) => i.kind === "junction")',
      ).y,
    );
  });
});

describe("shield art", () => {
  test("is the shield-*.svg glyphs' art", () => {
    const files = { I: "interstate", US: "us", S: "state" } as const;
    for (const [kind, name] of Object.entries(files)) {
      const svg = readFileSync(
        new URL(`../../img/icons/yore/shield-${name}.svg`, import.meta.url),
        "utf8",
      );
      const d = requiredFixtureValue(
        /<path d="([^"]+)"/.exec(svg),
        'expected /<path d="([^"]+)"/.exec(svg)',
      )[1];
      expect(SHIELD_ART[kind as keyof typeof SHIELD_ART]).toBe(
        requiredFixtureValue(d, "expected d"),
      );
      expect(pixelRows(requiredFixtureValue(d, "expected d")).length).toBe(
        requiredFixtureValue(d, "expected d").split("z").length - 1,
      );
    }
  });

  test("silhouette spans each row edge to edge", () => {
    const rows = silhouetteRows(SHIELD_ART.US);
    expect(rows.find((r) => r[1] === 3)).toEqual([3, 3, 18]);
    expect(rows.find((r) => r[1] === 21)).toEqual([10, 21, 4]);
  });
});

describe("SF→Denver→Chicago", () => {
  let it: Itinerary;
  beforeAll(() => {
    const dir = new URL("./", import.meta.url);
    const net = buildNetwork(
      routingRoads(
        JSON.parse(readFileSync(new URL("us-routing.json", dir), "utf8")) as RoutingFile,
      ),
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
        "expected us.cities.find((x) => x.name === n)",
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
              requiredFixtureValue(stops[i], "expected stops[i]").lon,
              requiredFixtureValue(stops[i], "expected stops[i]").lat,
            ),
            'expected snap(net, requiredFixtureValue(stops[i], "expected stops[i]").lon, req',
          ),
          requiredFixtureValue(
            snap(
              net,
              requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").lon,
              requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").lat,
            ),
            'expected snap(net, requiredFixtureValue(stops[i + 1], "expected stops[i + 1]").',
          ),
          quick,
        ),
        "expected route( net, requiredFixtureValue(snap(net, requiredFixtureValue(stops[",
      ),
    );
    it = buildItinerary(net, legs, stops, {
      states: us.states,
      cities: us.towns,
      trip: DEFAULT_TRIP,
      departDate: new Date(2026, 10, 12).getTime(),
    });
  });

  test("monotonic, no overlaps, every state line, A B C", () => {
    const items = layoutRibbon(it, 300);
    expectMonotonic(items);
    expectNoOverlap(items);
    expect(items.filter((i) => i.kind === "state").map((i) => i.label)).toEqual(it.states.slice(1));
    expect(items.filter((i) => i.kind === "stop").map((i) => i.letter)).toEqual(["A", "B", "C"]);
    expect(items.filter((i) => i.kind === "town").length).toBeGreaterThan(10);
    expect(items.some((i) => i.kind === "junction" && i.label.startsWith("→ I-25"))).toBe(true);
  });
  test("range layout stays in range and monotonic", () => {
    const pages = bookletPages(it, 8);
    expect(pages.length).toBeGreaterThan(2);
    const height = 860;
    const seen: string[] = [];
    const letters: (string | undefined)[] = [];
    for (const p of pages) {
      const items = layoutRibbonRange(it, p.from, p.to, height);
      expect(items.length).toBeGreaterThan(0);
      expectMonotonic(items);
      for (const item of items) {
        expect(item.step).toBeGreaterThanOrEqual(p.from);
        expect(item.step).toBeLessThan(p.to);
        expect(item.miles).toBeGreaterThanOrEqual(p.startMiles - 1e-6);
        expect(item.miles).toBeLessThanOrEqual(p.endMiles + 1e-6);
        expect(item.y).toBeGreaterThanOrEqual(PAD);
        expect(item.y).toBeLessThanOrEqual(height - PAD);
        if (item.kind === "state") seen.push(item.label);
        if (item.kind === "stop") letters.push(item.letter);
      }
    }
    // Every state line is on exactly one page; the letters are the trip's.
    expect(seen).toEqual(it.states.slice(1));
    expect(letters).toEqual(["A", "B", "C"]);
    // A page too short for its items still fits them.
    const tight = layoutRibbonRange(it, 0, it.steps.length, 200);
    expectMonotonic(tight);
    expect(requiredFixtureValue(tight.at(-1), "tight.at(-1)").y).toBeLessThanOrEqual(
      200 - PAD + 1e-9,
    );
  });
});

describe("Changes on the ribbon (Time, ribbon fades)", () => {
  const items = [
    { y: 18, kind: "stop" as const, label: "A", miles: 0, step: 0 },
    { y: 118, kind: "stop" as const, label: "B", miles: 10, step: 1 },
  ];
  test("a row's span follows its miles, at least minPx tall", () => {
    const [a, b] = changeSpans(
      items,
      [
        { at: 2 * MI, to: 4 * MI, tone: "new", on: "shown" },
        { at: 5 * MI, to: 5 * MI, tone: "gone", on: "other" },
      ],
      1,
    );
    expect(a).toEqual({ top: 38, bottom: 58, tone: "new", on: "shown", picked: false });
    expect(b?.bottom ?? 0).toBeCloseTo(70, 5);
    expect(b?.top ?? 0).toBeCloseTo(66, 5);
    expect(b?.picked).toBe(true);
    expect(changeSpans([], [{ at: 0, to: 1, tone: "new", on: "shown" }], null)).toEqual([]);
  });
  test("fadeStep eases toward its target and stops there", () => {
    expect(fadeStep(0, 1, 0.1, 0.4)).toBeCloseTo(0.25, 5);
    expect(fadeStep(0.9, 1, 0.1, 0.4)).toBe(1);
    expect(fadeStep(0.2, 0, 0.1, 0.4)).toBe(0);
  });
});

describe("printed strip elevation profile", () => {
  test("layoutRibbonRange accepts pass and summit marks and yields them when crowded", () => {
    const steps: Step[] = [
      step("depart", 0, { near: "Start", legMeters: 50 * MI, road: I80 }),
      step("continue", 50, { legMeters: 50 * MI, road: I80 }),
      step("arrive", 100, { near: "End" }),
    ];
    const it: Itinerary = {
      steps,
      passes: [],
      meters: 100 * MI,
      seconds: 3600,
      days: 1,
      states: ["Nevada"],
      gallons: 4,
      fuelCost: 16,
    };
    const marks: RibbonMark[] = [
      { miles: 25, name: "Emigrant Pass", ft: 6100, kind: "pass" },
      { miles: 75, name: "Summit Peak", ft: 8400, kind: "summit" },
    ];
    const p1 = layoutRibbonRange(it, 0, 1, 860, marks);
    expect(p1.map((x) => [x.kind, x.label])).toEqual([
      ["stop", "Start"],
      ["shield", "80"],
      ["pass", "Emigrant Pass · 6,100 ft"],
    ]);
    const p2 = layoutRibbonRange(it, 1, 3, 860, marks);
    expect(p2.map((x) => [x.kind, x.label])).toEqual([
      ["summit", "Summit Peak · 8,400 ft"],
      ["stop", "End"],
    ]);
    // Tight strip yields crowded marks/towns rather than overflowing.
    const crowdedMarks: RibbonMark[] = Array.from({ length: 12 }, (_, k) => ({
      miles: 5 + k * 4,
      name: `Pass ${String(k)}`,
      ft: 5000 + k * 100,
      kind: "pass",
    }));
    const tight = layoutRibbonRange(it, 0, 1, 140, crowdedMarks);
    expect(requiredFixtureValue(tight.at(-1), "tight.at(-1)").y).toBeLessThanOrEqual(
      140 - PAD + 1e-6,
    );
    expect(tight.filter((x) => x.kind === "pass").length).toBeLessThan(crowdedMarks.length);
  });

  test("profilePointsForRange slices to page bounds, interpolates page breaks, and keeps null gaps", () => {
    const samples: [number, number | null][] = [
      [0, 100],
      [20, 300],
      [40, null],
      [60, 500],
      [100, 900],
    ];
    const p1Items: RibbonItem[] = [
      { y: PAD, kind: "stop", label: "Start", miles: 0, step: 0 },
      { y: 218, kind: "town", label: "Mid", miles: 25, step: 0 },
    ];
    const p1 = profilePointsForRange(samples, p1Items, 0, 50, 418);
    expect(p1[0]).toEqual([PAD, 100]);
    expect(p1[1]).toEqual([178, 300]);
    expect(p1[2]).toEqual([338, null]);
    expect(p1.at(-1)).toEqual([418, null]);

    const p2Items: RibbonItem[] = [
      { y: 218, kind: "summit", label: "High", miles: 80, step: 1 },
      { y: 418, kind: "stop", label: "End", miles: 100, step: 2 },
    ];
    const p2 = profilePointsForRange(samples, p2Items, 70, 100, 418);
    expect(p2[0]).toEqual([PAD, 600]);
    expect(p2[1]).toEqual([418, 900]);
    for (let i = 1; i < p2.length; i++) {
      expect(requiredFixtureValue(p2[i], "p2[i]")[0]).toBeGreaterThanOrEqual(
        requiredFixtureValue(p2[i - 1], "p2[i-1]")[0],
      );
    }
  });
});
