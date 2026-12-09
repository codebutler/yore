import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  createRouteClient,
  isSuperseded,
  type EditionData,
  type WorkerLike,
} from "./route-client.ts";
import type { City, StateRing } from "./itinerary.ts";
import {
  buildNetwork,
  NE_BRIDGE_METERS,
  NE_JOIN_METERS,
  NE_LINK_METERS,
  type Network,
} from "./network.ts";
import { editionFor, planRoute, timeMatrix, type PlanRequest } from "./route-plan.ts";
import { stopLetters } from "./ribbon.ts";
import { route, routingRoads, snap, snapLinear, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP } from "./trip.ts";

/** The message a promise is rejected with (fails if it resolves). */
function rejectionOf(p: Promise<unknown>): Promise<string> {
  return p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
}

class FakeWorker implements WorkerLike {
  sent: { id: number; type: string }[] = [];
  terminated = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  postMessage(m: unknown): void {
    this.sent.push(m as { id: number; type: string });
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(id: number, result: unknown): void {
    this.onmessage?.({ data: { id, result } });
  }
  preview(id: number, preview: [number, number][]): void {
    this.onmessage?.({ data: { id, preview } });
  }
}

const REQ: PlanRequest = {
  edition: "base",
  stops: [
    { lon: 0, lat: 0 },
    { lon: 1, lat: 1 },
  ],
  options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
  trip: DEFAULT_TRIP,
  roundTrip: false,
  departDate: 0,
};

describe("route client", () => {
  test("an older plan resolves Superseded once a newer one is sent", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const first = c.plan(REQ);
    const second = c.plan(REQ);
    expect(isSuperseded(requiredFixtureValue(await first, "expected (await first)"))).toBe(true);
    w.reply(requiredFixtureValue(w.sent[1], "expected w.sent[1]").id, {
      itinerary: {},
      editionUsed: "base",
    });
    const r = await second;
    expect(isSuperseded(r)).toBe(false);
    // a late answer for the superseded id is ignored
    w.reply(requiredFixtureValue(w.sent[0], "expected w.sent[0]").id, {
      itinerary: {},
      editionUsed: "base",
    });
  });

  test("a plan in another lane (a script's) supersedes neither", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const window = c.plan(REQ);
    const script = c.plan(REQ, "script-1");
    // Both are sent, each with its lane, and both are answered.
    expect(w.sent.map((m) => (m as { lane?: string }).lane)).toEqual(["plan", "script-1"]);
    w.reply(requiredFixtureValue(w.sent[0], "w.sent[0]").id, {
      itinerary: {},
      editionUsed: "base",
    });
    w.reply(requiredFixtureValue(w.sent[1], "w.sent[1]").id, {
      itinerary: {},
      editionUsed: "base",
    });
    expect(isSuperseded(await window)).toBe(false);
    expect(isSuperseded(await script)).toBe(false);
  });

