// The limited-access rule on the committed Middlesex County, CT records
// (apps/atlas/tiger/topology.ts). Interchanges hand-checked against the
// 2006 and 1992 chains.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { route, snap, type RouteOptions } from "../../../apps/atlas/router.ts";
import type { TigerClass } from "../../../apps/atlas/tiger/classes.ts";
import {
  buildTigerNetwork,
  isLimitedAccessEnd,
  layerChains,
  topoInput,
  type TopoChain,
} from "../../../apps/atlas/tiger/topology.ts";
import { assembleCounty } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import type { Vintage } from "./reader.ts";

const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT: RouteOptions = { ...QUICK, objective: "shortest" };

// Each vintage is assembled and layered once (the runner's timeout is 15 s a test).
const memo = new Map<Vintage, { chains: TopoChain[]; net: ReturnType<typeof buildTigerNetwork> }>();
function county(v: Vintage): { chains: TopoChain[]; net: ReturnType<typeof buildTigerNetwork> } {
  let c = memo.get(v);
  if (!c) {
    const raw = assembleCounty(ctFiles(v), v, "09", "007").chains;
    const chains = layerChains(
      raw.flatMap((x) => (x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })])),
    );
    c = { chains, net: buildTigerNetwork(chains) };
    memo.set(v, c);
  }
  return c;
}

function byTlid(v: Vintage, tlid: number): TopoChain {
  const c = county(v).chains.find((x) => x.tlid === tlid);
  if (!c) throw new Error(`no chain ${String(tlid)}`);
  return c;
}

/** The layer of a chain's end at a µdeg point. */
function layerAt(c: TopoChain, p: [number, number]): 0 | 1 {
  const same = (q: [number, number]) => q[0] === p[0] && q[1] === p[1];
  if (same(requiredFixtureValue(c.pts[0], "expected c.pts[0]"))) return c.ends[0];
  if (same(requiredFixtureValue(c.pts[c.pts.length - 1], "expected c.pts[c.pts.length - 1]")))
    return c.ends[1];
  throw new Error(`chain ${String(c.tlid)} does not end at ${p.join(",")}`);
}

/** Network nodes at a µdeg point. */
function nodesAt(v: Vintage, p: [number, number]): number[] {
  const { keys } = county(v).net;
  const out: number[] = [];
  for (let n = 0; n < keys.lon.length; n++)
    if (keys.lon[n] === p[0] && keys.lat[n] === p[1]) out.push(n);
  return out;
}

/** A chain's middle vertex, degrees. */
function mid(c: TopoChain): [number, number] {
  const p = requiredFixtureValue(c.pts[c.pts.length >> 1], "expected c.pts[c.pts.length >> 1]");
  return [p[0] / 1e6, p[1] / 1e6];
}

function roadOfEdge(v: Vintage, i: number): TopoChain {
  const { net, chainOfRoad } = county(v).net;
  return requiredFixtureValue(
    county(v).chains[
      requiredFixtureValue(
        chainOfRoad[requiredFixtureValue(net.edges[i], "expected net.edges[i]").road],
        'expected chainOfRoad[requiredFixtureValue(net.edges[i], "expected net.edges[i]"',
      )
    ],
    "expected county(v).chains[requiredFixtureValue(chainOfRoad[requiredFixtureValue",
  );
}

