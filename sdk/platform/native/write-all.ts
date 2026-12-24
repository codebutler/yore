import type { FileHandle } from "node:fs/promises";
import { YoreError } from "../../std/errors.ts";

/** Writes all of `bytes`, `at` bytes into the file: a disk that is nearly full
 *  takes a part. */
export async function writeAll(file: FileHandle, bytes: Uint8Array, at: number): Promise<void> {
  for (let done = 0; done < bytes.length; ) {
    const { bytesWritten } = await file.write(bytes, done, bytes.length - done, at + done);
    if (!bytesWritten) throw new YoreError("This computer's disk is full", "ENOSPC");
    done += bytesWritten;
  }
}
