import { bunSqliteFileHost } from "../../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { exerciseSqlite } from "./scenario.ts";
const root = process.argv[2];
if (!root) throw new Error("Pass an existing isolated directory");
await exerciseSqlite(bunSqliteFileHost, root, process.argv[3] === "read");
