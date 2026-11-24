// route-runs.ts — a route as the roads it drives, for the road matcher
// (design 2026-11-22-atlas-time): each run is one road driven without a
// break — its line in integer microdegrees, its length and driving time,
// and what it is called and classed. Consecutive pieces of one road (same
// identity, class and name) are one run. A TIGER plan carries its runs
// (`PlanResult.runs`); Compare and Play send them back to the route worker,
// which matches them against another edition's chains (route-changes.ts).
// Pure and headless.

import type { Network } from "./network.ts";
import { atIndex } from "./must.ts";
import { pathPieces, type PathResult, type Snap } from "./router.ts";
import { shownName } from "./road-match.ts";
import type { TigerClass } from "./tiger/classes.ts";

export interface RouteRun {
  /** µdeg, in driving order. */
  pts: [number, number][];
  meters: number;
  /** Driving seconds, change penalties left out. */
  seconds: number;
  /** As the itinerary names it ("CT 9", "Main St", "" for unnamed). */
  name: string;
  /** Its route beside a street name ("CT 9"), when it has one. */
  alt?: string;
  cls: TigerClass;
  /** The one identity it is shown as (`roadIdentity`), absent when unnamed. */
  identity?: string;
  /** As a sign prints it ("SR 9", "Chester Bowles Hwy (SR 9)"; road-match.ts `shownName`). */
  label: string;
}

const micro = (v: number): number => Math.round(v * 1e6);

/** The runs of a route over a TIGER network: one per stretch of one road. */
export function routeRuns(net: Network, legs: PathResult[], snaps: [Snap, Snap][]): RouteRun[] {
  const out: RouteRun[] = [];
  for (let i = 0; i < legs.length; i++) {
    const [a, b] = atIndex(snaps, i);
    for (const p of pathPieces(net, a, b, atIndex(legs, i))) {
      const e = atIndex(net.edges, p.edge);
      if (e.connector) continue;
      const r = atIndex(net.roads, e.road);
      const cls = r.cls;
      if (!cls) continue;
      const identity = r.identity || undefined;
      const last = out[out.length - 1];
      const pts = p.line.map(([x, y]): [number, number] => [micro(x), micro(y)]);
      if (
        last &&
        last.cls === cls &&
        last.identity === identity &&
        last.name === r.name &&
        last.alt === r.alt
      ) {
        const tail = last.pts[last.pts.length - 1];
        const head = pts[0];
        last.pts.push(
          ...(tail && head && tail[0] === head[0] && tail[1] === head[1] ? pts.slice(1) : pts),
        );
        last.meters += p.meters;
        last.seconds += p.seconds;
        continue;
      }
      out.push({
        pts,
        meters: p.meters,
        seconds: p.seconds,
        name: r.name,
        ...(r.alt ? { alt: r.alt } : {}),
        cls,
        ...(identity ? { identity } : {}),
        label: shownName(r),
      });
    }
  }
  return out;
}
