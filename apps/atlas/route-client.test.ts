import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRouteClient, isSuperseded, type WorkerLike } from "./route-client.ts";
import type { City, StateRing } from "./itinerary.ts";
import {
  buildNetwork,
  NE_BRIDGE_METERS,
  NE_JOIN_METERS,
  NE_LINK_METERS,
  type Network,
} from "./network.ts";
import { planRoute, timeMatrix, type PlanRequest } from "./route-plan.ts";
import { stopLetters } from "./ribbon.ts";
import { route, routingRoads, snap, snapLinear, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP } from "./trip.ts";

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
    expect(isSuperseded((await first)!)).toBe(true);
    w.reply(w.sent[1]!.id, { itinerary: {}, editionUsed: "base" });
    const r = await second;
    expect(isSuperseded(r)).toBe(false);
    // a late answer for the superseded id is ignored
    w.reply(w.sent[0]!.id, { itinerary: {}, editionUsed: "base" });
  });

  test("optimize is not superseded by a plan", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const o = c.optimize([{ lon: 0, lat: 0 }]);
    void c.plan(REQ);
    w.reply(w.sent[0]!.id, [0]);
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
    workers[0]!.onerror?.({ message: "boom" });
    await expect(p).rejects.toThrow("boom");
    await expect(q).rejects.toThrow("boom");
    expect(workers[0]!.terminated).toBe(true);
    const again = c.plan(REQ);
    expect(workers.length).toBe(2);
    workers[1]!.reply(workers[1]!.sent[0]!.id, { itinerary: {}, editionUsed: "base" });
    expect(isSuperseded((await again)!)).toBe(false);
  });

  test("an error reply rejects only that request", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const p = c.plan(REQ);
    w.onmessage?.({ data: { id: w.sent[0]!.id, error: "no network" } });
    await expect(p).rejects.toThrow("no network");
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
    const c = us.cities.find((x) => x.name === n)!;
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
      { ...REQ, stops: [stops[2]!, stops[0]!] },
    );
    expect(first.failedLeg).toBe(0);
    expect(first.itinerary.steps).toEqual([]);
  });

  test("time matrix is quickest seconds", () => {
    const stops = [city("Chicago"), city("Denver")];
    const m = timeMatrix(net, stops);
    const a = snap(net, stops[0]!.lon, stops[0]!.lat)!;
    const b = snap(net, stops[1]!.lon, stops[1]!.lat)!;
    const direct = route(net, a, b, REQ.options)!;
    expect(m[1]).toBeCloseTo(direct.seconds, 3);
    expect(m[0]).toBe(0);
  });
});

describe("route client: the Find index", () => {
  test("index is a plain request the worker answers once; a plan does not supersede it", async () => {
    const w = new FakeWorker();
    const c = createRouteClient(() => w);
    const idx = c.index();
    void c.plan(REQ);
    expect(w.sent.map((m) => m.type)).toEqual(["index", "plan"]);
    const index = { towns: [], highways: [], pins: [] };
    w.reply(w.sent[0]!.id, index);
    expect(await idx).toEqual(index);
  });
});
