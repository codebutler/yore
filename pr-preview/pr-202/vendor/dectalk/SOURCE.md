# Vendored @dectalk/dectalk — provenance

Vendored by `vendor/build.sh` on 2026-05-26T23:53:23.416Z.

**Do not hand-edit `dectalk.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@dectalk/dectalk` | 1.0.4 |

Layout:
- `entry.mjs`         — re-export surface (the emscripten ModuleFactory).
- `dectalk.mjs`        — bundled emscripten glue, self-contained.
- `DECtalkMini.wasm`   — the single-threaded DECtalk wasm (checked in; the
                        engine fetches it beside the bundle via locateFile).
- `LICENSE`            — provenance note (see below).
- `build.json`         — package list + required export symbols.

Runtime note: single-threaded (no Worker / no SharedArrayBuffer), so it
runs on a plain static host with no cross-origin-isolation headers. Fully
offline once the ~1MB wasm has loaded. Renders Int16 PCM at 11025 Hz.

Reproduce:
```
vendor/build.sh
```
