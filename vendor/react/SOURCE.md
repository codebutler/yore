# Vendored react, react-dom — provenance

Vendored by `vendor/build.sh` on 2026-05-28T17:35:45.559Z.

**Do not hand-edit `react.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `react` | 19.2.6 |
| `react-dom` | 19.2.6 |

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
