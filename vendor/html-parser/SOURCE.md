# Vendored parse5, entities — provenance

Vendored by `vendor/build.sh` on 2026-10-05T23:58:48.050Z.

**Do not hand-edit `html-parser.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `parse5` | 8.0.0 |
| `entities` | 6.0.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `html-parser.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
