# CanvasKit 0.42.0

Built from Skia tag `canvaskit/0.42.0`, commit `e2def78fa232884d4aedcf3ad92d4a0dd673b898`, with four recorded patches. BSD-3-Clause; see LICENSE.

- `patches/css-line-height.patch` — the reviewed generic CSS line-height strut.
- `patches/memory.patch` — a 16 MB initial heap (upstream declares 128 MB)
  that grows as needed, and the `instantiateWasm` loader option, so each
  drawing thread uses the memory its drawing needs and can instantiate a
  module the page compiled once (`sdk/platform/drawing/kit-module.ts`).
  Measured: a Wren worker with a painting canvas 149.6 MB → 37.6 MB
  (`scripts/poc/canvaskit-memory.poc.mjs`).
- `patches/mesh.patch` — custom meshes (`SkMesh`): `MeshSpecification.Make`,
  `MakeMeshVertexBuffer` and `Canvas.drawMesh`, a generic binding of the API
  native Skia uses for window effects (`sdk/platform/native/skia/bindings.cc`).
  Upstream CanvasKit does not bind it, through Skia `main` as of 2026-10-14.
  Vertex buffers are CPU-backed copies; meshes draw on WebGL surfaces (verified
  on Metal through ANGLE and on SwiftShader) and draw nothing on a CPU surface,
  because Skia's raster backend does not implement meshes. Applies after
  `css-line-height.patch`, which also edits `index.d.ts`: regenerating either
  patch means re-cutting `mesh.patch` against the new base and updating its
  hash in `build-source.sh` and `write-source-manifest.mjs`. New JS names in
  the binding must also be listed in `externs.js`, or the release build's
  Closure pass renames them away.
- `patches/paragraph-cache-unresolved.patch` — SkParagraph's `ParagraphCache`
  restores a paragraph's shaped runs but not `fUnresolvedGlyphs` or
  `fUnresolvedCodepoints`, so a paragraph shaped from the cache reports no
  missing characters and our missing-glyph boxes vanish. Upstream Skia `main`
  still drops them (checked 2026-10-16). The patch carries both through the
  cache value. It matters because paragraphs are built over one held font
  collection (`NativeFontCollection.collection`), whose cache a fresh
  per-paragraph collection never hit (#1557). Native Skia applies it too
  (`vendor/skia/manifest.json`); it applies after `css-line-height.patch`, which
  also edits `ParagraphCache.cpp`. Regression: `skia-missing-glyph.test.ts`
  (both CanvasKit and the native binding).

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

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs canvaskit
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
