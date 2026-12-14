// bun scripts/atlas/build-global-map-edition.ts release source-directory output.iso
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atIndex } from "../../apps/atlas/must.ts";
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";
import { readShapefile } from "./shp/shapefile.ts";
import { assertFields } from "./shp/dbf.ts";

const [requestedRelease, directory, output] = process.argv.slice(2);
const editions = {
  gmau10: {
    region: "australia",
    district: "AU",
    year: 2001,
    settlementLayers: ["builtupp", "mispopp"],
    credit:
      "Global Map Australia 1M 2001 © Commonwealth of Australia (Geoscience Australia) / ISCGM",
  },
  gmge10: {
    region: "georgia",
    district: "GE",
    year: 2008,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Georgia © ISCGM/National Agency for Public Registry (NAPR) under the Ministry of Justice",
  },
  gmaz10: {
    region: "azerbaijan",
    district: "AZ",
    year: 2008,
    settlementLayers: ["builtupp"],
    credit: "GlobalMap of The Republic of Azerbaijan © ISCGM State Committee Land and Cartography",
  },
  gmjp10: {
    region: "japan",
    district: "JP",
    year: 2000,
    settlementLayers: ["popp"],
    credit:
      "Global Map of Japan ©ISCGM/GSI, Japan. Adapted by Atlas from GSI’s national road and settlement files (https://www.gsi.go.jp/kankyochiri/gm_japan_e.html).",
  },
  gmnz10: {
    region: "new-zealand",
    unclassifiedOverview: true,
    district: "NZ",
    year: 2007,
    settlementLayers: [],
    credit:
      "Global Map of New Zealand © ISCGM / Land Information New Zealand, New Zealand Crown Copyright Reserved",
  },
  gmmk10: {
    region: "north-macedonia",
    district: "MK",
    year: 2006,
    settlementLayers: ["builtupp", "mispopp"],
    credit:
      "Global Map of Macedonia ©ISCGM/ Republic of Macedonia, Agency for Real Estate Cadastre",
  },
  gmkg10: {
    region: "kyrgyzstan",
    district: "KG",
    year: 2003,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map Kyrgyz ©ISCGM/State Service of Cartography and Geodesy of Kyrgyz Republic",
  },
  gmkz10: {
    region: "kazakhstan",
    district: "KZ",
    year: 2003,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Kazakhstan ©ISCGM/Scientific Technical Enterprise of Digital Cartography and GIS, The Committee for Management of Land Resources, Ministry of Agriculture STE Kartinform, Kazakhstan",
  },
  gmbg10: {
    region: "bulgaria",
    district: "BG",
    year: 2009,
    settlementLayers: ["builtupp", "mispopp"],
    credit:
      "Global Map of Bulgaria ©ISCGM/ The Agency by Geodesy, cartography and cadastre, Bulgaria",
  },
  gmro10: {
    region: "romania",
    district: "RO",
    year: 2008,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Romania ©ISCGM/ NACLR",
  },
  gmmd10: {
    region: "moldova",
    district: "MD",
    year: 2008,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Moldova ©ISCGM/ Agency for Land Relations and Cadastre, Moldova",
  },
  gmlv10: {
    region: "latvia",
    district: "LV",
    year: 2006,
    settlementLayers: [],
    credit: "Global Map of Latvia ©ISCGM / Latvian Geospatial Information Agency",
  },
};
const match = Object.entries(editions).find(([id]) => id === requestedRelease);
if (!match || !directory || !output)
  throw new Error(
    `Expected release (${Object.keys(editions).join(", ")}), source-directory output.iso`,
  );
const [release, edition] = match;
const pins = readFileSync(new URL(`./global-map/${release}.sha256`, import.meta.url), "utf8");
const japaneseExport = release === "gmjp10";
// The two matching GSI ArcInfo exports both declare geographic WGS84 in decimal degrees.
// Only the pinned Japanese shapefiles lack .prj sidecars.
const japanesePrj =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]';
function layer(dir: string, name: string, accept: readonly (1 | 3 | 11 | 13)[]) {
  function file(ext: string) {
    const filename = name + "." + ext;
    const bytes = readFileSync(join(dir, filename));
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!pins.split("\n").includes(hash + "  " + filename))
      throw new Error("Wrong release file: " + filename);
    return bytes;
  }
  const result = readShapefile(
    {
      shp: file("shp"),
      dbf: file("dbf"),
      prj: japaneseExport ? japanesePrj : file("prj").toString("utf8"),
      cpg: release === "gmmd10" ? "ISO-8859-2" : null,
    },
    { accept, what: name, datums: ["WGS84"] },
  );
  if (result.crs.kind !== "geographic") throw new Error("Expected geographic coordinates");
  return result;
}

const roadLayer = japaneseExport ? "transl" : "roadl";
const routeType = japaneseExport ? "RTT" : "rtt";
const roads = layer(directory, roadLayer, japaneseExport || release === "gmau10" ? [3] : [13]);
assertFields(roads.table, japaneseExport ? [routeType, "F_CODE"] : [routeType], roadLayer);
function* records() {
  for (const [i, shape] of roads.shapes.entries()) {
    const row = roads.table.row(i);
    if (japaneseExport && row.F_CODE !== "AP030") continue;
    const rtt = row[routeType];
    for (const part of shape.parts) {
      const points = [];
      for (let j = 0; j < part.length; j += 2)
        points.push([atIndex(part, j), atIndex(part, j + 1)]);
      yield {
        points,
        names: [],
        district: edition.district,
        draw: rtt === 14 || rtt === 16 ? "P" : rtt === 15 ? "S" : "O",
      };
    }
  }
}
function* localities(dir: string): Generator<Locality> {
  let offset = 0;
  for (const name of edition.settlementLayers) {
    const places = layer(dir, name, japaneseExport || release === "gmau10" ? [1] : [11]);
    const nameField = japaneseExport ? "NAM" : "nam";
    assertFields(places.table, [nameField], name);
    for (const [i, shape] of places.shapes.entries()) {
      const point = shape.parts[0];
      const nam = places.table.row(i)[nameField];
      if (point && typeof nam === "string" && nam && nam !== "UNK")
        yield {
          kind: "place",
          state: edition.district,
          county: "",
          code: String(offset + i + 1),
          name: nam,
          lon: atIndex(point, 0),
          lat: atIndex(point, 1),
        };
    }
    offset += places.table.count;
  }
}
buildRegionalDisc(
  {
    region: edition.region,
    year: edition.year,
    volumeLabel: "Atlas " + edition.district + " " + String(edition.year),
    supplier: edition.credit,
    unclassifiedOverview: "unclassifiedOverview" in edition && edition.unclassifiedOverview,
  },
  records(),
  output,
  localities(directory),
);
