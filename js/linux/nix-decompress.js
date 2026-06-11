// nix-decompress.js — concrete NAR decompressors for the substituter (#74,
// docs/linux.md §3, Phase E/N2). Real Nix binary caches serve NARs compressed
// (`Compression: xz`, URL `nar/<h>.nar.xz`); nix-substitute.js is format-agnostic
// and asks for a decompressor by name. This module supplies them, wrapping the
// vendored liblzma-wasm (vendor/xz-decompress/) — kept OUT of nix-substitute.js
// so that module stays a pure leaf (headless under `bun test`, no wasm).
//
// Usage:
//   import { decompressors } from "./nix-decompress.js";
//   await substituteClosure(root, cache, { decompressors });
//
// xz only for now; bzip2/zstd would add an entry here. `none` is built into the
// substituter, but is also re-exported in the map for callers that want one
// complete table.

import { XzReadableStream } from "../../vendor/xz-decompress/xz-decompress.mjs";

/**
 * Decompress a complete `.xz` (LZMA2) stream to its bytes.
 * @param {Uint8Array} bytes the compressed `.nar.xz`
 * @returns {Promise<Uint8Array>} the raw NAR
 */
export async function xzDecompress(bytes) {
  // Feed the compressed bytes as a one-chunk ReadableStream — browser + bun both
  // have globalThis.ReadableStream (which the vendored bundle reads from), and a
  // manual stream sidesteps Blob/Response BodyInit typing under the SAB-backed
  // Uint8Arrays cross-origin isolation gives us. Decode streams out; Response
  // buffers it (fine for a store path).
  const compressed = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const out = new XzReadableStream(compressed);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/**
 * The decompressor table to hand the substituter as `opts.decompressors`.
 * @type {Record<string, (b: Uint8Array) => Promise<Uint8Array>>}
 */
export const decompressors = {
  none: async (b) => b,
  xz: xzDecompress,
};
