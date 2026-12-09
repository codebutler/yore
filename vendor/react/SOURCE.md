# Vendored react, react-reconciler — provenance

Vendored by `vendor/build.sh` on 2026-12-09T16:24:12.741Z.

**Do not hand-edit `react.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `react` | 19.3.1 |
| `react-reconciler` | 0.34.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `react.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
