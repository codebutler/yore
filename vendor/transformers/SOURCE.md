# Vendored @huggingface/transformers — provenance

Vendored by `vendor/transformers/build.sh` on 2026-05-23T03:31:59Z.

**Do not hand-edit `transformers.mjs` or `ort/*` — re-run `build.sh`.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

- Upstream:  https://github.com/huggingface/transformers.js
- Version:   4.2.0
- Tarball:   shasum 5a5342a1a148c5d297ed8384d21cee1824fab031
- License:   Apache-2.0 (see LICENSE)

ORT runtime:
- Package:   onnxruntime-web@1.26.0-dev.20260416-b7804b056c
- Tarball:   shasum 453f29768836322a6b8b6d1d730a8426b6582ae2

Layout:
- `transformers.mjs`              — single-file ESM bundle. Built by re-bundling
                                     `dist/transformers.web.js` from the npm
                                     tarball with esbuild to inline the
                                     externalized onnxruntime-web /
                                     onnxruntime-common imports.
- `ort/ort-wasm-simd-threaded.{mjs,wasm}`          — ORT wasm for Safari.
- `ort/ort-wasm-simd-threaded.asyncify.{mjs,wasm}` — ORT wasm for all other browsers.

At runtime, `js/apps/butler/worker.js` sets
`env.backends.onnx.wasm.wasmPaths` to a URL pointing at `vendor/transformers/ort/`
so no CDN is contacted for the ORT runtime. (The bundle's default points
`wasmPaths` at jsdelivr; the worker overrides this before any inference
call, so jsdelivr is never actually contacted.) Model weights still come
from huggingface.co on first launch (cached in the browser thereafter).

ORT version is auto-detected from transformers' own `package.json` dependencies —
bump `TRANSFORMERS_VERSION` and re-run to stay in sync.

Reproduce:
```
vendor/transformers/build.sh
TRANSFORMERS_VERSION=4.2.0 vendor/transformers/build.sh
```
