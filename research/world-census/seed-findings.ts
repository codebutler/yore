/**
 * Writes a findings file for every entity, seeded from what earlier Atlas
 * surveys already established. It never touches a file that a researcher has
 * taken over: only files that are missing, or still `not-started`/`seeded`
 * with an empty `researchedBy`, are (re)written.
 *
 *   bun research/world-census/seed-findings.ts
 *
 * Seed sources:
 * - WS = docs/superpowers/specs/2026-11-24-atlas-world-sources.md (PR #2485,
 *   branch atlas-world-sources, commit 62f8ffca0), including its Soviet
 *   section. Its probes were dated 2026-11-24.
 * - The Canada/Mexico, CD-ROM catalogue and commercial-atlases branches had no
 *   commits when this seed ran (2026-11-24); regional agents fold them in once
 *   they land (PROTOCOL.md, "Seeds still to come").
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emptyFindings, validateFindings } from "./schema.ts";
import type { ChecklistKey, Entity, Findings, ManualItem, Search, Source } from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const FINDINGS = join(HERE, "findings");
const DATE = "2026-11-24";
const WS = "PR #2485 docs/superpowers/specs/2026-11-24-atlas-world-sources.md";
const entities = (
  JSON.parse(readFileSync(join(HERE, "entities.json"), "utf8")) as { entities: Entity[] }
).entities;
const byId = new Map(entities.map((e) => [e.id, e]));

type SourceIn = Omit<
  Source,
  "origin" | "languages" | "extent" | "routing" | "names" | "addressRanges"
> &
  Partial<Pick<Source, "languages" | "extent" | "routing" | "names" | "addressRanges">> & {
    section: string;
  };

function src(s: SourceIn): Source {
  const { section, ...rest } = s;
  return {
    extent: "national",
    routing: "unknown",
    names: "unknown",
    addressRanges: "unknown",
    languages: ["en"],
    ...rest,
    origin: { kind: "seed", ref: `${WS} ${section}` },
  };
}

interface Seed {
  sources: Source[];
  searches: Search[];
  manual: ManualItem[];
}
const seeds = new Map<string, Seed>();
function seedFor(id: string): Seed {
  if (!byId.has(id)) throw new Error(`seed for unknown entity ${id}`);
  let s = seeds.get(id);
  if (!s) seeds.set(id, (s = { sources: [], searches: [], manual: [] }));
  return s;
}
const add = (id: string, source: Source): void => void seedFor(id).sources.push(source);
const search = (
  id: string,
  q: Omit<Search, "date" | "language" | "origin"> & { language?: string; ref?: string },
): void => {
  const { ref, ...rest } = q;
  seedFor(id).searches.push({
    date: DATE,
    language: "en",
    ...rest,
    origin: { kind: "seed", ref: ref ?? WS },
  });
};
const manual = (id: string, m: ManualItem): void => void seedFor(id).manual.push(m);

const existsIn = (e: Entity, from: number, to: number): boolean => {
  const a = e.existence.from ? Number(e.existence.from.slice(0, 4)) : 0;
  const b = e.existence.to ? Number(e.existence.to.slice(0, 4)) : 9999;
  return a <= to && b >= from;
};

// ------------------------------------------------------------ world sources

for (const e of entities) {
  const soviet = ["365-SUN", "365-RUS"].includes(e.id);
  add(
    e.id,
    src({
      section: "§3 VMap0",
      id: "vmap0",
      globalId: "vmap0",
      name: "Vector Map Level 0 (VMap0), Edition 5",
      publisher: "US NIMA / NGA (from the Digital Chart of the World)",
      type: "open",
      category: "global",
      years: [{ from: 1975, to: 1990, basis: "content" }],
      detail: "roads",
      routing: "yes",
      names: "no",
      addressRanges: "no",
      format: "VPF (shapefile conversion on gis-lab)",
      datum: "WGS84",
      availability: {
        state: "downloadable",
        url: "https://gis-lab.info/data/vmap0/vmap0.7z",
        checked: DATE,
        method: "HEAD 200, 77,685,942 B",
      },
      licence: "US NGA public domain",
      evidence: [
        { url: "https://gis-lab.info/qa/vmap0-eng.html", note: "gis-lab VMap0 index page" },
      ],
      verified: false,
      caveats: [
        "Published 1997, but the content is DCW (1992) from Operational Navigation Charts drawn mainly 1960s–80s: label by source currency, c. 1975–1990.",
        "1:1M: road class only, no road names or numbers; place names on built-up areas. Edge–node topology.",
        "Coverage of this entity is assumed from the world extent, not checked; very small islands may be absent at 1:1M.",
        soviet
          ? "Built-up area names are Soviet and mid-1980s (LENINGRAD, SVERDLOVSK, GORKIY, and USTINOV, Izhevsk's name only 1984–87)."
          : "",
        "DIVA-GIS's per-country road and rail files (geodata.ucdavis.edu/diva/rds/<ISO3>_rds.zip) are this data cut by country.",
      ]
        .filter(Boolean)
        .join(" "),
    }),
  );

  if (e.cshapes.length) {
    const first = Number(e.cshapes[0]!.from.slice(0, 4));
    add(
      e.id,
      src({
        section: "§4 CShapes 2.0",
        id: "cshapes",
        globalId: "cshapes",
        name: "CShapes 2.0",
        publisher: "ETH Zürich, International Conflict Research",
        type: "historical",
        category: "global",
        years: [
          {
            from: Math.max(1980, first),
            to: e.existence.to ? Number(e.existence.to.slice(0, 4)) : 2007,
            basis: "content",
          },
        ],
        detail: "boundaries",
        routing: "no",
        names: "yes",
        addressRanges: "no",
        format: "GeoJSON",
        datum: "WGS84",
        availability: {
          state: "downloadable",
          url: "https://icr.ethz.ch/data/cshapes/CShapes-2.0.geojson",
          checked: DATE,
          method: "downloaded whole (26,344,671 B) for this census",
        },
        licence: "CC BY-NC-SA 4.0",
        evidence: [
          {
            url: "https://icr.ethz.ch/data/cshapes/",
            note: "CShapes data page; rows for this gwcode are in entities.json",
          },
        ],
        verified: true,
        caveats:
          "National outline and capital only, dated to the day. Its names and capitals are not always period-correct.",
      }),
    );
  }

  const checkedAmericas = e.region === "nam-car" || e.region === "latam";
  add(
    e.id,
    src({
      section: "§11–20 gROADS v1",
      id: "groads",
      globalId: "groads",
      name: "Global Roads Open Access Data Set (gROADS) v1",
      publisher: "CIESIN / ITOS (SEDAC)",
      type: "open",
      category: "global",
      years: [{ from: 1980, to: 2010, basis: "unknown" }],
      detail: "roads",
      routing: "yes",
      names: "unknown",
      addressRanges: "no",
      format: "shapefile / file geodatabase",
      datum: "WGS84",
      availability: {
        state: checkedAmericas ? "downloadable" : "unknown",
        url: checkedAmericas
          ? "https://web.archive.org/web/20140510094012id_/http://sedac.ciesin.columbia.edu/downloads/data/groads/groads-global-roads-open-access-v1/groads-v1-americas-shp.zip"
          : null,
        checked: checkedAmericas ? DATE : null,
        method: checkedAmericas
          ? "Wayback HEAD 200, 65 MB (Americas file)"
          : "none: Wayback CDX lists regional groads-v1-*-shp.zip files captured 2014-05-10, but which file covers this entity was not confirmed (the live SEDAC site needs an Earthdata login)",
      },
      licence: "CC BY 4.0",
      evidence: [
        {
          url: "https://sedac.ciesin.columbia.edu/data/set/groads-global-roads-open-access-v1",
          note: "SEDAC landing page (timed out on 2026-11-24); Wayback CDX lists the regional zips captured 2014-05-10",
        },
      ],
      verified: false,
      caveats:
        "Mixed vintages: DCW gap-filled with national data, about 1980–2010, so it has no single date. Which national source covers this entity is unknown.",
    }),
  );
}

// Eurostat GISCO: EU/EFTA administrative units 2001–2006.
const GISCO = [
  "305-AUT",
  "211-BEL",
  "352-CYP",
  "316-CZE",
  "260-DEU",
  "390-DNK",
  "366-EST",
  "230-ESP",
  "375-FIN",
  "220-FRA",
  "200-GBR",
  "350-GRC",
  "310-HUN",
  "205-IRL",
  "325-ITA",
  "368-LTU",
  "212-LUX",
  "367-LVA",
  "338-MLT",
  "210-NLD",
  "290-POL",
  "235-PRT",
  "380-SWE",
  "349-SVN",
  "317-SVK",
  "385-NOR",
  "225-CHE",
  "395-ISL",
  "223-LIE",
];
for (const id of GISCO) {
  add(
    id,
    src({
      section: "§11–20 GISCO",
      id: "gisco",
      globalId: "gisco",
      name: "Eurostat GISCO administrative units (communes, NUTS)",
      publisher: "Eurostat / EuroGeographics",
      type: "open",
      category: "global",
      years: [{ from: 2001, to: 2006, basis: "release" }],
      detail: "boundaries",
      routing: "no",
      names: "yes",
      addressRanges: "no",
      format: "shapefile / GeoJSON",
      datum: "ETRS89",
      availability: {
        state: "downloadable",
        url: "https://gisco-services.ec.europa.eu/distribution/v2/communes/datasets.json",
        checked: DATE,
        method: "datasets.json read (communes 2001, 2004, 2006; NUTS 2003, 2006)",
      },
      licence: "Eurostat: free with attribution (EuroGeographics for administrative units)",
      evidence: [
        {
          url: "https://gisco-services.ec.europa.eu/distribution/v2/nuts/datasets.json",
          note: "NUTS releases 2003 and 2006",
        },
      ],
      verified: false,
      caveats:
        "Communes 2001, 2004, 2006; NUTS 2003, 2006. Whether this entity's communes are in each release was not checked.",
    }),
  );
  search(id, {
    id: "egm-old",
    where: "data.geopf.fr resource EGM; mapsforeurope.org",
    query: "EuroGlobalMap releases before 2008",
    category: "global",
    result: "none",
    note: "geopf.fr holds only the 2022-01-31 release; mapsforeurope.org is a JavaScript shell (not verified). (WS, 'Looked for, not found')",
  });
}

// ISCGM Global Map releases established in WS §7 and the Soviet section.
const GLOBAL_MAP: [string, string, number, string, string][] = [
  [
    "705-KAZ",
    "gmkz10",
    2003,
    "v1.0, 2003-07-12",
    "4,272 road segments. Built-up names are Soviet-era (TSELINOGRAD, ALMA-ATA, SEMIPALATINSK): content looks VMap0-derived, not 2003.",
  ],
  [
    "703-KGZ",
    "gmkg10",
    2003,
    "v1.0, 2003-07-12 (v2.0 2016)",
    "1,731 road segments. Built from national paper topographic maps, supplemented by VMap0.",
  ],
  [
    "372-GEO",
    "gmge10",
    2008,
    "v1.0, 2008-01-18 (v2.1 2013)",
    "1,918 road segments. Post-Soviet names (TBILISI, BATUMI).",
  ],
  [
    "373-AZE",
    "gmaz10",
    2008,
    "v1.0, 2008-10-20 (v2.1 2012)",
    "3,829 road segments. Post-Soviet names (BAKU, GANJA).",
  ],
  [
    "367-LVA",
    "gmlv10",
    2006,
    "v1.0, 2006-08-22 (v2.0 2012)",
    "4,845 road segments. 1:500k accuracy, generalised from a 1:200k digital map.",
  ],
  [
    "359-MDA",
    "gmmd10",
    2008,
    "v1.0, 2008-06-03",
    "316 road segments. Names Chisinau, Balti, Tighina, Bender.",
  ],
  [
    "355-BGR",
    "gmbg10",
    2009,
    "v1.0, 2009-12-25 (gmbg20 2010 is raster only)",
    "246 road segments. From 1:50k topographic source.",
  ],
  [
    "360-ROU",
    "gmro10",
    2008,
    "v1.0, 2008-02-18 (v2.0 2013)",
    "5,658 road segments (v2: 4,827). From a 1:500k national dataset.",
  ],
  [
    "343-MKD",
    "gmmk10",
    2006,
    "v1.0, 2006-03-08 (v2.0 2011)",
    "Layers roadl, railrdl, builtupa/p, polbnda/l and more.",
  ],
  [
    "340-SRB",
    "gmrs20",
    2013,
    "v2.0, 2013-05-07 (no v1)",
    "1,683 road segments; v2 layer names (raill, rstatp).",
  ],
  [
    "x-XKX",
    "gmxk20",
    2011,
    "v2.0, 2011-08-19 (no v1)",
    "v2 layers roadl, raill, builtupa/p, polbnda/l.",
  ],
];
for (const [id, repo, year, release, note] of GLOBAL_MAP) {
  add(
    id,
    src({
      section: "§7 and §'Before and after the Soviet Union' 1",
      id: "global-map",
      globalId: "global-map",
      name: `ISCGM Global Map ${repo}`,
      publisher: "ISCGM / national mapping agency",
      type: "open",
      category: "global",
      years: [{ from: year, to: year, basis: "release" }],
      detail: "roads",
      routing: "yes",
      names: "no",
      addressRanges: "no",
      format: "shapefile (1:1M)",
      datum: "WGS84",
      availability: {
        state: "downloadable",
        url: `https://github.com/globalmaps/${repo}`,
        checked: DATE,
        method: "GitHub contents listing; roadl.dbf range-read",
      },
      licence: "the country's own (see the repository README)",
      evidence: [
        {
          url: "https://raw.githubusercontent.com/globalmaps/metadata/master/metadata.csv",
          note: `release ${release}`,
        },
      ],
      verified: true,
      caveats: `${note} Road class codes only (rtt, med, rst…), no road names; names are on built-up areas. The release date is not the content date.`,
    }),
  );
}
for (const id of [
  "365-RUS",
  "369-UKR",
  "370-BLR",
  "366-EST",
  "368-LTU",
  "371-ARM",
  "704-UZB",
  "701-TKM",
  "702-TJK",
  "290-POL",
  "260-DEU",
  "316-CZE",
  "317-SVK",
  "310-HUN",
  "344-HRV",
  "349-SVN",
  "346-BIH",
  "341-MNE",
]) {
  search(id, {
    id: "global-map-none",
    where: "github.com/globalmaps REPOS.md and metadata.csv",
    query: `Global Map release for ${byId.get(id)!.name}`,
    category: "global",
    result: "none",
    note: "No national Global Map release (WS, Soviet section 1). EU members are covered only by EuroGlobalMap, whose old releases are not open.",
  });
}
search("339-ALB", {
  id: "global-map-none",
  where: "github.com/globalmaps",
  query: "gmal20",
  category: "global",
  result: "none",
  note: "metadata.csv lists gmal20 v2.0 (2016-07-14) but the repository returns 404 (WS, Soviet section 1).",
});

// VMap1 public libraries (gis-lab), east of 45°E only.
for (const [id, extent] of [
  [
    "365-RUS",
    "Siberia, the Urals, the Arctic and the Far East (libraries east of 45°E); nothing over European Russia",
  ],
  [
    "365-SUN",
    "the Soviet Union's territory east of 45°E (Siberia, Urals, Arctic, Far East, Central Asia)",
  ],
  ["705-KAZ", "36–54°N, 45–80°E libraries"],
  ["704-UZB", "36–54°N, 45–80°E libraries"],
  ["701-TKM", "36–54°N, 45–80°E libraries"],
  ["702-TJK", "36–54°N, 45–80°E libraries"],
  ["703-KGZ", "36–54°N, 45–80°E libraries"],
] as const) {
  add(
    id,
    src({
      section: "§'Before and after the Soviet Union' 2",
      id: "vmap1",
      globalId: "vmap1",
      name: "Vector Map Level 1 (VMap1), public libraries",
      publisher: "US NIMA / NGA",
      type: "open",
      category: "global",
      years: [{ from: 1980, to: 1999, basis: "unknown" }],
      detail: "roads",
      extent: "partial",
      extentNote: extent,
      routing: "yes",
      names: "unknown",
      addressRanges: "no",
      format: "VPF (gis-lab mirror, 56 libraries, e.g. v1001.7z 26 MB)",
      datum: "WGS84 (Pulkovo-1942 copies for Russia)",
      availability: {
        state: "downloadable",
        url: "https://gis-lab.info/qa/vmap1.html",
        checked: DATE,
        method: "vmap1-avail-bounds.zip read (56 library extents)",
      },
      licence: "US NGA public domain",
      evidence: [
        {
          url: "https://gis-lab.info/qa/vmap1.html",
          note: "gis-lab VMap1 page and availability bounds",
        },
      ],
      verified: false,
      caveats:
        "1:250k. The content date of the libraries was not established; the years here are a placeholder for 'late Soviet to 1990s' and must be confirmed.",
    }),
  );
}

// ------------------------------------------------------------ national seeds

add(
  "210-NLD",
  src({
    section: "§1 NWB-Wegen",
    id: "nwb-wegen",
    name: "Nationaal Wegenbestand (NWB-Wegen)",
    publisher: "Rijkswaterstaat",
    type: "open",
    category: "nma",
    years: [
      { from: 1982, to: 1996, basis: "retro-filter" },
      { from: 1997, to: 2007, basis: "content" },
    ],
    detail: "street",
    routing: "yes",
    names: "yes",
    addressRanges: "yes",
    format: "shapefile, geopackage",
    datum: "RD New (Amersfoort / Bessel)",
    availability: {
      state: "downloadable",
      url: "https://downloads.rijkswaterstaatdata.nl/nwb-wegen/geogegevens/shapefile/Nederland_totaal/",
      checked: DATE,
      method: "directory listing + DBF range-read",
    },
    licence: "CC0 (per product info; licence text not read)",
    evidence: [
      {
        url: "https://downloads.rijkswaterstaatdata.nl/nwb-wegen/geogegevens/shapefile/Nederland_totaal/01-01-1982/Wegvakken/",
        note: "1982 folder: 401,161 segments; WVK_BEGDAT all 1982 (floor), BRONJAAR 1994–95",
      },
    ],
    languages: ["nl", "en"],
    verified: true,
    caveats:
      "One folder per 1 January 1982–2026, produced 2020–23 as retro-filters of the current database. Treat ≈1997 on as genuine; 1982–1996 is the mid-1990s network less later additions. About half the segments carry house-number ranges.",
  }),
);

add(
  "220-FRA",
  src({
    section: "§2 BD TOPO Histo",
    id: "bdtopo-histo",
    name: "BD TOPO Histo",
    publisher: "IGN",
    type: "open",
    category: "nma",
    years: [{ from: 1993, to: 2007, basis: "release" }],
    detail: "street",
    extent: "partial",
    extentNote:
      "per département by production year: FXX files 1993–96 and each year 1994–2002, then 102 départements in 2002–2009 batches; probably only the départements completed each year",
    routing: "unknown",
    names: "yes",
    addressRanges: "unknown",
    format: "shapefile in 7z",
    datum: "Lambert-93",
    availability: {
      state: "downloadable",
      url: "https://data.geopf.fr/telechargement/resource/BDTOPOHisto",
      checked: DATE,
      method: "catalogue (264 resources) + HEAD 200, 888 MB (1993–96 FXX)",
    },
    licence: "Etalab Licence Ouverte 2.0",
    evidence: [
      {
        url: "https://data.geopf.fr/telechargement/resource/BDTOPOHisto",
        note: "264 resources over 27 catalogue pages",
      },
    ],
    languages: ["fr", "en"],
    verified: true,
    caveats:
      "1:10,000-class; street names and address bounds per side by IGN's v2 spec, not sampled. Coverage per year must be mapped before relying on it.",
  }),
);
add(
  "220-FRA",
  src({
    section: "§5 ROUTE 500",
    id: "route500",
    name: "ROUTE 500",
    publisher: "IGN",
    type: "open",
    category: "nma",
    years: [
      { from: 1999, to: 2001, basis: "release" },
      { from: 2003, to: 2003, basis: "release" },
      { from: 2006, to: 2007, basis: "release" },
    ],
    detail: "roads",
    routing: "yes",
    names: "no",
    addressRanges: "no",
    format: "shapefile in 7z",
    datum: "Lambert-93",
    availability: {
      state: "downloadable",
      url: "https://data.geopf.fr/telechargement/resource/ROUTE500",
      checked: DATE,
      method: "HEAD 200, 73,024,166 B (1999)",
    },
    licence: "Etalab Licence Ouverte 2.0",
    evidence: [
      {
        url: "https://data.geopf.fr/telechargement/resource/ROUTE500",
        note: "editions 1999, 2000, 2001, 2003, 2006, 2007 in range",
      },
    ],
    languages: ["fr", "en"],
    verified: true,
    caveats:
      "About 500,000 km of classified roads (autoroutes to departmental) as a routable node–edge network with road numbers, plus rail and communes.",
  }),
);
add(
  "220-FRA",
  src({
    section: "§5 GEOFLA",
    id: "geofla",
    name: "GEOFLA communes",
    publisher: "IGN",
    type: "open",
    category: "nma",
    years: [{ from: 1997, to: 2007, basis: "release" }],
    detail: "boundaries",
    routing: "no",
    names: "yes",
    addressRanges: "no",
    format: "shapefile in 7z",
    datum: "Lambert-93",
    availability: {
      state: "downloadable",
      url: "https://data.geopf.fr/telechargement/resource/GEOFLA",
      checked: DATE,
      method: "catalogue listing",
    },
    licence: "Etalab Licence Ouverte 2.0",
    evidence: [
      { url: "https://data.geopf.fr/telechargement/resource/GEOFLA", note: "every year 1997–2015" },
    ],
    languages: ["fr", "en"],
    verified: true,
  }),
);
search("220-FRA", {
  id: "bdcarto-old",
  where: "data.geopf.fr",
  query: "BD CARTO, ROUTE 120 archives",
  category: "nma",
  result: "none",
  note: "BD CARTO goes back only to 2021; ROUTE 120 returned 404 (WS §5).",
});

for (const [id, years, note] of [
  ["66-MTQ", [1995, 2001], "Martinique 1995 and 2001"],
  ["585-REU", [2002], "Réunion 2002"],
] as const) {
  add(
    id,
    src({
      section: "§2 BD TOPO Histo",
      id: "bdtopo-histo",
      name: "BD TOPO Histo (overseas)",
      publisher: "IGN",
      type: "open",
      category: "nma",
      years: years.map((y) => ({ from: y, to: y, basis: "release" as const })),
      detail: "street",
      routing: "unknown",
      names: "yes",
      addressRanges: "unknown",
      format: "shapefile in 7z",
      datum: "RGAF09 / RGR92 UTM",
      availability: {
        state: "downloadable",
        url: "https://data.geopf.fr/telechargement/resource/BDTOPOHisto",
        checked: DATE,
        method: "catalogue listing",
      },
      licence: "Etalab Licence Ouverte 2.0",
      evidence: [{ url: "https://data.geopf.fr/telechargement/resource/BDTOPOHisto", note }],
      languages: ["fr", "en"],
      verified: false,
      caveats: "Listed in the catalogue; files not HEADed individually.",
    }),
  );
}

// Japan
const MLIT = "https://nlftp.mlit.go.jp/ksj/gml/datalist/";
add(
  "740-JPN",
  src({
    section: "§6 国土数値情報 N03",
    id: "ksj-n03",
    name: "国土数値情報 行政区域 (N03)",
    publisher: "MLIT",
    type: "open",
    category: "nma",
    years: [
      { from: 1980, to: 1980, basis: "content" },
      { from: 1985, to: 1985, basis: "content" },
      { from: 1995, to: 1995, basis: "content" },
      { from: 2000, to: 2000, basis: "content" },
      { from: 2005, to: 2007, basis: "content" },
    ],
    detail: "boundaries",
    routing: "no",
    names: "yes",
    addressRanges: "no",
    format: "GML / shapefile in zip",
    datum: "JGD2000 / JGD2011",
    availability: {
      state: "downloadable",
      url: `${MLIT}KsjTmplt-N03-2026.html`,
      checked: DATE,
      method: "HEAD 200 (N03 1920 Tokyo 1.9 MB)",
    },
    licence: "per dataset; mostly CC BY 4.0 compatible",
    evidence: [
      {
        url: `${MLIT}KsjTmplt-N03-2026.html`,
        note: "boundaries 1920, 1950…1985, 1995, 2000, 2005–2023, per prefecture",
      },
    ],
    languages: ["ja", "en"],
    verified: true,
  }),
);
add(
  "740-JPN",
  src({
    section: "§6 国土数値情報 N06",
    id: "ksj-n06",
    name: "国土数値情報 高速道路時系列 (N06)",
    publisher: "MLIT",
    type: "open",
    category: "nma",
    years: [{ from: 1980, to: 2007, basis: "content" }],
    detail: "roads",
    extent: "partial",
    extentNote: "expressways only, with opening years",
    routing: "yes",
    names: "yes",
    addressRanges: "no",
    format: "GML / shapefile in zip",
    datum: "JGD2011",
    availability: {
      state: "downloadable",
      url: `${MLIT}KsjTmplt-N06-2025.html`,
      checked: DATE,
      method: "page read",
    },
    licence: "per dataset; mostly CC BY 4.0 compatible",
    evidence: [
      { url: `${MLIT}KsjTmplt-N06-2025.html`, note: "expressway time series, releases 2011–2025" },
    ],
    languages: ["ja", "en"],
    verified: false,
    caveats:
      "The first year of the time series was not read; 1980 is assumed from 'time series' and must be confirmed.",
  }),
);
add(
  "740-JPN",
  src({
    section: "§6 国土数値情報 N05",
    id: "ksj-n05",
    name: "国土数値情報 鉄道時系列 (N05)",
    publisher: "MLIT",
    type: "open",
    category: "historical-gis",
    years: [{ from: 1980, to: 2007, basis: "content" }],
    detail: "none",
    routing: "no",
    names: "yes",
    addressRanges: "no",
    format: "GML / shapefile in zip",
    datum: "JGD2011",
    availability: {
      state: "downloadable",
      url: "https://nlftp.mlit.go.jp/ksj/gml/data/N05/N05-22/N05-22_GML.zip",
      checked: DATE,
      method: "HEAD 200, 32,008,472 B",
    },
    licence: "per dataset; mostly CC BY 4.0 compatible",
    evidence: [
      {
        url: `${MLIT}KsjTmplt-N05-2025.html`,
        note: "every passenger line and station from 1 Jan 1950, with opening and closing years",
      },
    ],
    languages: ["ja", "en"],
    verified: true,
    caveats: "Railways and stations only (detail 'none' = no roads).",
  }),
);
search("740-JPN", {
  id: "gsi-suuchi",
  where: "GSI 基盤地図情報 / 数値地図",
  query: "数値地図 道路 archive",
  language: "ja",
  category: "nma",
  result: "blocked",
  note: "Fundamental geospatial data needs a login; older numeric maps were paid CD-ROMs (WS, 'Looked for, not found').",
});

// Germany
add(
  "260-DEU",
  src({
    section: "§9 BKG VG250",
    id: "vg250",
    name: "VG250 (Verwaltungsgebiete 1:250 000), 31 December editions",
    publisher: "BKG",
    type: "open",
    category: "nma",
    years: [{ from: 1997, to: 2007, basis: "content" }],
    detail: "boundaries",
    routing: "no",
    names: "yes",
    addressRanges: "no",
    format: "shapefile",
    datum: "several projections per edition",
    availability: {
      state: "downloadable",
      url: "https://daten.gdz.bkg.bund.de/produkte/vg/vg250_ebenen_1231/",
      checked: DATE,
      method: "directory listing (1997–2025)",
    },
    licence: "dl-de/by-2-0",
    evidence: [
      {
        url: "https://daten.gdz.bkg.bund.de/produkte/vg/vg250_ebenen_1231/1997/",
        note: "1997 edition, about 40 MB per projection",
      },
    ],
    languages: ["de", "en"],
    verified: true,
  }),
);
add(
  "260-DEU",
  src({
    section: "§9 BKG DLM250",
    id: "dlm250",
    name: "DLM250 (Digitales Landschaftsmodell 1:250 000)",
    publisher: "BKG",
    type: "open",
    category: "nma",
    years: [{ from: 2007, to: 2007, basis: "release" }],
    detail: "roads",
    routing: "yes",
    names: "yes",
    addressRanges: "no",
    format: "shapefile",
    datum: "UTM32 / ETRS89",
    availability: {
      state: "downloadable",
      url: "https://daten.gdz.bkg.bund.de/produkte/dlm/dlm250/2007/",
      checked: DATE,
      method: "directory listing (2007: 232–241 MB)",
    },
    licence: "dl-de/by-2-0",
    evidence: [{ url: "https://daten.gdz.bkg.bund.de/produkte/dlm/dlm250/", note: "2007–2025" }],
    languages: ["de", "en"],
    verified: true,
    caveats: "Roads with numbers; the first open national roads (2007).",
  }),
);
for (const id of ["260-DEU", "265-DDR", "260-FRG"]) {
  add(
    id,
    src({
      section: "§9 VG-Hist",
      id: "vg-hist",
      name: "VG-Hist (historical administrative boundaries)",
      publisher: "BKG",
      type: "historical",
      category: "nma",
      years: [{ from: 1990, to: 2007, basis: "unknown" }],
      detail: "boundaries",
      routing: "no",
      names: "yes",
      addressRanges: "no",
      format: "shapefile in zip (jahresscheiben 136–143 MB, zeitscheiben ≈600 MB)",
      datum: "unknown",
      availability: {
        state: "downloadable",
        url: "https://daten.gdz.bkg.bund.de/produkte/vg/vg-hist/2026/",
        checked: DATE,
        method: "directory listing",
      },
      licence: "dl-de/by-2-0",
      evidence: [
        {
          url: "https://daten.gdz.bkg.bund.de/produkte/vg/vg-hist/2026/",
          note: "documentation calls it a reunification-era edition",
        },
      ],
      languages: ["de", "en"],
      verified: false,
      caveats:
        "The first year was not confirmed; 1990 is a placeholder. Whether it covers the GDR before 3 October 1990 is unknown.",
    }),
  );
}

// Australia
add(
  "900-AUS",
  src({
    section: "§10 GEODATA TOPO 250K",
    id: "topo250k-s3",
    name: "GEODATA TOPO 250K Series 3",
    publisher: "Geoscience Australia",
    type: "open",
    category: "nma",
    years: [{ from: 2006, to: 2006, basis: "release" }],
    detail: "roads",
    extent: "partial",
    extentNote: "mainland only, no Tasmania",
    routing: "yes",
    names: "yes",
    addressRanges: "no",
    format: "shapefile",
    datum: "GDA94",
    availability: {
      state: "manual",
      url: "https://d28rz98at9flks.cloudfront.net/64058/64058.zip",
      checked: DATE,
      method: "HEAD 200, 1,094,062,052 B",
    },
    licence: "CC BY 4.0 (GA default; not confirmed for this record)",
    evidence: [
      {
        url: "https://ecat.ga.gov.au/geonetwork/srv/eng/catalog.search#/metadata/a05f7892-ecbd-7506-e044-00144fdd4fa6",
        note: "eCat record; released 26 June 2006",
      },
    ],
    verified: true,
  }),
);
manual("900-AUS", {
  source: "topo250k-s3",
  url: "https://d28rz98at9flks.cloudfront.net/64058/64058.zip",
  reason: "robots",
  note: "The CloudFront host's robots.txt disallows / for every agent; download by hand (1.09 GB).",
});
search("900-AUS", {
  id: "topo250k-s12",
  where: "Geoscience Australia eCat; web search",
  query: "GEODATA TOPO 250K Series 1 / Series 2, GEODATA TOPO 2.5M",
  category: "nma",
  result: "none",
  note: "Series 1 (≈1994) and Series 2 (2003) not found online (WS §10).",
});
search("900-AUS", {
  id: "global-map-au",
  where: "GA catalogue 48006",
  query: "Global Map Australia",
  category: "global",
  result: "blocked",
  note: "CloudFront zip returned 403 (WS §7).",
});

// Brazil
add(
  "140-BRA",
  src({
    section: "§11–20 IBGE",
    id: "ibge-malhas",
    name: "IBGE malhas municipais / evolução da divisão territorial",
    publisher: "IBGE",
    type: "open",
    category: "statistics",
    years: [
      { from: 1980, to: 1980, basis: "content" },
      { from: 1991, to: 1991, basis: "content" },
      { from: 2000, to: 2001, basis: "content" },
      { from: 2005, to: 2005, basis: "content" },
      { from: 2007, to: 2007, basis: "content" },
    ],
    detail: "boundaries",
    routing: "no",
    names: "yes",
    addressRanges: "no",
    format: "shapefile",
    datum: "SIRGAS 2000 / SAD69 (per year, not read)",
    availability: {
      state: "downloadable",
      url: "https://geoftp.ibge.gov.br/organizacao_do_territorio/malhas_territoriais/malhas_municipais/",
      checked: DATE,
      method: "directory listing",
    },
    licence: "public ('Todos os arquivos aqui disponíveis são públicos')",
    evidence: [
      {
        url: "https://geoftp.ibge.gov.br/organizacao_do_territorio/estrutura_territorial/evolucao_da_divisao_territorial_do_brasil/evolucao_da_divisao_territorial_do_brasil_1872_2010/municipios_1872_1991/divisao_territorial_1872_1991/",
        note: "1872–1991 municipal divisions",
      },
    ],
    languages: ["pt", "en"],
    verified: true,
  }),
);
search("140-BRA", {
  id: "ibge-roads",
  where: "geoftp.ibge.gov.br",
  query: "BC250 / BCIM base cartográfica",
  language: "pt",
  category: "nma",
  result: "none",
  note: "BC250 starts 2013 and BCIM 2010: no national roads before (WS §11–20).",
});

// Canada
add(
  "20-CAN",
  src({
    section: "§11–20 NRCan",
    id: "ntdb",
    name: "National Topographic Data Base (NTDB) 1:50k / 1:250k",
    publisher: "Natural Resources Canada",
    type: "open",
    category: "nma",
    years: [{ from: 1980, to: 2007, basis: "release" }],
    detail: "roads",
    extent: "partial",
    extentNote: "tiles with their own edition dates; national coverage per edition unverified",
    routing: "unknown",
    names: "unknown",
    addressRanges: "no",
    format: "shapefile tiles",
    datum: "NAD83",
    availability: {
      state: "manual",
      url: "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/",
      checked: DATE,
      method: "listing read once; the tile listing timed out after 110 s",
    },
    licence: "OGL-Canada",
    evidence: [
      {
        url: "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/",
        note: "50k_shp_{en,fr}, 250k_shp_{en,fr}",
      },
    ],
    languages: ["en", "fr"],
    verified: false,
    caveats:
      "Per-tile edition dates (1980s–2000s) unverified; 1:50k is near street level in towns.",
  }),
);
manual("20-CAN", {
  source: "ntdb",
  url: "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/",
  reason: "robots",
  note: "robots.txt disallows /pub; fetch by hand or through open.canada.ca.",
});
search("20-CAN", {
  id: "statcan-rnf",
  where: "Statistics Canada catalogue",
  query: "Road Network File 2006 (archived), 2001 skeletal RNF",
  category: "statistics",
  result: "blocked",
  note: "Catalogue pages behind a Cloudflare JavaScript challenge for scripted clients; a browser may pass (WS, 'Looked for').",
});
search("20-CAN", {
  id: "statcan-snf",
  where: "open web; ODESI; Scholars GeoPortal",
  query: "Canadian Street Network Files 1991 / 1996",
  category: "academic",
  result: "blocked",
  note: "Not found as open downloads; university portals need a login.",
});
search("20-CAN", {
  id: "nrn-history",
  where: "ftp.maps.canada.ca geobase_nrn_rrn",
  query: "National Road Network historical editions",
  category: "nma",
  result: "none",
  note: "Only the current (2019) files are on the FTP.",
});

// United Kingdom
for (const [id, query, note] of [
  [
    "os-meridian",
    "OS Meridian 2, Strategi, old Boundary-Line",
    "Withdrawn (Meridian 2 March 2017, Strategi removed December 2022); old releases only on Digimap (login). Wayback CDX shows page assets, not zips.",
  ],
  [
    "os-addresspoint",
    "OS Address-Point, OSCAR (old releases)",
    "Commercial; no open copies found.",
  ],
] as const) {
  search("200-GBR", {
    id,
    where: "Ordnance Survey Data Hub; Wayback CDX; Digimap",
    query,
    category: "nma",
    result: id === "os-meridian" ? "blocked" : "none",
    note,
  });
}
search("200-GBR", {
  id: "campop",
  where: "CAMPOP project pages; UK ReShare",
  query: "time-dynamic rail 1807–1994, turnpikes, waterways",
  category: "historical-gis",
  result: "blocked",
  note: "No download links on the project pages; ReShare snapshots are mostly 'safeguarded' (login). The open 1851 rail lines predate the range.",
});

// Spain
add(
  "230-ESP",
  src({
    section: "§11–20 Railways of Spain",
    id: "cora-rail",
    name: "Railways of Spain GIS (1848–2023)",
    publisher: "Universitat de Lleida (CORA)",
    type: "historical",
    category: "historical-gis",
    years: [{ from: 1980, to: 2007, basis: "content" }],
    detail: "none",
    routing: "no",
    names: "yes",
    addressRanges: "no",
    format: "unknown",
    datum: null,
    availability: {
      state: "unknown",
      url: "https://doi.org/10.34810/data917",
      checked: DATE,
      method: "landing page 200; files not listed (Dataverse API JSON did not parse)",
    },
    licence: "CC BY 4.0 (per B2FIND)",
    evidence: [
      {
        url: "https://doi.org/10.34810/data917",
        note: "lines and stations, dated, with electrification and double track",
      },
    ],
    languages: ["es", "en"],
    verified: false,
    caveats: "Railways only (detail 'none' = no roads).",
  }),
);

// Czech Republic
add(
  "316-CZE",
  src({
    section: "§'Before and after the Soviet Union' 2",
    id: "arccr500",
    name: "ArcČR 500 v2.0",
    publisher: "ARCDATA PRAHA",
    type: "commercial",
    category: "commercial",
    years: [{ from: 1996, to: 1996, basis: "content" }],
    detail: "roads",
    routing: "unknown",
    names: "unknown",
    addressRanges: "no",
    format: "unknown",
    datum: null,
    availability: {
      state: "unknown",
      url: null,
      checked: null,
      method: "none: named in WS as a licensed product (2003 release, 1996 base)",
    },
    licence: "licensed, not free",
    evidence: [{ url: "https://www.arcdata.cz/", note: "publisher (not opened in WS)" }],
    languages: ["en"],
    verified: false,
  }),
);
for (const id of ["290-POL", "316-CZE", "317-SVK", "310-HUN", "349-SVN", "366-EST", "368-LTU"]) {
  search(id, {
    id: "nma-archive",
    where: "national mapping agency sites (summary in WS)",
    query: "open archived national roads before 2008",
    category: "nma",
    result: "none",
    note: "No open archived national roads found (WS, Soviet section 2). GUGiK (Poland) has no open archive.",
  });
}

// China
add(
  "710-CHN",
  src({
    section: "§11–20 CHGIS",
    id: "dcw-china",
    name: "DCW Datasets for China",
    publisher: "Harvard Dataverse (doi:10.7910/DVN/25413)",
    type: "open",
    category: "academic",
    years: [{ from: 1975, to: 1990, basis: "content" }],
    detail: "roads",
    routing: "unknown",
    names: "unknown",
    addressRanges: "no",
    format: "unknown",
    datum: null,
    availability: {
      state: "unknown",
      url: "https://doi.org/10.7910/DVN/25413",
      checked: null,
      method: "none: named in WS, not opened",
    },
    licence: null,
    evidence: [
      {
        url: "https://doi.org/10.7910/DVN/25413",
        note: "Digital Chart of the World layers cut for China",
      },
    ],
    languages: ["en"],
    verified: false,
    caveats: "Probably the same content as VMap0 for China.",
  }),
);
search("710-CHN", {
  id: "chgis",
  where: "Harvard Dataverse CHGIS V6",
  query: "CHGIS time series",
  category: "historical-gis",
  result: "none",
  note: "CHGIS V6 covers 222 BCE–1911 only: nothing in 1980–2007.",
});

// Mexico, New Zealand
search("70-MEX", {
  id: "inegi",
  where: "inegi.org.mx",
  query: "Marco Geoestadístico 1995/2000/2005, Red de Carreteras 2000",
  language: "es",
  category: "statistics",
  result: "blocked",
  note: "JavaScript app; a guessed product zip returned an HTML soft 404 (WS, 'Looked for'). Global Map gmmx10 exists (not seeded: release date not recorded).",
});
search("920-NZL", {
  id: "linz",
  where: "data.linz.govt.nz",
  query: "LINZ topographic / road data archive",
  category: "nma",
  result: "blocked",
  note: "Downloads need an account; only the home page was HEADed (WS, 'Looked for').",
});

// Name sources for the former USSR (not map data, recorded as searches).
search("365-SUN", {
  id: "renames-wikidata",
  where: "dumps.wikimedia.org latest-all.json.gz (first 50 MB)",
  query: "P1448 official names with P580/P582 dates",
  category: "academic",
  result: "none",
  note: "Not map data: the dated source for renames (Leningrad → Saint Petersburg). 94 dated former names in a 2,753-located-entity sample. GeoNames alternateNamesV2 also dates names but its robots.txt disallows everything (download by hand).",
});

// ------------------------------------------------------------ commercial atlases (atlas-commercial-atlases)

const CA =
  "branch atlas-commercial-atlases docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md (commit dd505f700)";
const IA = (id: string): string => `https://archive.org/details/${id}`;
interface Disc {
  entities: string[];
  id: string;
  name: string;
  publisher: string;
  years: Source["years"];
  detail: Source["detail"];
  extent?: Source["extent"];
  extentNote?: string;
  item: string | null;
  section: string;
  supplier: string;
  caveats?: string;
}
const MAPPOINT_EU16 = [
  "305-AUT",
  "211-BEL",
  "390-DNK",
  "375-FIN",
  "220-FRA",
  "260-DEU",
  "350-GRC",
  "325-ITA",
  "212-LUX",
  "210-NLD",
  "385-NOR",
  "235-PRT",
  "230-ESP",
  "380-SWE",
  "225-CHE",
  "200-GBR",
];
const DISCS: Disc[] = [
  {
    entities: MAPPOINT_EU16,
    id: "mappoint-eu-2006",
    name: "Microsoft MapPoint 2006 Europe",
    publisher: "Microsoft",
    years: [{ from: 2005, to: 2005, basis: "content" }],
    detail: "street",
    item: null,
    section: "§1 (NAS)",
    supplier: "NAVTEQ 2005; Ordnance Survey for GB",
    caveats:
      "Streets in 16 countries, named by GeoStCountryData streams; data tag EU.ZE.CD.0905. Owner's NAS copy; the Archive's microsoft-map-point-2006 item does not state its coverage. Undecoded .mad format (Microsoft map engine).",
  },
  {
    entities: ["2-USA"],
    id: "automap-streets",
    name: "Microsoft Automap Streets / Streets Plus / Expedia Streets 98",
    publisher: "Microsoft",
    years: [{ from: 1995, to: 1997, basis: "release" }],
    detail: "street",
    item: "microsoft-automap-streets-1995-microsoft-2-cd-set",
    section: "§1, §2.1",
    supplier: "not stated",
    caveats:
      "1995 (Archive), 1997 Ed. = SEUSS5 (file 1996-08), Expedia Streets 98 (file 1997-06). MOBB 2.0/3.0 .mad containers.",
  },
  {
    entities: ["2-USA"],
    id: "streets-and-trips",
    name: "Microsoft (Expedia) Streets & Trips 2000–2006",
    publisher: "Microsoft",
    years: [{ from: 1999, to: 2005, basis: "release" }],
    detail: "street",
    item: "microsoft-streets-trips-2005",
    section: "§1, §2.1",
    supplier: "GDT 2003 and NAVTEQ 2004 (2005 edition)",
    caveats: "One disc per year on the Archive (identifiers in the survey).",
  },
  {
    entities: ["20-CAN"],
    id: "streets-and-trips",
    name: "Microsoft Streets & Trips 2005 / 2007 (Canada)",
    publisher: "Microsoft",
    years: [
      { from: 2004, to: 2004, basis: "content" },
      { from: 2006, to: 2006, basis: "content" },
    ],
    detail: "street",
    item: "microsoft-streets-trips-2005",
    section: "§1",
    supplier: "GDT 2003, NAVTEQ 2004; NAVTEQ and Tele Atlas NA 2005",
    caveats:
      "Canada (GeoID 0x27) on the US discs from the 2005 edition (data 2004-05) and 2007 (data 2006-02).",
  },
  {
    entities: ["6-PRI"],
    id: "streets-and-trips",
    name: "Microsoft Streets & Trips 2007 (Puerto Rico)",
    publisher: "Microsoft",
    years: [{ from: 2006, to: 2006, basis: "content" }],
    detail: "street",
    item: null,
    section: "§1",
    supplier: "NAVTEQ, Tele Atlas NA 2005",
    caveats:
      "Puerto Rico (GeoID 0xca) from the 2007 edition (data tag NA.US.CD.1102, 2006-02). NAS copy; Archive identifier for 2007 not listed in the survey.",
  },
  {
    entities: ["2-USA"],
    id: "delorme-sa-usa",
    name: "DeLorme Street Atlas USA 1.0–2007",
    publisher: "DeLorme",
    years: [
      { from: 1991, to: 1991, basis: "release" },
      { from: 1993, to: 1993, basis: "release" },
      { from: 1995, to: 1998, basis: "release" },
      { from: 2000, to: 2007, basis: "release" },
    ],
    detail: "street",
    item: "DeLORME_Street_Atlas_USA_DeLorme_Publishing_1991",
    section: "§2.2",
    supplier: "DeLorme (TIGER-derived)",
  },
  {
    entities: ["2-USA"],
    id: "rand-streetfinder",
    name: "Rand McNally StreetFinder 1996–2002",
    publisher: "Rand McNally",
    years: [{ from: 1995, to: 2001, basis: "release" }],
    detail: "street",
    item: "StreetFinder1996",
    section: "§2.3",
    supplier: "not checked",
  },
  {
    entities: ["210-NLD"],
    id: "citydisc-nl",
    name: "CityDisc Nederland",
    publisher: "not checked",
    years: [{ from: 1996, to: 1996, basis: "release" }],
    detail: "street",
    item: "citydisc-nl",
    section: "§2.4",
    supplier: "not checked",
  },
  {
    entities: ["210-NLD", "211-BEL", "212-LUX"],
    id: "route66-benelux-1997",
    name: "ROUTE 66 Streets Benelux v2.00",
    publisher: "ROUTE 66",
    years: [{ from: 1997, to: 1997, basis: "release" }],
    detail: "street",
    item: "980120-2139",
    section: "§2.4",
    supplier: "not checked",
  },
  {
    entities: ["210-NLD", "211-BEL", "212-LUX"],
    id: "blaupunkt-benelux-2001",
    name: "Blaupunkt Tele Atlas Benelux 2001 (navigation CD)",
    publisher: "Blaupunkt / Tele Atlas",
    years: [{ from: 2001, to: 2001, basis: "release" }],
    detail: "street",
    item: "cd-1-1151-v-2",
    section: "§2.4",
    supplier: "Tele Atlas",
  },
  {
    entities: ["200-GBR"],
    id: "route66-britain-99",
    name: "ROUTE 66 Britain 99",
    publisher: "ROUTE 66",
    years: [{ from: 1998, to: 1998, basis: "release" }],
    detail: "unknown",
    item: "route66_britain99_unoriginal",
    section: "§2.4",
    supplier: "not checked",
    caveats: "Coverage GB; street level not stated.",
  },
  {
    entities: ["200-GBR"],
    id: "autoroute-express-gb",
    name: "Microsoft AutoRoute Express Great Britain 97/98",
    publisher: "Microsoft",
    years: [{ from: 1997, to: 1997, basis: "release" }],
    detail: "roads",
    item: "gbrarx5",
    section: "§2.1",
    supplier: "not stated",
    caveats: "78–88 MB: the size says major roads, no streets.",
  },
  {
    entities: ["260-DEU"],
    id: "berlin-routing-cd",
    name: "Berlin Stadtplan CD Routing 1.1",
    publisher: "not checked",
    years: [{ from: 2001, to: 2001, basis: "release" }],
    detail: "street",
    extent: "partial",
    extentNote: "Berlin only",
    item: "berlin_routing_cd",
    section: "§2.4",
    supplier: "not checked",
  },
  {
    entities: ["260-DEU"],
    id: "route66-deutschland-2005",
    name: "ROUTE 66 Route 2005 Deutschland",
    publisher: "ROUTE 66",
    years: [{ from: 2004, to: 2004, basis: "release" }],
    detail: "unknown",
    item: "route-66_202509",
    section: "§2.4",
    supplier: "not checked",
    caveats: "Coverage DE; street level not stated.",
  },
];
for (const d of DISCS) {
  for (const id of d.entities) {
    add(
      id,
      src({
        section: d.section,
        id: d.id,
        name: d.name,
        publisher: d.publisher,
        type: "commercial",
        category: "commercial",
        years: d.years,
        detail: d.detail,
        ...(d.extent ? { extent: d.extent } : {}),
        ...(d.extentNote ? { extentNote: d.extentNote } : {}),
        routing: d.detail === "street" || d.detail === "roads" ? "yes" : "unknown",
        names: d.detail === "street" ? "yes" : "unknown",
        addressRanges: "unknown",
        format:
          d.publisher === "Microsoft"
            ? "Microsoft .mad map container (undecoded)"
            : "proprietary disc format (undecoded)",
        datum: null,
        availability: d.item
          ? {
              state: "downloadable",
              url: IA(d.item),
              checked: DATE,
              method:
                "archive.org advancedsearch + /metadata files: item holds the disc image (commercial-atlases survey)",
            }
          : {
              state: "unknown",
              url: null,
              checked: null,
              method: "held on the owner's NAS; no public copy confirmed",
            },
        licence: "commercial; no licence for redistribution",
        evidence: [
          {
            url: d.item ? IA(d.item) : "https://archive.org/search?query=mappoint+europe",
            note: `supplier: ${d.supplier}`,
          },
        ],
        verified: d.item !== null || d.id === "mappoint-eu-2006" || d.id === "streets-and-trips",
        ...(d.caveats ? { caveats: d.caveats } : {}),
      }),
    );
    const f = seedFor(id).sources[seedFor(id).sources.length - 1]!;
    f.origin = { kind: "seed", ref: `${CA} ${d.section}` };
  }
}
search("220-FRA", {
  id: "michelin-cd",
  where: "archive.org advancedsearch",
  query: "Michelin route planner CD-ROM",
  category: "archive",
  result: "none",
  note: "No Michelin route-planner CD found.",
  ref: CA,
});
search("260-DEU", {
  id: "map-and-guide",
  where: "archive.org advancedsearch",
  query: "map&guide",
  category: "archive",
  result: "blocked",
  note: "The search backend returned an error twice; as a phrase only magazine cover discs matched.",
  ref: CA,
});

// ------------------------------------------------------------ the US editions Atlas already ships

const ATLAS = "Atlas's shipped US editions (.claude/rules/disc-packages.md; apps/atlas)";
for (const s of [
  src({
    section: "",
    id: "dime-1980",
    name: "GBF/DIME files (1980 census)",
    publisher: "US Census Bureau",
    type: "open",
    category: "statistics",
    years: [{ from: 1980, to: 1980, basis: "content" }],
    detail: "street",
    extent: "partial",
    extentNote: "metropolitan areas only",
    routing: "yes",
    names: "yes",
    addressRanges: "yes",
    format: "DIME",
    datum: null,
    availability: {
      state: "unknown",
      url: null,
      checked: null,
      method:
        "Atlas's 1980 edition was built from these files; the download URL is not recorded here",
    },
    licence: "US public domain",
    evidence: [{ url: "https://www.census.gov/", note: "Atlas's 1980 edition" }],
    verified: true,
  }),
  src({
    section: "",
    id: "tiger-line",
    name: "TIGER/Line",
    publisher: "US Census Bureau",
    type: "open",
    category: "statistics",
    years: [
      { from: 1992, to: 1992, basis: "release" },
      { from: 1999, to: 2000, basis: "release" },
      { from: 2002, to: 2003, basis: "release" },
      { from: 2005, to: 2007, basis: "release" },
    ],
    detail: "street",
    routing: "yes",
    names: "yes",
    addressRanges: "yes",
    format: "TIGER/Line record files; shapefiles from 2007",
    datum: "NAD83",
    availability: {
      state: "downloadable",
      url: "https://www2.census.gov/geo/tiger/",
      checked: DATE,
      method:
        "directory listing read (robots.txt has no rules for *); Atlas builds its vintage editions from these files",
    },
    licence: "US public domain",
    evidence: [
      {
        url: "https://www2.census.gov/geo/tiger/",
        note: "years Atlas ships: 1992, 1999, 2000, 2002, 2003, 2005, 2006 SE, 2007 on",
      },
    ],
    verified: true,
  }),
]) {
  s.origin = { kind: "seed", ref: ATLAS };
  add("2-USA", s);
}

// ------------------------------------------------------------ world negatives (every entity)
for (const e of entities) {
  search(e.id, {
    id: "dcw-original",
    where: "Penn State DCW server; Wayback",
    query: "Digital Chart of the World original distribution",
    category: "global",
    result: "none",
    note: "Gone; Wayback has pages from 1999–2006, not data. VMap0 and DIVA-GIS carry its content.",
  });
  if (existsIn(e, 1980, 2007))
    search(e.id, {
      id: "natural-earth",
      where: "github.com/nvkelso/natural-earth-vector tags",
      query: "Natural Earth before 2009",
      category: "global",
      result: "none",
      note: "Natural Earth v1 dates from 2009 (content ≈2009, generalised): nothing for 1980–2007.",
    });
}

// ------------------------------------------------------------ write

function categoriesOf(seed: Seed): Findings["checklist"] {
  const out = emptyFindings(entities[0]!, DATE).checklist;
  for (const s of seed.sources) {
    const r = out[s.category];
    r.state = "found";
    r.sources.push(s.id);
  }
  for (const q of seed.searches) {
    const r = out[q.category];
    r.searches.push(q.id);
  }
  // A seeded negative never settles a category: it stays not-searched until an agent searches.
  for (const k of Object.keys(out) as ChecklistKey[]) {
    const r = out[k];
    if (r.sources.length || r.searches.length)
      r.note = r.state === "found" ? "seeded sources" : "seeded searches only; not yet searched";
  }
  return out;
}

const entityMap = new Map(entities.map((e) => [e.id, e]));
let written = 0;
let kept = 0;
const errors: string[] = [];
for (const e of entities) {
  const path = join(FINDINGS, `${e.id}.json`);
  if (existsSync(path)) {
    const cur = JSON.parse(readFileSync(path, "utf8")) as Findings;
    if (!["not-started", "seeded"].includes(cur.status) || cur.researchedBy.length) {
      kept++;
      continue;
    }
  }
  const seed = seeds.get(e.id) ?? { sources: [], searches: [], manual: [] };
  const f: Findings = {
    ...emptyFindings(e, DATE),
    status: seed.sources.length || seed.searches.length ? "seeded" : "not-started",
    checklist: categoriesOf(seed),
    sources: seed.sources,
    searches: seed.searches,
    manual: seed.manual,
    notes:
      "Seeded from earlier Atlas surveys (origin on each source). Seeded world sources are not verified for this entity unless 'verified' is true.",
  };
  errors.push(...validateFindings(f, `${e.id}.json`, entityMap));
  writeFileSync(path, `${JSON.stringify(f, null, 2)}\n`);
  written++;
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`wrote ${written} findings file(s); kept ${kept} taken over by researchers`);
