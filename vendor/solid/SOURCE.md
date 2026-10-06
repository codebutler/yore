# Vendored solid-js — provenance

Vendored by `vendor/build.sh` on 2026-10-01T18:10:16.527Z.

**Do not hand-edit `solid.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `solid-js` | 1.9.3 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `solid.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
