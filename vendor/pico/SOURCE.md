# Vendored @echogarden/svoxpico-wasm — provenance

Vendored by `vendor/build.sh`.

**Do not hand-edit `pico.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@echogarden/svoxpico-wasm` | 0.2.0 |

Layout:
- `entry.mjs`        — re-export surface (the emscripten ModuleFactory).
- `pico.mjs`         — bundled emscripten glue, self-contained.
- `svoxpico.wasm`    — the single-threaded SVOX Pico wasm (checked in; the
                      engine fetches it beside the bundle via locateFile).
- `en-US_ta.bin`     — en-US text-analysis lingware (from naggety/picotts).
- `en-US_lh0_sg.bin` — en-US signal-generation lingware.
- `LICENSE`          — Apache-2.0 (SVOX Pico) + lingware note.
- `build.json`       — package list + required export symbols.

A `bun patch` (see vendor/patches/) neutralises a node-only
`import("module")` in the upstream glue so bun can bundle it for the
browser target; it is a dead branch in-browser. The engine is
single-threaded (no Worker / no SharedArrayBuffer), runs on a plain static
host, and is offline once the wasm + lingware have loaded. Output is 16-bit
PCM at 16000 Hz.

Reproduce:
```
vendor/build.sh
```
