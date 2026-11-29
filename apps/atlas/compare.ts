// apps/atlas/compare.ts
// Compare with, and the Changes that follow Play (design
// 2026-11-22-atlas-time). A VIEW, like Play (ruling 11): nothing is written
// to the trip. Two modes, one answer:
//
// - **Compare** — Directions › Route › Compare with names another installed
//   year. Once the shown route lands, the trip is routed on that year too
//   (lane "compare"), and the worker compares the two routes (lane
//   "changes"). The other year's plan is drawn dashed; the summary shows its
//   totals; the Itinerary shows the Changes.
// - **Play** — while Play steps the timeline, each step's route is compared
//   with the step before (the first with the trip's own year), and that
//   year's route is the dashed one (ruling 13).
//
// Pure apart from its client: bun-tested with a fake one.

import {
  computed,
  effect,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../sdk/std/signal.ts";
import { ALL_EDITIONS, editionById, type EditionDetail } from "./catalog.ts";
import { planCacheKey } from "./directions-model.ts";
import type { Playable } from "./play.ts";
import type { RouteChanges } from "./route-changes.ts";
import type { RouteClient } from "./route-client.ts";
import type { ChangesSide, PlanRequest, PlanResult } from "./route-plan.ts";

/**
 * The longest trip whose Changes are listed. Middletown, CT → Washington,
 * DC (337 mi) on the national 1992 and 2006 discs took 3.8 s in the worker
 * and about 220 MB of decoded tiles, and gave 131 rows; Middletown → New
 * Haven (27 mi) takes about 100 ms. The worker answers one request at a
 * time, so a long compare would hold up Play's next plan. Longer trips still
 * compare their totals and their routes.
 */
export const CHANGES_MAX_MILES = 150;
const CHANGES_MAX_METERS = CHANGES_MAX_MILES * 1609.344;

/** The editions Compare with offers (ruling 11): installed, current and
 *  routable ones of the shown detail, the shown one left out, ascending. */
export function compareChoices(current: Playable, detail: EditionDetail, shown: string): string[] {
  return ALL_EDITIONS.filter(
    (e) => e.routable && e.detail === detail && e.id !== shown && current(e.id),
  ).map((e) => e.id);
}

/** A plan as a Changes side, or null when it has no runs (not a TIGER route). */
export function sideOf(plan: PlanResult | null): ChangesSide | null {
  if (!plan?.runs?.length) return null;
  const e = editionById(plan.editionUsed);
  if (!e) return null;
  return { edition: e.id, year: e.year, survey: e.survey, runs: plan.runs };
}

/** "+0.8 mi · −2 min": the other year's totals against the shown one's. */
export function differenceText(shown: PlanResult, other: PlanResult): string {
  const dm = (other.itinerary.meters - shown.itinerary.meters) / 1609.344;
  const ds = Math.round((other.itinerary.seconds - shown.itinerary.seconds) / 60);
  const sign = (v: number, s: string) => (v > 0 ? `+${s}` : v < 0 ? `−${s}` : s);
  return `${sign(dm, `${Math.abs(dm).toFixed(1)} mi`)} · ${sign(ds, `${String(Math.abs(ds))} min`)}`;
}

export interface ComparisonDeps {
  /** The route on the map. */
  plan: ReadSignal<PlanResult | null>;
  /** The request it answers (Directions' `request`): the other year routes the same. */
  request: ReadSignal<{ kind: string; req?: PlanRequest }>;
  /** Play is stepping the timeline. */
  playing: ReadSignal<boolean>;
  client: Pick<RouteClient, "plan" | "changes">;
  /** `[atlas-compare]` tracing. */
  log?(...a: unknown[]): void;
}

export interface Comparison {
  /** Compare with: an edition id, or null for none. */
  choice: Signal<string | null>;
  /** The other year's plan (Compare's, or Play's step before), drawn dashed. */
  other: ReadSignal<PlanResult | null>;
  /** What changed, or null. */
  changes: ReadSignal<RouteChanges | null>;
  /** The Compare year is being routed or compared. */
  busy: ReadSignal<boolean>;
  /** Why there is nothing to compare ("No route on the 1992 map"), or null. */
  problem: ReadSignal<string | null>;
  /** The Changes row picked (its index), linked between the list and the map. */
  selected: Signal<number | null>;
  dispose(): void;
}

export function createComparison(deps: ComparisonDeps): Comparison {
  const log = (...a: unknown[]): void => {
    deps.log?.(...a);
  };
  const choice = signal<string | null>(null);
  const other = signal<PlanResult | null>(null);
  const changes = signal<RouteChanges | null>(null);
  const busy = signal(false);
  const problem = signal<string | null>(null);
  const selected = signal<number | null>(null);
  /** Plans of other years for this request, by `planCacheKey`. */
  const plans = new Map<string, PlanResult>();
  let generation = 0;
  /** The last route on the map with runs: Play compares each step with it. */
  let last: PlanResult | null = null;

  const clear = (): void => {
    other.set(null);
    changes.set(null);
    problem.set(null);
    selected.set(null);
    busy.set(false);
  };

  const compare = async (gen: number, shown: PlanResult, otherPlan: PlanResult): Promise<void> => {
    const a = sideOf(shown);
    const b = sideOf(otherPlan);
    if (!a || !b) return;
    if (Math.max(shown.itinerary.meters, otherPlan.itinerary.meters) > CHANGES_MAX_METERS) {
      problem.set(`Changes are listed for trips up to ${String(CHANGES_MAX_MILES)} mi.`);
      return;
    }
    const res = await deps.client.changes({ shown: a, other: b });
    if (gen !== generation || "superseded" in res) return;
    log("changes", a.year, b.year, res.rows.length);
    changes.set(res);
  };

  /** The plan the effect last saw: under Play only a new route is a step. */
  let seen: PlanResult | null = null;
  const off = effect(() => {
    const plan = deps.plan.get();
    const playing = deps.playing.get();
    // Under Play the stops are looked up again on each year, so the request
    // changes after its route lands: Play follows the routes alone.
    const want = playing ? null : choice.get();
    const r = playing ? { kind: "playing" } : deps.request.get();
    untrack(() => {
      if (playing && plan === seen) return;
      seen = plan;
      const gen = ++generation;
      const previous = last;
      if (sideOf(plan)) last = plan;
      selected.set(null);
      if (playing) {
        // Each step against the one before (ruling 13).
        if (!plan || !previous || previous.editionUsed === plan.editionUsed || !sideOf(plan))
          return;
        // The step before's rows describe another year: gone until this one's land.
        changes.set(null);
        other.set(previous);
        problem.set(null);
        busy.set(true);
        void compare(gen, plan, previous)
          .catch((err: unknown) => {
            log("play changes failed", err);
          })
          .finally(() => {
            if (gen === generation) busy.set(false);
          });
        return;
      }
      if (
        !want ||
        !plan ||
        want === plan.editionUsed ||
        r.kind !== "ready" ||
        !r.req ||
        !sideOf(plan)
      ) {
        clear();
        return;
      }
      const req: PlanRequest = { ...r.req, edition: want };
      const key = planCacheKey(req);
      const year = editionById(want)?.year ?? 0;
      busy.set(true);
      problem.set(null);
      changes.set(null);
      void (async () => {
        let res = plans.get(key);
        if (!res) {
          const got = await deps.client.plan(req, "compare");
          if (gen !== generation || "superseded" in got) return;
          res = got;
          plans.set(key, res);
        }
        if (gen !== generation) return;
        if (res.failedLeg !== undefined || !res.itinerary.steps.length) {
          other.set(null);
          problem.set(`No route on the ${String(year)} map.`);
          return;
        }
        other.set(res);
        await compare(gen, plan, res);
      })()
        .catch((err: unknown) => {
          if (gen !== generation) return;
          problem.set(`Compare failed: ${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          if (gen === generation) busy.set(false);
        });
    });
  });
  // A new request (other stops, options) makes the cached plans stale.
  const offKey = effect(() => {
    const r = deps.request.get();
    const k = r.kind === "ready" && r.req ? JSON.stringify(r.req.stops) : r.kind;
    void k;
    untrack(() => {
      plans.clear();
    });
  });

  return {
    choice,
    other,
    changes,
    busy,
    problem,
    selected,
    dispose() {
      generation++;
      off();
      offKey();
    },
  };
}

/** The Changes list's header: "Changes since 1992 · 3" / "No changes from 1992". */
export function changesHeader(c: RouteChanges): string {
  const from =
    c.otherYear < c.shownYear ? `since ${String(c.otherYear)}` : `by ${String(c.otherYear)}`;
  const n = c.rows.length;
  return n
    ? `Changes ${from} · ${String(n)}`
    : `No changes ${c.otherYear < c.shownYear ? "since" : "by"} ${String(c.otherYear)} along this route`;
}

/** The busy/compare line Directions shows under the summary, as a computed. */
export function compareLine(
  c: Comparison,
  plan: ReadSignal<PlanResult | null>,
): ReadSignal<string> {
  return computed(() => {
    const p = c.problem.get();
    const o = c.other.get();
    const s = plan.get();
    if (c.busy.get() && !o) return "Routing the other year…";
    if (!o || !s) return p ?? "";
    const year = editionById(o.editionUsed)?.year ?? 0;
    const miles = (o.itinerary.meters / 1609.344).toFixed(1);
    const mins = Math.round(o.itinerary.seconds / 60);
    if (p)
      return `${String(year)} map: ${miles} mi · ${String(mins)} min (${differenceText(s, o)}). ${p}`;
    return `${String(year)} map: ${miles} mi · ${String(mins)} min (${differenceText(s, o)})`;
  });
}
