// Qualify a scratch CT or WY routable control with TPUSA6 direction flags.
// Exits nonzero on an oracle failure or any failed movement, including the
// known bad Riversville transfer. Never changes the disc.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { atIndex, must } from "../../../apps/atlas/must.ts";
import { tileKey, type TileChain } from "../../../apps/atlas/tiger/format.ts";
import {
  byteBudget,
  compositeTlids,
  isRoute,
  localNet,
  routeLeg,
  stopWindow,
} from "../../../apps/atlas/tiger/graph-router.ts";
import { isoReader } from "../tiger/iso-files.ts";
import { oracleFailures, reportLines, runOracle, STATEWIDE } from "../tiger/oracle.ts";
import { routingFixtureFromIso } from "../tiger/routing-fixture.ts";

const iso = readFileSync(must(process.argv[2], "expected CT or WY control ISO"));
const { fixture: fx, meta } = await routingFixtureFromIso(iso);
const state = meta.tiger.states.join("+");
if (state !== "09" && state !== "56") throw new Error("expected a CT or WY slice");
const file = await isoReader(iso);
const rows = gunzipSync(file("/trip-links.tsv.gz")).toString().trimEnd().split("\n");
if (rows.shift() !== "chain\tfrom\tto\tclass\tlength\tfactor\tflags")
  throw new Error("link header");
const oneWay = new Set<number>();
const nodes = new Map<number, [string, string]>();
for (const row of rows) {
  const [id, from, to, , , , flags] = row.split("\t");
  const chain = Number(id);
  const bits = Number(flags);
  if (
    !from ||
    !to ||
    !flags ||
    !Number.isSafeInteger(chain) ||
    chain < 0 ||
    nodes.has(chain) ||
    !Number.isInteger(bits) ||
    bits < 0 ||
    bits > 255
  )
    throw new Error("invalid source link: " + row);
  nodes.set(chain, [from, to]);
  if (bits & 128) oneWay.add(chain);
}
if (nodes.size !== fx.all.length || !oneWay.size) throw new Error("link coverage");
const chains = new Map<number, TileChain>();
for (const chain of fx.all) {
  if (!nodes.has(chain.tlid)) throw new Error("missing link");
  chains.set(chain.tlid, oneWay.has(chain.tlid) ? { ...chain, oneWay: true } : chain);
}
for (const [key, tile] of fx.tiles)
  fx.tiles.set(
    key,
    tile.map((c) => must(chains.get(c.tlid), "missing chain")),
  );
fx.all = [...chains.values()];
fx.chains = fx.all;
fx.exact = localNet(fx.all);
// A contracted road permits a traversal only if every constituent chain does.
const g = fx.graph;
const reversed = must(g.memberReversed, "expected graph v3");
g.directions = Uint8Array.from(g.edgeA, (_, e) => {
  let mask = 3;
  for (let k = atIndex(g.tlidFirst, e); k < atIndex(g.tlidFirst, e + 1); k++)
    if (oneWay.has(atIndex(g.tlids, k))) mask &= reversed[k] ? 2 : 1;
  return mask;
});

type Point = [number, number];
const budget = byteBudget((x, y) => fx.blockBytes.get(tileKey(x, y)) ?? 0);
const failures: string[] = [];
async function movement(label: string, a: Point, b: Point, check: (ids: number[]) => boolean) {
  const start = await stopWindow(g, ...a, fx.load);
  const end = await stopWindow(g, ...b, fx.load);
  for (const objective of ["shortest", "quickest"] as const) {
    const leg = await routeLeg(
      g,
      start,
      end,
      { objective, avoidTolls: false, avoidFerries: false },
      fx.load,
      budget,
    );
    if (!isRoute(leg)) {
      failures.push(label + " " + leg.noRoute);
      continue;
    }
    const ids = compositeTlids(g, leg.local, leg.path);
    const ok = check(ids);
    console.log(
      label,
      objective,
      ok ? "PASS" : "FAIL",
      leg.path.meters.toFixed(1),
      ids.map((id) => nodes.get(id)?.join("→")).join(" "),
    );
    if (!ok) failures.push(label + " " + objective);
  }
}

const ct = state === "09";
const pairs: [Point, Point][] = ct
  ? [
      [
        [-72.399837, 41.856464],
        [-72.402262, 41.856046],
      ],
      [
        [-72.399966, 41.855692],
        [-72.396844, 41.855016],
      ],
    ]
  : [
      [
        [-106.653113, 44.356507],
        [-106.643028, 44.347999],
      ],
      [
        [-106.647941, 44.353739],
        [-106.654057, 44.357269],
      ],
    ];
for (const [a, b] of pairs) {
  await movement(
    "along carriageway",
    a,
    b,
    (ids) => ids.length === 1 && oneWay.has(atIndex(ids, 0)),
  );
  await movement(
    "against carriageway",
    b,
    a,
    (ids) => ids.length > 1 && ids[0] === ids.at(-1) && oneWay.has(atIndex(ids, 0)),
  );
}
const via = (junction: string) => (ids: number[]) =>
  ids.length === 2 && ids[0] !== ids[1] && ids.every((id) => nodes.get(id)?.includes(junction));
if (ct) {
  const highway: Point = [-73.674761, 41.058142];
  const local: Point = [-73.674202, 41.062876];
  const crossing = "788/126";
  // A valid detour can still use either snapped chain. Inspect the actual
  // transition at the crossing, even if it occurs inside a longer itinerary.
  const parkway = new Set(["788/122", "663/135"]);
  const arm = (id: number) => {
    const [a, b] = must(nodes.get(id), "missing link");
    if (a !== crossing && b !== crossing) return null;
    return parkway.has(a === crossing ? b : a);
  };
  const legal = (ids: number[]) =>
    arm(atIndex(ids, 0)) !== null &&
    arm(atIndex(ids, ids.length - 1)) !== null &&
    arm(atIndex(ids, 0)) !== arm(atIndex(ids, ids.length - 1)) &&
    ids.every((id, k) => {
      if (!k) return true;
      const before = arm(atIndex(ids, k - 1)),
        after = arm(id);
      return before === null || after === null || before === after;
    });
  const northParkway: Point = [-73.668505, 41.07456];
  const southRoad: Point = [-73.668281, 41.052059];
  for (const p of [highway, northParkway]) {
    for (const r of [local, southRoad]) {
      await movement("parkway to Riversville", p, r, legal);
      await movement("Riversville to parkway", r, p, legal);
    }
  }
  await movement("parkway through bridge", highway, northParkway, via(crossing));
  await movement("Riversville under bridge", local, southRoad, via(crossing));
  await movement("Round Hill exit", [-73.668505, 41.07456], [-73.652347, 41.06529], via("663/135"));
  await movement(
    "North Street exit",
    [-73.639119, 41.098013],
    [-73.62206, 41.07044],
    via("663/99"),
  );
  await movement(
    "Daniels Farm exit",
    [-73.189152, 41.246035],
    [-73.199623, 41.266141],
    via("660/152"),
  );
} else {
  await movement("Egbert exit", [-104.316705, 41.158923], [-104.254005, 41.127831], via("707/47"));
}
const tally = await runOracle(fx, { ...STATEWIDE, pairs: 150 });
for (const line of reportLines(state, tally)) console.log(line);
failures.push(...oracleFailures(tally, 150));
if (failures.length) {
  console.error("Failed:", failures.join(", "));
  process.exitCode = 1;
}
