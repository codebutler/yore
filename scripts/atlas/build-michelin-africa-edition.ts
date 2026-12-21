// bun scripts/atlas/build-michelin-africa-edition.ts <1985|1994> extracted-dir output.iso
// Builds continental Africa 1985 and 1994 road editions from the digitised
// Michelin 1:4,000,000 Africa road networks (Princeton / Jedwab & Storeygard).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import { buildRegionalDisc } from "./regional.ts";
import { assertFields } from "./shp/dbf.ts";
import { readShapefile } from "./shp/shapefile.ts";

const [requestedYear, directory, output] = process.argv.slice(2);
const editions = {
  "1985": {
    year: 1985,
    base: "Africa_roads_1980s",
    credit:
      "Africa road network, 1980s (Michelin 1:4,000,000 sheets 1985–1986, digitised 2015, CC BY-NC-SA 4.0)",
  },
  "1994": {
    year: 1994,
    base: "Africa_roads_1990s",
    credit:
      "Africa road network, 1990s (Michelin 1:4,000,000 sheets 1993–1995, digitised 2015, CC BY-NC-SA 4.0)",
  },
} as const;

const edition =
  requestedYear === "1985" || requestedYear === "1994" ? editions[requestedYear] : undefined;
if (!edition || !directory || !output) {
  throw new Error("Expected <1985|1994> extracted-dir output.iso");
}

const basePath = join(directory, edition.base);
const roads = readShapefile(
  {
    shp: readFileSync(basePath + ".shp"),
    dbf: readFileSync(basePath + ".dbf"),
    prj: readFileSync(basePath + ".prj", "utf8"),
    cpg: null,
  },
  { accept: [3, 13], what: edition.base, datums: ["WGS84"] },
);
if (roads.crs.kind !== "geographic") throw new Error("Expected geographic coordinates");
assertFields(roads.table, ["Category", "Condition"], edition.base);

function clean(v: unknown): string {
  return typeof v === "string" ? v.replaceAll("\u0000", "").trim() : "";
}

function drawClass(category: string, condition: string): "P" | "S" | "L" | "O" | null {
  if (category === "Major rail") return null;
  if (category === "Motorway" || category === "Major") return "P";
  if (category === "All-weather") {
    return condition === "2 or more lanes" ? "P" : "S";
  }
  if (category === "Secondary") return "S";
  if (category === "Liable to be impracticable in bad weather") {
    return condition === "Improved" ||
      condition === "Partially improved" ||
      condition === "Earthen road"
      ? "L"
      : "O";
  }
  return "O";
}

function* records() {
  for (const [i, shape] of roads.shapes.entries()) {
    const row = roads.table.row(i);
    const draw = drawClass(clean(row.Category), clean(row.Condition));
    if (draw === null) continue;
    for (const part of shape.parts) {
      if (part.length < 4) continue;
      const points: [number, number][] = [];
      for (let j = 0; j < part.length; j += 2) {
        const lon = atIndex(part, j);
        const lat = atIndex(part, j + 1);
        if (lon < -180 || lon > 180 || lat < -90 || lat > 90) continue;
        points.push([lon, lat]);
      }
      if (points.length < 2) continue;
      yield {
        points,
        names: [],
        district: "AF",
        draw,
      };
    }
  }
}

buildRegionalDisc(
  {
    region: "africa",
    year: edition.year,
    volumeLabel: "Atlas AF " + String(edition.year),
    supplier: edition.credit,
  },
  records(),
  output,
);
