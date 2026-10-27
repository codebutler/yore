// Reads a fetch response's body into ONE buffer, reporting how much has
// arrived after every chunk: a large download shows its progress, and a
// stalled one can be told from a slow one. With a Content-Length the chunks
// are written in place into a buffer of that size (no join copy); without
// one, or when the body overruns it, the buffer grows geometrically.

/** Bytes so far, and the body's size when the response says it. */
export interface BodyProgress {
  readonly loaded: number;
  readonly total: number | null;
}

/** The whole body of `response`; `onProgress` hears once when the headers
 *  are in (0 bytes) and after every chunk. */
export async function readBody(
  response: Response,
  onProgress: (progress: BodyProgress) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  // A content-encoded body's Content-Length counts the encoded bytes, not
  // the ones the reader hands out.
  const encoding = response.headers.get("content-encoding");
  const length = Number(response.headers.get("content-length"));
  let total: number | null =
    (!encoding || encoding === "identity") && Number.isSafeInteger(length) && length > 0
      ? length
      : null;
  onProgress({ loaded: 0, total });
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onProgress({ loaded: bytes.length, total: total === null ? null : bytes.length });
    return bytes;
  }
  let out = new Uint8Array(total ?? 64 * 1024);
  let at = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) {
      // No length, or the body is longer than it said: grow, and stop
      // claiming a total that is wrong.
      if (total !== null) total = null;
      const grown = new Uint8Array(Math.max(out.length * 2, at + value.length));
      grown.set(out.subarray(0, at));
      out = grown;
    }
    out.set(value, at);
    at += value.length;
    onProgress({ loaded: at, total });
  }
  return at === out.length ? out : out.subarray(0, at);
}
