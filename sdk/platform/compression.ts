/** Byte compression supplied by each host realm. Shared callers never name
 * browser stream classes; the scriptc host can supply node:zlib instead. */
export type CompressionFormat = "deflate" | "deflate-raw";

export interface CompressionHost {
  compress(bytes: Uint8Array, format: CompressionFormat): Promise<Uint8Array<ArrayBuffer>>;
  /** Reject before collecting more than maxBytes of decompressed output. */
  decompress(
    bytes: Uint8Array,
    format: CompressionFormat,
    maxBytes?: number,
  ): Promise<Uint8Array<ArrayBuffer>>;
}

let current: CompressionHost | null = null;

export function hasCompressionHost(): boolean {
  return current !== null;
}

export function compressionHost(): CompressionHost {
  if (!current) throw new Error("unavailable: compression host in this realm");
  return current;
}

export function bindCompressionHost(host: CompressionHost): () => void {
  if (current) throw new Error("Compression host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
