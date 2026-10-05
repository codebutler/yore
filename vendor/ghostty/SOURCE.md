# Ghostty — source provenance

The engine is built from **ghostty-org/ghostty**, not an npm WASM artifact.

| Source | Exact revision |
|---|---|
| ghostty-org/ghostty upstream | `35a81a980bb9fce09a1ea762a68b55f8eb3477ed` (1.3.2-dev) |
| codebutler/ghostty | `637f8efe3a25239a18d2c83f6db3fcfe2f999be5` |
| codebutler/ghostty-web browser bridge | `d04d6f861014d989cb6280e660fb8a272a89053d` |

The engine fork enables direct Kitty transfers on freestanding targets and
bundles Ghostty's Wuffs PNG decoder. The browser bridge is based on the native
C-API integration from diegosouzapw/ghostty-web at
`faf6fbd055f5768923b3df659f3968c2abbab4a1`, adapted to current upstream.
Maintained changes live in the codebutler forks; no pc-local patch stack.
The bridge exposes a generic public API. Application export selection and
bundle options live here in `entry.mjs` and `build.sh`.

Rebuild with Bun and Zig **0.16.0**:

```sh
ZIG=/path/to/zig bash vendor/ghostty/build.sh
```

This clones pinned sources and compiles the engine and browser bridge without
installing npm packages. `GHOSTTY_WEB_SOURCE` may point at a clean local
checkout of the same pinned commit. `vendor/build.sh` leaves this build alone.

Generated files: `ghostty.mjs`, `ghostty-vt.wasm`, `LICENSE`, `SOURCE.md`.
The JS loads the WASM beside itself on the same origin; both are checked in
for offline use. Do not edit generated artifacts.

Supported image path: Kitty direct RGB/RGBA/PNG, chunks, queries, placement,
cropping, offsets, z layers, scrollback, deletion and image replacement.
Images are capped at 64 MiB per terminal screen. File/shared-memory transfers,
animation playback, Sixel and iTerm2 graphics are not supported.
