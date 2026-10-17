# Vendored matter-js — provenance

Vendored by `vendor/build.sh` on 2026-10-17T16:35:32.199Z.

**Do not hand-edit `matter.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `matter-js` | 0.20.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `matter.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
