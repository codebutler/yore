# Vendored @diffusionstudio/vits-web — provenance

Vendored by `vendor/build.sh` on 2026-05-26T14:33:41.306Z.

**Do not hand-edit `piper.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@diffusionstudio/vits-web` | 1.0.3 |

Layout:
- `entry.mjs`  — re-export surface (predict/download/stored).
- `piper.mjs` — bundled JS, self-contained (no bare imports).
- `LICENSE`     — upstream license (MIT).
- `build.json`  — package list + required export symbols.

Runtime note: Piper is NOT fully offline. On first use it fetches the ONNX
runtime wasm from cdnjs, the piper phonemizer wasm from jsdelivr, and the
selected voice model (~20-60MB) from HuggingFace; all are cached in the
browser (OPFS) afterwards. Needs network + WebAssembly on first run.

Reproduce:
```
vendor/build.sh
```
