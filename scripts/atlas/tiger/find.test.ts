// highwayRows (find.ts): one Find row per numbered route and state, its
// variants ("US 1 Bus") and South Carolina's secondary roads labelled as
// names.ts shows them.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { encodeLine, type GraphRoad, type TigerGraph } from "../../../apps/atlas/tiger/format.ts";
import { geomLines, highwayRows } from "./find.ts";

/** A graph of one edge per road, each a short west–east line, and its geometry blob. */
function graphOf(roads: GraphRoad[]): { graph: TigerGraph; geom: Uint8Array } {
  const m = roads.length;
  const lines = roads.map((_, i) =>
    encodeLine([
      [-80_000_000 + i * 100_000, 34_000_000],
      [-79_990_000 + i * 100_000, 34_000_000],
    ]),
  );
  const geomOffset = new Float64Array(m + 1);
  for (let i = 0; i < m; i++)
    geomOffset[i + 1] =
      requiredFixtureValue(geomOffset[i], "expected geomOffset[i]") +
      requiredFixtureValue(lines[i], "expected lines[i]").length;
  const geom = new Uint8Array(requiredFixtureValue(geomOffset[m], "expected geomOffset[m]"));
  lines.forEach((l, i) => {
    geom.set(l, requiredFixtureValue(geomOffset[i], "expected geomOffset[i]"));
  });
  const graph: TigerGraph = {
    nodeLon: new Int32Array(2 * m),
    nodeLat: new Int32Array(2 * m),
    nodeLayer: new Uint8Array(2 * m),
    first: new Uint32Array(2 * m + 1),
    adjEdge: new Uint32Array(0),
    edgeA: Uint32Array.from(roads, (_, i) => 2 * i),
    edgeB: Uint32Array.from(roads, (_, i) => 2 * i + 1),
    edgeCm: new Uint32Array(m).fill(1_609_344),
    edgeRoad: Uint32Array.from(roads, (_, i) => i),
    geomOffset,
    tlidFirst: new Uint32Array(m + 1),
    tlids: new Float64Array(0),
    roads,
  };
  return { graph, geom };
}

test("variant routes and SC secondary roads get rows of their own", () => {
  const road = (identity: string, name: string, lvl: "US" | "S"): GraphRoad => ({
    cls: "A3",
    identity,
    name,
    lvl,
    state: "South Carolina",
  });
  const { graph, geom } = graphOf([
    road("US1", "1", "US"),
    road("US1BUS", "1 Bus", "US"),
    road("US1SCENIC", "1 Scenic", "US"),
    road("US1BYP", "1 Byp", "US"),
    road("S9SCENIC", "9 Scenic", "S"),
    road("S17ALT", "17 Alt", "S"),
    road("SS-10-123", "S-10-123", "S"),
  ]);
  expect(highwayRows(graph, geomLines(graph, geom)).map((r) => r.label)).toEqual([
    "US 1",
    "US 1 Bus",
    "US 1 Byp",
    "US 1 Scenic",
    "SC 9 Scenic",
    "SC 17 Alt",
    "SC S-10-123",
  ]);
});
