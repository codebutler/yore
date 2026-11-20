// scripts/atlas/tiger/county-shp.ts
// A shapefile county's layers as bytes, the input of the shapefile reader
// (Task 5 adds its functions). Types only for now.

/** One layer's table: the .dbf bytes and its .cpg text (null: none, so Latin-1). */
export interface DbfInput {
  dbf: Uint8Array;
  cpg: string | null;
}

/** The layer files of one county that the build reads. */
export interface ShpCountyFiles {
  edges: DbfInput & { shp: Uint8Array; prj: string };
  /** FACES is read for its .dbf only (side geography by TFID). */
  faces: DbfInput;
  featnames: DbfInput | null;
  addr: DbfInput | null;
}
