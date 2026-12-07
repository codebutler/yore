// The composite router (graph-router.ts) on the committed 2006 Middlesex
// County, CT data, encoded and decoded as a disc carries it (`streetRoutingFixture`).

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { haversineMeters } from "../network.ts";
import { pathPieces, route, snap, type RouteOptions, type Snap } from "../router.ts";
import { streetRoutingFixture } from "../../../scripts/atlas/tiger/street-fixture.ts";
import {
  chainCm,
  findNode,
  NO_IDENTITY,
  TILE_DEG,
  tileKey,
  tileOf,
  tileOfMicro,
  uniqueChains,
  type TileChain,
} from "./format.ts";
import { layerChains, topoInput } from "./topology.ts";
import {
  compositeTlids,
  materialize,
  moveSnap,
  pairNet,
  routeComposite,
  isRoute,
  localNet,
  makeWindow,
  MAX_WINDOW_RADIUS,
  reachesGraph,
  routeLeg,
  StateTable,
  stopWindow,
  ellipseTiles,
  tileBudget,
  windowTiles,
  type CompositePath,
  type LegRoute,
  type NoRoute,
  type StopWindow,
  type LocalNet,
} from "./graph-router.ts";

const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT: RouteOptions = { ...QUICK, objective: "shortest" };

const fx = await streetRoutingFixture(2006);
const byTlid = new Map(fx.all.map((c) => [c.tlid, c]));

/** Groups chains by every tile their bounding box touches. */
function tileChains(chains: TileChain[], deg = TILE_DEG): Map<string, TileChain[]> {
  const out = new Map<string, TileChain[]>();
  for (const c of chains) {
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const [x, y] of c.pts) {
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      n = Math.max(n, y);
    }
    const [x0, y0] = tileOfMicro(w, s, deg);
    const [x1, y1] = tileOfMicro(e, n, deg);
    for (let tx = x0; tx <= x1; tx++)
      for (let ty = y0; ty <= y1; ty++) {
        const k = tileKey(tx, ty);
        const list = out.get(k);
        if (list) list.push(c);
        else out.set(k, [c]);
      }
  }
  return out;
}

/** A leg that must have routed. */
function legOf(r: LegRoute | NoRoute): LegRoute {
  if (!isRoute(r)) throw new Error(`no route: ${r.noRoute}`);
  return r;
}

/** A chain's middle vertex, degrees. */
function mid(c: TileChain): [number, number] {
  const p = requiredFixtureValue(c.pts[c.pts.length >> 1], "expected c.pts[c.pts.length >> 1]");
  return [p[0] / 1e6, p[1] / 1e6];
}

interface Pair {
  local: LocalNet;
  a: Snap;
  b: Snap;
  /** The same snaps on the exhaustive network. */
  xa: Snap;
  xb: Snap;
}

async function pair(from: TileChain, to: TileChain): Promise<Pair> {
  const wa = await stopWindow(fx.graph, ...mid(from), fx.load);
  const wb = await stopWindow(fx.graph, ...mid(to), fx.load);
  const local = pairNet(wa, wb);
  return {
    local,
    a: requiredFixtureValue(
      moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected wa.snap"), local.net),
      'expected moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected w',
    ),
    b: requiredFixtureValue(
      moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected wb.snap"), local.net),
      'expected moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected w',
    ),
    xa: requiredFixtureValue(
      moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected wa.snap"), fx.exact.net),
      'expected moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected w',
    ),
    xb: requiredFixtureValue(
      moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected wb.snap"), fx.exact.net),
      'expected moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected w',
    ),
  };
}

function exactTlids(edges: number[]): number[] {
  return edges.map((e) =>
    requiredFixtureValue(
      requiredFixtureValue(
        fx.exact.net.roads[
          requiredFixtureValue(fx.exact.net.edges[e], "expected fx.exact.net.edges[e]").road
        ],
        'expected fx.exact.net.roads[requiredFixtureValue(fx.exact.net.edges[e], "expect',
      ).tlid,
      "expected requiredFixtureValue(fx.exact.net.roads[requiredFixtureValue(fx.exact.",
    ),
  );
}

/** The point a fraction `f` of the way along a chain's vertices' path, degrees. */
function along(c: TileChain, f: number): [number, number] {
  const pts = c.pts.map((p): [number, number] => [p[0] / 1e6, p[1] / 1e6]);
  const seg: number[] = [];
  for (let k = 1; k < pts.length; k++)
    seg.push(
      haversineMeters(
        ...requiredFixtureValue(pts[k - 1], "expected pts[k - 1]"),
        ...requiredFixtureValue(pts[k], "expected pts[k]"),
      ),
    );
  let want = f * seg.reduce((x, y) => x + y, 0);
  for (let k = 1; k < pts.length; k++) {
    const m = requiredFixtureValue(seg[k - 1], "expected seg[k - 1]");
    if (want <= m || k === pts.length - 1) {
      const u = m === 0 ? 0 : want / m;
      const [a, b] = [
        requiredFixtureValue(pts[k - 1], "expected pts[k - 1]"),
        requiredFixtureValue(pts[k], "expected pts[k]"),
      ];
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    }
    want -= m;
  }
  return requiredFixtureValue(pts[0], "expected pts[0]");
}

