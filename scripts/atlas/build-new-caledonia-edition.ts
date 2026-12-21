// bun scripts/atlas/build-new-caledonia-edition.ts output.iso
// Builds the New Caledonia 2019 road edition from DITTT / Géorep's open-data
// Nom_ReseauRoutier and LOCALITES_ET_ZONES_BATIES ArcGIS FeatureServices
// (Licence Ouverte / Etalab 2.0, filtered to segments valid through 2019-12-31).
import type { Locality } from "../../apps/atlas/tiger/format.ts";
import { buildRegionalDisc } from "./regional.ts";

const [output] = process.argv.slice(2);
if (!output) {
  throw new Error("Expected output.iso");
}

const BASE = "https://services1.arcgis.com/TZcrgU6CIbqWt9Qv/arcgis/rest/services";
const ROADS_URL = `${BASE}/Nom_ReseauRoutier/FeatureServer/6/query`;
const NAMES_URL = `${BASE}/Nom_ReseauRoutier/FeatureServer/7/query`;
const PLACES_URL = `${BASE}/LOCALITES_ET_ZONES_BATIES/FeatureServer/0/query`;
const WHERE_2019 = "seg_valide_depuis <= TIMESTAMP '2019-12-31 23:59:59' AND seg_type <> 'SP'";

interface NameRow {
  libelle: string;
  code: string;
  commune: string;
}

interface SegmentFeature {
  attributes: {
    seg_type?: string | null;
    seg_fonction?: string | null;
    seg_nom_guid?: string | null;
  };
  geometry?: {
    paths?: number[][][];
  };
}

interface PlaceFeature {
  attributes: {
    nom_offici?: string | null;
    commune?: string | null;
  };
  geometry?: {
    x?: number;
    y?: number;
  };
}

function titleCase(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed !== trimmed.toUpperCase()) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(
      /(^|[\s\-'/])([a-zàâäéèêëïîôöùûüç])/g,
      (_, sep: string, ch: string) => sep + ch.toUpperCase(),
    );
}

async function fetchJson<T>(url: string, params: Record<string, string>): Promise<T> {
  const body = new URLSearchParams({ f: "json", ...params });
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      const json = (await res.json()) as T & { error?: { message?: string } };
      if (json.error) throw new Error(json.error.message ?? "ArcGIS error");
      return json;
    } catch (err) {
      if (attempt === 4) throw err;
      await Bun.sleep(500 * attempt);
    }
  }
  throw new Error("unreachable");
}

async function fetchStreetNames(): Promise<Map<string, NameRow>> {
  const map = new Map<string, NameRow>();
  let offset = 0;
  for (;;) {
    const res = await fetchJson<{
      features?: {
        attributes: {
          nom_guid?: string | null;
          nom_libelle?: string | null;
          nom_code?: string | null;
          code_commune?: string | null;
        };
      }[];
      exceededTransferLimit?: boolean;
    }>(NAMES_URL, {
      where: "1=1",
      outFields: "nom_guid,nom_libelle,nom_code,code_commune",
      orderByFields: "objectid ASC",
      resultOffset: String(offset),
      resultRecordCount: "2000",
    });
    const features = res.features ?? [];
    for (const f of features) {
      const guid = f.attributes.nom_guid?.trim().toLowerCase();
      if (!guid) continue;
      map.set(guid, {
        libelle: titleCase(f.attributes.nom_libelle ?? ""),
        code: (f.attributes.nom_code ?? "").trim(),
        commune: (f.attributes.code_commune ?? "").trim(),
      });
    }
    if (!res.exceededTransferLimit || !features.length) break;
    offset += features.length;
  }
  return map;
}

