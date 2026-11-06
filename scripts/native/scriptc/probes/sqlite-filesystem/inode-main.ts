import { createSqliteUserFs } from "../../../../../sdk/system/files/internal/backends/sqlite-user-fs.ts";
import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { exerciseInodes } from "./inode-scenario.ts";
const rootDirectory = process.argv[2];
if (!rootDirectory) throw new Error("Pass an existing isolated directory");
await exerciseInodes(
  () => createSqliteUserFs({ rootDirectory, host: scriptcSqliteFileHost }),
  process.argv[3] === "read",
);
