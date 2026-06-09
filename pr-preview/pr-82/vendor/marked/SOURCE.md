# Vendored marked — provenance

Vendored by `vendor/build.sh` on 2026-05-26T12:46:39.175Z.

**Do not hand-edit `marked.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `marked` | 18.0.4 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `marked.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
