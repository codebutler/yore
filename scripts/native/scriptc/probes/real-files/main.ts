import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { scriptcInodePath, scriptcRealFileAttributes } from "../../real-files.ts";
import { openHeld } from "../../../../../sdk/platform/native/real-files.ts";
import { crossRuntime, exerciseRealFiles } from "./scenario.ts";

const host = {
  sqlite: scriptcSqliteFileHost,
  attributes: scriptcRealFileAttributes(),
  inodePath: scriptcInodePath,
  openHeld,
};
const [mode, dir] = process.argv.slice(2);
if (mode && dir) await crossRuntime(host, mode, dir);
else await exerciseRealFiles(host);