describe("composite router, 2006 Middlesex", () => {
  test("stops on loop chains", async () => {
    // A loop chain (a cul-de-sac circle) starts and ends at one node, so the
    // node cannot say which way the route left the start or reached the
    // end: the figures must come from the way actually taken.
    const loops = fx.all.filter(
      (c) =>
        c.cls === "A4" &&
        c.cm > 30_000 &&
        requiredFixtureValue(c.pts[0], "expected c.pts[0]")[0] ===
          requiredFixtureValue(c.pts[c.pts.length - 1], "expected c.pts[c.pts.length - 1]")[0] &&
        requiredFixtureValue(c.pts[0], "expected c.pts[0]")[1] ===
          requiredFixtureValue(c.pts[c.pts.length - 1], "expected c.pts[c.pts.length - 1]")[1],
    );
    let l1: TileChain | undefined;
    let l2: TileChain | undefined;
    for (const candidateA of loops) {
      const candidateB = loops.find((c) => {
        const d = haversineMeters(...mid(candidateA), ...mid(c));
        return d > 1000 && d < 5000;
      });
      if (!candidateB) continue;
      const q = await pair(candidateA, candidateB);
      if (route(fx.exact.net, q.xa, q.xb, QUICK)) {
        l1 = candidateA;
        l2 = candidateB;
        break;
      }
    }
    const loopA = requiredFixtureValue(l1, "expected connected l1");
    const loopB = requiredFixtureValue(l2, "expected connected l2");
    let checked = 0;
    for (const fa of [0.1, 0.9])
      for (const fb of [0.1, 0.9]) {
        const wa = await stopWindow(fx.graph, ...along(loopA, fa), fx.load);
        const wb = await stopWindow(fx.graph, ...along(loopB, fb), fx.load);
        const roadOf = (w: typeof wa) =>
          requiredFixtureValue(
            w.makeLocal().net.roads[
              requiredFixtureValue(
                w.makeLocal().net.edges[requiredFixtureValue(w.snap, "expected w.snap").edge],
                'expected w.makeLocal().net.edges[requiredFixtureValue(w.snap, "expected w.snap"',
              ).road
            ],
            "expected w.makeLocal().net.roads[requiredFixtureValue(w.makeLocal().net.edges[r",
          );
        expect(roadOf(wa).tlid).toBe(loopA.tlid);
        expect(roadOf(wb).tlid).toBe(loopB.tlid);
        const xa = requiredFixtureValue(
          moveSnap(
            wa.makeLocal().net,
            requiredFixtureValue(wa.snap, "expected wa.snap"),
            fx.exact.net,
          ),
          'expected moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected w',
        );
        const xb = requiredFixtureValue(
          moveSnap(
            wb.makeLocal().net,
            requiredFixtureValue(wb.snap, "expected wb.snap"),
            fx.exact.net,
          ),
          'expected moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected w',
        );
        for (const o of [QUICK, SHORT]) {
          const x = requiredFixtureValue(
            route(fx.exact.net, xa, xb, o),
            "expected route(fx.exact.net, xa, xb, o)",
          );
          const xp = pathPieces(fx.exact.net, xa, xb, x);
          expect(Math.abs(xp.reduce((m, q) => m + q.meters, 0) - x.meters)).toBeLessThan(1e-6);
          const leg = legOf(await routeLeg(fx.graph, wa, wb, o, fx.load));
          const c = leg.path;
          expect(Math.abs(c.meters - x.meters)).toBeLessThanOrEqual(1e-6 * x.meters);
          expect(Math.abs(c.seconds - x.seconds)).toBeLessThanOrEqual(1e-6 * x.seconds);
          checkMaterialized({ local: leg.local, a: leg.a, b: leg.b, xa, xb }, c);
          if (o === SHORT) {
            // Shortest is symmetric: the way back is as long (a figure taken
            // from the wrong end of a loop breaks this).
            const back = requiredFixtureValue(
              route(fx.exact.net, xb, xa, o),
              "expected route(fx.exact.net, xb, xa, o)",
            );
            expect(Math.abs(back.meters - x.meters)).toBeLessThanOrEqual(1e-6 * x.meters);
            const cBack = legOf(await routeLeg(fx.graph, wb, wa, o, fx.load)).path;
            expect(Math.abs(cBack.meters - c.meters)).toBeLessThanOrEqual(1e-6 * c.meters);
          }
          checked++;
        }
      }
    expect(checked).toBe(8);
  });

  test("over the tile budget a leg is approximate, else exact (both objectives)", async () => {
    const streets = fx.all.filter((c) => c.cls === "A4" && c.road.name !== "");
    let picked: { wa: StopWindow; wb: StopWindow; xa: Snap; xb: Snap } | null = null;
    for (let i = 0; i < streets.length && !picked; i += 29) {
      const from = requiredFixtureValue(streets[i], "expected streets[i]");
      const wa = await stopWindow(fx.graph, ...mid(from), fx.load);
      if (!wa.snap || !reachesGraph(fx.graph, wa.makeLocal(), wa.snap)) continue;
      const xa = moveSnap(wa.makeLocal().net, wa.snap, fx.exact.net);
      if (!xa) continue;
      for (let j = 0; j < streets.length; j += 97) {
        const to = requiredFixtureValue(streets[j], "expected streets[j]");
        if (haversineMeters(...mid(from), ...mid(to)) <= 10_000) continue;
        const wb = await stopWindow(fx.graph, ...mid(to), fx.load);
        if (!wb.snap || !reachesGraph(fx.graph, wb.makeLocal(), wb.snap)) continue;
        const xb = moveSnap(wb.makeLocal().net, wb.snap, fx.exact.net);
        if (xb && route(fx.exact.net, xa, xb, QUICK)) {
          picked = { wa, wb, xa, xb };
          break;
        }
      }
    }
    const { wa, wb, xa, xb } = requiredFixtureValue(picked, "expected connected >10 km pair");
    for (const o of [SHORT, QUICK]) {
      const cost = (p: { meters: number; seconds: number }) => (o === SHORT ? p.meters : p.seconds);
      const over = legOf(await routeLeg(fx.graph, wa, wb, o, fx.load, 1));
      expect(over.approximate).toBe(true);
      expect(over.tiles).toBe(0);
      const fits = legOf(await routeLeg(fx.graph, wa, wb, o, fx.load));
      expect(fits.approximate).toBe(false);
      expect(fits.tiles).toBeGreaterThan(1);
      const x = requiredFixtureValue(
        route(fx.exact.net, xa, xb, o),
        "expected route(fx.exact.net, xa, xb, o)",
      );
      expect(Math.abs(cost(fits.path) - cost(x))).toBeLessThanOrEqual(1e-6 * cost(x));
      expect(cost(fits.path)).toBeLessThanOrEqual(cost(over.path) + 1e-6);
    }
  });

  test("the rings find a route the windows miss; islands are unroutable", async () => {
    // Radius-0 windows (the stop's tile alone) that the composite cannot
    // join: the rings grow from radius 0 until a route appears, and it is exact.
    const lone = (c: TileChain): StopWindow => {
      const [tx, ty] = tileOf(...mid(c));
      const chains = fx.load(tx, ty);
      const local = localNet(chains);
      return makeWindow(
        [tx, ty],
        0,
        chains,
        local.net,
        requiredFixtureValue(snap(local.net, ...mid(c)), "expected snap(local.net, ...mid(c))"),
      );
    };
    const streets = fx.all.filter((c) => c.cls === "A4" && c.road.name !== "");
    let wa: StopWindow | null = null;
    let wb: StopWindow | null = null;
    for (let k = 0; k < streets.length && !wa; k += 37) {
      const from = requiredFixtureValue(streets[k], "expected streets[k]");
      const to = requiredFixtureValue(
        streets.find((c) => haversineMeters(...mid(from), ...mid(c)) > 8_000),
        "expected streets.find((c) => haversineMeters(...mid(from), ...mid(c)) > 8_000)",
      );
      const [a, b] = [lone(from), lone(to)];
      const local = pairNet(a, b);
      const sa = requiredFixtureValue(
        moveSnap(a.makeLocal().net, requiredFixtureValue(a.snap, "expected a.snap"), local.net),
        'expected moveSnap(a.makeLocal().net, requiredFixtureValue(a.snap, "expected a.s',
      );
      const sb = requiredFixtureValue(
        moveSnap(b.makeLocal().net, requiredFixtureValue(b.snap, "expected b.snap"), local.net),
        'expected moveSnap(b.makeLocal().net, requiredFixtureValue(b.snap, "expected b.s',
      );
      const xa = requiredFixtureValue(
        moveSnap(a.makeLocal().net, requiredFixtureValue(a.snap, "expected a.snap"), fx.exact.net),
        'expected moveSnap(a.makeLocal().net, requiredFixtureValue(a.snap, "expected a.s',
      );
      const xb = requiredFixtureValue(
        moveSnap(b.makeLocal().net, requiredFixtureValue(b.snap, "expected b.snap"), fx.exact.net),
        'expected moveSnap(b.makeLocal().net, requiredFixtureValue(b.snap, "expected b.s',
      );
      if (!routeComposite(fx.graph, local, sa, sb, QUICK) && route(fx.exact.net, xa, xb, QUICK))
        [wa, wb] = [a, b];
    }
    expect(wa).not.toBeNull();
    const xa = requiredFixtureValue(
      moveSnap(
        requiredFixtureValue(wa, "expected wa").makeLocal().net,
        requiredFixtureValue(
          requiredFixtureValue(wa, "expected wa").snap,
          'expected requiredFixtureValue(wa, "expected wa").snap',
        ),
        fx.exact.net,
      ),
      'expected moveSnap(requiredFixtureValue(wa, "expected wa").makeLocal().net, requ',
    );
    const xb = requiredFixtureValue(
      moveSnap(
        requiredFixtureValue(wb, "expected wb").makeLocal().net,
        requiredFixtureValue(
          requiredFixtureValue(wb, "expected wb").snap,
          'expected requiredFixtureValue(wb, "expected wb").snap',
        ),
        fx.exact.net,
      ),
      'expected moveSnap(requiredFixtureValue(wb, "expected wb").makeLocal().net, requ',
    );
    for (const o of [SHORT, QUICK]) {
      const x = requiredFixtureValue(
        route(fx.exact.net, xa, xb, o),
        "expected route(fx.exact.net, xa, xb, o)",
      );
      const leg = legOf(
        await routeLeg(
          fx.graph,
          requiredFixtureValue(wa, "expected wa"),
          requiredFixtureValue(wb, "expected wb"),
          o,
          fx.load,
        ),
      );
      expect(leg.approximate).toBe(false);
      expect(Math.abs(leg.path.meters - x.meters)).toBeLessThanOrEqual(1e-6 * x.meters);
      expect(Math.abs(leg.path.seconds - x.seconds)).toBeLessThanOrEqual(1e-6 * x.seconds);
    }
    const over = await routeLeg(
      fx.graph,
      requiredFixtureValue(wa, "expected wa"),
      requiredFixtureValue(wb, "expected wb"),
      QUICK,
      fx.load,
      1,
    );
    expect(over).toMatchObject({ noRoute: "budget" });
    // How far the rings got: the windows' radius, as "No route found within N mi".
    expect((over as { searchedMeters: number }).searchedMeters).toBeGreaterThan(0);
    // A stop whose piece of the county never reaches the graph (an island)
    // has no route to a street that does: "unroutable", not "budget".
    const { net, keys } = fx.exact;
    const seen = new Uint8Array(net.nodes.length / 2);
    let island: StopWindow | null = null;
    for (let e = 0; e < net.edges.length && !island; e++) {
      const start = requiredFixtureValue(net.edges[e], "expected net.edges[e]").from;
      if (seen[start]) continue;
      // One piece of the county: does any node of it lie on the graph?
      const stack = [start];
      seen[start] = 1;
      let onGraph = false;
      while (stack.length > 0) {
        const v = requiredFixtureValue(stack.pop(), "expected stack.pop()");
        if (
          findNode(
            fx.graph,
            requiredFixtureValue(keys.lon[v], "expected keys.lon[v]"),
            requiredFixtureValue(keys.lat[v], "expected keys.lat[v]"),
            keys.layer[v] as 0 | 1,
          ) >= 0
        )
          onGraph = true;
        for (
          let i = requiredFixtureValue(net.out[v], "expected net.out[v]");
          i < requiredFixtureValue(net.out[v + 1], "expected net.out[v + 1]");
          i++
        )
          if (!seen[requiredFixtureValue(net.edges[i], "expected net.edges[i]").to]) {
            seen[requiredFixtureValue(net.edges[i], "expected net.edges[i]").to] = 1;
            stack.push(requiredFixtureValue(net.edges[i], "expected net.edges[i]").to);
          }
      }
      if (onGraph) continue;
      const c = requiredFixtureValue(
        byTlid.get(
          requiredFixtureValue(
            requiredFixtureValue(
              net.roads[requiredFixtureValue(net.edges[e], "expected net.edges[e]").road],
              'expected net.roads[requiredFixtureValue(net.edges[e], "expected net.edges[e]").',
            ).tlid,
            'expected requiredFixtureValue(net.roads[requiredFixtureValue(net.edges[e], "exp',
          ),
        ),
        "expected byTlid.get(requiredFixtureValue(requiredFixtureValue(net.roads[require",
      );
      island = await stopWindow(fx.graph, ...mid(c), fx.load);
    }
    expect(island).not.toBeNull();
    expect(
      reachesGraph(
        fx.graph,
        requiredFixtureValue(island, "expected island").makeLocal(),
        requiredFixtureValue(
          requiredFixtureValue(island, "expected island").snap,
          'expected requiredFixtureValue(island, "expected island").snap',
        ),
      ),
    ).toBe(false);
    expect(
      await routeLeg(
        fx.graph,
        requiredFixtureValue(island, "expected island"),
        requiredFixtureValue(wa, "expected wa"),
        QUICK,
        fx.load,
      ),
    ).toEqual({
      noRoute: "unroutable",
    });
  });

  test("a stop across a tile edge from its snap: rings centre on the stop's tile", async () => {
    // Synthetic streets far from the county (no graph nodes), on one row of
    // tiles, columns c0..c4. Stop a is just west of c1's edge and snaps onto
    // P in c1; its window (radius 1) is c0's. P and R reach c2, where R meets
    // S, which only c2 and c3 hold. Rings centred on the snap's tile would
    // count c2 as loaded although nothing read it, find P + R complete, and
    // call the pair unroutable; centred on the window's tile they grow and
    // find the route through S and T to stop b's street B.
    const step = TILE_DEG * 1e6;
    const c = (k: number) => -80_000_000 + k * step;
    const y = 30_000_000 + step / 2;
    const line = (tlid: number, x0: number, x1: number) =>
      topoInput({
        tlid,
        cls: "A4",
        primary: null,
        alts: [],
        pts: [
          [x0, y],
          [x1, y],
        ],
      });
    const chains = layerChains([
      line(1, c(1) + 10, c(1) + 40_000),
      line(2, c(1) + 40_000, c(2) + 20_000),
      line(3, c(2) + 20_000, c(3) + 20_000),
      line(4, c(3) + 20_000, c(4) + 10_000),
      line(5, c(4) + 10_000, c(4) + 30_000),
    ]).map(
      (x): TileChain => ({
        ...x,
        cm: chainCm(x.pts),
        road: { ...x.road, identity: x.road.identity ?? NO_IDENTITY },
      }),
    );
    const byTile = tileChains(chains);
    const load = (tx: number, ty: number) => byTile.get(`${String(tx)},${String(ty)}`) ?? [];
    const window = (lon: number, r: number): StopWindow => {
      const tile = tileOf(lon / 1e6, y / 1e6);
      const read = uniqueChains(
        [...Array(2 * r + 1).keys()].flatMap((dx) =>
          [...Array(2 * r + 1).keys()].map((dy) => load(tile[0] - r + dx, tile[1] - r + dy)),
        ),
      );
      const local = localNet(read);
      return makeWindow(
        tile,
        r,
        read,
        local.net,
        requiredFixtureValue(
          snap(local.net, lon / 1e6, y / 1e6),
          "expected snap(local.net, lon / 1e6, y / 1e6)",
        ),
      );
    };
    const wa = window(c(1) - 10, 1);
    const wb = window(c(4) + 20_000, 0);
    expect(
      tileOf(
        requiredFixtureValue(wa.snap, "expected wa.snap").lon,
        requiredFixtureValue(wa.snap, "expected wa.snap").lat,
      )[0],
    ).toBe(wa.tile[0] + 1);
    const exact = localNet(chains);
    const xa = requiredFixtureValue(
      moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected wa.snap"), exact.net),
      'expected moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected w',
    );
    const xb = requiredFixtureValue(
      moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected wb.snap"), exact.net),
      'expected moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected w',
    );
    const x = requiredFixtureValue(
      route(exact.net, xa, xb, QUICK),
      "expected route(exact.net, xa, xb, QUICK)",
    );
    const leg = legOf(await routeLeg(fx.graph, wa, wb, QUICK, load));
    expect(Math.abs(leg.path.seconds - x.seconds)).toBeLessThanOrEqual(1e-6 * x.seconds);
  });

  test("composite equals local on a local-only pair", async () => {
    // Two streets about 1 km apart whose best route on the window alone
    // uses streets only.
    const streets = fx.all.filter((c) => c.cls === "A4" && c.road.name !== "");
    let checked = 0;
    for (let i = 0; i < streets.length && checked < 3; i += 97) {
      const from = requiredFixtureValue(streets[i], "expected streets[i]");
      const to = streets.find((c) => {
        const d = haversineMeters(...mid(from), ...mid(c));
        return d > 800 && d < 1500;
      });
      if (!to) continue;
      const p = await pair(from, to);
      const local = route(p.local.net, p.a, p.b, QUICK);
      if (!local) continue;
      const roads = local.edges.map((e) =>
        requiredFixtureValue(
          p.local.net.roads[
            requiredFixtureValue(p.local.net.edges[e], "expected p.local.net.edges[e]").road
          ],
          'expected p.local.net.roads[requiredFixtureValue(p.local.net.edges[e], "expected',
        ),
      );
      if (roads.some((r) => r.cls !== "A4")) continue;
      for (const o of [QUICK, SHORT]) {
        const l = requiredFixtureValue(
          route(p.local.net, p.a, p.b, o),
          "expected route(p.local.net, p.a, p.b, o)",
        );
        const c = requiredFixtureValue(
          routeComposite(fx.graph, p.local, p.a, p.b, o),
          "expected routeComposite(fx.graph, p.local, p.a, p.b, o)",
        );
        expect(compositeTlids(fx.graph, p.local, c)).toEqual(
          l.edges.map((e) =>
            requiredFixtureValue(
              requiredFixtureValue(
                p.local.net.roads[
                  requiredFixtureValue(p.local.net.edges[e], "expected p.local.net.edges[e]").road
                ],
                'expected p.local.net.roads[requiredFixtureValue(p.local.net.edges[e], "expected',
              ).tlid,
              "expected requiredFixtureValue(p.local.net.roads[requiredFixtureValue(p.local.ne",
            ),
          ),
        );
        expect(c.meters).toBeCloseTo(l.meters, 6);
        expect(c.seconds).toBeCloseTo(l.seconds, 6);
        expect(c.steps.every((s) => !s.graph)).toBe(true);
      }
      checked++;
    }
    expect(checked).toBe(3);
  });

  test("graph middle", async () => {
    // The county's westernmost street to its easternmost, about 40 km: the
    // windows (WINDOW_RADIUS 2, about 20 km across) do not meet, so the
    // route crosses on graph edges. (The plan's "20 km" assumed radius 1.)
    const streets = fx.all.filter((c) => c.cls === "A4" && c.road.name !== "");
    // The extremes may sit on pieces cut off by the county line: take the
    // westernmost and easternmost streets the exhaustive search connects.
    const byLon = streets.slice().sort((x, y) => mid(x)[0] - mid(y)[0]);
    let p: Pair | null = null;
    for (let k = 0; !p && k < 50; k++) {
      const q = await pair(
        requiredFixtureValue(byLon[k], "expected byLon[k]"),
        requiredFixtureValue(byLon[byLon.length - 1 - k], "expected byLon[byLon.length - 1 - k]"),
      );
      if (route(fx.exact.net, q.xa, q.xb, SHORT)) p = q;
    }
    expect(p).not.toBeNull();
    expect(
      haversineMeters(
        requiredFixtureValue(p, "expected p").a.lon,
        requiredFixtureValue(p, "expected p").a.lat,
        requiredFixtureValue(p, "expected p").b.lon,
        requiredFixtureValue(p, "expected p").b.lat,
      ),
    ).toBeGreaterThan(30_000);
    for (const o of [QUICK, SHORT]) {
      const c = requiredFixtureValue(
        routeComposite(
          fx.graph,
          requiredFixtureValue(p, "expected p").local,
          requiredFixtureValue(p, "expected p").a,
          requiredFixtureValue(p, "expected p").b,
          o,
        ),
        'expected routeComposite(fx.graph, requiredFixtureValue(p, "expected p").local, ',
      );
      expect(c).not.toBeNull();
      expect(c.steps.some((s) => s.graph)).toBe(true);
      const x = requiredFixtureValue(
        route(
          fx.exact.net,
          requiredFixtureValue(p, "expected p").xa,
          requiredFixtureValue(p, "expected p").xb,
          o,
        ),
        'expected route(fx.exact.net, requiredFixtureValue(p, "expected p").xa, required',
      );
      const [cx, xx] = o === QUICK ? [c.seconds, x.seconds] : [c.meters, x.meters];
      // Never below exact (a composite route is a real route); the 1% bar is
      // the oracle's (scripts/atlas/tiger/oracle.test.ts).
      expect(cx).toBeGreaterThanOrEqual(xx - 1e-6);
      checkMaterialized(requiredFixtureValue(p, "expected p"), c);
    }
  });

  test("no surface entry to freeway", async () => {
    // Springbrook Rd passes under I-95 at (-72.366828, 41.310598) with no
    // exit (the Task 5 overpass node); the freeway's node there is
    // contracted inside a graph edge.
    const spring = requiredFixtureValue(
      fx.all.find((c) => fx.tlidOf.get(c.tlid) === 113876043),
      "expected Springbrook Rd TLID 113876043",
    );
    expect(spring.road.name).toBe("Springbrook Rd");
    let east: TileChain | null = null;
    for (const c of fx.all)
      if (c.cls === "A1" && c.identities.includes("I95") && (!east || mid(c)[0] > mid(east)[0]))
        east = c;
    const p = await pair(spring, requiredFixtureValue(east, "expected east"));
    for (const o of [QUICK, SHORT]) {
      const c = requiredFixtureValue(
        routeComposite(fx.graph, p.local, p.a, p.b, o),
        "expected routeComposite(fx.graph, p.local, p.a, p.b, o)",
      );
      expect(c).not.toBeNull();
      const seq = compositeTlids(fx.graph, p.local, c).map((t) =>
        requiredFixtureValue(byTlid.get(t), "expected byTlid.get(t)"),
      );
      expect(requiredFixtureValue(seq[0], "expected seq[0]").tlid).toBe(spring.tlid);
      expect(
        requiredFixtureValue(seq[seq.length - 1], "expected seq[seq.length - 1]").identities,
      ).toContain("I95");
      for (let k = 1; k < seq.length; k++)
        expect(
          requiredFixtureValue(seq[k - 1], "expected seq[k - 1]").road.name === "Springbrook Rd" &&
            requiredFixtureValue(seq[k], "expected seq[k]").cls === "A1",
        ).toBe(false);
      expect(seq.some((x) => x.cls === "ramp")).toBe(true);
      const x = requiredFixtureValue(
        route(fx.exact.net, p.xa, p.xb, o),
        "expected route(fx.exact.net, p.xa, p.xb, o)",
      );
      expect(compositeTlids(fx.graph, p.local, c)).toEqual(exactTlids(x.edges));
    }
  });
});

