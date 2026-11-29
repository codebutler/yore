// scripts/atlas/tiger/find.ts
// What a TIGER disc gives Find: places.json.gz (`PlacesFile`) and
// find/highways.json.gz (`HighwayRow[]`); a street-format disc's
// places.json.gz also carries the RT7 landmarks.
//
// A highway row is one numbered route in one state, from the graph edges
// whose road shows that route (`GraphRoad.identity`, the route the chain is
// shown as): label "I-95" / "US 1" / "CT 9" ("CT 17 Alt" for an alternate
// route), detail "CT · 58 mi" (the edges' length, rounded, at least 1), the
// edges' extent, and a point on the route nearest the extent's centre ("US 1
// Bus" for a business route, as names.ts shows a variant). An
// edge on a state line (no single state) is left out of every row.

import { atIndex, must } from "../../../apps/atlas/must.ts";
import { STATE_ABBR } from "../../../apps/atlas/states.ts";
import { VARIANTS, type RouteVariant } from "../../../apps/atlas/tiger/names.ts";
import {
  decodeLine,
  type HighwayRow,
  type Landmark,
  type Locality,
  type PlacesFile,
  type TigerGraph,
} from "../../../apps/atlas/tiger/format.ts";

const CM_PER_MILE = 160_934.4;
const KIND_RANK: Readonly<Record<string, number>> = { I: 0, US: 1, S: 2 };

/** Identity suffix ("BUS") → the variant as shown ("Bus"). */
const VARIANT_OF: ReadonlyMap<string, RouteVariant> = new Map(
  Object.values(VARIANTS).map((v) => [v.toUpperCase(), v]),
);
const IDENTITY = new RegExp(
  String.raw`^(US|I|S)(\d+[A-Z]?|S-\d+(?:-\d+)?)(${[...VARIANT_OF.keys()].join("|")})?$`,
);

/** A route identity's kind, number and variant ("" for none); null for a named road or none. */
function parseIdentity(
  id: string,
): { kind: "I" | "US" | "S"; number: string; variant: string } | null {
  const m = IDENTITY.exec(id);
  return m
    ? {
        kind: m[1] as "I" | "US" | "S",
        number: atIndex(m, 2),
        variant: m[3] ? must(VARIANT_OF.get(m[3]), "VARIANT_OF.get(m[3])") : "",
      }
    : null;
}

/** A route before its variants, Scenic last (names.ts `chainRoute`'s tiers). */
const variantRank = (v: string): number => (v === "" ? 0 : v === "Scenic" ? 2 : 1);

/** Graph edge e's line from a graph-geom.bin buffer (`decodeLine` of its slice): `highwayRows`'s `line` for a v2 graph. */
export function geomLines(
  graph: TigerGraph,
  geom: Uint8Array,
): (edge: number) => [number, number][] {
  return (e) =>
    decodeLine(geom.subarray(atIndex(graph.geomOffset, e), atIndex(graph.geomOffset, e + 1)));
}

