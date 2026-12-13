// bun scripts/atlas/build-australia-topo250k-edition.ts extracted-64058-dir output.iso
// Builds the Australia 2006 national road edition from Geoscience Australia's
// GEODATA TOPO 250K Series 3 shapefile release (catalogue 64058, GDA94).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { assertFields } from "./shp/dbf.ts";
import { readShapefile } from "./shp/shapefile.ts";

const [directory, output] = process.argv.slice(2);
if (!directory || !output) {
  throw new Error("Expected extracted-64058-dir output.iso");
}

function titleCase(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function readLayer(relPath: string, accept: readonly (1 | 3 | 11 | 13)[]) {
  const base = join(directory, relPath);
  const result = readShapefile(
    {
      shp: readFileSync(base + ".shp"),
      dbf: readFileSync(base + ".dbf"),
      prj: readFileSync(base + ".prj", "utf8"),
      cpg: null,
    },
    { accept, what: relPath, datums: ["GDA94", "WGS84"] },
  );
  if (result.crs.kind !== "geographic") throw new Error("Expected geographic coordinates");
  return result;
}

const roads = readLayer("Vector_data/Transport/roads", [3]);
assertFields(roads.table, ["CLASS", "NAME", "NRN", "SRN"], "roads");

function drawClass(cls: unknown): "P" | "S" | "L" | "O" {
  switch (cls) {
    case "Dual Carriageway":
    case "Principal Road":
      return "P";
    case "Secondary Road":
      return "S";
    case "Minor Road":
      return "L";
    default:
      return "O";
  }
}

function* records() {
  for (const [i, shape] of roads.shapes.entries()) {
    const row = roads.table.row(i);
    const draw = drawClass(row.CLASS);
    const names: string[] = [];
    if (typeof row.NAME === "string" && row.NAME.trim()) {
      names.push(titleCase(row.NAME));
    }
    if (typeof row.NRN === "string" && row.NRN.trim()) {
      names.push(`National Route ${row.NRN.trim()}`);
    }
    if (typeof row.SRN === "string" && row.SRN.trim()) {
      names.push(`State Route ${row.SRN.trim()}`);
    }
    for (const part of shape.parts) {
      if (part.length < 4) continue;
      const points: [number, number][] = [];
      for (let j = 0; j < part.length; j += 2) {
        points.push([atIndex(part, j), atIndex(part, j + 1)]);
      }
      yield {
        points,
        names,
        district: "AU",
        draw,
      };
    }
  }
}

function* localities(): Generator<Locality> {
  const places = readLayer("Vector_data/Habitation/populatedplaces", [1]);
  assertFields(places.table, ["NAME"], "populatedplaces");
  for (const [i, shape] of places.shapes.entries()) {
    const point = shape.parts[0];
    const raw = places.table.row(i).NAME;
    if (point && typeof raw === "string" && raw.trim()) {
      yield {
        kind: "place",
        state: "AU",
        county: "",
        code: String(i + 1),
        name: titleCase(raw),
        lon: atIndex(point, 0),
        lat: atIndex(point, 1),
      };
    }
  }
}

buildRegionalDisc(
  {
    region: "australia",
    year: 2006,
    volumeLabel: "Atlas AU 2006",
    supplier: "GEODATA TOPO 250K Series 3 © Commonwealth of Australia (Geoscience Australia, 2006)",
  },
  records(),
  output,
  localities(),
);
