# CanvasKit 0.42.0

Built from Skia tag `canvaskit/0.42.0`, commit `e2def78fa232884d4aedcf3ad92d4a0dd673b898`, with two recorded patches. BSD-3-Clause; see LICENSE.

- `patches/css-line-height.patch` — the reviewed generic CSS line-height strut.
- `patches/memory.patch` — a 16 MB initial heap (upstream declares 128 MB)
  that grows as needed, and the `instantiateWasm` loader option, so each
  drawing thread uses the memory its drawing needs and can instantiate a
  module the page compiled once (`sdk/platform/drawing/kit-module.ts`).
  Measured: a Wren worker with a painting canvas 149.6 MB → 37.6 MB
  (`scripts/poc/canvaskit-memory.poc.mjs`).

Refresh from a clean pinned source checkout with `vendor/canvaskit/build-source.sh <checkout>`.
The script verifies source and DEPS emsdk commits, applies the recorded patches,
uses the immutable toolchain image and regenerates loader, WASM, declarations,
manifest and this artifact set. Exact inputs and hashes are in manifest.json.
See [CSS-LINE-HEIGHT-PATCH.md](CSS-LINE-HEIGHT-PATCH.md) for root cause,
metric policy, regression coverage and refresh requirements.
The .cjs extension exposes the upstream UMD loader to the CPU host.
The loader supports locateFile and (memory.patch) instantiateWasm; it does not
expose wasmBinary. Browser presentation needs its own loader adapter.
`fetch.mjs --upstream-control` reproduces the unpatched npm control only; it is
not the vendor refresh path.