describe("limited-access rule, 2006 Middlesex", () => {
  test("overpass without exit", () => {
    const p: [number, number] = [-72366828, 41310598];
    const spring = byTlid(2006, 113876043);
    expect(spring.road.name).toBe("Springbrook Rd");
    expect(layerAt(spring, p)).toBe(0);
    for (const t of [113876044, 113893446]) {
      expect(byTlid(2006, t).cls).toBe("A1");
      expect(layerAt(byTlid(2006, t), p)).toBe(1);
    }
    const nodes = nodesAt(2006, p);
    expect(nodes.length).toBe(2);
    const { keys, net } = county(2006).net;
    expect(nodes.map((n) => keys.layer[n]).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([0, 1]);
    // No edge joins the two: every edge out of the street node is a street.
    const street = requiredFixtureValue(
      nodes.find((n) => keys.layer[n] === 0),
      "expected nodes.find((n) => keys.layer[n] === 0)",
    );
    for (
      let i = requiredFixtureValue(net.out[street], "expected net.out[street]");
      i < requiredFixtureValue(net.out[street + 1], "expected net.out[street + 1]");
      i++
    )
      expect(roadOfEdge(2006, i).cls).not.toBe("A1");
  });

  test("ramp at the freeway", () => {
    const p: [number, number] = [-72378028, 41305698];
    const ramp = byTlid(2006, 113878397);
    expect(ramp.cls).toBe("ramp");
    expect(layerAt(ramp, p)).toBe(1);
    expect(layerAt(byTlid(2006, 113876041), p)).toBe(1);
    expect(nodesAt(2006, p).length).toBe(1);
  });

  test("freeway terminus", () => {
    const p: [number, number] = [-72471341, 41444175];
    const ct82 = byTlid(2006, 113881748);
    const saybrook = byTlid(2006, 113894770);
    expect(ct82).toMatchObject({ cls: "A1", road: { name: "82", lvl: "S" } });
    expect(saybrook.cls).toBe("A3");
    expect(nodesAt(2006, p).length).toBe(1);
    const net = county(2006).net.net;
    const a = requiredFixtureValue(
      snap(net, ...mid(saybrook)),
      "expected snap(net, ...mid(saybrook))",
    );
    const b = requiredFixtureValue(snap(net, ...mid(ct82)), "expected snap(net, ...mid(ct82))");
    expect(roadOfEdge(2006, a.edge).tlid).toBe(saybrook.tlid);
    expect(roadOfEdge(2006, b.edge).tlid).toBe(ct82.tlid);
    for (const o of [QUICK, SHORT]) {
      const r = requiredFixtureValue(route(net, a, b, o), "expected route(net, a, b, o)");
      expect(r).not.toBeNull();
      expect(r.meters).toBeLessThan(3000);
    }
  });

  test("Boston Post Rd at the I-95 node", () => {
    const p: [number, number] = [-72361128, 41314698];
    const post = byTlid(2006, 113876069);
    expect(post.road.name).toBe("Boston Post Rd");
    expect(layerAt(post, p)).toBe(0);
    expect(layerAt(byTlid(2006, 113897159), p)).toBe(1);
    expect(layerAt(byTlid(2006, 113876075), p)).toBe(1);
  });

  test("exhaustive route never enters I-95 at an overpass", () => {
    const { net } = county(2006).net;
    const spring = byTlid(2006, 113876043);
    // The brief's "3 km east" lies past the county's edge (I-95 leaves the
    // fixture about 1.6 km east of the overpass), so the stop is the
    // easternmost I-95 chain in the county, past the Boston Post Rd exit.
    let best: TopoChain | null = null;
    for (const c of county(2006).chains)
      if (c.cls === "A1" && c.identities.includes("I95") && (!best || mid(c)[0] > mid(best)[0]))
        best = c;
    expect(mid(requiredFixtureValue(best, "expected best"))[0] - -72.366828).toBeGreaterThan(0.01); // > 0.8 km east
    const a = requiredFixtureValue(snap(net, ...mid(spring)), "expected snap(net, ...mid(spring))");
    const b = requiredFixtureValue(
      snap(net, ...mid(requiredFixtureValue(best, "expected best"))),
      'expected snap(net, ...mid(requiredFixtureValue(best, "expected best")))',
    );
    expect(roadOfEdge(2006, b.edge).identities).toContain("I95");
    for (const o of [QUICK, SHORT]) {
      const r = route(net, a, b, o);
      expect(r).not.toBeNull();
      const seq = requiredFixtureValue(r, "expected r").edges.map((i) => roadOfEdge(2006, i));
      expect(requiredFixtureValue(seq[0], "expected seq[0]").tlid).toBe(spring.tlid);
      expect(
        requiredFixtureValue(seq[seq.length - 1], "expected seq[seq.length - 1]").identities,
      ).toContain("I95");
      for (let k = 1; k < seq.length; k++) {
        const into =
          requiredFixtureValue(seq[k - 1], "expected seq[k - 1]").road.name === "Springbrook Rd" &&
          requiredFixtureValue(seq[k], "expected seq[k]").cls === "A1";
        expect(into).toBe(false);
      }
      // A legal entry: the route reaches I-95 through a ramp or a terminus.
      expect(seq.some((c) => c.cls === "ramp")).toBe(true);
    }
  });

  test("measured counts", () => {
    expect(counts(2006)).toEqual({ limitedAccess: 324, shared: 116, ends: 14 });
  });
});

describe("limited-access rule, 1992 Middlesex", () => {
  test("1992 railroad filed as a road", () => {
    const { chains } = county(1992);
    const amtrack = chains.filter((c) => c.road.name === "Amtrack");
    let checked = 0;
    for (const rail of amtrack)
      for (const p of [
        requiredFixtureValue(rail.pts[0], "expected rail.pts[0]"),
        requiredFixtureValue(
          rail.pts[rail.pts.length - 1],
          "expected rail.pts[rail.pts.length - 1]",
        ),
      ]) {
        const at = chains.filter((c) =>
          [
            requiredFixtureValue(c.pts[0], "expected c.pts[0]"),
            requiredFixtureValue(c.pts[c.pts.length - 1], "expected c.pts[c.pts.length - 1]"),
          ].some((q) => q[0] === p[0] && q[1] === p[1]),
        );
        if (!at.some((c) => c.cls === "A1" && c.identities.includes("I95"))) continue;
        // The freeways there continue, so this is no terminus.
        expect(isLimitedAccessEnd(at)).toBe(false);
        expect(rail.cls).toBe("A4");
        expect(layerAt(rail, p)).toBe(0);
        checked++;
      }
    expect(checked).toBeGreaterThan(0);
  });

  test("measured counts", () => {
    expect(counts(1992)).toEqual({ limitedAccess: 99, shared: 35, ends: 4 });
  });
});

/** Nodes with an A1 chain; of those, ones a street (not A1, not a ramp) shares; and limited-access ends. */
function counts(v: Vintage): { limitedAccess: number; shared: number; ends: number } {
  const at = new Map<string, { cls: TigerClass; identities: string[] }[]>();
  for (const c of county(v).chains)
    for (const p of [
      requiredFixtureValue(c.pts[0], "expected c.pts[0]"),
      requiredFixtureValue(c.pts[c.pts.length - 1], "expected c.pts[c.pts.length - 1]"),
    ]) {
      const k = `${String(p[0])},${String(p[1])}`;
      const list = at.get(k);
      if (list) list.push(c);
      else at.set(k, [c]);
    }
  let limitedAccess = 0;
  let shared = 0;
  let ends = 0;
  for (const cs of at.values()) {
    if (!cs.some((c) => c.cls === "A1")) continue;
    limitedAccess++;
    if (cs.some((c) => c.cls !== "A1" && c.cls !== "ramp")) shared++;
    if (isLimitedAccessEnd(cs)) ends++;
  }
  return { limitedAccess, shared, ends };
}
