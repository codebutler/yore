# Vendored xz-decompress — provenance

Vendored by `vendor/build.sh` on 2026-06-11T02:19:32.879Z.

**Do not hand-edit `xz-decompress.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `xz-decompress` | 0.2.3 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `xz-decompress.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
