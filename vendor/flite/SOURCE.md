# Vendored @bjorn3/browser_wasi_shim, @echogarden/flite-wasi — provenance

Vendored by `vendor/build.sh`.

**Do not hand-edit `flite.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@bjorn3/browser_wasi_shim` | 0.4.2 |
| `@echogarden/flite-wasi` | 0.1.1 |

Layout:
- `entry.mjs`  — re-export surface (the browser WASI shim: WASI, File, …).
- `flite.mjs`  — bundled WASI shim, self-contained.
- `flite.wasm` — Festival Lite compiled to WASI (~21MB; voices + lexicon are
                compiled in). Checked in; the engine fetches + compiles it.
- `LICENSE`    — Flite's COPYING (BSD-4-Clause) + the shim is MIT/Apache-2.0.
- `build.json` — package list + required export symbols.

Flite is a CLI program: the engine runs it via the WASI shim with argv
`["flite","-voice","slt"," <text> ","out.wav"]` and a virtual FS, then reads
the WAV it writes. Single-shot per utterance (a fresh instance each time);
no Worker / no SharedArrayBuffer; offline once the wasm has loaded. Output
is 16-bit PCM at 16000 Hz (the SLT clustergen voice).

Reproduce:
```
vendor/build.sh
```
(flite.wasm is a checked-in static asset, copied from
node_modules/@echogarden/flite-wasi/ — like vendor/doom's wasm.)
