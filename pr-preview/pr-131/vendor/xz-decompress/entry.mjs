// Re-export surface for the Linux/Nix substituter (js/linux/nix-decompress.js).
// xz-decompress is a streaming XZ (LZMA2) decompressor with the liblzma WASM
// inlined as base64 — no sidecar asset, loads under the page's COOP/COEP
// cross-origin isolation. Real Nix binary caches serve `nar.xz`; this decodes
// it. Bundled (UMD → clean ESM, wasm kept inline) into
// vendor/xz-decompress/xz-decompress.mjs by vendor/build.sh.

export { XzReadableStream } from "xz-decompress";
