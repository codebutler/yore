// apps/atlas/tiger-files.ts
// A TIGER disc's routing, place and address files as Blobs, from its
// meta.json `tiger` member (editions.ts `tigerMeta`): the one mapping from
// meta paths to `TigerFiles`, used by the app (data-source.ts, off the
// mounted disc) and by scripts and tests (off an ISO's bytes). Headless.

import type { TigerMeta } from "./editions.ts";
import type { StreetClass } from "./tiger/streets.ts";

/**
 * A TIGER edition's routing, place and address files, each a Blob (read
 * lazily: the route worker slices them). `address` is keyed by state FIPS
 * code ("09"). `format` is the disc's: "pmtiles" routes on local.bin and
 * graph-geom.bin, "street" on streets.bin (its class table in `classes`),
 * graph.bin v3 and lines.bin (unused by routing until the progressive route
 * preview lands).
 */
export type TigerFiles =
  | {
      format: "pmtiles";
      year: number;
      graph: Blob;
      graphGeom: Blob;
      local: Blob;
      places: Blob;
      highways: Blob;
      address: Record<string, Blob>;
    }
  | {
      format: "street";
      year: number;
      streets: Blob;
      graph: Blob;
      lines: Blob;
      places: Blob;
      highways: Blob;
      address: Record<string, Blob>;
      classes: StreetClass[];
    };

/** A disc's files as its meta names them; `at(path)` reads one (a rooted disc path). */
export async function tigerFilesOf(
  t: TigerMeta,
  at: (path: string) => Blob | Promise<Blob>,
): Promise<TigerFiles> {
  const address: Record<string, Blob> = {};
  for (const st of t.states) address[st] = await at(t.address.replace("{ss}", st));
  if (t.format === "street")
    return {
      format: "street",
      year: t.year,
      streets: await at(t.streets),
      graph: await at(t.graph),
      lines: await at(t.lines),
      places: await at(t.places),
      highways: await at(t.highways),
      address,
      classes: t.classes,
    };
  return {
    format: "pmtiles",
    year: t.year,
    graph: await at(t.graph),
    graphGeom: await at(t.graphGeom),
    local: await at(t.local),
    places: await at(t.places),
    highways: await at(t.highways),
    address,
  };
}
