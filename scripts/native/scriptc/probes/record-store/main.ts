import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { exerciseRecords } from "./scenario.ts";
const root = process.argv[2];
if (!root) throw new Error("Pass an explicit existing profile directory");
await exerciseRecords(scriptcSqliteFileHost, root, process.argv[3] === "read");
