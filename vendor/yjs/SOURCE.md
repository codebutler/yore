# Vendored yjs, y-protocols — provenance

Vendored by `vendor/build.sh` on 2026-05-24T14:55:15.496Z.

**Do not hand-edit `yjs.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `yjs` | 13.6.30 |
| `y-protocols` | 1.0.7 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `yjs.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
