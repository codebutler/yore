// Gunzip into one buffer sized from the gzip footer, so a big pack is never
// held twice while its chunks are joined (DecompressionStream's chunks are
// written straight into place).

/** The decompressed bytes of one gzip member. */
export async function gunzip(gz: ArrayBuffer): Promise<Uint8Array> {
  // ISIZE: the input's size modulo 2^32, the member's last four bytes.
  const expected = gz.byteLength >= 18 ? new DataView(gz, gz.byteLength - 4).getUint32(0, true) : 0;
  let out = new Uint8Array(expected);
  let at = 0;
  const reader = new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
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
