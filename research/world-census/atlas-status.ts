/**
 * Builds atlas-status.json: what Atlas actually has, for each package and
 * edition, generated from the sources of truth (never typed by hand):
 *
 *   - the edition catalogue (apps/atlas/catalog.ts: routable, addresses,
 *     detail, notes, the no-directions reasons, the years Atlas lacks);
 *   - the package registry (sdk/system/packages/internal/registry.ts: titles);
 *   - the LIVE channel pointers (packages/<id>/latest.json on the preview
 *     Worker: published version, bytes, sha256; a 404 is unpublished);
 *   - staged prereleases (`gh release list`, `disc-*` tags) and the build
 *     metadata each carries (`<id>.iso.json`: routing, address counts);
 *   - the commercial-atlas decode spec (docs/superpowers/specs/
 *     2026-11-24-atlas-commercial-atlases.md) for decoded-not-built work.
 *
 *   bun research/world-census/atlas-status.ts
 *
 * The few facts that no file declares (an overlay disc's content, a decode's
 * measured coverage) are written once below, each with the document or build
 * output it was read from. Needs network and an authenticated `gh`.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ALL_EDITIONS, MISSING_EDITIONS, type EditionSpec } from "../../apps/atlas/catalog.ts";
import type { Findings, Source } from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const POINTER_HOST = "https://pc-previews.eric-c6b.workers.dev/packages";
const REPO = "codebutler/pc";
const SPEC = "docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md";

export type FeatureState = "yes" | "partial" | "no" | "na";
export interface Feature {
  state: FeatureState;
  /** One line, present whenever the state is not yes (na says why). */
  why: string | null;
}
export const FEATURES = ["draw", "names", "addresses", "routing", "pois"] as const;
export type FeatureKey = (typeof FEATURES)[number];
export type AtlasStatus =
  | "published"
  | "staged"
  | "built-not-published"
  | "decoded-not-built"
  | "researched-only";

export interface AtlasRecord {
  id: string;
  title: string;
  kind: "edition" | "overlay" | "decoded";
  country: string;
  years: { from: number; to: number } | null;
  source: string;
  /** The census source id (and the entity whose findings hold it) this came from; null when none is in the census. */
  censusSource: { id: string; entity: string } | null;
  /** Entities a multi-country source covers. */
  entities: string[];
  status: AtlasStatus;
  published: {
    version: number | string;
    bytes: number;
    sha256: string;
    date: string | null;
  } | null;
  staged: { tag: string; bytes: number; sha256: string; version: string | null } | null;
  features: Record<FeatureKey, Feature>;
  notes: string[];
}

export interface MissingYear {
  year: number;
  reason: string;
  census: string | null;
}

export interface AtlasStatusFile {
  schema: 1;
  generated: string;
  records: AtlasRecord[];
  missingYears: MissingYear[];
}

const yes = (): Feature => ({ state: "yes", why: null });
const partial = (why: string): Feature => ({ state: "partial", why });
const no = (why: string): Feature => ({ state: "no", why });
const na = (why: string): Feature => ({ state: "na", why });

// ------------------------------------------------------------------ inputs

interface Pointer {
  version: number | string;
  image: { bytes: number; sha256: string };
}

