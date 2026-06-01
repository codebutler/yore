# Vendored sucrase — provenance

Vendored by `vendor/build.sh` on 2026-05-31T22:53:47.141Z.

**Do not hand-edit `sucrase.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `sucrase` | 3.35.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `sucrase.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
