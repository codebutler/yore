# Vendored canvaskit-wasm — provenance

Vendored by `vendor/build.sh` on 2026-05-29T15:08:29.628Z.

**Do not hand-edit `canvaskit.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `canvaskit-wasm` | 0.40.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `canvaskit.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
