// A write that puts what a file holds in another form (a secret in it sealed,
// where an older Yore wrote it out). What it replaces is not kept as a version:
// that would be one more copy of the old form. So nothing may be lost with it,
// and it is refused (ECHANGED) where the file is not as its writer read it, on
// Yore's own disk too. For the desktop's own code: a program's write keeps what
// it replaces, and has no say in it.

import type { FileEntry, FileRecord, WriteOptions } from "../../files.ts";
import type { WriteCtx } from "./file-records.ts";
import { fileOperation } from "./files-binding.ts";

/** A file as its writer read it. */
export interface Reworded {
  readonly modifiedAt: number;
  readonly size?: number | undefined;
  readonly generation?: number | undefined;
}

/** A symbol, so that no program's options can hold it: they come as JSON. It
 *  does not cross a worker's messages either: there the write would be an
 *  ordinary one, which keeps a version. So it is only for code that runs where
 *  the files are bound, as the calendar's does. */
const REWORDS = Symbol("rewords");

interface RewordOptions extends WriteOptions {
  readonly [REWORDS]: Reworded;
}

export function rewordById(id: string, record: FileRecord, base: Reworded): Promise<FileEntry> {
  const options: RewordOptions = { base, [REWORDS]: base };
  return fileOperation("writeById")(id, record, options);
}

/** What a write's context says of it: nothing for any other write. */
export function rewordContext(options: WriteOptions): Pick<WriteCtx, "rewords"> {
  const rewords = (options as Partial<RewordOptions>)[REWORDS];
  return rewords ? { rewords } : {};
}
