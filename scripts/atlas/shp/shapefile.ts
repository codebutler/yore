/** One source shapefile: its shapes, its attribute table and its coordinate system. */
import { encodingFromCpg, readDbf, type DbfTable } from "./dbf.ts";
import { parsePrj, type Crs, type GeoDatum } from "./prj.ts";
import { readShp, type ShapeType, type ShpRecord } from "./shp.ts";

export interface Shapefile {
  crs: Crs;
  table: DbfTable;
  shapes: ShpRecord[];
  type: ShapeType;
}

export function readShapefile(
  files: { shp: Uint8Array; dbf: Uint8Array; prj: string; cpg: string | null },
  opts: {
    accept: readonly ShapeType[];
    what: string;
    /** The geographic datums the caller accepts and handles (parsePrj's default otherwise). */
    datums?: readonly GeoDatum[];
  },
): Shapefile {
  const { what } = opts;
  const crs = parsePrj(files.prj, `${what}.prj`, opts.datums);
  const table = readDbf(files.dbf, {
    encoding: encodingFromCpg(files.cpg, `${what}.cpg`),
    what: `${what}.dbf`,
  });
  const shp = readShp(files.shp, { accept: opts.accept, what: `${what}.shp` });
  if (shp.records.length !== table.count)
    throw new Error(
      `${what}: ${String(shp.records.length)} shapes, ${String(table.count)} rows (the .shp and .dbf disagree)`,
    );
  return { crs, table, shapes: shp.records, type: shp.type };
}