  test("cancelling a lane answers its plan Superseded and tells the worker", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const window = c.plan(REQ);
    const script = c.plan(REQ, "script-1");
    c.cancel("script-1");
    expect(isSuperseded(await script)).toBe(true);
    expect(w.sent.at(-1)).toEqual({ type: "cancel", lane: "script-1" });
    // The window's plan is untouched.
    w.reply(requiredFixtureValue(w.sent[0], "w.sent[0]").id, {
      itinerary: {},
      editionUsed: "base",
    });
    expect(isSuperseded(await window)).toBe(false);
  });

  test("optimize is not superseded by a plan", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const o = c.optimize([{ lon: 0, lat: 0 }]);
    void c.plan(REQ);
    w.reply(requiredFixtureValue(w.sent[0], "expected w.sent[0]").id, [0]);
    expect(await o).toEqual([0]);
  });

  test("worker death rejects in-flight and respawns", async () => {
    const workers: FakeWorker[] = [];
    const c = createRouteClient(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    });
    const p = c.plan(REQ);
    const q = c.optimize([]);
    requiredFixtureValue(workers[0], "expected workers[0]").onerror?.({ message: "boom" });
    expect(await rejectionOf(p)).toContain("boom");
    expect(await rejectionOf(q)).toContain("boom");
    expect(requiredFixtureValue(workers[0], "expected workers[0]").terminated).toBe(true);
    const again = c.plan(REQ);
    expect(workers.length).toBe(2);
    requiredFixtureValue(workers[1], "expected workers[1]").reply(
      requiredFixtureValue(
        requiredFixtureValue(workers[1], "expected workers[1]").sent[0],
        'expected requiredFixtureValue(workers[1], "expected workers[1]").sent[0]',
      ).id,
      { itinerary: {}, editionUsed: "base" },
    );
    expect(isSuperseded(requiredFixtureValue(await again, "expected (await again)"))).toBe(false);
  });

  test("former places are posted once, withdrawn with null, and re-sent to a respawned worker", () => {
    const workers: FakeWorker[] = [];
    const c = createRouteClient(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    });
    const places = new Blob(["[]"]);
    c.setHistoryPlaces(places); // no worker yet: nothing spawned
    expect(workers.length).toBe(0);
    void c.index().catch(() => undefined);
    const w0 = requiredFixtureValue(workers[0], "expected workers[0]");
    expect(w0.sent.map((m) => m.type)).toEqual(["history", "index"]);
    c.setHistoryPlaces(places); // unchanged: not posted again
    expect(w0.sent.length).toBe(2);
    c.setHistoryPlaces(null);
    expect(w0.sent.at(-1)).toEqual({ type: "history", places: null } as never);
    c.setHistoryPlaces(places);
    w0.onerror?.({ message: "boom" });
    void c.index().catch(() => undefined);
    const w1 = requiredFixtureValue(workers[1], "expected workers[1]");
    expect(w1.sent[0]).toEqual({ type: "history", places } as never);
  });

  test("a former places query is superseded by the next in its lane, not by others", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const a = c.former("li", 50);
    const s = c.former("li", 50, "script");
    const b = c.former("lit", 50);
    expect(isSuperseded(requiredFixtureValue(await a, "expected a") as object)).toBe(true);
    const sent = w.sent.filter((m) => m.type === "former");
    expect(sent.map((m) => (m as unknown as { query: string }).query)).toEqual(["li", "li", "lit"]);
    const answer = { hits: [], total: 7 };
    w.reply(requiredFixtureValue(sent[2], "expected sent[2]").id, answer);
    w.reply(requiredFixtureValue(sent[1], "expected sent[1]").id, null);
    expect(await b).toEqual(answer);
    expect(await s).toBeNull();
  });

  test("changes waits for both years' roads, and a newer one supersedes it", async () => {
    const w = new FakeWorker();
    const asked: string[] = [];
    const c = createRouteClient(
      () => w,
      false,
      (edition) => {
        asked.push(edition);
        return Promise.resolve(null);
      },
    );
    const side = (edition: string, year: number) => ({
      edition,
      year,
      survey: "original" as const,
      runs: [],
    });
    const first = c.changes({ shown: side("atlas-2000", 2000), other: side("atlas-1992", 1992) });
    const second = c.changes({ shown: side("atlas-2000", 2000), other: side("atlas-1999", 1999) });
    expect(isSuperseded(requiredFixtureValue(await first, "first"))).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(asked.sort()).toEqual(["atlas-1992", "atlas-1999", "atlas-2000"]);
    const sent = w.sent.filter((m) => m.type === "changes");
    expect(sent.length).toBe(1);
    w.reply(requiredFixtureValue(sent[0], "sent").id, {
      shownYear: 2000,
      otherYear: 1999,
      rows: [],
      note: null,
    });
    expect(await second).toMatchObject({ otherYear: 1999 });
  });

  test("an error reply rejects only that request", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const p = c.plan(REQ);
    w.onmessage?.({
      data: { id: requiredFixtureValue(w.sent[0], "expected w.sent[0]").id, error: "no network" },
    });
    expect(await rejectionOf(p)).toContain("no network");
  });
});