/** The materialized network gives back the composite path's figures. */
function checkMaterialized(p: Pair, c: CompositePath): void {
  const m = materialize(fx.graph, fx.lines, [p.local], [{ path: c, a: p.a, b: p.b, local: 0 }]);
  const [a, b] = requiredFixtureValue(m.snaps[0], "expected m.snaps[0]");
  const pieces = pathPieces(m.net, a, b, requiredFixtureValue(m.legs[0], "expected m.legs[0]"));
  const meters = pieces.reduce((s, x) => s + x.meters, 0);
  const seconds = pieces.reduce((s, x) => s + x.seconds + x.penalty, 0);
  expect(Math.abs(meters - c.meters)).toBeLessThan(1e-6 * c.meters);
  expect(Math.abs(seconds - c.seconds)).toBeLessThan(1e-6 * c.seconds);
  const first = requiredFixtureValue(
    requiredFixtureValue(pieces[0], "expected pieces[0]").line[0],
    'expected requiredFixtureValue(pieces[0], "expected pieces[0]").line[0]',
  );
  expect(haversineMeters(first[0], first[1], a.lon, a.lat)).toBeLessThan(0.01);
}

/** A chain on a piece of the county that reaches no graph node. */
function islandChain(): TileChain {
  const { net, keys } = fx.exact;
  const seen = new Uint8Array(net.nodes.length / 2);
  for (let e = 0; e < net.edges.length; e++) {
    const start = requiredFixtureValue(net.edges[e], "expected net.edges[e]").from;
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let onGraph = false;
    while (stack.length > 0) {
      const v = requiredFixtureValue(stack.pop(), "expected stack.pop()");
      if (
        findNode(
          fx.graph,
          requiredFixtureValue(keys.lon[v], "expected keys.lon[v]"),
          requiredFixtureValue(keys.lat[v], "expected keys.lat[v]"),
          keys.layer[v] as 0 | 1,
        ) >= 0
      )
        onGraph = true;
      for (
        let i = requiredFixtureValue(net.out[v], "expected net.out[v]");
        i < requiredFixtureValue(net.out[v + 1], "expected net.out[v + 1]");
        i++
      )
        if (!seen[requiredFixtureValue(net.edges[i], "expected net.edges[i]").to]) {
          seen[requiredFixtureValue(net.edges[i], "expected net.edges[i]").to] = 1;
          stack.push(requiredFixtureValue(net.edges[i], "expected net.edges[i]").to);
        }
    }
    if (!onGraph)
      return requiredFixtureValue(
        byTlid.get(
          requiredFixtureValue(
            requiredFixtureValue(
              net.roads[requiredFixtureValue(net.edges[e], "expected net.edges[e]").road],
              'expected net.roads[requiredFixtureValue(net.edges[e], "expected net.edges[e]").',
            ).tlid,
            'expected requiredFixtureValue(net.roads[requiredFixtureValue(net.edges[e], "exp',
          ),
        ),
        "expected byTlid.get(requiredFixtureValue(requiredFixtureValue(net.roads[require",
      );
  }
  throw new Error("no island in the fixture");
}

