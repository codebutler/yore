# Vendored @mediapipe/selfie_segmentation — provenance

@mediapipe/selfie_segmentation 0.1.1675465747 (Google, Apache-2.0) — the
background-segmentation model the Cam app uses for background blur/replace.
`selfie_segmentation.js` is loaded via `<script>`; it then pulls its wasm +
model assets from this directory via the `locateFile` base
(`js/apps/cam/segmenter.js`).

Files (both the SIMD and non-SIMD wasm variants are included so MediaPipe's
runtime SIMD feature-detection always resolves):
- `selfie_segmentation.js` — the solution loader.
- `selfie_segmentation_solution_simd_wasm_bin.{js,wasm,data}` — SIMD build.
- `selfie_segmentation_solution_wasm_bin.{js,wasm}` — non-SIMD fallback.
- `selfie_segmentation.tflite`, `selfie_segmentation_landscape.tflite` — models.
- `selfie_segmentation.binarypb` — the graph config.
- `LICENSE` — Apache-2.0.

Vendored (issue #72) so pc is self-contained + offline and COEP-safe (the
jsdelivr load is blocked under `Cross-Origin-Embedder-Policy: require-corp`).
Refresh: `bun add @mediapipe/selfie_segmentation@0.1`, copy the runtime files.
