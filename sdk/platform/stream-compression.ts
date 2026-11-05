import type { CompressionHost } from "./compression.ts";

/** Browser and Bun's stream implementation. Bind only from host entry points. */
export const streamCompressionHost: CompressionHost = {
  async compress(bytes, format) {
    const stream = new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new CompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  },
  async decompress(bytes, format, maxBytes = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
      throw new RangeError("Invalid decompression output limit");
    const stream = new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream(format));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.length > maxBytes - total) {
          await reader.cancel();
          throw new RangeError("Decompressed output exceeds limit");
        }
        total += value.length;
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return output;
  },
};
