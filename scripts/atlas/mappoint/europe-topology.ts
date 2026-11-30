// Run on the same joined chains as the Amsterdam/Utrecht fixture. A failed
// connected-km bar alone rules out directions, independently of ramp quality.
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectivity,
  CONNECTED_SHARE,
  junctionCheck,
  PointIndex,
  JUNCTION_SHARE,
  type MeasureLink,
} from "../nhpn/measure.ts";
import { europeRoads, fixtureBounds } from "./europe.ts";
const dir = process.argv[2];
if (!dir)
  throw new Error("Usage: bun scripts/atlas/mappoint/europe-topology.ts <EUR MAD directory>");

const rampsPath = process.argv[3];
if (!rampsPath)
  throw new Error(
    "Supply an NWB WFS GeoJSON extract containing AFR and OPR sections surrounding the fixture",
  );
const ramps = JSON.parse(readFileSync(rampsPath, "utf8")) as {
  numberMatched: number;
  features: {
    properties: { bstCode: string };
    geometry: { type: string; coordinates: [number, number][][] };
  }[];
};
if (!ramps.features.length || ramps.features.length !== ramps.numberMatched)
  throw new Error("Incomplete NWB ramp extract");
const points = ramps.features.flatMap((f) => {
  if (!["AFR", "OPR"].includes(f.properties.bstCode) || f.geometry.type !== "MultiLineString")
    throw new Error("Expected NWB ramp geometry");
  return f.geometry.coordinates.flat();
});
const work = mkdtempSync(join(tmpdir(), "mappoint-topology-"));
try {
  const links: MeasureLink[] = [];
  const ends = new Map<string, number>();
  const inner = new Set<string>();
  for (const r of europeRoads(dir, work, () => {}, fixtureBounds)) {
    for (const [i, [lon, lat]] of r.points.entries()) {
      const key = String(Math.round(lon * 1e6)) + "," + String(Math.round(lat * 1e6));
      if (i === 0 || i === r.points.length - 1) ends.set(key, (ends.get(key) ?? 0) + 1);
      else inner.add(key);
    }
    links.push({
      code: r.draw === "P" ? "A10" : "A40",
      link: {
        id: links.length,
        state: r.district,
        signs: [],
        name: r.names[0] ?? "",
        fclass: 0,
        acontrol: null,
        toll: null,
        ferry: null,
        open: true,
        line: r.points,
      },
    });
  }
  let atEnd = 0,
    atInner = 0,
    free = 0;
  for (const [key, count] of ends) {
    if (count > 1) atEnd += count;
    else if (inner.has(key)) atInner++;
    else free++;
  }
  console.log(
    JSON.stringify(
      {
        bounds: fixtureBounds,
        ...connectivity(links),
        requiredShare: CONNECTED_SHARE,
        rampSections: ramps.features.length,
        requiredJunctionShare: JUNCTION_SHARE,
        junctions: junctionCheck(links, new PointIndex(points)),
        atEnd,
        atInner,
        free,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
