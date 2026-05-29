# Vendored svg-parser, element-to-path — provenance

Vendored by `vendor/build.sh` on 2026-05-29T15:30:23.009Z.

**Do not hand-edit `svg-icon-parser.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `svg-parser` | 2.0.4 |
| `element-to-path` | 1.2.1 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `svg-icon-parser.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
