# Vendored kokoro-js — provenance

Vendored by `vendor/build.sh` on 2026-05-26T14:38:44.273Z.

**Do not hand-edit `kokoro.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `kokoro-js` | 1.2.1 |

Layout:
- `entry.mjs`  — re-export surface (KokoroTTS, TextSplitterStream).
- `kokoro.mjs` — bundled JS (incl. @huggingface/transformers), self-contained.
- `LICENSE`     — upstream license (Apache-2.0).
- `build.json`  — package list + required export symbols.

Runtime note: highest quality but heaviest. NOT offline — on first use it
fetches the Kokoro-82M ONNX model (~80MB at q8) from HuggingFace and the
onnxruntime wasm from jsdelivr; cached in-browser afterwards. Defaults to
the WebGPU backend (Butler already requires WebGPU for the LLM), which
avoids the bundled onnxruntime wasm proxy-worker whose URL would otherwise
resolve next to this bundle. Needs in-browser verification.

Reproduce:
```
vendor/build.sh
```