async function pointer(id: string): Promise<Pointer | null> {
  const res = await fetch(`${POINTER_HOST}/${id}/latest.json`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${id}: pointer HTTP ${res.status}`);
  const json = (await res.json()) as Partial<Pointer>;
  if (json.version === undefined || !json.image) throw new Error(`${id}: malformed pointer`);
  return { version: json.version, image: json.image };
}

interface Staged {
  tag: string;
  id: string;
  bytes: number;
  sha256: string;
  version: string | null;
  meta: Record<string, unknown>;
}

const gh = (...args: string[]): string => execFileSync("gh", args, { encoding: "utf8" });

function stagedDiscs(): Staged[] {
  const rows = (
    JSON.parse(gh("release", "list", "-R", REPO, "--limit", "100", "--json", "tagName")) as {
      tagName: string;
    }[]
  )
    .map((r) => r.tagName)
    .filter((t) => t.startsWith("disc-"));
  const scratch = mkdtempSync(join(tmpdir(), "atlas-staged-"));
  return rows.map((tag) => {
    const id = tag.slice("disc-".length);
    const view = JSON.parse(gh("release", "view", tag, "-R", REPO, "--json", "assets,body")) as {
      assets: { name: string; size: number; digest?: string }[];
      body: string;
    };
    const iso = view.assets.find((a) => a.name === `${id}.iso`);
    if (!iso) throw new Error(`${tag}: no ${id}.iso asset`);
    const dir = join(scratch, id);
    mkdirSync(dir);
    gh("release", "download", tag, "-R", REPO, "-p", `${id}.iso.json`, "-D", dir);
    const meta = JSON.parse(readFileSync(join(dir, `${id}.iso.json`), "utf8")) as Record<
      string,
      unknown
    >;
    return {
      tag,
      id,
      bytes: iso.size,
      sha256: (iso.digest ?? "").replace(/^sha256:/, ""),
      // The release body names the version ("atlas-businesses v4: …").
      version: new RegExp(`^${id} v(\\d+)`).exec(view.body)?.[1] ?? null,
      meta,
    };
  });
}

const findings = (entity: string): Findings =>
  JSON.parse(readFileSync(join(HERE, "findings", `${entity}.json`), "utf8")) as Findings;

/** Every census source id, with the entities whose findings list it. */
function censusIndex(): Map<string, { entities: string[]; name: string }> {
  const out = new Map<string, { entities: string[]; name: string }>();
  for (const f of readdirSync(join(HERE, "findings")).filter((n) => n.endsWith(".json"))) {
    const json = JSON.parse(readFileSync(join(HERE, "findings", f), "utf8")) as Findings;
    for (const s of json.sources) {
      const e = out.get(s.id) ?? { entities: [], name: s.name };
      e.entities.push(json.entity);
      out.set(s.id, e);
    }
  }
  return out;
}

// ------------------------------------------------------------------ editions

/** The census source each edition kind was built from (all on 2-USA). */
const EDITION_SOURCE: Record<EditionSpec["kind"], string> = {
  "tiger-rt": "tiger-line",
  "tiger-shp": "tiger-line",
  "tiger-ghp": "tiger-line",
  dime: "dime-1980",
  nhpn: "nhpn",
  expedia: "automap-streets",
};

/**
 * Facts the catalogue holds only as prose. Each is a sentence of the
 * catalogue note or of docs/…/2026-11-24-atlas-commercial-atlases.md § 5.8.
 */
function editionFeatures(e: EditionSpec): Record<FeatureKey, Feature> {
  const routing = e.routable ? yes() : no(e.noDirections ?? "not routable");
  const addresses = e.addresses
    ? yes()
    : e.kind === "expedia"
      ? no("pending the GeoStreetFind decode (no address ranges read yet)")
      : no("a major-road network carries no address ranges");
  switch (e.kind) {
    case "dime":
      return {
        draw: partial(
          "323 metropolitan areas, city cores only; rural roads and small towns missing",
        ),
        names: yes(),
        addresses,
        routing,
        pois: poiFeature(e.year),
      };
    case "expedia":
      return {
        draw: yes(),
        names: partial(
          "59% of road parts named (6,121,423 of 10,324,996); the map leaves the rest unlabelled",
        ),
        addresses,
        routing,
        pois: poiFeature(e.year),
      };
    case "nhpn":
      return {
        draw: partial("major roads only, no streets"),
        names: partial("route numbers only, no street names"),
        addresses,
        routing,
        pois: poiFeature(e.year),
      };
    default:
      return {
        draw:
          e.id === "atlas-1999"
            ? partial("western Nebraska (25 counties) is missing from every surviving copy")
            : yes(),
        names: yes(),
        addresses,
        routing,
        pois: poiFeature(e.year),
      };
  }
}

/** Businesses overlay coverage by year, set from the newest businesses disc's build metadata. */
let businessYears = new Set<number>();
function poiFeature(year: number): Feature {
  return businessYears.has(year)
    ? yes()
    : partial(
        "Places overlay only (GNIS names, National Register sites); no business listings for this year",
      );
}

// ------------------------------------------------------------------ main

const census = censusIndex();
function censusLink(id: string, entity: string): { id: string; entity: string } {
  const c = census.get(id);
  if (!c?.entities.includes(entity)) throw new Error(`census source ${id} not found on ${entity}`);
  return { id, entity };
}

const stagedAll = stagedDiscs();
const stagedById = new Map(stagedAll.map((s) => [s.id, s]));
const businessesStaged = stagedById.get("atlas-businesses");
const covered = businessesStaged?.meta["coverage"] as Record<string, number[]> | undefined;
businessYears = new Set(Object.values(covered ?? {}).flat());
if (businessYears.size === 0) throw new Error("no businesses coverage years found");

// The registry module is not importable here (it pulls in browser-typed code the
// research tsconfig does not carry), so its rows are read as text.
const REGISTRY = readFileSync(join(HERE, "../../sdk/system/packages/internal/registry.ts"), "utf8");
const registry = new Map(
  [...REGISTRY.matchAll(/pkgId: "([^"]+)",\s*title: "([^"]+)"/g)].map((m) => [
    m[1]!,
    { pkgId: m[1]!, title: m[2]! },
  ]),
);
const records: AtlasRecord[] = [];

async function baseRecord(
  id: string,
): Promise<Pick<AtlasRecord, "published" | "staged" | "status">> {
  const p = await pointer(id);
  const s = stagedById.get(id);
  const published = p
    ? {
        version: p.version,
        bytes: p.image.bytes,
        sha256: p.image.sha256,
        // The pointer carries no date and R2 listings need credentials this script does not use.
        date: null,
      }
    : null;
  const staged = s
    ? {
        tag: s.tag,
        bytes: s.bytes,
        sha256: s.sha256,
        version: s.version,
      }
    : null;
  // A staged disc newer than a published one stays "published" (the prerelease is noted).
  const status: AtlasStatus = published ? "published" : staged ? "staged" : "built-not-published";
  return { published, staged, status };
}

for (const e of ALL_EDITIONS) {
  const base = await baseRecord(e.id);
  const reg = registry.get(e.id);
  if (!reg) throw new Error(`${e.id}: in the catalogue but not in the package registry`);
  const notes = [e.note, e.released].filter((n): n is string => !!n);
  if (base.published && base.staged && base.staged.sha256 !== base.published.sha256)
    notes.push(`A newer disc is staged (${base.staged.tag}).`);
  records.push({
    id: e.id,
    title: reg.title,
    kind: "edition",
    country: "US",
    years: { from: e.year, to: e.year },
    source: e.source,
    censusSource: censusLink(EDITION_SOURCE[e.kind], "2-USA"),
    entities: ["2-USA"],
    ...base,
    features: editionFeatures(e),
    notes,
  });
}

// Staged edition discs the catalogue does not list yet (atlas-1994).
for (const s of stagedAll) {
  if (records.some((r) => r.id === s.id)) continue;
  const m = /^atlas-(\d{4})$/.exec(s.id);
  if (!m) continue;
  const year = Number(m[1]);
  const routing = s.meta["routing"] === true;
  const counts = s.meta["parts"] as Record<string, number> | undefined;
  const src = s.meta["source"] as { disc?: string; builtBy?: string } | undefined;
  records.push({
    id: s.id,
    title: registry.get(s.id)?.title ?? `Atlas USA ${year}`,
    kind: "edition",
    country: "US",
    years: { from: year, to: year },
    source: src?.disc ?? "unknown disc",
    // ABI Streets ships among the census's phone-directory/ABI discs.
    censusSource: censusLink("phone-search-usa", "2-USA"),
    entities: ["2-USA"],
    published: null,
    staged: { tag: s.tag, bytes: s.bytes, sha256: s.sha256, version: s.version },
    status: "staged",
    features: {
      draw: yes(),
      names: (counts?.["streetsNames"] ?? 0) > 0 ? yes() : no("no street names in the build"),
      addresses: (counts?.["address"] ?? 0) > 0 ? yes() : no("no address ranges in the build"),
      routing: routing ? yes() : no("build metadata says routing: false (no graph built)"),
      pois: poiFeature(year),
    },
    notes: [
      `${src?.builtBy ?? ""}. Staged prerelease only: not in the catalogue or the package registry, and its pointer is unpublished.`,
    ],
  });
}

// Overlay discs: not road maps. Content facts are from each disc's registry
// description / manifest label and the businesses disc's build metadata.
const overlays: {
  id: string;
  source: string;
  country: string;
  census: [string, string] | null;
  features: Record<FeatureKey, Feature>;
  notes: string[];
}[] = [
  {
    id: "atlas-data",
    source: "Natural Earth",
    country: "US",
    census: null,
    features: {
      draw: partial("a sharper base map (states, counties, highways, towns), not a street map"),
      names: partial("towns and highways only"),
      addresses: na("overlay"),
      routing: na("overlay"),
      pois: na("overlay"),
    },
    notes: [
      "Natural Earth is not a census source (it is the base map the census compares against).",
    ],
  },
  {
    id: "atlas-places",
    source: "GNIS places, National Register sites, ETOPO1",
    country: "US",
    census: null,
    features: {
      draw: na("overlay"),
      names: yes(),
      addresses: na("overlay"),
      routing: na("overlay"),
      pois: yes(),
    },
    notes: [
      "GNIS places with census populations, National Register sites and the ETOPO1 elevation grid; not year-specific.",
    ],
  },
  {
    id: "atlas-businesses",
    source: "1995–2002 phone and business-credit directories",
    country: "US",
    census: ["phone-search-usa", "2-USA"],
    features: {
      draw: na("overlay"),
      names: na("overlay"),
      addresses: partial(
        `listings are placed by address where the street maps allow (else street, ZIP+4 or ZIP centre); ${Number(businessesStaged?.meta["unplacedEntries"]).toLocaleString("en-US")} entries unplaced`,
      ),
      routing: na("overlay"),
      pois: partial(`listings for ${[...businessYears].sort().join(", ")} only, 51 states`),
    },
    notes: ["Years covered are read from the newest staged disc's build metadata."],
  },
  {
    id: "atlas-history",
    source: "Railroads, canals, historic county lines, Interstates by year, former places",
    country: "US",
    census: null,
    features: {
      draw: yes(),
      names: partial("former places and routes only"),
      addresses: na("overlay"),
      routing: na("overlay"),
      pois: partial("former places only"),
    },
    notes: [
      "The history disc: railroads, canals and steamboat rivers, historic county lines, Interstates by year.",
    ],
  },
  {
    id: "atlas-terrain",
    source: "Natural Earth 1:10m land, water and rivers",
    country: "World",
    census: null,
    features: {
      draw: yes(),
      names: na("overlay"),
      addresses: na("overlay"),
      routing: na("overlay"),
      pois: na("overlay"),
    },
    notes: ["Worldwide land, water and rivers; the only Atlas disc outside the US."],
  },
  {
    id: "atlas-hydro",
    source: "USGS National Hydrography Dataset",
    country: "US",
    census: null,
    features: {
      draw: yes(),
      names: partial("stream and lake names as the NHD carries them"),
      addresses: na("overlay"),
      routing: na("overlay"),
      pois: na("overlay"),
    },
    notes: ["Every stream, river and lake in the US."],
  },
];

for (const o of overlays) {
  const base = await baseRecord(o.id);
  const reg = registry.get(o.id);
  if (!reg) throw new Error(`${o.id}: not in the package registry`);
  const notes = [...o.notes];
  if (base.published && base.staged && base.staged.sha256 === base.published.sha256)
    notes.push(
      `Channel version ${String(base.published.version)} is the staged build${base.staged.version ? ` v${base.staged.version}` : ""} (${base.staged.tag}, same sha256): the build count and the channel's version number differ.`,
    );
  else if (base.published && base.staged)
    notes.push(
      `Published v${String(base.published.version)}; a newer disc is staged (${base.staged.tag}${base.staged.version ? `, v${base.staged.version}` : ""}, ${(base.staged.bytes / 1e6).toFixed(0)} MB).`,
    );
  records.push({
    id: o.id,
    title: reg.title,
    kind: "overlay",
    country: o.country,
    years: o.id === "atlas-businesses" ? { from: 1995, to: 2002 } : null,
    source: o.source,
    censusSource: o.census ? censusLink(o.census[0], o.census[1]) : null,
    entities: o.census ? [o.census[1]] : [],
    ...base,
    features: o.features,
    notes,
  });
}

