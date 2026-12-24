/**
 * A Blob as a part of another one.
 *
 * `new Blob([a, b])` makes one out of several, in a browser without reading
 * them. Bun leaves out every part that reads a file on the disk, and says
 * nothing: the new Blob is short by what the file holds.
 */

/** Whether `blob` keeps its bytes as a part of another Blob. */
export function isJoinable(blob: Blob): boolean {
  if (blob.size === 0) return true;
  try {
    return new Blob([blob.slice(0, 1), "."]).size === 2;
  } catch {
    // The host refuses to lose them (native/joined-blobs.ts).
    return false;
  }
}

/** A file that is being written, where it is. */
interface InPlaceWriter {
  readonly size: number;
  writeAt(offset: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
  truncate(size: number): Promise<void>;
}

/** Makes a file `size` bytes long, one that is too large to be put together
 *  anew: cut, or longer by zeros. */
export async function resizeInPlace(writer: InPlaceWriter, size: number): Promise<void> {
  if (size > writer.size) await writer.writeAt(size - 1, new Uint8Array(1));
  else await writer.truncate(size);
}

/** `blob`, or a copy of it in memory where it could not be a part of another.
 *  Ask for it before you join a Blob you were given. */
export async function joinableBlob(blob: Blob): Promise<Blob> {
  return isJoinable(blob) ? blob : new Blob([await blob.arrayBuffer()], { type: blob.type });
}
