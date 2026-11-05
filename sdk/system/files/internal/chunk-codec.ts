// Chunk encoding for the VFS version store: FastCDC boundaries, a SHA-256
// id per chunk (WebCrypto), and per-chunk deflate-raw compression through
// the native CompressionStream — kept raw when compression does not help.
// Headless-importable: the chunk worker (chunk-worker.ts) runs it, and so
// does bun test. Nothing here touches IndexedDB.

import { fastcdc } from "./fastcdc.ts";

export type ChunkEncoding = "deflate-raw" | "raw";

/** One content-defined chunk, ready to store. */
export interface EncodedChunk {
  /** SHA-256 of the raw bytes, lowercase hex: the chunk's id. */
  hash: string;
  /** Raw byte length. */
  size: number;
  /** The stored bytes (compressed when `enc` says so). */
  data: ArrayBuffer;
  enc: ChunkEncoding;
}

function hex(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += (b[i] ?? 0).toString(16).padStart(2, "0");
  return s;
}

async function through(bytes: Uint8Array, stream: GenericTransformStream): Promise<ArrayBuffer> {
  const body = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream);
  return new Response(body).arrayBuffer();
}

/** SHA-256 of bytes, lowercase hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

/** Chunk, hash and compress one byte stream. */
export async function encodeStream(bytes: Uint8Array): Promise<EncodedChunk[]> {
  const out: EncodedChunk[] = [];
  let pos = 0;
  for (const len of fastcdc(bytes)) {
    const raw = bytes.subarray(pos, pos + len);
    pos += len;
    const hash = await sha256Hex(raw);
    const packed = await through(raw, new CompressionStream("deflate-raw"));
    if (packed.byteLength < len) {
      out.push({ hash, size: len, data: packed, enc: "deflate-raw" });
    } else {
      out.push({ hash, size: len, data: raw.slice().buffer, enc: "raw" });
    }
  }
  return out;
}

/** A stored chunk's raw bytes. */
export async function decodeChunk(data: ArrayBuffer, enc: ChunkEncoding): Promise<Uint8Array> {
  if (enc === "raw") return new Uint8Array(data);
  return new Uint8Array(
    await through(new Uint8Array(data), new DecompressionStream("deflate-raw")),
  );
}
