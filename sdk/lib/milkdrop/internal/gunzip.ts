// Gunzip into one buffer sized from the gzip footer, so a big pack is never
// held twice while its chunks are joined (DecompressionStream's chunks are
// written straight into place).

/** The decompressed bytes of one gzip member (a view is read in place). */
export async function gunzip(gz: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const bytes = gz instanceof Uint8Array ? gz : new Uint8Array(gz);
  // ISIZE: the input's size modulo 2^32, the member's last four bytes.
  const expected =
    bytes.byteLength >= 18
      ? new DataView(bytes.buffer, bytes.byteOffset + bytes.byteLength - 4, 4).getUint32(0, true)
      : 0;
  let out = new Uint8Array(expected);
  let at = 0;
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) {
      // The footer was wrong (or past 4 GiB): grow, and pay the copy.
      const grown = new Uint8Array(Math.max(out.length * 2, at + value.length));
      grown.set(out.subarray(0, at));
      out = grown;
    }
    out.set(value, at);
    at += value.length;
  }
  return at === out.length ? out : out.subarray(0, at);
}
