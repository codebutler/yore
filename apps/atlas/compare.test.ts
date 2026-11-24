import { describe, expect, test } from "bun:test";
import { signal } from "../../sdk/std/signal.ts";
import {
  changesHeader,
  compareChoices,
  createComparison,
  differenceText,
  sideOf,
} from "./compare.ts";
import type { RouteChanges } from "./route-changes.ts";
import type { ChangesRequest, PlanRequest, PlanResult } from "./route-plan.ts";
import type { RouteRun } from "./route-runs.ts";
import { DEFAULT_TRIP } from "./trip.ts";

const run: RouteRun = {
  pts: [
    [0, 0],
    [1000, 0],
  ],
  meters: 100,
  seconds: 10,
  name: "Main St",
  cls: "A4",
  label: "Main St",
};
const plan = (edition: string, meters = 1000, seconds = 60): PlanResult => ({
  itinerary: {
    steps: [{ kind: "depart", heading: "E", legMeters: 0, totalMeters: 0, clock: 0, path: [] }],
    passes: [],
    meters,
    seconds,
    days: 1,
    states: [],
    gallons: 0,
    fuelCost: 0,
  },
  editionUsed: edition,
  runs: [run],
});
const req: PlanRequest = {
  edition: "atlas-2006",
  stops: [
    { lon: 0, lat: 0 },
    { lon: 1, lat: 0 },
  ],
  options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
  trip: DEFAULT_TRIP,
  roundTrip: false,
  departDate: 0,
};

function fakeClient() {
  const plans: PlanRequest[] = [];
  const asked: ChangesRequest[] = [];
  return {
    plans,
    asked,
    client: {
      plan: (r: PlanRequest) => {
        plans.push(r);
        return Promise.resolve(plan(r.edition, 1300, 90));
      },
      changes: (r: ChangesRequest): Promise<RouteChanges> => {
        asked.push(r);
        return Promise.resolve({
          shownYear: r.shown.year,
          otherYear: r.other.year,
          rows: [],
          note: null,
        });
      },
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("compareChoices", () => {
  test("installed routable years of the detail, the shown one left out", () => {
    const have = new Set(["atlas-1992", "atlas-2006", "atlas-2020"]);
    expect(compareChoices((id) => have.has(id), "streets", "atlas-2006")).toEqual([
      "atlas-1992",
      "atlas-2020",
    ]);
  });
});

describe("helpers", () => {
  test("sideOf carries year and survey; no runs, no side", () => {
    expect(sideOf(plan("atlas-1992"))).toMatchObject({ year: 1992, survey: "original" });
    expect(sideOf({ ...plan("atlas-1992"), runs: [] })).toBeNull();
    expect(sideOf(null)).toBeNull();
  });
  test("differenceText", () => {
    expect(differenceText(plan("a", 1609.344 * 10, 600), plan("b", 1609.344 * 10.8, 480))).toBe(
      "+0.8 mi · −2 min",
    );
  });
  test("changesHeader", () => {
    expect(changesHeader({ shownYear: 2006, otherYear: 1992, rows: [], note: null })).toBe(
      "No changes since 1992 along this route",
    );
  });
});

describe("createComparison", () => {
  test("Compare with routes the other year and asks for its changes", async () => {
    const f = fakeClient();
    const shown = signal<PlanResult | null>(plan("atlas-2006"));
    const c = createComparison({
      plan: shown,
      request: signal({ kind: "ready", req }),
      playing: signal(false),
      client: f.client,
    });
    expect(f.plans).toEqual([]);
    c.choice.set("atlas-1992");
    await tick();
    await tick();
    expect(f.plans.map((p) => p.edition)).toEqual(["atlas-1992"]);
    expect(c.other.get()?.editionUsed).toBe("atlas-1992");
    expect(f.asked[0]?.shown.year).toBe(2006);
    expect(f.asked[0]?.other.year).toBe(1992);
    expect(c.changes.get()?.otherYear).toBe(1992);
    // The same request again comes from the cache.
    shown.set(plan("atlas-2006"));
    await tick();
    await tick();
    expect(f.plans.length).toBe(1);
    c.choice.set(null);
    expect(c.other.get()).toBeNull();
    expect(c.changes.get()).toBeNull();
    c.dispose();
  });

  test("a trip past the limit compares totals, not Changes", async () => {
    const f = fakeClient();
    const c = createComparison({
      plan: signal<PlanResult | null>(plan("atlas-2006", 400 * 1609.344)),
      request: signal({ kind: "ready", req }),
      playing: signal(false),
      client: f.client,
    });
    c.choice.set("atlas-1992");
    await tick();
    await tick();
    expect(c.other.get()?.editionUsed).toBe("atlas-1992");
    expect(f.asked).toEqual([]);
    expect(c.problem.get()).toBe("Changes are listed for trips up to 150 mi.");
    c.dispose();
  });

  test("while Play steps, each year is compared with the one before", async () => {
    const f = fakeClient();
    const shown = signal<PlanResult | null>(plan("atlas-1992"));
    const playing = signal(false);
    const c = createComparison({
      plan: shown,
      request: signal({ kind: "ready", req }),
      playing,
      client: f.client,
    });
    playing.set(true);
    shown.set(plan("atlas-2000"));
    await tick();
    shown.set(plan("atlas-2006"));
    await tick();
    expect(f.asked.map((r) => [r.shown.year, r.other.year])).toEqual([
      [2000, 1992],
      [2006, 2000],
    ]);
    expect(c.other.get()?.editionUsed).toBe("atlas-2000");
    expect(f.plans).toEqual([]);
    c.dispose();
  });
});