// Decoded, no disc: from the commercial-atlas decode spec (§ 5).
const euEntities = [...(census.get("mappoint-eu-2006")?.entities ?? [])].sort();
records.push(
  {
    id: "decode-mappoint-eu-2006",
    title: "Microsoft MapPoint Europe 2006 (decoded)",
    kind: "decoded",
    country: "Europe",
    years: { from: 2005, to: 2005 },
    source: "Microsoft MapPoint 2006 Europe (EUR_CD.mad, EUR_HD.mad)",
    censusSource: { id: "mappoint-eu-2006", entity: euEntities[0] ?? "" },
    entities: euEntities,
    published: null,
    staged: null,
    status: "decoded-not-built",
    features: {
      draw: yes(),
      names: partial("street names decode through the label table and match open data at 81–96%"),
      addresses: no("the Find index decodes; no address-range edition has been built"),
      routing: no("not measured as a road network"),
      pois: partial("named objects decode (places, POIs); no edition has been built"),
    },
    notes: [
      `${SPEC} § 5: geometry, named objects, search index and labels decode exactly; no disc built, and Atlas has no Europe edition.`,
    ],
  },
  {
    id: "decode-streets-and-trips-2005",
    title: "Microsoft Streets & Trips 2005 (US, data 2004; decoded)",
    kind: "decoded",
    country: "US",
    years: { from: 2004, to: 2004 },
    source: "Microsoft Streets & Trips 2005",
    censusSource: censusLink("streets-and-trips", "2-USA"),
    entities: ["2-USA"],
    published: null,
    staged: null,
    status: "decoded-not-built",
    features: {
      draw: yes(),
      names: partial(
        "labels decode (7,274,123); no edition built; metro streets are NAVTEQ-shaped, not TIGER",
      ),
      addresses: no("the US house-number grid (0 of 4,875 blocks) is not read yet"),
      routing: no("not measured as a road network"),
      pois: partial("3,037,369 named objects decode; no edition built"),
    },
    notes: [
      `${SPEC} § 5.4: 370,749 of 370,749 geometry blocks decode. Atlas's 2004 is the NHPN highway map only, so this would be the year's first street map.`,
    ],
  },
  {
    id: "decode-automap-1996",
    title: "Microsoft Automap Streets Plus 1996 (partly decoded)",
    kind: "decoded",
    country: "US",
    years: { from: 1996, to: 1996 },
    source: "Microsoft Automap Streets Plus 1996 (MOBB 2.0)",
    censusSource: censusLink("automap-streets", "2-USA"),
    entities: ["2-USA"],
    published: null,
    staged: null,
    status: "decoded-not-built",
    features: {
      draw: no("object and geometry cells differ from the 1997 layout and are not read"),
      names: partial(
        "labels decode (105,875 of 105,875 blocks) but nothing places their references",
      ),
      addresses: no("not decoded"),
      routing: no("not decoded"),
      pois: no("not decoded"),
    },
    notes: [`${SPEC} § 5.5, next step 4: 1996 would fill an empty year.`],
  },
);

