import { bunSqliteFileHost } from "../../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { bunRealFileAttributes } from "../../../../../sdk/platform/native/real-file-attributes.ts";
import { bunRenameNew } from "../../../../../sdk/platform/native/real-file-rename.ts";
import { macInodePath } from "../../../../../sdk/platform/native/macos/inode-path.ts";
import { bunOpenHeld } from "../../../../../sdk/platform/native/real-file-holds.ts";
import { crossRuntime, exerciseRealFiles } from "./scenario.ts";

const host = {
  sqlite: bunSqliteFileHost,
  attributes: bunRealFileAttributes(),
  renameNew: bunRenameNew(),
  inodePath: macInodePath,
  openHeld: bunOpenHeld,
};
const [mode, dir] = process.argv.slice(2);
if (mode && dir) await crossRuntime(host, mode, dir);
else await exerciseRealFiles(host);
