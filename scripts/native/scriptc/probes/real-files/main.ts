import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { scriptcInodePath, scriptcRealFileAttributes } from "../../real-files.ts";
import { exerciseRealFiles } from "./scenario.ts";

await exerciseRealFiles({
  sqlite: scriptcSqliteFileHost,
  attributes: scriptcRealFileAttributes(),
  inodePath: scriptcInodePath,
});
