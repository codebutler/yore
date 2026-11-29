// scripts/atlas/tiger/shp-fixture.ts
// Reads the committed Haddam, CT shapefile clip (test-fixtures/tiger/09007-shp/<year>/,
// written by fetch-shp-fixture.mjs) as the byte inputs the shapefile reader takes.

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { DbfInput, ShpCountyFiles } from "./county-shp.ts";

/** The years with a committed clip (the spec's Testing list: 2007, 2009, 2010, 2020 and 2025). */
export type ShpFixtureYear = 2007 | 2009 | 2010 | 2020 | 2025;

const DIR = new URL("../../../test-fixtures/tiger/09007-shp/", import.meta.url);

function bytes(year: number, name: string): Uint8Array {
  return new Uint8Array(gunzipSync(readFileSync(new URL(`${String(year)}/${name}.gz`, DIR))));
}

function text(year: number, name: string): string | null {
  try {
    return new TextDecoder().decode(bytes(year, name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

function table(year: number, layer: string): DbfInput {
  return { dbf: bytes(year, `${layer}.dbf`), cpg: text(year, `${layer}.cpg`) };
}

/** The clipped county layers for one year (Haddam's edges, names, ranges and faces; the county is the year row's `haddam`). */
export function ctShpFiles(year: ShpFixtureYear): ShpCountyFiles {
  return {
    edges: {
      ...table(year, "edges"),
      shp: bytes(year, "edges.shp"),
      prj: new TextDecoder().decode(bytes(year, "edges.prj")),
    },
    faces: table(year, "faces"),
    featnames: table(year, "featnames"),
    addr: table(year, "addr"),
  };
}

/** The state's place and cousub tables (unclipped) and the county table (Connecticut's rows). */
export function ctShpNames(year: ShpFixtureYear): {
  place: DbfInput;
  cousub: DbfInput;
  county: DbfInput;
} {
  return {
    place: table(year, "place"),
    cousub: table(year, "cousub"),
    county: table(year, "county"),
  };
}