async function fetchPlaces(): Promise<Locality[]> {
  const out: Locality[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (;;) {
    const res = await fetchJson<{ features?: PlaceFeature[]; exceededTransferLimit?: boolean }>(
      PLACES_URL,
      {
        where: "1=1",
        outFields: "nom_offici,commune",
        outSR: "4326",
        orderByFields: "objectid ASC",
        resultOffset: String(offset),
        resultRecordCount: "2000",
      },
    );
    const features = res.features ?? [];
    for (const f of features) {
      const name = titleCase(f.attributes.nom_offici ?? "");
      const x = f.geometry?.x;
      const y = f.geometry?.y;
      if (!name || typeof x !== "number" || typeof y !== "number") continue;
      const key = `${name}:${x.toFixed(3)},${y.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: "place",
        state: "NC",
        county: (f.attributes.commune ?? "").trim(),
        code: String(out.length + 1),
        name,
        lon: x,
        lat: y,
      });
    }
    if (!res.exceededTransferLimit || !features.length) break;
    offset += features.length;
  }
  return out;
}

async function fetchSegments(): Promise<SegmentFeature[]> {
  const { count } = await fetchJson<{ count: number }>(ROADS_URL, {
    where: WHERE_2019,
    returnCountOnly: "true",
  });
  const pageSize = 2000;
  const pages = Math.ceil(count / pageSize);
  const results: SegmentFeature[][] = Array.from({ length: pages }, () => []);
  let nextPage = 0;

  async function worker() {
    for (;;) {
      const page = nextPage++;
      if (page >= pages) return;
      const res = await fetchJson<{ features?: SegmentFeature[] }>(ROADS_URL, {
        where: WHERE_2019,
        outFields: "seg_type,seg_fonction,seg_nom_guid",
        outSR: "4326",
        orderByFields: "objectid ASC",
        resultOffset: String(page * pageSize),
        resultRecordCount: String(pageSize),
        geometryPrecision: "6",
      });
      results[page] = res.features ?? [];
    }
  }

  await Promise.all(Array.from({ length: 6 }, () => worker()));
  return results.flat();
}

function drawClass(
  segType: string | null | undefined,
  segFonction: string | null | undefined,
  code: string,
): "P" | "S" | "A" | "L" | "O" {
  if (segType === "VR" || code.startsWith("R.T.") || code.startsWith("V.E.")) return "P";
  if (segType === "RP" || code.startsWith("R.P.") || segFonction === "VP") return "S";
  if (segType === "G" || segType === "B" || segFonction === "VL") return "A";
  if (segType === "VCU" || segType === "VCS" || segType === "VS") return "L";
  return "O";
}

const [streetNames, places, segments] = await Promise.all([
  fetchStreetNames(),
  fetchPlaces(),
  fetchSegments(),
]);

let roadCount = 0;
let namedCount = 0;

function* records() {
  for (const seg of segments) {
    const paths = seg.geometry?.paths;
    if (!paths?.length) continue;
    const guid = seg.attributes.seg_nom_guid?.trim().toLowerCase() ?? "";
    const info = guid ? streetNames.get(guid) : undefined;
    const names: string[] = [];
    if (info?.libelle) names.push(info.libelle);
    if (info?.code && info.code !== info.libelle) names.push(info.code);
    const draw = drawClass(seg.attributes.seg_type, seg.attributes.seg_fonction, info?.code ?? "");
    const district = info?.commune && /^\d+$/.test(info.commune) ? `NC${info.commune}` : "NC";
    for (const path of paths) {
      if (path.length < 2) continue;
      const points: [number, number][] = [];
      for (const pt of path) {
        const x = pt[0];
        const y = pt[1];
        if (
          typeof x === "number" &&
          typeof y === "number" &&
          Number.isFinite(x) &&
          Number.isFinite(y)
        ) {
          points.push([x, y]);
        }
      }
      if (points.length < 2) continue;
      roadCount++;
      if (names.length) namedCount++;
      yield { points, names, district, draw };
    }
  }
}

buildRegionalDisc(
  {
    region: "new-caledonia",
    year: 2019,
    volumeLabel: "Atlas NC 2019",
    supplier: "DITTT / Géorep Nouvelle-Calédonie BDROUTE-NC (2019, Licence Ouverte)",
  },
  records(),
  output,
  places,
);

console.log(
  JSON.stringify({
    fetchedSegments: segments.length,
    roads: roadCount,
    namedRoads: namedCount,
    namedStreets: streetNames.size,
    places: places.length,
  }),
);