describe("memory on long national trips (Task 18b)", () => {
  test("StateTable finds what it added, past growth, for state ids beyond 2^32", () => {
    const t = new StateTable();
    const ref = new Map<number, number>();
    let x = 12345;
    for (let i = 0; i < 20_000; i++) {
      x = (x * 1103515245 + 12345) % 2147483648;
      const key = i % 3 === 0 ? x * 70_001 + (i % 97) : x;
      const e = t.add(key);
      if (!ref.has(key)) {
        expect(e).toBe(ref.size);
        ref.set(key, e);
        t.g[e] = i;
      } else expect(e).toBe(requiredFixtureValue(ref.get(key), "expected ref.get(key)"));
    }
    expect(t.size).toBe(ref.size);
    for (const [key, e] of ref) {
      expect(t.find(key)).toBe(e);
      expect(t.keys[e]).toBe(key);
    }
    expect(t.find(-5)).toBe(-1);
    expect(t.find(2 ** 40 + 1)).toBe(-1);
  });

  test("the ellipse's line pre-check never changes the answer", () => {
    // The box scan alone (the pre-Task-18b ellipseTiles), as the reference.
    const scan = (
      a: { lon: number; lat: number },
      b: { lon: number; lat: number },
      meters: number,
      limit: number,
    ): [number, number][] | null => {
      const big = ellipseTiles(a, b, meters, 1e9);
      if (!big) throw new Error("unbounded");
      return big.length > limit ? null : big;
    };
    const pts = [
      { lon: -72.65, lat: 41.56 },
      { lon: -72.38, lat: 41.29 },
      { lon: -72.9, lat: 41.31 },
      { lon: -71.06, lat: 42.36 },
    ];
    for (const a of pts)
      for (const b of pts)
        for (const extra of [1.0, 1.2, 1.6])
          for (const limit of [50, 400, 3000]) {
            const meters = haversineMeters(a.lon, a.lat, b.lon, b.lat) * extra + 2_000;
            expect(ellipseTiles(a, b, meters, tileBudget(limit))).toEqual(
              scan(a, b, meters, limit),
            );
          }
  });

  test("a stop with no road in its first window grows until it finds one, and routes", async () => {
    // South of the county's southernmost chain (Long Island Sound): a point
    // whose radius-2 window holds no road but a larger one does.
    const south = fx.all.reduce((a, c) => (mid(c)[1] < mid(a)[1] ? c : a));
    const [lon, lat0] = mid(south);
    let stop: [number, number] | null = null;
    for (let k = 3; k <= 7 && !stop; k++) {
      const lat = lat0 - k * TILE_DEG;
      const [tx, ty] = tileOf(lon, lat);
      if (windowTiles(tx, ty, 2).every(([x, y]) => fx.load(x, y).length === 0)) stop = [lon, lat];
    }
    expect(stop).not.toBeNull();
    const w = await stopWindow(fx.graph, ...requiredFixtureValue(stop, "expected stop"), fx.load);
    expect(w.radius).toBeGreaterThan(2);
    expect(w.radius).toBeLessThanOrEqual(MAX_WINDOW_RADIUS);
    expect(w.snap).not.toBeNull();
    const xa = requiredFixtureValue(
      moveSnap(w.makeLocal().net, requiredFixtureValue(w.snap, "expected w.snap"), fx.exact.net),
      "expected xa",
    );
    let other: StopWindow | null = null;
    for (const c of fx.all) {
      if (c.cls !== "A2" && c.cls !== "A3") continue;
      const cand = await stopWindow(fx.graph, ...mid(c), fx.load);
      if (!cand.snap) continue;
      const xb = moveSnap(cand.makeLocal().net, cand.snap, fx.exact.net);
      if (xb && route(fx.exact.net, xa, xb, QUICK)) {
        other = cand;
        break;
      }
    }
    const target = requiredFixtureValue(other, "expected connected target");
    for (const o of [QUICK, SHORT])
      expect(isRoute(await routeLeg(fx.graph, w, target, o, fx.load))).toBe(true);
  });

  test("a stop window stops growing once its piece is wholly inside it", async () => {
    const island = islandChain();
    const w = await stopWindow(fx.graph, ...mid(island), fx.load);
    // The island never reaches the graph, but it is complete long before
    // MAX_WINDOW_RADIUS: growing further could join it to nothing.
    expect(w.radius).toBeLessThan(MAX_WINDOW_RADIUS);
    const local = w.makeLocal();
    expect(reachesGraph(fx.graph, local, requiredFixtureValue(w.snap, "expected w.snap"))).toBe(
      false,
    );
    // The window's network is made again from its chains, with its snap on it.
    const e = requiredFixtureValue(
      local.net.edges[requiredFixtureValue(w.snap, "expected w.snap").edge],
      'expected local.net.edges[requiredFixtureValue(w.snap, "expected w.snap").edge]',
    );
    expect(
      requiredFixtureValue(local.net.roads[e.road], "expected local.net.roads[e.road]").tlid,
    ).toBe(requiredFixtureValue(w.snapChain, "expected w.snapChain").tlid);
    expect(windowTiles(0, 0, 3).length).toBe(49);
  });

  test("leaving the graph out changes nothing when a stop's piece cannot reach it", async () => {
    const wa = await stopWindow(fx.graph, ...mid(islandChain()), fx.load);
    const wb = await stopWindow(
      fx.graph,
      ...mid(requiredFixtureValue(fx.all[0], "expected fx.all[0]")),
      fx.load,
    );
    const local = pairNet(wa, wb);
    const a = requiredFixtureValue(
      moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected wa.snap"), local.net),
      'expected moveSnap(wa.makeLocal().net, requiredFixtureValue(wa.snap, "expected w',
    );
    const b = requiredFixtureValue(
      moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected wb.snap"), local.net),
      'expected moveSnap(wb.makeLocal().net, requiredFixtureValue(wb.snap, "expected w',
    );
    expect(reachesGraph(fx.graph, local, a)).toBe(false);
    for (const o of [QUICK, SHORT]) {
      const all = { settled: 0 };
      const local$ = { settled: 0 };
      const withGraph = routeComposite(fx.graph, local, a, b, o, all);
      const without = routeComposite(fx.graph, local, a, b, o, local$, false);
      expect(without).toEqual(withGraph);
      expect(local$.settled).toBeLessThanOrEqual(all.settled);
    }
  });
});