describe("route plan on the real network", () => {
  const dir = new URL("./", import.meta.url);
  const file = JSON.parse(readFileSync(new URL("us-routing.json", dir), "utf8")) as RoutingFile;
  const us = JSON.parse(readFileSync(new URL("us.json", dir), "utf8")) as {
    states: StateRing[];
    cities: City[];
    towns: City[];
  };
  const net: Network = buildNetwork(routingRoads(file), {
    joinMeters: NE_JOIN_METERS,
    bridgeMeters: NE_BRIDGE_METERS,
    linkMeters: NE_LINK_METERS,
  });
  const data = { states: us.states, cities: us.towns };
  const city = (n: string) => {
    const c = requiredFixtureValue(
      us.cities.find((x) => x.name === n),
      "expected us.cities.find((x) => x.name === n)",
    );
    return { lon: c.lon, lat: c.lat, label: n };
  };

  test("grid snap equals linear snap on 200 random points", () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 200; i++) {
      const lon = -125 + rnd() * 58.5;
      const lat = 24 + rnd() * 25.5;
      expect(snap(net, lon, lat)).toEqual(snapLinear(net, lon, lat));
    }
    // far outside the data still finds the nearest road
    expect(snap(net, -140, 10)).toEqual(snapLinear(net, -140, 10));
  });

  test("plan builds an itinerary; roundTrip returns to the start", () => {
    const stops = [city("Chicago"), city("Denver")];
    const base = { ...REQ, stops, departDate: Date.UTC(2026, 5, 1) };
    const one = planRoute(net, data, base);
    expect(one.failedLeg).toBeUndefined();
    expect(one.editionUsed).toBe("base");
    expect(one.itinerary.steps.length).toBeGreaterThan(3);
    const round = planRoute(net, data, { ...base, roundTrip: true });
    expect(round.itinerary.meters).toBeGreaterThan(one.itinerary.meters * 1.8);
    // The plan says so: the return is lettered A (ribbon.ts stopLetters).
    expect(round.itinerary.roundTrip).toBe(true);
    expect(one.itinerary.roundTrip).toBeUndefined();
    expect([...stopLetters(round.itinerary).values()]).toEqual(["A", "B", "A"]);
  });

  test("an unknown edition falls back to base", () => {
    const r = planRoute(net, data, {
      ...REQ,
      edition: "detailed",
      stops: [city("Chicago"), city("Denver")],
    });
    expect(r.editionUsed).toBe("base");
  });

  test("the plan names the edition it was routed on", () => {
    const r = planRoute(
      net,
      data,
      { ...REQ, edition: "atlas-data", stops: [city("Chicago"), city("Denver")] },
      "atlas-data",
    );
    expect(r.editionUsed).toBe("atlas-data");
  });

  test("a leg with no route reports failedLeg with the legs before it", () => {
    // Two roads that never meet: the second leg has no route.
    const road = (lon: number, lat: number, name: string) => ({
      pts: [
        [lon, lat],
        [lon + 0.5, lat],
        [lon + 1, lat],
      ] as [number, number][],
      name,
      type: "Major Highway",
      lvl: "Interstate" as const,
      toll: false,
      expressway: false,
    });
    const island = buildNetwork([road(-100, 40, "I 1"), road(-90, 30, "I 2")], {
      joinMeters: NE_JOIN_METERS,
    });
    const stops = [
      { lon: -99.9, lat: 40, label: "A" },
      { lon: -99.1, lat: 40, label: "B" },
      { lon: -89.5, lat: 30, label: "C" },
    ];
    const r = planRoute(island, { states: [], cities: [] }, { ...REQ, stops });
    expect(r.failedLeg).toBe(1);
    expect(r.itinerary.meters).toBeGreaterThan(50_000);
    const first = planRoute(
      island,
      { states: [], cities: [] },
      {
        ...REQ,
        stops: [
          requiredFixtureValue(stops[2], "expected stops[2]"),
          requiredFixtureValue(stops[0], "expected stops[0]"),
        ],
      },
    );
    expect(first.failedLeg).toBe(0);
    expect(first.itinerary.steps).toEqual([]);
  });

  test("time matrix avoids what the plan avoids", () => {
    // Two roads joined only by a ferry.
    const r = (pts: [number, number][], type: string, lvl: "O" | "F") => ({
      name: lvl === "F" ? "Ferry" : "Road",
      lvl,
      type,
      toll: false,
      expressway: false,
      pts,
    });
    const ferryNet = buildNetwork(
      [
        r(
          [
            [-100, 40],
            [-99.5, 40],
          ],
          "Secondary Highway",
          "O",
        ),
        r(
          [
            [-99.5, 40],
            [-99, 40],
          ],
          "Ferry Route",
          "F",
        ),
        r(
          [
            [-99, 40],
            [-98.5, 40],
          ],
          "Secondary Highway",
          "O",
        ),
      ],
      { joinMeters: NE_JOIN_METERS, bridgeMeters: 0, linkMeters: 0 },
    );
    const stops = [
      { lon: -99.8, lat: 40 },
      { lon: -98.7, lat: 40 },
    ];
    expect(
      Number.isFinite(
        requiredFixtureValue(
          timeMatrix(ferryNet, stops)[1],
          "expected timeMatrix(ferryNet, stops)[1]",
        ),
      ),
    ).toBe(true);
    expect(timeMatrix(ferryNet, stops, { avoidTolls: false, avoidFerries: true })[1]).toBe(
      Infinity,
    );
  });

  test("time matrix is quickest seconds", () => {
    const stops = [city("Chicago"), city("Denver")];
    const m = timeMatrix(net, stops);
    const a = requiredFixtureValue(
      snap(
        net,
        requiredFixtureValue(stops[0], "expected stops[0]").lon,
        requiredFixtureValue(stops[0], "expected stops[0]").lat,
      ),
      'expected snap(net, requiredFixtureValue(stops[0], "expected stops[0]").lon, req',
    );
    const b = requiredFixtureValue(
      snap(
        net,
        requiredFixtureValue(stops[1], "expected stops[1]").lon,
        requiredFixtureValue(stops[1], "expected stops[1]").lat,
      ),
      'expected snap(net, requiredFixtureValue(stops[1], "expected stops[1]").lon, req',
    );
    const direct = requiredFixtureValue(
      route(net, a, b, REQ.options),
      "expected route(net, a, b, REQ.options)",
    );
    expect(m[1]).toBeCloseTo(direct.seconds, 3);
    expect(m[0]).toBe(0);
  });
});

