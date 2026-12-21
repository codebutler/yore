// bun scripts/atlas/build-kenya-edition.ts extracted-dir output.iso
// Builds the Kenya 1988 historical road edition from University of Cologne
// CRC TRR 228's Historical Road Network of Kenya (1950s–1980s, DOI 10.5880/TRR228DB.37).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import { buildRegionalDisc } from "./regional.ts";
import { toLonLat } from "./shp/albers.ts";
import { assertFields } from "./shp/dbf.ts";
import { readShapefile } from "./shp/shapefile.ts";

const [directory, output] = process.argv.slice(2);
if (!directory || !output) {
  throw new Error("Expected extracted-dir output.iso");
}

const basePath = join(directory, "Kenya_HistRoads_1950_1980_V1_2");
const roads = readShapefile(
  {
    shp: readFileSync(basePath + ".shp"),
    dbf: readFileSync(basePath + ".dbf"),
    prj: readFileSync(basePath + ".prj", "utf8"),
    cpg: readFileSync(basePath + ".CPG", "utf8"),
  },
  { accept: [3], what: "Kenya_HistRoads_1950_1980_V1_2", datums: ["Arc1960"] },
);
assertFields(roads.table, ["RoadName", "RoadType"], "Kenya_HistRoads_1950_1980_V1_2");
const project = toLonLat(roads.crs);

function drawClass(roadName: unknown): "P" | "S" | "L" {
  if (typeof roadName === "string") {
    if (roadName.startsWith("Main Road")) return "P";
    if (roadName.startsWith("Secondary Road")) return "S";
  }
  return "L";
}

function* records() {
  for (const [i, shape] of roads.shapes.entries()) {
    const row = roads.table.row(i);
    const draw = drawClass(row.RoadName);
    for (const part of shape.parts) {
      if (part.length < 4) continue;
      const points: [number, number][] = [];
      for (let j = 0; j < part.length; j += 2) {
        points.push(project(atIndex(part, j), atIndex(part, j + 1)));
      }
      yield {
        points,
        names: [],
        district: "KE",
        draw,
      };
    }
  }
}

buildRegionalDisc(
  {
    region: "kenya",
    year: 1988,
    volumeLabel: "Atlas KE 1988",
    supplier:
      "Historical road network of Kenya (1950s–1980s, v1.2), University of Cologne CRC TRR 228 (DOI 10.5880/TRR228DB.37, CC BY 4.0)",
  },
  records(),
  output,
);
