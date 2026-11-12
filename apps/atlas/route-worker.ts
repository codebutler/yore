// Atlas's routing worker: loads us-routing.json and us.json itself, builds the
// network once per edition (Detailed's from its disc), and answers `plan`, `optimize` and `index` (route-client.ts
// is the main-thread side; route-plan.ts the logic). Network build, A* and
// the Find index build are tens of ms to seconds of CPU, so none of it may
// run on the page's thread (.claude/rules/workers.md).
//
// Protocol: { id, type: "plan", req } | { id, type: "optimize", stops } |
// { id, type: "index" } → { id, result } | { id, error }; and, unanswered,
// { type: "roads", edition, roads }: an edition's routing roads (the Detailed
// disc's gzipped /roads/routing.json as a Blob, or null when the disc has
// none). A plan routes on its edition's roads once they are here, on the
// built-in highways otherwise, and says which (`editionUsed`). The index needs
// only the fetched files, never the network build. Plans queue up while the worker is busy, so
// only the newest is run when it frees: older ones answer Superseded.
import { buildNetwork, NE_BRIDGE_METERS, NE_JOIN_METERS, NE_LINK_METERS } from "./network.ts";
import type { Network } from "./network.ts";
import { routingRoads, type RoutingFile } from "./router.ts";
import {
  editionFor,
  planRoute,
  timeMatrix,
  type PlanData,
  type PlanRequest,
} from "./route-plan.ts";
import { optimizeOrder } from "./stops.ts";
import { buildSearchIndex, type SearchIndex } from "./search-index.ts";

type Request =
  | { id: number; type: "plan"; req: PlanRequest }
  | { id: number; type: "optimize"; stops: { lon: number; lat: number }[] }
  | { id: number; type: "index" }
  | { type: "roads"; edition: string; roads: Blob | null };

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
/** One network per edition, built on first use. */
const loaded = new Map<string, Promise<Loaded>>();
/** Editions' routing roads as sent ("roads"); base's are fetched. */
const editionBlobs = new Map<string, Blob>();
let index: SearchIndex | null = null;
/** How long each edition's network build took, reported with its answers. */
const buildMs = new Map<string, number>();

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

/** A routing shard Blob as a RoutingFile (gzip detected by its magic bytes). */
async function parseRoads(blob: Blob): Promise<RoutingFile> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  const stream = gz ? blob.stream().pipeThrough(new DecompressionStream("gzip")) : blob.stream();
  return JSON.parse(await new Response(stream).text()) as RoutingFile;
}

/**
 * The network for `edition` ("base" or one whose roads were sent). Its
 * itinerary names the states and towns its file brings (Detailed's reach
 * Alaska and Hawaii), else the built-in map's.
 */
function load(edition: string): Promise<Loaded> {
  let p = loaded.get(edition);
  if (!p) {
    p = (async () => {
      const { routing, us } = await loadFiles();
      const blob = editionBlobs.get(edition);
      const file = blob ? await parseRoads(blob) : routing;
      const t0 = performance.now();
      const net = buildNetwork(routingRoads(file), {
        joinMeters: NE_JOIN_METERS,
        bridgeMeters: NE_BRIDGE_METERS,
        linkMeters: NE_LINK_METERS,
      });
      buildMs.set(edition, performance.now() - t0);
      return {
        net,
        data: {
          states: file.states ?? us.states,
          cities: file.towns ?? us.towns ?? us.cities,
        },
      };
    })().catch((err) => {
      loaded.delete(edition);
      throw err;
    });
    loaded.set(edition, p);
  }
  return p;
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
    if (m.type === "roads") {
      // New roads for an edition replace its old ones (an updated disc).
      loaded.delete(m.edition);
      if (m.roads) editionBlobs.set(m.edition, m.roads);
      else editionBlobs.delete(m.edition);
      return;
    }
    const edition =
      m.type === "plan" ? editionFor(m.req.edition, (e) => editionBlobs.has(e)) : "base";
    let built: Loaded;
    let used = edition;
    try {
      built = await load(edition);
    } catch (err) {
      // Unreadable edition roads: route on the built-in highways, and say so.
      if (edition === "base") throw err;
      console.warn(`atlas route worker: ${edition} roads could not be read`, err);
      editionBlobs.delete(edition);
      used = "base";
      built = await load("base");
    }
    const { net, data } = built;
    const t0 = performance.now();
    const ms = buildMs.get(used);
    if (m.type === "plan") {
      const result = planRoute(net, data, m.req, used);
      scope.postMessage({ id: m.id, result, ms: performance.now() - t0, buildMs: ms });
    } else {
      const order = optimizeOrder(timeMatrix(net, m.stops), m.stops.length);
      scope.postMessage({ id: m.id, result: order, ms: performance.now() - t0, buildMs: ms });
    }
  } catch (err) {
    if (m.type === "roads") return;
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
