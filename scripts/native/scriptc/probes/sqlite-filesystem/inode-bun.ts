import { createNativeSqliteUserFs } from "../../../../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts";
import { exerciseInodes } from "./inode-scenario.ts";
const rootDirectory = process.argv[2];
if (!rootDirectory) throw new Error("Pass an existing isolated directory");
await exerciseInodes(() => createNativeSqliteUserFs({ rootDirectory }), process.argv[3] === "read");
