import { looksBinary } from "./internal/binary.ts";

/** Samples a decoded file's UTF-8 bytes at both ends and in the middle.
 * A bounded sample keeps the routing detector's control-byte policy shared. */
export function looksBinaryContent(bytes: Uint8Array): boolean {
  const sampleSize = 4096;
  for (const start of [
    0,
    Math.max(0, Math.floor((bytes.length - sampleSize) / 2)),
    Math.max(0, bytes.length - sampleSize),
  ]) {
    if (looksBinary(bytes.subarray(start, start + sampleSize))) return true;
  }
  return false;
}
