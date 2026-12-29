// Bun leaves a part out of a new Blob when it reads a file on the disk, and
// says nothing. What is written from such a Blob is a file that lost what it
// had. Where Blobs of files are handed out (real-file-blobs.ts), making one
// that is shorter than its parts fails instead, before anything is written.
// Who joins Blobs asks for ones that can be (`joinableBlob`, sdk/std).
import { YoreError } from "../../std/errors.ts";

const lengthOf = (part: unknown): number =>
  part instanceof Blob
    ? part.size
    : part instanceof ArrayBuffer || ArrayBuffer.isView(part)
      ? part.byteLength
      : 0;

/** `made`, which was made of `parts`; fails when it is not all of them. */
function whole<T>(made: T, parts: unknown): T {
  if (!(made instanceof Blob) || !Array.isArray(parts) || parts.length < 2) return made;
  let least = 0;
  for (const part of parts) least += lengthOf(part);
  if (made.size < least)
    throw new YoreError("EIO: a file on the disk cannot be a part of a new Blob here", "EIO");
  return made;
}

const checked = <C extends typeof Blob | typeof File>(kind: C): C =>
  new Proxy(kind, {
    construct: (target, given: unknown[], as) =>
      whole(Reflect.construct(target, given, as) as object, given[0]),
  });

let isChecked = false;
/** Has this program's own `Blob` and `File` refuse to lose a part. */
export function checkJoinedBlobs(): void {
  if (isChecked) return;
  isChecked = true;
  globalThis.Blob = checked(globalThis.Blob);
  globalThis.File = checked(globalThis.File);
}