describe("editionFor", () => {
  test("Detailed routes on its own roads only once they are loaded", () => {
    expect(editionFor("atlas-data", () => true)).toBe("atlas-data");
    expect(editionFor("atlas-data", () => false)).toBe("base");
  });
  test("a TIGER edition routes on its own files once they are loaded", () => {
    for (const e of ["atlas-1992", "atlas-2000", "atlas-2006"]) {
      expect(editionFor(e, () => true)).toBe(e);
      // A disc built before directions sends none: the built-in highways.
      expect(editionFor(e, () => false)).toBe("base");
    }
    expect(editionFor("base", () => true)).toBe("base");
  });
});

describe("route client: an edition's roads", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const blob = new Blob(["{}"]);
  const ne = { kind: "ne" as const, roads: blob };
  const DETAILED = { ...REQ, edition: "atlas-data" };

  test("the roads go to the worker once, before the first plan that needs them", async () => {
    const w = new FakeWorker();
    const asked: string[] = [];
    const c = createRouteClient(
      () => w,
      false,
      (e) => {
        asked.push(e);
        return Promise.resolve(ne);
      },
    );
    const p = c.plan(DETAILED);
    await flush();
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan"]);
    expect((w.sent[0] as unknown as { edition: string; data: unknown }).data).toBe(ne);
    w.reply(requiredFixtureValue(w.sent[1], "expected w.sent[1]").id, {
      itinerary: {},
      editionUsed: "atlas-data",
    });
    expect(isSuperseded(await p)).toBe(false);
    void c.plan(DETAILED);
    await flush();
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan", "plan"]);
    expect(asked).toEqual(["atlas-data"]);
  });

  test("the built-in map needs no roads and plans at once", () => {
    const w = new FakeWorker();
    const c = createRouteClient(
      () => w,
      false,
      () => Promise.resolve(ne),
    );
    void c.plan(REQ);
    expect(w.sent.map((m) => m.type)).toEqual(["plan"]);
  });

  test("a disc without routing roads sends null (the worker routes on base)", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(
      () => w,
      false,
      () => Promise.resolve(null),
    );
    void c.plan(DETAILED);
    await flush();
    expect(w.sent[0]).toMatchObject({ type: "roads", edition: "atlas-data", data: null });
  });

  test("a plan replaced while its roads load is never sent", async () => {
    const w = new FakeWorker();
    let release: (b: EditionData) => void = () => {};
    const c = createRouteClient(
      () => w,
      false,
      () => new Promise<EditionData>((r) => (release = r)),
    );
    const first = c.plan(DETAILED);
    const second = c.plan(DETAILED);
    expect(isSuperseded(await first)).toBe(true);
    release(ne);
    await flush();
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan"]);
    w.reply(requiredFixtureValue(w.sent[1], "expected w.sent[1]").id, {
      itinerary: {},
      editionUsed: "atlas-data",
    });
    expect(isSuperseded(await second)).toBe(false);
  });

  test("forgetEdition reads the roads again (a disc updated in the session)", async () => {
    const w = new FakeWorker();
    let n = 0;
    const c = createRouteClient(
      () => w,
      false,
      () => {
        n++;
        return Promise.resolve(ne);
      },
    );
    void c.plan(DETAILED);
    await flush();
    c.forgetEdition("atlas-data");
    void c.plan(DETAILED);
    await flush();
    expect(n).toBe(2);
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan", "roads", "plan"]);
  });

  test("releaseEdition posts a release, and a later plan re-sends the edition's data", async () => {
    const w = new FakeWorker();
    let n = 0;
    const c = createRouteClient(
      () => w,
      false,
      () => {
        n++;
        return Promise.resolve(ne);
      },
    );
    void c.plan(DETAILED);
    await flush();
    c.releaseEdition("atlas-data");
    await flush();
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan", "release"]);
    expect(w.sent[2]).toMatchObject({ type: "release", edition: "atlas-data" });
    void c.plan(DETAILED);
    await flush();
    expect(n).toBe(2);
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan", "release", "roads", "plan"]);
    // The built-in edition is never released, and with no worker nothing is sent.
    c.releaseEdition("base");
    c.releaseEdition("none");
    expect(w.sent).toHaveLength(5);
    const idle = new FakeWorker();
    createRouteClient(() => idle).releaseEdition("atlas-1992");
    expect(idle.sent).toHaveLength(0);
  });

  test("an edition re-sent after its release is released again; one never sent posts nothing", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(
      () => w,
      false,
      () => Promise.resolve(ne),
    );
    void c.plan(DETAILED);
    await flush();
    expect(c.releaseEdition("atlas-data")).toBe(true);
    await flush();
    // A script's plan on it after the release sends it again…
    void c.plan(DETAILED, "script-1");
    await flush();
    // …and the next switch lets it go once more.
    expect(c.releaseEdition("atlas-data")).toBe(true);
    await flush();
    expect(w.sent.map((m) => m.type)).toEqual([
      "roads",
      "plan",
      "release",
      "roads",
      "plan",
      "release",
    ]);
    // Released already, or never sent: nothing to post.
    expect(c.releaseEdition("atlas-data")).toBe(false);
    expect(c.releaseEdition("atlas-2006")).toBe(false);
    expect(w.sent).toHaveLength(6);
  });

  test("a year's disc that cannot be read is said so to the worker", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(
      () => w,
      false,
      () => Promise.reject(new Error("bad disc")),
    );
    void c.plan({ ...REQ, edition: "atlas-1992" });
    void c.plan(DETAILED, "other");
    await flush();
    expect(w.sent.filter((m) => m.type === "roads")).toEqual([
      { type: "roads", edition: "atlas-1992", data: null, unreadable: true },
      { type: "roads", edition: "atlas-data", data: null },
    ] as never);
  });

  test("a release waits behind its edition's data still being read, and the plan on it", async () => {
    const w = new FakeWorker();
    let release: (b: EditionData) => void = () => {};
    const c = createRouteClient(
      () => w,
      false,
      () => new Promise<EditionData>((r) => (release = r)),
    );
    // A script lane's plan is waiting on the roads when the map moves on.
    void c.plan(DETAILED, "script-1");
    c.releaseEdition("atlas-data");
    expect(w.sent).toHaveLength(0);
    release(ne);
    await flush();
    // The plan still goes (and runs before the release, in the worker's order).
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "plan", "release"]);
  });

  test("tiger edition data is sent once", async () => {
    const w = new FakeWorker();
    const files = {
      format: "street" as const,
      year: 1992,
      streets: blob,
      graph: blob,
      lines: blob,
      classes: [],
      places: blob,
      highways: blob,
      address: { "09": blob },
    };
    const asked: string[] = [];
    const c = createRouteClient(
      () => w,
      false,
      (e) => {
        asked.push(e);
        return Promise.resolve({ kind: "tiger" as const, files });
      },
    );
    const TIGER = { ...REQ, edition: "atlas-1992" };
    void c.index("atlas-1992");
    void c.plan(TIGER);
    await flush();
    void c.plan(TIGER);
    void c.optimize([{ lon: 0, lat: 0 }], "atlas-1992");
    await flush();
    expect(asked).toEqual(["atlas-1992"]);
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "index", "plan", "plan", "optimize"]);
    expect(w.sent[0]).toMatchObject({
      type: "roads",
      edition: "atlas-1992",
      data: { kind: "tiger", files },
    });
  });

  test("newest address query wins", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const first = c.address("base", "1 Main St, Clinton");
    const second = c.address("base", "19 Main St, Clinton");
    // Another lane (a stop field) and a plan are not superseded by Find's.
    const stop = c.address("base", "5 Elm St, Clinton", "stop-1");
    const plan = c.plan(REQ);
    expect(isSuperseded(requiredFixtureValue(await first, "expected (await first)"))).toBe(true);
    expect(w.sent.map((m) => m.type)).toEqual(["address", "address", "address", "plan"]);
    expect(w.sent[1]).toMatchObject({
      edition: "base",
      query: "19 Main St, Clinton",
      lane: "find",
    });
    const third = c.address("base", "199 Main St, Clinton");
    expect(isSuperseded(requiredFixtureValue(await second, "expected (await second)"))).toBe(true);
    w.reply(requiredFixtureValue(w.sent[2], "expected w.sent[2]").id, { kind: "needTiger" });
    w.reply(requiredFixtureValue(w.sent[3], "expected w.sent[3]").id, {
      itinerary: {},
      editionUsed: "base",
    });
    w.reply(requiredFixtureValue(w.sent[4], "expected w.sent[4]").id, { kind: "needTiger" });
    expect(await stop).toEqual({ kind: "needTiger" });
    expect(isSuperseded(requiredFixtureValue(await plan, "expected (await plan)"))).toBe(false);
    expect(await third).toEqual({ kind: "needTiger" });
    // A late answer for a superseded query is dropped.
    w.reply(requiredFixtureValue(w.sent[0], "expected w.sent[0]").id, {
      kind: "notFound",
      year: 1992,
    });
  });

  test("street suggestions: newest in a lane wins, a late answer is dropped, address lookups stand", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(
      () => w,
      false,
      () => Promise.resolve(null),
    );
    const at = { lon: -72.5, lat: 41.3 };
    // A stop row's committed lookup and its typing share the row's lane name.
    const lookup = c.address("atlas-1992", "199 Cow Hill Rd, Clinton", "stop-1");
    const first = c.suggest("atlas-1992", "199 co", at, "stop-1");
    await flush();
    const find = c.suggest("atlas-1992", "199 cow", at);
    const second = c.suggest("atlas-1992", "199 cow", at, "stop-1");
    await flush();
    expect(isSuperseded(requiredFixtureValue(await first, "expected (await first)"))).toBe(true);
    const sent = w.sent.filter((m) => m.type !== "roads");
    expect(sent.map((m) => m.type)).toEqual(["address", "suggest", "suggest", "suggest"]);
    expect(sent[3]).toMatchObject({ query: "199 cow", lane: "stop-1", center: at });
    const answer = { kind: "suggestions", query: "199 cow", items: [] };
    // The superseded request's answer, arriving late, never reaches anyone.
    w.reply(requiredFixtureValue(sent[1], "expected sent[1]").id, {
      kind: "suggestions",
      query: "199 co",
      items: [{ id: "stale" }],
    });
    w.reply(requiredFixtureValue(sent[3], "expected sent[3]").id, answer);
    w.reply(requiredFixtureValue(sent[2], "expected sent[2]").id, answer);
    w.reply(requiredFixtureValue(sent[0], "expected sent[0]").id, { kind: "needTiger" });
    expect(await second).toEqual(answer);
    expect(await find).toEqual(answer);
    // Typing in the row never superseded its committed address lookup.
    expect(await lookup).toEqual({ kind: "needTiger" });
    // No street files, nothing to ask: answered on the page.
    expect(await c.suggest("base", "199 cow", at)).toEqual({ kind: "none", query: "199 cow" });
    expect(w.sent.filter((m) => m.type === "suggest")).toHaveLength(3);
  });

  test("an address on a TIGER edition is sent after its files; Detailed's are never read for one", async () => {
    const w = new FakeWorker();
    const asked: string[] = [];
    const c = createRouteClient(
      () => w,
      false,
      (e) => {
        asked.push(e);
        return Promise.resolve(null);
      },
    );
    void c.address("atlas-data", "1 Main St, Clinton");
    void c.address("atlas-1992", "1 Main St, Clinton", "x");
    await flush();
    expect(asked).toEqual(["atlas-1992"]);
    expect(w.sent.map((m) => m.type)).toEqual(["address", "roads", "address"]);
  });

  test("Detailed's index and Optimize are sent after its roads, with the edition", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(
      () => w,
      false,
      () => Promise.resolve(ne),
    );
    void c.index("atlas-data");
    void c.optimize([{ lon: 0, lat: 0 }], "atlas-data");
    await flush();
    expect(w.sent.map((m) => m.type)).toEqual(["roads", "index", "optimize"]);
    expect(w.sent[1]).toMatchObject({ edition: "atlas-data" });
    expect(w.sent[2]).toMatchObject({ edition: "atlas-data" });
  });

  test("a respawned worker is sent the roads again", async () => {
    const workers: FakeWorker[] = [];
    const c = createRouteClient(
      () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      false,
      () => Promise.resolve(ne),
    );
    const p = c.plan(DETAILED);
    await flush();
    requiredFixtureValue(workers[0], "expected workers[0]").onerror?.({ message: "boom" });
    expect(await rejectionOf(p)).toContain("boom");
    void c.plan(DETAILED);
    await flush();
    expect(requiredFixtureValue(workers[1], "expected workers[1]").sent.map((m) => m.type)).toEqual(
      ["roads", "plan"],
    );
  });
});