/** One row per numbered route and state; `line(e)` is graph edge e's line, µdeg. */
export function highwayRows(
  graph: TigerGraph,
  line: (edge: number) => [number, number][],
): HighwayRow[] {
  interface Acc {
    row: HighwayRow;
    kind: string;
    number: string;
    variant: string;
    abbr: string;
    cm: number;
    best: number;
  }
  // Two passes over the edges: extents and lengths, then each row's point
  // nearest its extent's centre (only that point is kept, never the lines).
  const rows = new Map<string, Acc>();
  const rowOf: (Acc | undefined)[] = [];
  for (let e = 0; e < graph.edgeA.length; e++) {
    const road = atIndex(graph.roads, atIndex(graph.edgeRoad, e));
    const r = parseIdentity(road.identity);
    if (!r || road.state === undefined) continue;
    const abbr = STATE_ABBR[road.state];
    if (abbr === undefined) throw new Error(`graph road state ${road.state}: no abbreviation`);
    const id = `${road.identity}:${abbr}`;
    let acc = rows.get(id);
    if (!acc) {
      const base =
        r.kind === "I"
          ? `I-${r.number}`
          : r.kind === "US"
            ? `US ${r.number}`
            : `${abbr} ${r.number}`;
      acc = {
        row: {
          id,
          label: r.variant ? `${base} ${r.variant}` : base,
          detail: "",
          lon: 0,
          lat: 0,
          extent: [Infinity, Infinity, -Infinity, -Infinity],
        },
        kind: r.kind,
        number: r.number,
        variant: r.variant,
        abbr,
        cm: 0,
        best: Infinity,
      };
      rows.set(id, acc);
    }
    acc.cm += atIndex(graph.edgeCm, e);
    rowOf[e] = acc;
    const x = acc.row.extent;
    for (const [lon, lat] of line(e)) {
      x[0] = Math.min(x[0], lon / 1e6);
      x[1] = Math.min(x[1], lat / 1e6);
      x[2] = Math.max(x[2], lon / 1e6);
      x[3] = Math.max(x[3], lat / 1e6);
    }
  }
  for (let e = 0; e < graph.edgeA.length; e++) {
    const a = rowOf[e];
    if (!a) continue;
    const [w, s, ea, n] = a.row.extent;
    const cx = (w + ea) / 2;
    const cy = (s + n) / 2;
    for (const [lon, lat] of line(e)) {
      const d = (lon / 1e6 - cx) ** 2 + (lat / 1e6 - cy) ** 2;
      if (d < a.best) {
        a.best = d;
        a.row.lon = lon / 1e6;
        a.row.lat = lat / 1e6;
      }
    }
  }
  const out: Acc[] = [...rows.values()];
  for (const a of out)
    a.row.detail = `${a.abbr} · ${String(Math.max(1, Math.round(a.cm / CM_PER_MILE)))} mi`;
  // An SC secondary road ("S-10-123") sorts after every plain number.
  const num = (s: string): number => (/^\d/.test(s) ? parseInt(s, 10) : Infinity);
  out.sort(
    (a, b) =>
      must(KIND_RANK[a.kind], "KIND_RANK entry") - must(KIND_RANK[b.kind], "KIND_RANK entry") ||
      num(a.number) - num(b.number) ||
      (a.number < b.number ? -1 : a.number > b.number ? 1 : 0) ||
      variantRank(a.variant) - variantRank(b.variant) ||
      (a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0) ||
      (a.abbr < b.abbr ? -1 : a.abbr > b.abbr ? 1 : 0),
  );
  return out.map((a) => a.row);
}

/**
 * A county's display name: 1992's NAM files "Middlesex County" where RTC
 * files "Middlesex", so a trailing " County" or " Parish" is dropped.
 */
export function countyDisplayName(name: string): string {
  return name.replace(/ (?:County|Parish)$/, "");
}

/**
 * places.json.gz's value. `counties` is keyed by 5-digit FIPS (state + county);
 * localities are sorted by state, county, kind and code, so the file does not
 * depend on the order counties were read in.
 */
export function placesFile(
  localities: Locality[],
  counties: Record<string, string>,
  zips: Record<string, string>,
  landmarks?: Landmark[],
): PlacesFile {
  const loc = [...localities].sort(
    (a, b) =>
      cmp(a.state, b.state) ||
      cmp(a.county, b.county) ||
      cmp(a.kind, b.kind) ||
      cmp(a.code, b.code),
  );
  const sortObj = (o: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(o).sort((a, b) => cmp(a[0], b[0])));
  const out: PlacesFile = { localities: loc, counties: sortObj(counties), zips: sortObj(zips) };
  if (landmarks) out.landmarks = sortLandmarks(landmarks);
  return out;
}

/**
 * Landmarks as places.json.gz holds them: degrees rounded to 6 decimals,
 * sorted by lon, lat, name, a point filed twice (one landmark in two
 * counties' RT7) kept once.
 */
export function sortLandmarks(landmarks: Landmark[]): Landmark[] {
  const deg = (v: number): number => Math.round(v * 1e6) / 1e6;
  const out = landmarks
    .map((l) => ({ name: l.name, lon: deg(l.lon), lat: deg(l.lat) }))
    .sort((a, b) => a.lon - b.lon || a.lat - b.lat || cmp(a.name, b.name));
  return out.filter(
    (l, i) =>
      i === 0 ||
      l.lon !== atIndex(out, i - 1).lon ||
      l.lat !== atIndex(out, i - 1).lat ||
      l.name !== atIndex(out, i - 1).name,
  );
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
