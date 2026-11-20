// Test helper: opens a CT fixture clip as a Shapefile.
import { readFileSync, existsSync } from "node:fs";
import { readShapefile, type Shapefile } from "../shp/shapefile.ts";

const DIR = "test-fixtures/atlas-history/ct";

export function openFixture(name: string): Shapefile {
  const cpg = `${DIR}/${name}.cpg`;
  return readShapefile(
    {
      shp: new Uint8Array(readFileSync(`${DIR}/${name}.shp`)),
      dbf: new Uint8Array(readFileSync(`${DIR}/${name}.dbf`)),
      prj: readFileSync(`${DIR}/${name}.prj`, "latin1"),
      cpg: existsSync(cpg) ? readFileSync(cpg, "latin1") : null,
    },
    { accept: [3, 5], what: name },
  );
}
