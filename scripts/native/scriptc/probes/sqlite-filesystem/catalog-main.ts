import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { createCatalogProbe } from "./catalog-host.ts";
import { exerciseCatalog } from "./catalog-scenario.ts";
const rootDirectory = process.argv[2];
if (!rootDirectory) throw new Error("Pass an existing isolated directory");
await exerciseCatalog(
  () => createCatalogProbe(rootDirectory, scriptcSqliteFileHost),
  process.argv[3] === "read",
);
