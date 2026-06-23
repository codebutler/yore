# Vendored polygon-clipping — provenance

Vendored by `vendor/build.sh` on 2026-06-23T11:32:19.409Z.

**Do not hand-edit `polygon-clipping.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `polygon-clipping` | 0.15.7 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `polygon-clipping.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
