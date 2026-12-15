// Re-export surface for sdk/lib/linux/internal/nix-store-materializer.ts,
// which decompresses Zstandard-compressed Nix binary cache NARs (.nar.zst)
// inside the 9P2000.L root worker. Bundled into vendor/fzstd/fzstd.mjs by
// vendor/build.sh.

export { decompress } from "fzstd";
