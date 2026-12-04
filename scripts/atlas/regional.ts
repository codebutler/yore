// A decoder hands Atlas WGS84 geometry and display classes. Road names are
// independent of house-number ranges: an edition can supply the former alone.
import { cpSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { TILE_DEG, type Locality } from "../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "./tiger/buckets.ts";
import { TigerDiscBuild, discMeta, gzip } from "./tiger/disc.ts";
import type { StreetName } from "../../apps/atlas/search-index.ts";
import type { TigerChain } from "./tiger/county.ts";
import { emptyStats } from "./tiger/county.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";

const coordinate = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const name = z.string().trim().min(1);
const range = z.object({
  imputed: z.boolean().default(false),
  side: z.enum(["L", "R"]),
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  zip: z.string().default(""),
  place: z.string().default(""),
});
const road = z.object({
  points: z.array(coordinate).min(2),
  namePoint: coordinate.optional(),
  names: z.array(name),
  town: name.optional(),
  routingClass: z.enum(["A1", "A2", "A3", "A4"]).nullable().default(null),
  draw: z.enum(["P", "S", "A", "L", "O"]),
  district: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  ranges: z.array(range).default([]),
});

export interface RegionalEdition {
  region: string;
  year: number;
  supplier: string;
  volumeLabel: string;
  routable?: boolean;
  /** Include other roads in the overview when the entire survey lacks a route class. */
  unclassifiedOverview?: boolean;
  boundaries?: string;
  sourceMetadata?: string;
  railTiles?: string;
  annotationTiles?: string;
}

/** Build in scratch and replace the output only after the ISO has been written. */
export function buildRegionalDisc(
  edition: RegionalEdition,
  records: Iterable<unknown>,
  output: string,
  localities: Iterable<Locality> = [],
): void {
  const work = mkdtempSync(join(tmpdir(), "atlas-region-"));
  try {
    const disc = join(work, "disc");
    mkdirSync(disc);
    const build = new TigerDiscBuild({
      codes: "regional",
      routing: edition.routable ?? false,
      unclassifiedOverview: edition.unclassifiedOverview ?? false,
      junctions: "noded",
      year: edition.year,
      work,
      bucketDeg: BUCKET_DEG,
      tileDeg: TILE_DEG,
    });
    const districts = new Set<string>();
    const names = new Map<string, StreetName>();
    const pending = new Map<string, TigerChain[]>();
    let batchId = 0;
    function flush(district: string, chains: TigerChain[]) {
      const stats = emptyStats();
      stats.chains = stats.roads = chains.length;
      for (const c of chains) stats.byCfcc[c.cfcc] = (stats.byCfcc[c.cfcc] ?? 0) + 1;
      build.addAssembled(district, ":" + String(++batchId), {
        chains,
        stats,
        counties: {},
        landmarks: [],
        localities: [],
      });
      pending.delete(district);
    }
    let id = 0;
    for (const raw of records) {
      const row = road.parse(raw);
      districts.add(row.district);
      const pts = row.points.map(([x, y]): [number, number] => [
        Math.round(x * 1e6),
        Math.round(y * 1e6),
      ]);
      const features = row.names.map((name) => ({ name, dirp: "", dirs: "", type: "" }));
      const chains = pending.get(row.district) ?? [];
      pending.set(row.district, chains);
      chains.push({
        tlid: ++id,
        pts,
        primary: features[0] ?? null,
        alts: features.slice(1),
        cfcc: row.draw,
        cls: row.routingClass,
        stateL: row.district,
        stateR: row.district,
        addressed: true,
        skippedRanges: 0,
        ranges: row.ranges.map((r) => ({ ...r, cousub: "" })),
      });
      if (chains.length === 2000) flush(row.district, chains);
      // Keep partial batches bounded on sources with thousands of districts.
      if (pending.size > 64) for (const [district, batch] of pending) flush(district, batch);
      const point = row.namePoint ?? row.points[Math.floor(row.points.length / 2)];
      if (point)
        for (const name of row.names) {
          const key = JSON.stringify([row.town ?? row.district, name]);
          const street: StreetName = names.get(key) ?? {
            name,
            district: row.town ?? row.district,
            lon: point[0],
            lat: point[1],
            extent: [Infinity, Infinity, -Infinity, -Infinity],
          };
          for (const [lon, lat] of row.points) {
            const box = street.extent;
            box[0] = Math.min(box[0], lon);
            box[1] = Math.min(box[1], lat);
            box[2] = Math.max(box[2], lon);
            box[3] = Math.max(box[3], lat);
          }
          names.set(key, street);
        }
    }
    for (const [district, chains] of pending) flush(district, chains);
    if (!id) throw new Error("Regional street edition has no geometry");
    build.addLocalities(localities);
    build.endCounties();
    const states = [...districts].sort();
    mkdirSync(join(disc, "find"), { recursive: true });
    writeFileSync(
      join(disc, "find", "streets.json.gz"),
      gzip(new TextEncoder().encode(JSON.stringify([...names.values()]))),
    );
    names.clear();
    const { classes } = build.buildStreets(disc, states);
    if (edition.boundaries) {
      copyFileSync(edition.boundaries, join(disc, "boundaries.pmtiles"));
    }
    const meta = discMeta({
      format: "street",
      year: edition.year,
      bbox: build.bbox,
      volumeLabel: edition.volumeLabel,
      builtFrom: edition.supplier,
      states,
      classes,
      codes: "regional",
      routing: build.routing,
    });
    writeFileSync(
      join(disc, "meta.json"),
      gzip(
        new TextEncoder().encode(
          JSON.stringify({
            ...meta,
            ...(edition.boundaries ? { communeBoundaries: true } : {}),
            ...(edition.railTiles ? { editionRail: true } : {}),
            ...(edition.annotationTiles ? { placedAnnotations: true } : {}),
            region: edition.region,
            streetNames: "/find/streets.json.gz",
          }),
        ),
      ),
    );
    if (edition.railTiles) copyFileSync(edition.railTiles, join(disc, "rail.pmtiles"));
    if (edition.annotationTiles)
      copyFileSync(edition.annotationTiles, join(disc, "annotations.pmtiles"));
    if (edition.sourceMetadata)
      cpSync(edition.sourceMetadata, join(disc, "sources"), { recursive: true });
    writeIsoReplacing({ volumeLabel: edition.volumeLabel, dir: disc, out: output });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
