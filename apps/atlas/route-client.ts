// The main-thread side of Atlas's routing worker (route-worker.ts): a thin
// async client with latest-wins plans. Pure and headless — the caller supplies
// the worker, so tests drive a fake one.
//
// Protocol: request { id, type: "plan" | "optimize" | "index", … } → response { id, result } | { id, error }.
// A plan is superseded the moment a newer plan is sent: its promise resolves
// SUPERSEDED at once (the worker also skips plans queued behind a running one).
// A worker error rejects everything in flight, terminates it and respawns on
// the next call (.claude/rules/workers.md).
import type { PlanRequest, PlanResult, Superseded } from "./route-plan.ts";
import type { SearchIndex } from "./search-index.ts";

export type { PlanRequest, PlanResult, Superseded } from "./route-plan.ts";

/** The slice of Worker the client uses. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  set onmessage(fn: ((e: { data: unknown }) => void) | null);
  set onerror(fn: ((e: unknown) => void) | null);
}

export const SUPERSEDED: Superseded = { superseded: true };

export function isSuperseded(r: PlanResult | Superseded): r is Superseded {
  return "superseded" in r;
}

export interface RouteClient {
  /** Resolves Superseded when a newer plan was sent first. */
  plan(req: PlanRequest): Promise<PlanResult | Superseded>;
  /** A visiting order for the stops (first and last stay), as indexes into `stops`. */
  optimize(stops: { lon: number; lat: number }[]): Promise<number[]>;
  /** Find's search index over the built-in map (towns and highways; no pins),
   *  built in the worker and sent once as plain data. */
  index(): Promise<SearchIndex>;
  /** Ends the worker; a later call spawns a new one. */
  dispose(): void;
}

interface Pending {
  resolve(v: never): void;
  reject(e: Error): void;
  plan: boolean;
}

/**
 * `debug` traces every handoff as `[atlas-route]` lines (the map passes
 * `localStorage["yore.atlas.routeDebug"]`): sends, replies with the worker's
 * own timing, supersessions, deaths.
 */
export function createRouteClient(spawn: () => WorkerLike, debug = false): RouteClient {
  const dbg = (...a: unknown[]): void => {
    if (debug) console.debug("[atlas-route]", ...a);
  };
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();

  function fail(err: Error): void {
    const all = [...pending.values()];
    pending.clear();
    worker?.terminate();
    worker = null;
    for (const p of all) p.reject(err);
  }

  function ensure(): WorkerLike {
    if (worker) return worker;
    const w = spawn();
    w.onmessage = (e) => {
      const m = e.data as {
        id: number;
        result?: unknown;
        error?: string;
        ms?: number;
        buildMs?: number;
      };
      const p = pending.get(m.id);
      dbg(
        "reply",
        m.id,
        m.error ?? `${m.ms?.toFixed(1)} ms`,
        m.buildMs ? `(network ${m.buildMs.toFixed(0)} ms)` : "",
        p ? "" : "(dropped: superseded)",
      );
      if (!p) return; // already superseded
      pending.delete(m.id);
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve(m.result as never);
    };
    w.onerror = (e) => {
      const msg = (e as { message?: string } | null)?.message;
      dbg("worker died", msg);
      fail(new Error(`atlas route worker died${msg ? `: ${msg}` : ""}`));
    };
    worker = w;
    return w;
  }

  function send<T>(message: object, plan: boolean): Promise<T> {
    const w = ensure();
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: never) => void, reject, plan });
      dbg("send", id, (message as { type: string }).type, pending.size, "in flight");
      w.postMessage({ id, ...message });
    });
  }

  return {
    plan(req) {
      // Older plans are no longer wanted: answer them now.
      for (const [id, p] of pending)
        if (p.plan) {
          pending.delete(id);
          dbg("superseded", id);
          p.resolve(SUPERSEDED as never);
        }
      return send<PlanResult | Superseded>({ type: "plan", req }, true);
    },
    optimize(stops) {
      return send<number[]>({ type: "optimize", stops }, false);
    },
    index() {
      return send<SearchIndex>({ type: "index" }, false);
    },
    dispose() {
      fail(new Error("atlas route client disposed"));
    },
  };
}