describe("route client: the Find index", () => {
  test("index and address on the road-less map ask the built-in edition", async () => {
    const w = new FakeWorker();
    const asked: string[] = [];
    const c = createRouteClient(
      () => w,
      false,
      (e) => {
        asked.push(e);
        return Promise.resolve(null);
      },
    );
    void c.index("none");
    void c.address("none", "1 Main St, Hartford, CT");
    await new Promise((r) => setTimeout(r, 0));
    expect(w.sent).toMatchObject([
      { type: "index", edition: "base" },
      { type: "address", edition: "base" },
    ]);
    // Nothing is read off a disc for it.
    expect(asked).toEqual([]);
  });

  test("index is a plain request the worker answers once; a plan does not supersede it", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const idx = c.index();
    void c.plan(REQ);
    expect(w.sent.map((m) => m.type)).toEqual(["index", "plan"]);
    const index = { towns: [], highways: [], pins: [] };
    w.reply(requiredFixtureValue(w.sent[0], "expected w.sent[0]").id, index);
    expect(await idx).toEqual(index);
  });

  test("progressive route preview fires before settlement and is ignored after supersession", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const seen1: [number, number][][] = [];
    const seen2: [number, number][][] = [];
    const first = c.plan(REQ, "plan", (coords) => seen1.push(coords));
    const id1 = requiredFixtureValue(w.sent[0], "w.sent[0]").id;
    w.preview(id1, [
      [-72.6, 41.5],
      [-72.5, 41.6],
    ]);
    expect(seen1).toEqual([
      [
        [-72.6, 41.5],
        [-72.5, 41.6],
      ],
    ]);
    const second = c.plan(REQ, "plan", (coords) => seen2.push(coords));
    expect(isSuperseded(await first)).toBe(true);
    // Late preview for superseded request id1 is ignored.
    w.preview(id1, [
      [0, 0],
      [1, 1],
    ]);
    expect(seen1).toHaveLength(1);
    const id2 = requiredFixtureValue(w.sent[1], "w.sent[1]").id;
    w.preview(id2, [
      [-72.7, 41.7],
      [-72.4, 41.4],
    ]);
    expect(seen2).toHaveLength(1);
    w.reply(id2, { itinerary: {}, editionUsed: "base" });
    expect(isSuperseded(await second)).toBe(false);
  });
});

