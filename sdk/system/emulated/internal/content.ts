// A file's parts as the bytes its digest is made of, without all of them in
// memory: a program may be as large as its disc.

import { YoreError } from "../../../std/errors.ts";
import {
  sha256Hex,
  sha256HexOfBlobOffThread,
  type PieceSource,
} from "../../packages/internal/verify.ts";
import type { ContentPart } from "../../emulated.ts";

/** Up to here the bytes are put together, and the host's own code does it. */
const WHOLE_BYTES = 32 * 1024 * 1024;

const encoder = new TextEncoder();
const sizeOf = (part: Blob | Uint8Array) => (part instanceof Blob ? part.size : part.length);

/** The parts one after another, each after its length; one alone as it is. A
 *  read gives bytes of one part, so it may give fewer than were asked for. */
export function contentSource(parts: readonly ContentPart[]): PieceSource {
  const runs: (Blob | Uint8Array)[] = [];
  for (const part of parts) {
    const run = typeof part === "string" ? encoder.encode(part) : part;
    if (parts.length > 1) runs.push(encoder.encode(`${String(sizeOf(run))}:`));
    runs.push(run);
  }
  return {
    size: runs.reduce((size, run) => size + sizeOf(run), 0),
    async read(at, count) {
      let start = 0;
      for (const run of runs) {
        const from = at - start;
        start += sizeOf(run);
        if (at >= start) continue;
        // Each is read by itself. Joined to others in a Blob, one that is a
        // file on the computer's disk may count as empty (Bun), and two programs
        // of the same length would be the same one. (A copy of the bytes: a view
        // takes all it is a view of along to a worker.)
        return run instanceof Blob
          ? new Uint8Array(await run.slice(from, from + count).arrayBuffer())
          : run.slice(from, from + count);
      }
      return new Uint8Array();
    },
  };
}

/** The SHA-256 of `contentSource(parts)`. */
export async function digestOfParts(parts: readonly ContentPart[]): Promise<string> {
  const source = contentSource(parts);
  if (source.size > WHOLE_BYTES) return sha256HexOfBlobOffThread(source);
  const bytes = new Uint8Array(source.size);
  for (let at = 0; at < bytes.length; ) {
    const piece = await source.read(at, bytes.length - at);
    if (!piece.length) throw new YoreError("The file is shorter than it was", "EIO");
    bytes.set(piece, at);
    at += piece.length;
  }
  return sha256Hex(bytes);
}
