import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { exerciseSqlite } from "./scenario.ts";
const root = process.argv[2];
if (!root) throw new Error("Pass an existing isolated directory");
await exerciseSqlite(scriptcSqliteFileHost, root, process.argv[3] === "read");
