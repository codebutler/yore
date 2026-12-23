// A neighbor's file read in parts, for one that is too long for a single
// answer: a part at a time, or all of them one after another. Each part says
// how long the file is and when it changed; parts of two different files are
// never put together.

import { YoreError } from "../../../std/errors.ts";
import type { FilePart } from "./client.ts";
import { MAX_PART_BYTES } from "./protocol.ts";
import type { NeighborReadSource } from "./sources.ts";

/** How many parts are asked for at once; the host gives no more of them. */
const AT_ONCE = 2;

/** Opens the file whose parts `ask` gets; null when its computer can only give
 *  files whole. */
export async function openParts(
  ask: (at: number, count: number) => Promise<FilePart | null>,
): Promise<NeighborReadSource | null> {
  const first = await ask(0, MAX_PART_BYTES);
  if (!first || first.size === null) return null;
  const { size, modifiedAt } = first;
  const part = async (at: number, count: number): Promise<Uint8Array> => {
    if (at + count <= first.bytes.length) return first.bytes.subarray(at, at + count);
    const got = await ask(at, count);
    if (got?.size !== size || got.modifiedAt !== modifiedAt)
      throw new YoreError("The file changed while it was read", "ESTALE");
    if (got.bytes.length !== count) throw new YoreError("A part of the file is missing", "EIO");
    return got.bytes;
  };
  return {
    size,
    async read(offset, length) {
      const end = Math.min(size, offset + length);
      const out = new Uint8Array(Math.max(0, end - offset));
      for (let at = offset; at < end; at += AT_ONCE * MAX_PART_BYTES) {
        const starts = Array.from({ length: AT_ONCE }, (_, n) => at + n * MAX_PART_BYTES);
        await Promise.all(
          starts
            .filter((start) => start < end)
            .map(async (start) => {
              out.set(await part(start, Math.min(MAX_PART_BYTES, end - start)), start - offset);
            }),
        );
      }
      return out;
    },
    close: () => Promise.resolve(),
  };
}