// Years in the census range with no Atlas map, and the best census source for each.
function bestCensus(year: number): string | null {
  const f = findings("2-USA");
  const rank: Record<string, number> = { street: 3, roads: 2, boundaries: 1, none: 0, unknown: 0 };
  const avail: Record<string, number> = {
    local: 5,
    downloadable: 4,
    manual: 3,
    account: 2,
    unknown: 1,
    lost: 0,
  };
  const score = (s: Source): number =>
    (rank[s.detail] ?? 0) * 10 + (avail[s.availability.state] ?? 0);
  const best = f.sources
    .filter((s: Source) => s.years.some((y) => y.from <= year && year <= y.to))
    .sort((a, b) => score(b) - score(a))[0];
  return best ? `${best.name} (${best.detail}, ${best.availability.state})` : null;
}
const have = new Set(
  records.filter((r) => r.kind === "edition" && r.years).map((r) => r.years!.from),
);
const missingYears: MissingYear[] = [];
for (let year = 1980; year <= 2007; year++) {
  if (have.has(year)) continue;
  const m = MISSING_EDITIONS.find((x) => x.year === year);
  const decoded = records.find(
    (r) => r.kind === "decoded" && r.entities.includes("2-USA") && r.years?.from === year,
  );
  missingYears.push({
    year,
    reason:
      m?.reason ??
      (decoded
        ? `No edition built; ${decoded.title} is decoded but not built.`
        : "No edition built and no source decoded for this year."),
    census: bestCensus(year),
  });
}

const out: AtlasStatusFile = {
  schema: 1,
  generated: new Date().toISOString().slice(0, 10),
  records,
  missingYears,
};
writeFileSync(join(HERE, "atlas-status.json"), `${JSON.stringify(out, null, 2)}\n`);
const byStatus = new Map<string, number>();
for (const r of records) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
console.log(
  `atlas-status.json: ${records.length} records;`,
  Object.fromEntries(byStatus),
  `${missingYears.length} missing years`,
);
