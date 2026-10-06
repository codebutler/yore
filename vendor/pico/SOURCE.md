# Vendored @echogarden/svoxpico-wasm — provenance

Vendored by `vendor/build.sh` on 2026-10-05T19:38:32.102Z.

**Do not hand-edit `pico.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@echogarden/svoxpico-wasm` | 0.2.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `pico.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
