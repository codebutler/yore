// Bun realization of shared native record storage. Domain codecs and schemas
// remain supplied by each persistence contract.
import { bunSqliteFileHost } from "../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createSqliteRecordStore, type RecordStoreOptions } from "./record-store-core.ts";
export type { RecordTransaction } from "./record-store-core.ts";

export function createRecordStore<T>(options: RecordStoreOptions<T>) {
  return createSqliteRecordStore({ ...options, host: bunSqliteFileHost });
}
