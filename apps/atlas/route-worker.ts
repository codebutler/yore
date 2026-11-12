// Atlas's routing worker: loads us-routing.json and us.json itself, builds the
// network once, and answers `plan`, `optimize` and `index` (route-client.ts
// is the main-thread side; route-plan.ts the logic). Network build, A* and
// the Find index build are tens of ms to seconds of CPU, so none of it may
// run on the page's thread (.claude/rules/workers.md).
//
// Protocol: { id, type: "plan", req } | { id, type: "optimize", stops } |
// { id, type: "index" } → { id, result } | { id, error }. The index needs
// only the fetched files, never the network build. Plans queue up while the worker is busy, so
// only the newest is run when it frees: older ones answer Superseded.
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import type { Network } from "./network.ts";
import { routingRoads, type RoutingFile } from "./router.ts";
import { planRoute, timeMatrix, type PlanData, type PlanRequest } from "./route-plan.ts";
import { optimizeOrder } from "./stops.ts";
import { buildSearchIndex, type SearchIndex } from "./search-index.ts";

type Request =
  | { id: number; type: "plan"; req: PlanRequest }
  | { id: number; type: "optimize"; stops: { lon: number; lat: number }[] }
  | { id: number; type: "index" };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null;
  postMessage(message: unknown): void;
};

interface UsFile extends PlanData {
  towns?: (PlanData["cities"][number] & { pop?: number })[];
}
interface Files {
  routing: RoutingFile;
  us: UsFile;
}
interface Loaded {
  net: Network;
  data: PlanData;
}
let files: Promise<Files> | null = null;
let loaded: Promise<Loaded> | null = null;
let index: SearchIndex | null = null;
/** How long the network build took, reported once with the first answer. */
let buildMs: number | undefined;

function loadFiles(): Promise<Files> {
  return (files ||= (async () => {
    const [routing, us] = await Promise.all([
      fetch(new URL("./us-routing.json", import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`us-routing.json: HTTP ${r.status}`);
        return r.json() as Promise<RoutingFile>;
      }),
      fetch(new URL("./us.json", import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`us.json: HTTP ${r.status}`);
        return r.json() as Promise<UsFile>;
      }),
    ]);
    return { routing, us };
  })().catch((err) => {
    files = null;
    throw err;
  }));
}

function load(): Promise<Loaded> {
  return (loaded ||= (async () => {
    const { routing, us } = await loadFiles();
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

async function searchIndex(): Promise<SearchIndex> {
  if (index) return index;
  const { routing, us } = await loadFiles();
  index = buildSearchIndex({
    cities: us.towns ?? us.cities,
    roads: routingRoads(routing),
    pins: [],
    states: us.states,
  });
  return index;
}

async function answer(m: Request): Promise<void> {
  try {
    if (m.type === "index") {
      const t0 = performance.now();
      const result = await searchIndex();
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0 });
      return;
    }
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
