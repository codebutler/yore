// bun scripts/atlas/build-global-map-edition.ts gmge10 source-directory output.iso
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { readShapefile } from "./shp/shapefile.ts";
import { assertFields } from "./shp/dbf.ts";

const [release, directory, output] = process.argv.slice(2);
if (release !== "gmge10" || !directory || !output)
  throw new Error("Expected gmge10 source-directory output.iso");
const pins = readFileSync(new URL("./global-map/gmge10.sha256", import.meta.url), "utf8");
function layer(dir: string, name: string, type: 11 | 13) {
  function file(ext: string) {
    const filename = name + "." + ext;
    const bytes = readFileSync(join(dir, filename));
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!pins.split("\n").includes(hash + "  " + filename))
      throw new Error("Wrong release file: " + filename);
    return bytes;
  }
  const result = readShapefile(
    { shp: file("shp"), dbf: file("dbf"), prj: file("prj").toString("utf8"), cpg: null },
    { accept: [type], what: name, datums: ["WGS84"] },
  );
  if (result.crs.kind !== "geographic") throw new Error("Expected geographic coordinates");
  return result;
}

const roads = layer(directory, "roadl", 13);
assertFields(roads.table, ["rtt"], "roadl");
function* records() {
  for (const [i, shape] of roads.shapes.entries()) {
    const { rtt } = roads.table.row(i);
    for (const part of shape.parts) {
      const points = [];
      for (let j = 0; j < part.length; j += 2)
        points.push([atIndex(part, j), atIndex(part, j + 1)]);
      yield { points, names: [], district: "GE", draw: rtt === 14 ? "P" : rtt === 15 ? "S" : "O" };
    }
  }
}
const places = layer(directory, "builtupp", 11);
assertFields(places.table, ["nam"], "builtupp");
function* localities(): Generator<Locality> {
  for (const [i, shape] of places.shapes.entries()) {
    const point = shape.parts[0];
    const { nam } = places.table.row(i);
    if (point && typeof nam === "string" && nam && nam !== "UNK")
      yield {
        kind: "place",
        state: "GE",
        county: "",
        code: String(i + 1),
        name: nam,
        lon: atIndex(point, 0),
        lat: atIndex(point, 1),
      };
  }
}
buildRegionalDisc(
  {
    region: "georgia",
    year: 2008,
    volumeLabel: "Atlas GE 2008",
    supplier:
      "Global Map of Georgia © ISCGM/National Agency for Public Registry (NAPR) under the Ministry of Justice",
  },
  records(),
  output,
  localities(),
);
