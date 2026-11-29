import { bunSqliteFileHost } from "../../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { exerciseRecords } from "./scenario.ts";
const root = process.argv[2];
if (!root) throw new Error("Pass an explicit existing profile directory");
await exerciseRecords(bunSqliteFileHost, root, process.argv[3] === "read");
