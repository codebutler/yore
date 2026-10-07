# Vendored css-tree, mdn-data, source-map-js — provenance

Vendored by `vendor/build.sh` on 2026-10-06T00:35:37.913Z.

**Do not hand-edit `css-parser.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `css-tree` | 3.2.1 |
| `mdn-data` | 2.27.1 |
| `source-map-js` | 1.2.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `css-parser.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
