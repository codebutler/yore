// Atlas's routing worker: loads us-routing.json and us.json itself, builds the
// network once, and answers `plan` and `optimize` (route-client.ts is the
// main-thread side; route-plan.ts the logic). Network build and A* are
// seconds of CPU, so none of it may run on the page's thread
// (.claude/rules/workers.md).
//
// Protocol: { id, type: "plan", req } | { id, type: "optimize", stops } →
// { id, result } | { id, error }. Plans queue up while the worker is busy, so
// only the newest is run when it frees: older ones answer Superseded.
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import type { Network } from "./network.ts";
import { routingRoads, type RoutingFile } from "./router.ts";
import { planRoute, timeMatrix, type PlanData, type PlanRequest } from "./route-plan.ts";
import { optimizeOrder } from "./stops.ts";

type Request =
  | { id: number; type: "plan"; req: PlanRequest }
  | { id: number; type: "optimize"; stops: { lon: number; lat: number }[] };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null;
  postMessage(message: unknown): void;
};

interface Loaded {
  net: Network;
  data: PlanData;
}
let loaded: Promise<Loaded> | null = null;
/** How long the network build took, reported once with the first answer. */
let buildMs: number | undefined;

function load(): Promise<Loaded> {
  return (loaded ||= (async () => {
    const [routing, us] = await Promise.all([
      fetch(new URL("./us-routing.json", import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`us-routing.json: HTTP ${r.status}`);
        return r.json() as Promise<RoutingFile>;
      }),
      fetch(new URL("./us.json", import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`us.json: HTTP ${r.status}`);
        return r.json() as Promise<PlanData & { towns?: PlanData["cities"] }>;
      }),
    ]);
    const t0 = performance.now();
    const net = buildNetwork(routingRoads(routing), {
      joinMeters: NE_JOIN_METERS,
      bridgeMeters: NE_BRIDGE_METERS,
      linkMeters: NE_LINK_METERS,
    });
    buildMs = performance.now() - t0;
    return { net, data: { states: us.states, cities: us.towns ?? us.cities } };
  })().catch((err) => {
    loaded = null;
    throw err;
  }));
}

async function answer(m: Request): Promise<void> {
  try {
    const { net, data } = await load();
    const t0 = performance.now();
    if (m.type === "plan") {
      const result = planRoute(net, data, m.req);
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0, buildMs });
    } else {
      const order = optimizeOrder(timeMatrix(net, m.stops), m.stops.length);
      scope.postMessage({ id: m.id, result: order, ms: performance.now() - t0, buildMs });
    }
  } catch (err) {
    scope.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
}

// Messages that arrive while a request runs wait in the queue; drain it on a
// macrotask so every plan queued behind the one that ran is seen together.
let queue: Request[] = [];
let draining = false;
let chain: Promise<void> = Promise.resolve();

function drain(): void {
  draining = false;
  const batch = queue;
  queue = [];
  const lastPlan = batch.reduce((n, m, i) => (m.type === "plan" ? i : n), -1);
  batch.forEach((m, i) => {
    if (m.type === "plan" && i !== lastPlan) {
      scope.postMessage({ id: m.id, result: { superseded: true } });
    } else {
      chain = chain.then(() => answer(m));
    }
  });
}

scope.onmessage = (e) => {
  queue.push(e.data);
  if (!draining) {
    draining = true;
    setTimeout(drain, 0);
  }
};
