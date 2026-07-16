// Transparent gzip for disc-package payloads (issue #297).
//
// Disc shards may be stored gzip-compressed to shrink both the download and the
// at-rest (IndexedDB) footprint of a mounted disc — Omnia's encyclopedia/
// dictionary/etc. JSON compresses ~8-10×. Compression is detected by the gzip
// magic bytes (1f 8b), NOT by filename, so a disc can freely mix compressed and
// plain files and callers never track which is which. Already-compressed media
// (PNG/JPEG/MP3/…) is simply left uncompressed by the builder and passes through
// untouched.
//
// Decoding rides Chromium's native DecompressionStream — no vendored decoder,
// works under COEP. Pure leaf module: only web globals (Blob, Response,
// DecompressionStream), so it imports cleanly headless for `bun test`.

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

/**
 * True if the first two bytes are the gzip magic. JSON/UTF-8 text never starts
 * with 1f 8b (it's `{`, `[`, whitespace, or a BOM), so this is unambiguous for
 * our payloads.
 * @param {Uint8Array} bytes
 */
export function isGzip(bytes: Uint8Array) {
  return bytes.length >= 2 && bytes[0] === GZIP_MAGIC_0 && bytes[1] === GZIP_MAGIC_1;
}

/**
 * Decompress a Blob if it's gzip-framed, else return it unchanged.
 * @param {Blob} blob
 * @returns {Promise<Blob>}
 */
export async function gunzipBlob(blob: Blob): Promise<Blob> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (!isGzip(head)) return blob;
  const stream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).blob();
}

/**
 * Read a Blob as UTF-8 text, transparently gunzipping if it's gzip-framed.
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export async function readMaybeGzText(blob: Blob): Promise<string> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (!isGzip(head)) return blob.text();
  const stream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