describe("route worker: a year's disc that cannot be read", () => {
  test("a plan on it is refused, never routed on the built-in highways; a release forgets that", async () => {
    const g = globalThis as unknown as {
      onmessage: ((e: { data: unknown }) => void) | null;
      postMessage: (m: unknown) => void;
    };
    const replies: { id: number; result?: unknown; error?: string }[] = [];
    const saved = g.postMessage;
    g.postMessage = (m) => void replies.push(m as (typeof replies)[number]);
    try {
      await import("./route-worker.ts");
      const post = (data: unknown): void => g.onmessage?.({ data });
      const wait = () => new Promise((r) => setTimeout(r, 5));
      // The page could not read the 1992 disc: it says so with the roads.
      post({ type: "roads", edition: "atlas-1992", data: null, unreadable: true });
      post({ id: 1, type: "plan", req: { ...REQ, edition: "atlas-1992" } });
      post({ id: 2, type: "optimize", stops: [], edition: "atlas-1992" });
      await wait();
      expect(replies).toEqual([
        { id: 1, error: "the 1992 disc's roads could not be read" },
        { id: 2, error: "the 1992 disc's roads could not be read" },
      ]);
      // Released (the map moved on), then sent again readable (a disc with
      // no routing data, ruling 117): planned on the built-in highways.
      post({ type: "release", edition: "atlas-1992" });
      post({ type: "roads", edition: "atlas-1992", data: null });
      post({ id: 3, type: "plan", req: { ...REQ, edition: "atlas-1992" } });
      for (let i = 0; i < 400 && !replies.some((r) => r.id === 3); i++) await wait();
      const third = replies.find((r) => r.id === 3);
      expect(third?.error).toBeUndefined();
      expect((third?.result as { editionUsed?: string } | undefined)?.editionUsed).toBe("base");
    } finally {
      g.postMessage = saved;
      g.onmessage = null;
    }
  });
});
