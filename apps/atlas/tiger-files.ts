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
 * code ("09"). A street-format disc routes on streets.bin (its class table
 * in `classes`) and graph.bin v3; lines.bin is unused by routing until the
 * progressive route preview lands. A disc with no routing (the 1980 DIME
 * disc) has no graph (its lines.bin, when present, is its major streets'
 * overview), and is read for Find and addresses only.
 */
export interface TigerFiles {
  format: "street" | "street-delta";
  year: number;
  streets: Blob;
  streetsDelta?: Blob;
  graph: Blob | null;
  lines: Blob | null;
  places: Blob;
  highways: Blob;
  streetNames?: Blob;
  address: Record<string, Blob>;
  classes: StreetClass[];
  /** The installed disc's identity (overlay-merge.ts `discIdentityOf`: the
   *  package, its version, the stored file and its digest), when the app read
   *  the files off an installed disc: what the street index files the worker
   *  keeps are filed under, so a disc update reads none of the old ones. */
  identity?: string;
}

/** A disc's files as its meta names them; `at(path)` reads one (a rooted disc path). */
export async function tigerFilesOf(
  t: TigerMeta,
  at: (path: string) => Blob | Promise<Blob>,
  baseAt?: (path: string) => Blob | Promise<Blob>,
): Promise<TigerFiles> {
  const delta = t.delta;
  if (delta && !baseAt) {
    throw new Error(
      `atlas: ${String(t.year)} street-delta disc requires base disc files (${delta.base})`,
    );
  }
  const unchanged = delta ? new Set(delta.unchanged) : null;
  const pick = (path: string): Blob | Promise<Blob> =>
    delta && unchanged?.has(path) && baseAt ? baseAt(path) : at(path);
  const address: Record<string, Blob> = {};
  for (const st of t.states) address[st] = await pick(t.address.replace("{ss}", st));
  return {
    format: t.format,
    year: t.year,
    streets: delta && baseAt ? await baseAt(t.streets) : await at(t.streets),
    ...(delta ? { streetsDelta: await at(delta.streetsDelta) } : {}),
    graph: t.graph === null ? null : await pick(t.graph),
    lines: t.lines === null ? null : await pick(t.lines),
    places: await pick(t.places),
    highways: await pick(t.highways),
    ...(t.streetNames ? { streetNames: await pick(t.streetNames) } : {}),
    address,
    classes: t.classes,
  };
}
