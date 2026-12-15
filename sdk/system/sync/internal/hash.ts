// Content hashing for synced files. Leaf-safe (WebCrypto only).

import { bytesToHex } from "../../../std/hex.ts";

// What it digests: an ArrayBuffer, or a byte view over one. Not
// `BufferSource`, whose meaning depends on the type world: ScriptC's
// ES-only declarations keep the pre-TypeScript-5.7 one, which admits any
// ArrayBufferView, while the `crypto.subtle.digest` it type-checks against
// (@types/node's) takes only concrete views over a non-shared buffer.
export async function sha256Hex(data: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256Blob(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return sha256Hex(buf);
}
