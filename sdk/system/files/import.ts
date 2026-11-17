// Native file-ingestion boundary, like the native binary/stream helpers:
// Blob payloads and resource forks are not part of the portable Files record.
// Imported writes still use the selected VFS, permissions, history and events.
import { fileOperation } from "./internal/files-binding.ts";
import type { FileEntry, WriteRecord } from "./internal/entries.ts";
import type { WriteOptions } from "../files.ts";

export type { WriteRecord } from "./internal/entries.ts";

/** Store an imported Blob and its resource forks without flattening their payloads. */
export async function writeImportedRecord(
  path: string,
  record: WriteRecord,
  opts?: WriteOptions,
): Promise<FileEntry> {
  return fileOperation("write")(path, record, opts);
}
