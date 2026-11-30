// Measure one state's trip-planner.py output with the NHPN 1997 gates (§5.11).
import { readFileSync } from "node:fs";
import { tigerRamps1999 } from "../nhpn/load.mjs";
import {
  PointIndex,
  connectivity,
  junctionCheck,
  nodelessFreewayCrossings,
  type MeasureLink,
} from "../nhpn/measure.ts";

const [file, state, mirror] = process.argv.slice(2);
if (!file || (state !== "CT" && state !== "WY") || !mirror)
  throw new Error("usage: trip-planner-check.ts <lines.json> CT|WY <TIGER mirror>");

type Point = [number, number];
const rows = JSON.parse(readFileSync(file, "utf8")) as [number, Point[], string, string][];
const ends = new Map<string, number>();
const nativeNodes = new Map<string, { point: Point; freeway: number; other: number }>();
const inner = new Set<string>();
const key = ([x, y]: Point) => [Math.round(x * 1e6), Math.round(y * 1e6)].join(",");
const links: MeasureLink[] = rows.map(([roadClass, line, startId, finishId], id) => {
  const first = line[0];
  const last = line.at(-1);
  if (!first || !last || line.length < 2)
    throw new Error(`missing geometry for edge ${String(id)}`);
  const freeway = (roadClass >= 21 && roadClass <= 26) || (roadClass >= 39 && roadClass <= 44);
  for (const [nodeId, end] of [
    [startId, first],
    [finishId, last],
  ] as const) {
    const node = nativeNodes.get(nodeId) ?? { point: end, freeway: 0, other: 0 };
    if (freeway) node.freeway++;
    else node.other++;
    nativeNodes.set(nodeId, node);
    const k = key(end);
    ends.set(k, 1 + (ends.get(k) ?? 0));
  }
  for (const p of line.slice(1, -1)) inner.add(key(p));
  return {
    link: {
      id,
      state,
      signs: [],
      name: "",
      fclass: 0,
      acontrol: null,
      toll: null,
      ferry: null,
      open: true,
      line,
    },
    code: freeway ? "A10" : "A40",
  };
});

const noding = { shared: 0, innerOnly: 0, free: 0 };
for (const [point, count] of ends) {
  if (count > 1) noding.shared += count;
  else if (inner.has(point)) noding.innerOnly++;
  else noding.free++;
}
const ramps = new PointIndex(await tigerRamps1999(mirror, state));
const nativeJunctions = [...nativeNodes.values()].filter((n) => n.freeway >= 2 && n.other >= 1);
console.log(
  JSON.stringify(
    {
      state,
      nativeJunctions: nativeJunctions.length,
      nativeWithRamp: nativeJunctions.filter((n) => ramps.near(n.point, 300)).length,
      connectivity: connectivity(links),
      junctions: junctionCheck(links, ramps),
      crossings: nodelessFreewayCrossings(links),
      noding,
    },
    null,
    2,
  ),
);
