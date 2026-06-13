# Vendored flite.wasm — provenance

`flite.wasm` is a checked-in static asset: Festival Lite (festvox/flite)
compiled to `wasm32-wasi`, copied verbatim from
`node_modules/@echogarden/flite-wasi/` (like `vendor/doom`'s wasm). ~21MB —
voices + lexicon are compiled in. The engine fetches + compiles it at
runtime (`js/apps/butler/voices/flite.js`).

**This subvendor ships only the wasm.** It has no `build.json` / `entry.mjs`,
so `vendor/build.sh` skips it. The WASI runtime it runs on — the pure-JS
`@bjorn3/browser_wasi_shim` — was decoupled into its own subvendor
(`vendor/wasi/`), so it is no longer bundled here and the terminal can depend
on the shim without pulling in this 21MB wasm.

Layout:
- `flite.wasm` — Festival Lite compiled to WASI (checked-in static asset).
- `LICENSE`    — Flite's COPYING (BSD-4-Clause-like; see the file).

Source: `@echogarden/flite-wasi` (npm), version `0.1.1` per
`vendor/package.json`. To refresh the asset: `bun install` in `vendor/`, then
copy `node_modules/@echogarden/flite-wasi/flite.wasm` here.

Flite is a CLI program: the engine runs it via the WASI shim with argv
`["flite","-voice","slt"," <text> ","out.wav"]` and a virtual FS, then reads
the WAV it writes. Single-shot per utterance (a fresh instance each time);
no Worker / no SharedArrayBuffer; offline once the wasm has loaded. Output
is 16-bit PCM at 16000 Hz (the SLT clustergen voice).
