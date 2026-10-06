# CanvasKit 0.42.0

Built from Skia tag `canvaskit/0.42.0`, commit `e2def78fa232884d4aedcf3ad92d4a0dd673b898`, with the generic CSS line-height patch. BSD-3-Clause; see LICENSE.

Refresh from a clean pinned source checkout with `vendor/canvaskit/build-source.sh <checkout>`.
The script verifies source and DEPS emsdk commits, applies the recorded patch,
uses the immutable toolchain image and regenerates loader, WASM, declarations,
manifest and this artifact set. Exact inputs and hashes are in manifest.json.
See [CSS-LINE-HEIGHT-PATCH.md](CSS-LINE-HEIGHT-PATCH.md) for root cause,
metric policy, regression coverage and refresh requirements.
The .cjs extension exposes the upstream UMD loader to the CPU host.
The loader supports locateFile; this release does not expose wasmBinary or
instantiateWasm overrides. Browser presentation needs its own loader adapter.
`fetch.mjs --upstream-control` reproduces the unpatched npm control only; it is
not the vendor refresh path.
