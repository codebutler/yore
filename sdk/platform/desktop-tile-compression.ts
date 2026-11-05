import { compressionHost } from "./compression.ts";

/** Portable, lossless tile compression. An unavailable host or refused stream
 * returns null so the caller can use an uncompressed tile or request a frame. */
export async function deflateTiles(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (!bytes.length) return null;
  try {
    const compressed = await compressionHost().compress(bytes, "deflate");
    return compressed.length < bytes.length ? compressed : null;
  } catch {
    return null;
  }
}

/** The host caps output before assembling it so a tiny hostile stream cannot
 * allocate an unbounded frame. */
export async function inflateTiles(bytes: Uint8Array, limit: number): Promise<Uint8Array | null> {
  if (!bytes.length) return null;
  try {
    return await compressionHost().decompress(bytes, "deflate", limit);
  } catch {
    return null;
  }
}
