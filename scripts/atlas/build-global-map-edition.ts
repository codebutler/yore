// bun scripts/atlas/build-global-map-edition.ts release source-directory output.iso
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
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
  gmbr10: {
    region: "brazil",
    district: "BR",
    year: 2007,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Brazil © ISCGM/IBGE",
  },
  gmar10: {
    region: "argentina",
    district: "AR",
    year: 2007,
    roadLayer: "road",
    settlementLayers: ["mispopp"],
    credit: "Global Map of Argentina © ISCGM / Instituto Geografico Militar de Argentina",
  },
  gmcl10: {
    region: "chile",
    district: "CL",
    year: 2008,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Chile © International Steering Committee for Global Mapping / Instituto Geografico Militar de Chile",
  },
  gmco10: {
    region: "colombia",
    district: "CO",
    year: 2009,
    unclassifiedOverview: true,
    settlementLayers: ["polbndp"],
    credit: "Global Map of Colombia © ISCGM / IGAC",
  },
  gmin10: {
    region: "india",
    district: "IN",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit: "Global Map of India © ISCGM/Survey of India",
  },
  gmid10: {
    region: "indonesia",
    district: "ID",
    year: 2007,
    settlementLayers: ["mispopp"],
    credit: "Global Map of Indonesia ©ISCGM/Indonesia",
  },
  gmza10: {
    region: "south-africa",
    district: "ZA",
    year: 2007,
    settlementLayers: ["mispopp"],
    credit:
      "Global Map of the Republic of South Africa © ISCGM/State Copyright, Chief Directorate of National Geo-spatial Information",
  },
  gmmy10: {
    region: "malaysia",
    district: "MY",
    year: 2007,
    unclassifiedOverview: true,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Malaysia ©ISCGM/ The Department of Survey and Mapping Malaysia",
  },
  gmph10: {
    region: "philippines",
    district: "PH",
    year: 2009,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Philippines ©ISCGM/ National Mapping and Resource Information Authority, Philippines",
  },
  gmdz10: {
    region: "algeria",
    district: "DZ",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Algeria © ISCGM/The National Institute of Cartography and Remote Sensing, Algeria",
  },
  gmth10: {
    region: "thailand",
    district: "TH",
    year: 2000,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Thailand ©ISCGM/ Royal Thai Survey Department",
  },
  gmvn10: {
    region: "vietnam",
    district: "VN",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Vietnam ©ISCGM/ Department of Survey and Mapping, Ministry of Natural Resources and Environment - Vietnam",
  },
  gmpk10: {
    region: "pakistan",
    district: "PK",
    year: 2008,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Pakistan © ISCGM/Survey of Pakistan",
  },
  gmbd10: {
    region: "bangladesh",
    district: "BD",
    year: 2001,
    shape2d: true,
    wgs84NoPrj: true,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Bangladesh © ISCGM/ Survey of Bangladesh",
  },
  gmsa10: {
    region: "saudi-arabia",
    district: "SA",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit: "Global Map of The Kingdom of Saudi Arabia © ISCGM/General Commission for Survey (GCS)",
  },
  gmlk10: {
    region: "sri-lanka",
    district: "LK",
    year: 2000,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Sri Lanka ©ISCGM/ Survey Department, Sri Lanka",
  },
  gmmm10: {
    region: "myanmar",
    district: "MM",
    year: 2003,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Myanmar ©ISCGM/ Survey Department, Myanmar",
  },
  gmnp10: {
    region: "nepal",
    district: "NP",
    year: 2000,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Nepal ©ISCGM/ Survey Department, Nepal",
  },
  gmrs20: {
    region: "serbia",
    district: "RS",
    year: 2013,
    shape2d: true,
    roadLayer: "roadl_srb",
    settlementLayers: ["builtupp_srb"],
    credit: "Global Map of Serbia ©ISCGM/ Republic Geodetic Authority, Serbia",
  },
  gmuy10: {
    region: "uruguay",
    district: "UY",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Uruguay © ISCGM / Servicio Geográfico Militar, Uruguay",
  },
  gmcu10: {
    region: "cuba",
    district: "CU",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Cuba ©ISCGM / ONHG",
  },
  gmet10: {
    region: "ethiopia",
    district: "ET",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Ethiopia © ISCGM/EMA",
  },
  gmgh10: {
    region: "ghana",
    district: "GH",
    year: 2007,
    settlementLayers: ["mispopp"],
    credit: "Global Map of Ghana © ISCGM/Survey Department of Ghana",
  },
  gmtn10: {
    region: "tunisia",
    district: "TN",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Tunisia © ISCGM/Office de la Topographie et de la Cartographie, Tunisia",
  },
  gmsd10: {
    region: "sudan",
    district: "SD",
    year: 2007,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Sudan © ISCGM/Sudan National Survey Corporation",
  },
  gmbf10: {
    region: "burkina-faso",
    district: "BF",
    year: 2003,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Burkina Faso © ISCGM/Institut Geographique du Burkina",
  },
  gmbh10: {
    region: "bahrain",
    district: "BH",
    year: 2007,
    settlementLayers: [],
    credit:
      "Global Map of Bahrain © ISCGM/Survey and Land Registration Bureau, Topography Survey Directorate",
  },
  gmbn10: {
    region: "brunei",
    district: "BN",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Brunei © ISCGM/Survey Department, Ministry of Development, Brunei",
  },
  gmbt10: {
    region: "bhutan",
    district: "BT",
    year: 2008,
    settlementLayers: [],
    credit:
      "Global Map of Bhutan © ISCGM/ Royal Government of Bhutan - National Land Commission Secretariat (NLCS)",
  },
  gmbw10: {
    region: "botswana",
    district: "BW",
    year: 2003,
    settlementLayers: ["builtupp", "mispopp"],
    credit:
      "Global Map of Botswana © ISCGM/Surveys and Mapping, Ministry Lands and Housing, Botswana",
  },
  gmbz10: {
    region: "belize",
    district: "BZ",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Belize copyright ISCGM",
  },
  gmcd10: {
    region: "dr-congo",
    district: "CD",
    year: 2008,
    settlementLayers: ["mispopp"],
    credit:
      "Global Map of The Democratic Republic of Congo © ISCGM/Geographic Institute of Congo of DRC",
  },
  gmcg10: {
    region: "congo",
    district: "CG",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Republic of Congo © ISCGM/CERGEC",
  },
  gmci20: {
    region: "cote-divoire",
    district: "CI",
    year: 2016,
    shape2d: true,
    roadLayer: "roadl_civ",
    settlementLayers: ["builtupp_civ"],
    credit: "Global Map of Cote d'Ivoire © ISCGM, CCT/BNETD",
  },
  gmdm10: {
    region: "dominica",
    district: "DM",
    year: 2007,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Dominica ©ISCGM / Lands and Surveys Division, Dominica",
  },
  gmgt10: {
    region: "guatemala",
    district: "GT",
    year: 2007,
    settlementLayers: [],
    credit: "Global Map of Guatemala ©ISCGM/ Ing. Alfredo Obiols Gomez, Guatemala",
  },
  gmgw10: {
    region: "guinea-bissau",
    district: "GW",
    year: 2008,
    settlementLayers: ["mispopp"],
    credit: "Global Map of Guinea Bissau © ISCGM/Direccao Geral de Geografia c Cadastro",
  },
  gmhk10: {
    region: "hong-kong",
    district: "HK",
    year: 2008,
    shape2d: true,
    wgs84NoPrj: true,
    settlementLayers: [],
    credit:
      "Global Map of Hong Kong, China © ISCGM/ Lands Department, the Government of the Hong Kong SAR",
  },
  gmhn10: {
    region: "honduras",
    district: "HN",
    year: 2008,
    settlementLayers: ["mispopp"],
    credit:
      "Global Map of Honduras © ISCGM/Direccion General de Catastro y Geografia, General Direction for Cadastre and Geography",
  },
  gmjo10: {
    region: "jordan",
    district: "JO",
    year: 2006,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Jordan ©ISCGM/RJGC",
  },
  gmla10: {
    region: "laos",
    district: "LA",
    year: 2000,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Laos ©ISCGM/ National Geographic Department Prime Minister's Office, Laos",
  },
  gmlb10: {
    region: "lebanon",
    district: "LB",
    year: 2007,
    settlementLayers: ["builtupp", "mispopp"],
    credit:
      "Global Map of Lebanon © ISCGM/National Council for Scientific Research - Remote Sensing Center",
  },
  gmlc10: {
    region: "saint-lucia",
    district: "LC",
    year: 2008,
    settlementLayers: ["mispopp"],
    credit:
      "Global Map of St Lucia © ISCGM / Survey and Mapping Department, Ministry of Physical Development, St Lucia",
  },
  gmml20: {
    region: "mali",
    district: "ML",
    year: 2012,
    shape2d: true,
    roadLayer: "roadl_mli",
    settlementLayers: ["builtupp_mli"],
    credit: "Global Map of Mali © ISCGM/IGM",
  },
  gmmn10: {
    region: "mongolia",
    district: "MN",
    year: 2001,
    settlementLayers: ["builtupp"],
    credit:
      "Global Map of Mongolia ©ISCGM/ State Administration of Geodesy and Cartography Mongolia",
  },
  gmmu10: {
    region: "mauritius",
    district: "MU",
    year: 2009,
    settlementLayers: [],
    credit: "Global Map of Mauritius © ISCGM/ Ministry of Housing and Lands",
  },
  gmmz10: {
    region: "mozambique",
    district: "MZ",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Mozambique © ISCGM/CENACARTA",
  },
  gmne10: {
    region: "niger",
    district: "NE",
    year: 2007,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Niger © ISCGM/IGN.N",
  },
  gmni10: {
    region: "nicaragua",
    district: "NI",
    year: 2008,
    settlementLayers: [],
    credit: "Global Map of Nicaragua © ISCGM / INETER",
  },
  gmom10: {
    region: "oman",
    district: "OM",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Oman ©ISCGM/ Head of National Survey Authority, Oman",
  },
  gmpa10: {
    region: "panama",
    district: "PA",
    year: 2002,
    unclassifiedOverview: true,
    settlementLayers: [],
    credit: "Global Map of Panama © ISCGM / Instituto Geografico Nacional Tommy Guardia",
  },
  gmpg10: {
    region: "papua-new-guinea",
    district: "PG",
    year: 2008,
    unclassifiedOverview: true,
    settlementLayers: ["builtupp"],
    credit: "Global Map of Papua New Guinea © ISCGM/ National Mapping Bureau",
  },
  gmps10: {
    region: "palestine",
    district: "PS",
    year: 2008,
    settlementLayers: [],
    credit:
      "Global Map of Palestine © ISCGM / Palestinian National Authority, Ministry of Planning, Geographic Center and Technical Support",
  },
  gmsg10: {
    region: "singapore",
    district: "SG",
    year: 2007,
    settlementLayers: ["polbndp"],
    credit: "Global Map of Singapore ©ISCGM/ MINDEF Public Affairs, Singapore",
  },
  gmsn10: {
    region: "senegal",
    district: "SN",
    year: 2008,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Senegal © ISCGM/DTGC",
  },
  gmsv20: {
    region: "el-salvador",
    district: "SV",
    year: 2013,
    shape2d: true,
    roadLayer: "roadl_slv",
    settlementLayers: [],
    credit: "Global Map of El Salvador ©ISCGM / Centro Nacional de Registros, El Salvador",
  },
  gmsy10: {
    region: "syria",
    district: "SY",
    year: 2008,
    settlementLayers: ["mispopp"],
    credit: "Global Map of Syria ©ISCGM/ GORS",
  },
  gmsz10: {
    region: "eswatini",
    district: "SZ",
    year: 2004,
    settlementLayers: ["builtupp", "mispopp"],
    credit: "Global Map of Swaziland © ISCGM/Surveyor General's Department",
  },
  gmtg20: {
    region: "togo",
    district: "TG",
    year: 2014,
    shape2d: true,
    roadLayer: "roadl_tgo",
    settlementLayers: ["builtupp_tgo"],
    credit: "Global Map of Togo © ISCGM/Direction General of Cartography - DGC Togo",
  },
  gmvc10: {
    region: "saint-vincent",
    district: "VC",
    year: 2008,
    settlementLayers: ["mispopp"],
    credit: "Global Map of St. Vincent and the Grenadines © ISCGM/ Lands and Surveys Department",
  },
  gmws10: {
    region: "samoa",
    district: "WS",
    year: 2004,
    settlementLayers: ["mispopp"],
    credit:
      "Global Map of Samoa © ISCGM / The Ministry of Natural Resources and Environment, Samoa",
  },
  gmxk20: {
    region: "kosovo",
    district: "XK",
    year: 2011,
    shape2d: true,
    roadLayer: "roadl_rks",
    settlementLayers: ["builtupp_rks"],
    credit: "Global Map of Kosovo ©ISCGM/ Kosovo Cadastral Agency",
  },
  gmzm20: {
    region: "zambia",
    district: "ZM",
    year: 2012,
    shape2d: true,
    roadLayer: "roadl_zmb",
    settlementLayers: ["builtupp_zmb"],
    credit: "Global Map of Zambia © ISCGM/Survey Department, Zambia",
  },
  gmsainthelena20: {
    region: "saint-helena",
    district: "SH",
    year: 2013,
    shape2d: true,
    unclassifiedOverview: true,
    roadLayer: "roadl_shn",
    settlementLayers: [],
    credit:
      "Global Map of St Helena © ISCGM/The GIS Office, within the Property Division, St Helena",
  },
  gmzanzibar20: {
    region: "zanzibar",
    district: "ZN",
    year: 2013,
    shape2d: true,
    roadLayer: "roadl_znz",
    settlementLayers: ["builtupp_znz"],
    credit: "Global Map of Zanzibar © ISCGM/ Department of Surveys and Mapping, Zanzibar",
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
const wgs84NoPrj = japaneseExport || ("wgs84NoPrj" in edition && edition.wgs84NoPrj);
const shape2d = japaneseExport || release === "gmau10" || ("shape2d" in edition && edition.shape2d);
// Some pinned Global Map exports (GSI Japan, Survey of Bangladesh) omit .prj sidecars
// while declaring geographic WGS84 decimal degrees in their metadata.
const wgs84Prj =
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
      prj: wgs84NoPrj ? wgs84Prj : file("prj").toString("utf8"),
      cpg: release === "gmmd10" ? "ISO-8859-2" : null,
    },
    { accept, what: name, datums: ["WGS84"] },
  );
  if (result.crs.kind !== "geographic") throw new Error("Expected geographic coordinates");
  return result;
}

const roadLayer = "roadLayer" in edition ? edition.roadLayer : japaneseExport ? "transl" : "roadl";
const roads = layer(directory, roadLayer, shape2d ? [3] : [13]);
const roadFieldNames = roads.table.fields.map((f) => f.name);
const routeType = roadFieldNames.find((n) => n.toLowerCase() === "rtt") ?? "rtt";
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
    const places = layer(dir, name, shape2d ? [1] : [11]);
    const nameField =
      places.table.fields.find((f) => f.name.toLowerCase() === "nam")?.name ?? "nam";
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
const bytes = statSync(output).size;
const sha256 = createHash("sha256").update(readFileSync(output)).digest("hex");
writeFileSync(`${output}.json`, JSON.stringify({ bytes, sha256 }, null, 2) + "\n");
console.log(JSON.stringify({ release, output, bytes, sha256 }));
