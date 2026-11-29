// Bun composition root for the shared SQLite inode and version storage policy.
import { bunSqliteFileHost } from "./bun-sqlite-host.ts";
import { createSqliteUserFs, createSqliteUserFsStorage } from "./sqlite-user-fs.ts";

export {
  NATIVE_SQLITE_USER_FS_DATABASE_FILE,
  NATIVE_SQLITE_USER_FS_SCHEMA_VERSION,
  NATIVE_SQLITE_USER_FS_CODEC_VERSION,
} from "./sqlite-user-fs.ts";
export type { NativeSqliteUserFsStorage } from "./sqlite-user-fs.ts";

export function createNativeSqliteUserFsStorage(options: { rootDirectory: string }) {
  return createSqliteUserFsStorage({ ...options, host: bunSqliteFileHost });
}

export function createNativeSqliteUserFs(options: { rootDirectory: string }) {
  return createSqliteUserFs({ ...options, host: bunSqliteFileHost });
}
