import { createPortableIdentity } from "../../../portable-identity.ts";
import { bunSqliteFileHost } from "../../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { exerciseIdentity } from "./scenario.ts";
const root = process.argv[2];
if (!root) throw new Error("Pass an explicit existing profile directory");
await exerciseIdentity(
  bunSqliteFileHost,
  root,
  process.argv[3] === "read",
  createPortableIdentity({
    path: root + "/yore-identity.sqlite3",
    host: bunSqliteFileHost,
  }),
);
