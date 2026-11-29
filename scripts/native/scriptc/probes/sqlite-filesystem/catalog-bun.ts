import { bunSqliteFileHost } from "../../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createCatalogProbe } from "./catalog-host.ts";
import { exerciseCatalog } from "./catalog-scenario.ts";
const rootDirectory = process.argv[2];
if (!rootDirectory) throw new Error("Pass an existing isolated directory");
await exerciseCatalog(
  () => createCatalogProbe(rootDirectory, bunSqliteFileHost),
  process.argv[3] === "read",
);
