/** Portable, lossless tile compression. The decoder caps output before
 * assembling it so a tiny hostile stream cannot allocate an unbounded frame. */
export async function deflateTiles(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (!bytes.length || typeof CompressionStream === "undefined") return null;
  try {
    const writer = new CompressionStream("deflate");
    const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(writer);
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    return compressed.length < bytes.length ? compressed : null;
  } catch {
    return null;
  }
}

export async function inflateTiles(bytes: Uint8Array, limit: number): Promise<Uint8Array | null> {
  if (!bytes.length || typeof DecompressionStream === "undefined") return null;
  try {
    const stream = new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || total + value.length > limit) {
        await reader.cancel();
        return null;
      }
      total += value.length;
      chunks.push(value);
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return output;
  } catch {
    return null;
  }
}
