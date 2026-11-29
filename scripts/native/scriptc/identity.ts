import { resolve } from "node:path";
import { createPortableIdentity } from "../portable-identity.ts";
import { scriptcSqliteFileHost } from "./sqlite.ts";

/** Bind only inside an explicitly selected, existing native profile. */
export function createScriptcIdentity(directory: string) {
  return createPortableIdentity({
    path: resolve(directory, "yore-identity.sqlite3"),
    host: scriptcSqliteFileHost,
  });
}
